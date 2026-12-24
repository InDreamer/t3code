// @effect-diagnostics nodeBuiltinImport:off
import { PaError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { createPendingAttachmentId } from "../../../attachmentStore.ts";
import { PaAttachmentStore } from "../../PaAttachmentStore.ts";
import { PaStore } from "../../PaStore.ts";
import { makePaService } from "../../PaService.ts";
import { describe, expect, it } from "@effect/vitest";
import * as NodeFSP from "node:fs/promises";
import { vi } from "vite-plus/test";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { PaAdapterEvent, PaSessionSubscriber, PaStagedAttachment } from "../../types.ts";
import {
  HermesConnectionError,
  HermesRpcError,
  type HermesConnectionPool,
  type HermesRpcConnection,
  type HermesRpcEventFrame,
  type HermesServerRequestFrame,
} from "./HermesGatewayClient.ts";
import { HermesPaAdapter } from "./HermesPaAdapter.ts";

// Profile-bound like a real Hermes ticket: any RPC naming another profile fails `profile_mismatch`.
class FakeHermesConnection implements HermesRpcConnection {
  readonly profile: string;
  readonly calls: Array<{
    method: string;
    params: Record<string, unknown>;
    timeoutMs: number | undefined;
  }> = [];
  readonly serverResponses: Array<{ requestId: string; result: Record<string, unknown> }> = [];
  readonly serverRejections: Array<{ requestId: string; code: number; message: string }> = [];
  private readonly handlers = new Map<string, (params: Record<string, unknown>) => unknown>();
  private readonly eventListeners = new Set<(frame: HermesRpcEventFrame) => void>();
  private readonly requestListeners = new Set<(frame: HermesServerRequestFrame) => void>();
  private readonly closeListeners = new Set<() => void>();
  private open = true;

  constructor(profile: string) {
    this.profile = profile;
  }

  onMethod(method: string, handler: (params: Record<string, unknown>) => unknown): void {
    this.handlers.set(method, handler);
  }

  emitEvent(frame: HermesRpcEventFrame): void {
    for (const listener of this.eventListeners) listener(frame);
  }

  emitRequest(frame: HermesServerRequestFrame): void {
    for (const listener of this.requestListeners) listener(frame);
  }

  simulateClose(): void {
    this.open = false;
    for (const listener of this.closeListeners) listener();
  }

  callsOf(method: string) {
    return this.calls.filter((c) => c.method === method);
  }

  async call<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs?: number,
  ): Promise<T> {
    this.calls.push({ method, params, timeoutMs });
    if (typeof params.profile === "string" && params.profile !== this.profile) {
      throw new HermesRpcError("profile_mismatch", 4001);
    }
    const handler = this.handlers.get(method);
    if (!handler) throw new HermesRpcError(`Unhandled RPC method: ${method}`, -32601);
    return (await handler(params)) as T;
  }

  respondServerRequest(requestId: string, result: Record<string, unknown>): void {
    if (!this.open) throw new HermesConnectionError("socket closed");
    this.serverResponses.push({ requestId, result });
  }

  rejectServerRequest(requestId: string, code: number, message: string): void {
    this.serverRejections.push({ requestId, code, message });
  }

  onEvent(listener: (frame: HermesRpcEventFrame) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onServerRequest(listener: (frame: HermesServerRequestFrame) => void): () => void {
    this.requestListeners.add(listener);
    return () => this.requestListeners.delete(listener);
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  isOpen(): boolean {
    return this.open;
  }

  close(): void {
    this.simulateClose();
  }
}

function makeAdapter(
  connections: Record<string, FakeHermesConnection>,
  store?: PaStore,
  hermesHome = NodePath.join(NodeOS.tmpdir(), "t3-pa-no-hermes-home"),
) {
  const connectedProfiles: string[] = [];
  const lookups: FakeHermesConnection[] = [];
  const pool = {
    getConnection: async (profile: string) => {
      connectedProfiles.push(profile);
      const conn = connections[profile];
      if (!conn) throw new HermesConnectionError(`no fake for ${profile}`);
      return conn;
    },
    openConnection: async (profile: string) => {
      const live = connections[profile]!;
      const lookup = new FakeHermesConnection(profile);
      lookups.push(lookup);
      lookup.onMethod("session.resume", (params) => live.call("session.resume", params));
      return lookup;
    },
    closeAll: () => undefined,
  } as unknown as HermesConnectionPool;
  return {
    adapter: new HermesPaAdapter({ pool, hermesHome, ...(store ? { store } : {}) }),
    connectedProfiles,
    lookups,
  };
}

/** A feedbot socket that resumes `session_id` as itself unless `canonical` redirects it. */
function makeFeedbotConn(options?: { readonly canonical?: string }) {
  const conn = new FakeHermesConnection("feedbot");
  conn.onMethod("session.resume", (p) => ({
    session_id: options?.canonical ?? p.session_id,
    running: true,
    last_sequence: 12,
    replay_epoch: "ep-A",
    execution_generation: 5,
    subscription_id: `sub-${String(p.session_id)}`,
    open_requests: [],
    prompts: [],
  }));
  conn.onMethod("session.detach", () => ({ ok: true }));
  conn.onMethod("session.interrupt", () => ({ ok: true }));
  conn.onMethod("approval.respond", () => ({ status: "resolved" }));
  conn.onMethod("clarify.respond", () => ({ status: "resolved" }));
  conn.onMethod("prompt.submit", () => ({ admission_id: "adm-1" }));
  return conn;
}

function collect() {
  const events: PaAdapterEvent[] = [];
  const closes: Array<string | undefined> = [];
  const subscriber: PaSessionSubscriber = {
    onEvent: (event) => events.push(event),
    onClose: (reason) => closes.push(reason),
  };
  return { events, closes, subscriber };
}

const LIVE = { resume: false } as const;

describe("HermesPaAdapter profile routing", () => {
  it("reads live work and completed replies independently of profile activity timestamps", async () => {
    await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "pa-roster-"));
    const store = new PaStore(dir.path);
    store.updateBotMeta("hermes:default", { lastReadAt: 1 });
    const conn = new FakeHermesConnection("default");
    const { adapter } = makeAdapter({ default: conn }, store);
    let running = true;
    let role = "tool";
    let activity = 10;
    conn.onMethod("profiles.list", () => ({
      profiles: [
        { name: "default", model: "m", last_session: { id: "s", last_active: activity } },
        { name: "archived", model: "m", last_session: { id: "old", last_active: 2 } },
      ],
    }));
    conn.onMethod("session.list", () => ({ sessions: [{ id: "s", running }] }));
    conn.onMethod("session.transcript", () => ({
      rows: [{ role, text: "result", timestamp: activity }],
    }));
    expect((await adapter.listAgents())[0]).toMatchObject({ running: true });
    expect(conn.callsOf("session.active_list")).toHaveLength(1);
    running = false;
    expect((await adapter.listAgents())[0]).toMatchObject({ running: false, replies: [] });
    role = "user";
    activity++;
    expect((await adapter.listAgents())[0]?.replies).toEqual([]);
    role = "assistant";
    activity++;
    expect((await adapter.listAgents())[0]?.replies).toMatchObject([
      { sessionId: "s", timestamp: activity * 1000 },
    ]);
    await adapter.listAgents();
    expect(conn.callsOf("session.transcript")).toHaveLength(3);
    expect(conn.callsOf("session.active_list")).toHaveLength(5);
  });

  it("shows a queue stuck behind a lost turn as idle, and as working once it can run", async () => {
    const conn = new FakeHermesConnection("default");
    const { adapter, lookups } = makeAdapter({ default: conn });
    let status = "starting";
    let lost = true;
    conn.onMethod("profiles.list", () => ({ profiles: [{ name: "default", model: "m" }] }));
    conn.onMethod("session.list", () => ({ sessions: [] }));
    conn.onMethod("session.active_list", () => ({ sessions: [{ id: "s", status }] }));
    conn.onMethod("session.resume", () => ({
      session_id: "s",
      running: false,
      pending: [
        ...(lost ? [{ admission_id: "a", status: "unknown" }] : []),
        { admission_id: "b", status: "queued" },
      ],
    }));
    const running = async () => (await adapter.listAgents())[0]?.running;
    expect(await running()).toBe(false);
    expect(await running()).toBe(false);
    // The verdict holds while nothing changes, so polling the roster does not resume every time.
    expect(lookups).toHaveLength(1);
    lost = false;
    status = "working";
    expect(await running()).toBe(true);
    status = "starting";
    expect(await running()).toBe(true);
  });

  it("dates each agent by its newest listed session, not only the profile's last session", async () => {
    const conn = new FakeHermesConnection("default");
    const fresh = new FakeHermesConnection("fresh");
    const { adapter } = makeAdapter({ default: conn, fresh });
    conn.onMethod("profiles.list", () => ({
      profiles: [
        { name: "default", model: "m", last_session: { id: "a", last_active: 100 } },
        { name: "fresh", model: "m" },
      ],
    }));
    conn.onMethod("session.list", ({ scope }) =>
      scope === "stored"
        ? {
            sessions: [
              { session_id: "b", updated_at: 300 },
              { session_id: "c", started_at: 200 },
            ],
          }
        : { sessions: [] },
    );
    fresh.onMethod("session.list", () => ({ sessions: [] }));
    const agents = await adapter.listAgents();
    expect(agents.map((agent) => [agent.agentRef, agent.lastActivityAt])).toEqual([
      ["default", 300_000],
      ["fresh", null],
    ]);
  });

  it.effect(
    "restores an unread reply across interleaved sessions and restart and deduplicates an alias replay",
    () =>
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() =>
            NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "pa-history-")),
          ),
          (temp) => Effect.promise(() => temp.remove()),
        );
        const conn = new FakeHermesConnection("default");
        const botId = "hermes:default";
        let state = "waiting";
        let listHistory = true;
        conn.onMethod("profiles.list", () => ({
          profiles: [{ name: "default", model: "m", last_session: { id: "B", last_active: 11 } }],
        }));
        conn.onMethod("session.active_list", () => ({ sessions: [{ id: "A", status: state }] }));
        conn.onMethod("session.list", (params) => ({
          sessions:
            listHistory && params.scope === "stored" && params.cursor === "older"
              ? [{ session_id: "A", message_count: 3 }]
              : [],
          next_cursor: listHistory && params.scope === "stored" && !params.cursor ? "older" : null,
        }));
        conn.onMethod("session.transcript", ({ session_id, cursor }) => ({
          rows:
            session_id === "A" && cursor
              ? [{ role: "assistant", row_id: 7, text: "reply", timestamp: 9 }]
              : [{ role: "user", row_id: 8, text: "next", timestamp: 11 }],
          next_cursor: session_id === "A" && !cursor ? "before-user" : null,
        }));
        conn.onMethod("session.resume", () => ({
          session_id: "A",
          running: false,
          last_sequence: 0,
        }));
        const start = () => {
          const store = new PaStore(dir.path);
          return makePaService({
            store,
            instances: [makeAdapter({ default: conn }, store).adapter],
          });
        };
        const first = start();
        const summary = (service: ReturnType<typeof start>) =>
          service.listBots().pipe(Effect.map((result) => result.bots[0]));
        expect(yield* summary(first)).toMatchObject({
          running: true,
          awaiting: true,
          unread: true,
        });
        const reads = conn.callsOf("session.transcript").length;
        state = "working";
        expect(yield* summary(first)).toMatchObject({ running: true, awaiting: false });
        expect(conn.callsOf("session.transcript")).toHaveLength(reads);
        first.dispose();
        listHistory = false;
        state = "idle";
        conn.onMethod("session.transcript", () => ({ rows: [] }));
        const restarted = start();
        expect(yield* summary(restarted)).toMatchObject({ running: false, unread: true });
        yield* restarted
          .subscribeSession({ botId, sessionId: "root" })
          .pipe(Stream.take(1), Stream.runDrain);
        yield* restarted.updateBotMeta({
          botId,
          markRead: true,
          seenReply: { sessionId: "root", id: "row-7" },
        });
        const complete = (row: number, admission: string) =>
          conn.emitEvent({
            event: "message.complete",
            session_id: "A",
            admission_id: admission,
            payload: {
              status: "complete",
              text: "reply",
              persisted_turn: { final_assistant_row_id: row },
            },
          });
        const beforeReplay = conn.callsOf("session.transcript").length;
        const checked = Promise.withResolvers<void>();
        conn.onMethod("session.transcript", () => {
          checked.resolve();
          return { rows: [{ role: "assistant", row_id: 7, text: "reply", timestamp: 9 }] };
        });
        conn.emitEvent({
          event: "message.complete",
          session_id: "A",
          replay_epoch: "late",
          seq: 1,
          payload: { text: "reply" },
        });
        yield* Effect.promise(() => checked.promise);
        expect(conn.callsOf("session.transcript")).toHaveLength(beforeReplay + 1);
        expect(yield* summary(restarted)).toMatchObject({ unread: false });
        complete(7, "one");
        expect(yield* summary(restarted)).toMatchObject({ unread: false });
        conn.emitEvent({
          event: "message.complete",
          session_id: "A",
          admission_id: "cancel",
          payload: { status: "interrupted", text: "" },
        });
        expect(yield* summary(restarted)).toMatchObject({ unread: false });
        complete(8, "two");
        yield* restarted.updateBotMeta({
          botId,
          markRead: true,
          seenReply: { sessionId: "A", id: "row-7" },
        });
        expect(yield* summary(restarted)).toMatchObject({ unread: true });
        yield* restarted.updateBotMeta({ botId, markRead: true });
        state = "starting";
        expect(yield* summary(restarted)).toMatchObject({
          running: true,
          awaiting: false,
          unread: false,
        });
        state = "waiting";
        expect(yield* summary(restarted)).toMatchObject({ running: true, awaiting: true });
        restarted.dispose();
      }),
  );

  it("bounds a cold poll over 401 stored sessions and finds an earlier compacted reply", async () => {
    const conn = new FakeHermesConnection("default");
    const { adapter } = makeAdapter({ default: conn });
    const sessions = Array.from({ length: 401 }, (_, i) => ({
      session_id: "s-" + i,
      updated_at: 401 - i,
      message_count: 2,
      last_reply: i === 0 ? null : "ok",
    }));
    conn.onMethod("profiles.list", () => ({ profiles: [{ name: "default", model: "m" }] }));
    conn.onMethod("session.active_list", () => ({ sessions: [] }));
    conn.onMethod("session.list", ({ scope, limit, cursor }) => {
      const start = Number(cursor ?? 0),
        end = start + Number(limit);
      return scope === "stored"
        ? {
            sessions: sessions.slice(start, end),
            next_cursor: end < sessions.length ? String(end) : null,
          }
        : { sessions: [] };
    });
    conn.onMethod("session.transcript", ({ session_id, cursor }) =>
      session_id === "s-0"
        ? cursor
          ? { rows: [{ role: "assistant", row_id: 7, text: "old segment", timestamp: 399 }] }
          : {
              rows: [{ role: "user", text: "current segment", timestamp: 401 }],
              next_cursor: "prior",
            }
        : { rows: [{ role: "assistant", row_id: 10, text: "ok", timestamp: 100 }] },
    );
    const [agent] = await adapter.listAgents();
    expect(agent?.replies).toContainEqual({ sessionId: "s-0", ids: ["row-7"], timestamp: 399_000 });
    expect(
      conn.callsOf("session.list").filter((call) => call.params.scope === "stored"),
    ).toHaveLength(1);
    expect(conn.callsOf("session.transcript").length).toBeLessThanOrEqual(10);
    expect(
      conn.callsOf("session.transcript").some((call) => call.params.session_id === "s-400"),
    ).toBe(false);
    adapter.dispose();
  });

  it.effect(
    "retains confirmed waiting through a probe timeout until an authoritative empty list",
    () =>
      Effect.gen(function* () {
        const conn = new FakeHermesConnection("default");
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() =>
            NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "pa-wait-")),
          ),
          (temp) => Effect.promise(() => temp.remove()),
        );
        const store = new PaStore(dir.path);
        const service = makePaService({
          store,
          instances: [makeAdapter({ default: conn }, store).adapter],
        });
        conn.onMethod("profiles.list", () => ({ profiles: [{ name: "default", model: "m" }] }));
        conn.onMethod("session.active_list", () => ({
          sessions: [{ id: "s", status: "waiting" }],
        }));
        conn.onMethod("session.list", () => ({ sessions: [] }));
        const bot = () => service.listBots().pipe(Effect.map((result) => result.bots[0]));
        expect(yield* bot()).toMatchObject({ running: true, awaiting: true });
        conn.onMethod("session.active_list", () => {
          throw new HermesConnectionError("timed out");
        });
        expect(yield* bot()).toMatchObject({ online: true, running: true, awaiting: true });
        conn.onMethod("session.active_list", () => ({ sessions: [] }));
        expect(yield* bot()).toMatchObject({ running: false, awaiting: false });
        service.dispose();
      }),
  );

  it.effect(
    "verifies a detached session omitted by the legacy live list and expires its stale session request",
    () =>
      Effect.gen(function* () {
        const conn = new FakeHermesConnection("default");
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() =>
            NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "pa-detached-")),
          ),
          (temp) => Effect.promise(() => temp.remove()),
        );
        const timers = new Set<() => void>();
        const store = new PaStore(dir.path);
        const service = makePaService({
          store,
          instances: [makeAdapter({ default: conn }, store).adapter],
          hub: {
            capacity: 4,
            lingerMs: 60_000,
            reconnectDelaysMs: [],
            timers: {
              set: (fn) => {
                timers.add(fn);
                return fn;
              },
              clear: (fn) => timers.delete(fn as () => void),
            },
          },
        });
        conn.onMethod("profiles.list", () => ({ profiles: [{ name: "default", model: "m" }] }));
        conn.onMethod("session.list", () => ({ sessions: [] }));
        let running = true;
        let requested = true;
        conn.onMethod("session.resume", () => ({
          session_id: "s",
          running,
          subscription_id: "live",
          prompts: [],
          open_requests: requested
            ? [{ id: "q", method: "secret", params: { env_var: "TEST" } }]
            : [],
        }));
        const input = { botId: "hermes:default", sessionId: "s" };
        yield* service.subscribeSession(input).pipe(Stream.take(1), Stream.runDrain);
        const bot = () => service.listBots().pipe(Effect.map((result) => result.bots[0]));
        expect(yield* bot()).toMatchObject({ running: true, awaiting: true });
        running = false;
        expect(yield* bot()).toMatchObject({ running: false, awaiting: true });
        expect(timers.size).toBe(0);
        requested = false;
        conn.onMethod("session.active_list", () => ({ sessions: [{ id: "s", status: "idle" }] }));
        expect(yield* bot()).toMatchObject({ running: false, awaiting: false });
        expect(timers.size).toBe(1);
        for (const expire of timers) expire();
        expect(conn.callsOf("session.detach")).toHaveLength(1);
        service.dispose();
      }),
  );

  it("bounds simultaneous profile probes", async () => {
    const profiles = Array.from({ length: 8 }, (_, i) => ({
      name: i ? "bot" + i : "default",
      model: "m",
    }));
    const connections = Object.fromEntries(
      profiles.map(({ name }) => [name, new FakeHermesConnection(name)]),
    );
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let active = 0;
    let peak = 0;
    for (const conn of Object.values(connections)) {
      conn.onMethod("session.active_list", async () => {
        peak = Math.max(peak, ++active);
        if (active === 3) started.resolve();
        await release.promise;
        active--;
        return { sessions: [] };
      });
      conn.onMethod("session.list", () => ({ sessions: [] }));
    }
    connections.default!.onMethod("profiles.list", () => ({ profiles }));
    const pending = makeAdapter(connections).adapter.listAgents();
    await started.promise;
    release.resolve();
    expect(await pending).toHaveLength(8);
    expect(peak).toBe(3);
  });

  it("preserves an unknown prompt admission", async () => {
    const conn = makeFeedbotConn();
    conn.onMethod("prompt.submit", () => ({ status: "unknown", admission_id: "lost" }));
    expect(
      await makeAdapter({ feedbot: conn }).adapter.sendMessage("feedbot", "s", "send", {}),
    ).toMatchObject({ unknown: true, submissionId: "lost" });
  });

  it("routes profile-bound RPCs through the agent's own socket", async () => {
    const defaultConn = new FakeHermesConnection("default");
    const feedbotConn = new FakeHermesConnection("feedbot");
    defaultConn.onMethod("profiles.list", () => ({
      profiles: [
        { name: "default", is_default: true, model: "flash", provider: "deepseek" },
        { name: "feedbot", model: "", provider: "" },
      ],
    }));
    defaultConn.onMethod("profiles.describe", (p) => ({
      name: p.name,
      soul: "soul",
      model: { default: "flash", provider: "deepseek" },
      skills: [{ name: "digest", enabled: true }],
    }));
    defaultConn.onMethod("profiles.configure", (p) =>
      p.model === "expensive-opus" && !p.confirm_expensive_model
        ? { ok: false, confirm_required: true, confirm_message: "Expensive model confirmation" }
        : { ok: true, applied: p.model && p.provider ? { model: true } : {} },
    );
    feedbotConn.onMethod("model.options", () => ({
      providers: [{ slug: "openrouter", name: "OpenRouter", is_current: true, models: ["m"] }],
    }));
    feedbotConn.onMethod("cron.manage", (p) => {
      if (p.action === "pause" && p.name === "bad-job") {
        return { success: false, error: "Job not found" };
      }
      return {
        success: true,
        jobs: [
          {
            job_id: "job-42",
            name: "Morning",
            schedule: "0 9 * * *",
            prompt_preview: "Brief me",
            enabled: false,
          },
        ],
      };
    });
    feedbotConn.onMethod("skills.manage", () => ({ skills: { news: ["digest"] } }));

    const { adapter } = makeAdapter({ default: defaultConn, feedbot: feedbotConn });

    const agents = await adapter.listAgents();
    expect(agents.map((a) => [a.agentRef, a.model])).toEqual([
      ["default", "flash"],
      ["feedbot", "flash"],
    ]);
    // Only the row without a model is described, over the already-open default socket.
    expect(defaultConn.callsOf("profiles.describe").map((c) => c.params.name)).toEqual(["feedbot"]);

    expect(await adapter.schedules.list("feedbot")).toEqual([
      expect.objectContaining({ id: "job-42", prompt: "Brief me", enabled: false }),
    ]);
    const config = await adapter.config.get("feedbot");
    const skills = config.sections.find((s) => s.id === "skills");
    expect(skills?.kind === "toggleList" && skills.items).toEqual([
      { id: "digest", label: "digest", group: "news", enabled: true },
    ]);
    const catalog = await adapter.models.getCatalog("feedbot");
    expect(catalog.providers.map((p) => p.id)).toEqual(["openrouter"]);
    expect(feedbotConn.callsOf("model.options")[0]?.params).toEqual({ explicit_only: true });
    for (const method of ["cron.manage", "skills.manage", "model.options"]) {
      expect(defaultConn.callsOf(method)).toEqual([]);
    }
    expect(feedbotConn.callsOf("cron.manage")[0]?.params).toMatchObject({
      profile: "feedbot",
      include_disabled: true,
    });

    await expect(
      adapter.schedules.mutate("feedbot", { action: "pause", scheduleId: "bad-job" }),
    ).rejects.toMatchObject({ reason: "Invalid", message: "Job not found" });
    expect(
      await adapter.schedules.mutate("feedbot", { action: "resume", scheduleId: "job-42" }),
    ).toHaveLength(1);
    expect(
      feedbotConn.callsOf("cron.manage").find((c) => c.params.action === "resume")?.params,
    ).toMatchObject({ profile: "feedbot", name: "job-42" });

    expect(
      await adapter.models.select("feedbot", {
        provider: "anthropic",
        model: "expensive-opus",
        confirm: false,
      }),
    ).toEqual({ status: "confirmRequired", message: "Expensive model confirmation" });
    expect(
      await adapter.models.select("feedbot", {
        provider: "anthropic",
        model: "expensive-opus",
        confirm: true,
      }),
    ).toEqual({ status: "applied", current: { provider: "anthropic", model: "expensive-opus" } });
  });

  it("describes enabled and disabled skills from the catalog and each SKILL.md", async () => {
    const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-pa-hermes-home-"));
    try {
      const skills = NodePath.join(home, "profiles", "feedbot", "skills");
      const write = async (dir: string, body: string) => {
        await NodeFSP.mkdir(NodePath.join(skills, dir), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(skills, dir, "SKILL.md"), body);
      };
      await write(
        "news/scrape",
        "---\nname: scrape\ndescription: |\n  Pull pages\n  from the web.\nversion: 1\n---\n# Body\n",
      );
      await write("news/quoted", '---\nname: quoted\ndescription: "Short: one line"\n---\n');
      await write("broken", "---\ndescription: [unclosed\n---\n");
      await write("news/digest", "---\nname: digest\ndescription: Folder text\n---\n");
      // A symlinked category is followed, a skill's own folder can nest another, and a loop ends.
      const linked = NodePath.join(home, "linked");
      await NodeFSP.mkdir(NodePath.join(linked, "watch", "inner"), { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(linked, "watch", "SKILL.md"),
        "---\nname: watch\ndescription: Watch feeds\n---\n",
      );
      await NodeFSP.writeFile(
        NodePath.join(linked, "watch", "inner", "SKILL.md"),
        "---\nname: inner\ndescription: Nested skill\n---\n",
      );
      await NodeFSP.symlink(linked, NodePath.join(skills, "ops"), "dir");
      await NodeFSP.symlink(linked, NodePath.join(linked, "loop"), "dir");
      const defaultConn = new FakeHermesConnection("default");
      const feedbotConn = new FakeHermesConnection("feedbot");
      defaultConn.onMethod("profiles.describe", () => ({
        name: "feedbot",
        skills: [
          { name: "digest", enabled: true },
          { name: "scrape", enabled: false },
          { name: "quoted", enabled: true },
          { name: "broken", enabled: true },
          { name: "watch", enabled: false },
          { name: "inner", enabled: true },
        ],
      }));
      // `skills.manage` lists only enabled skills; the disabled ones keep their folder's category.
      feedbotConn.onMethod("skills.manage", () => ({ skills: { news: ["digest"] } }));
      // Real `commands.catalog`: skills hold usage only; descriptions ride in `pairs`.
      feedbotConn.onMethod("commands.catalog", () => ({
        pairs: [
          ["/help", "Show help"],
          ["/digest", "Daily   digest\nof news"],
          ["/quoted", "Skill"],
        ],
        categories: [{ name: "Session", pairs: [["/help", "Show help"]] }],
        skills: {
          "/digest": { usage: 3, origin: "local" },
          "/quoted": { usage: 0, origin: "local" },
        },
      }));
      const { adapter } = makeAdapter(
        { default: defaultConn, feedbot: feedbotConn },
        undefined,
        home,
      );
      const config = await adapter.config.get("feedbot");
      const section = config.sections.find((item) => item.id === "skills");
      expect(section?.kind === "toggleList" && section.items).toEqual([
        {
          id: "digest",
          label: "digest",
          description: "Daily digest of news",
          group: "news",
          enabled: true,
        },
        {
          id: "scrape",
          label: "scrape",
          description: "Pull pages from the web.",
          group: "news",
          enabled: false,
        },
        {
          id: "quoted",
          label: "quoted",
          description: "Short: one line",
          group: "news",
          enabled: true,
        },
        { id: "broken", label: "broken", enabled: true },
        { id: "watch", label: "watch", description: "Watch feeds", group: "ops", enabled: false },
        { id: "inner", label: "inner", description: "Nested skill", group: "ops", enabled: true },
      ]);
    } finally {
      await NodeFSP.rm(home, { recursive: true, force: true });
    }
  });

  it.each(["root", "profile", "LOCALAPPDATA"] as const)(
    "finds skills from %s and caches them per profile",
    async (source) => {
      const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-pa-hermes-env-"));
      const root = source === "LOCALAPPDATA" ? NodePath.join(home, "hermes") : home;
      vi.stubEnv(
        "HERMES_HOME",
        source === "profile"
          ? NodePath.join(root, "profiles", "active")
          : source === "root"
            ? root
            : undefined,
      );
      vi.stubEnv("LOCALAPPDATA", home);
      try {
        const skill = NodePath.join(root, "skills", "news", "digest", "SKILL.md");
        await NodeFSP.mkdir(NodePath.dirname(skill), { recursive: true });
        await NodeFSP.writeFile(skill, "---\nname: digest\ndescription: First\n---\n");
        const profileSkill = NodePath.join(
          root,
          "profiles",
          "sibling",
          "skills",
          "digest",
          "SKILL.md",
        );
        await NodeFSP.mkdir(NodePath.dirname(profileSkill), { recursive: true });
        await NodeFSP.writeFile(profileSkill, "---\nname: digest\ndescription: Profile\n---\n");
        const conn = new FakeHermesConnection("default");
        conn.onMethod("profiles.describe", () => ({
          name: "default",
          skills: [{ name: "digest", enabled: false }],
        }));
        const pool = {
          getConnection: async () => conn,
          closeAll: () => undefined,
        } as unknown as HermesConnectionPool;
        using _platform =
          source === "LOCALAPPDATA"
            ? vi.spyOn(process, "platform", "get").mockReturnValue("win32")
            : null;
        const adapter = new HermesPaAdapter({ pool });
        const items = async (profile = "default") => {
          const section = (await adapter.config.get(profile)).sections.find(
            (item) => item.id === "skills",
          );
          return section?.kind === "toggleList" ? section.items : [];
        };
        expect(await items()).toEqual([
          { id: "digest", label: "digest", description: "First", group: "news", enabled: false },
        ]);
        await NodeFSP.writeFile(skill, "---\nname: digest\ndescription: Second\n---\n");
        expect((await items())[0]?.description).toBe("First");
        expect((await items("sibling"))[0]?.description).toBe("Profile");
      } finally {
        vi.unstubAllEnvs();
        await NodeFSP.rm(home, { recursive: true, force: true });
      }
    },
  );

  it("reads and updates reasoning effort without re-triggering model confirmation", async () => {
    const defaultConn = new FakeHermesConnection("default");
    const feedbotConn = new FakeHermesConnection("feedbot");
    defaultConn.onMethod("profiles.describe", () => ({
      name: "feedbot",
      model: { default: "expensive-opus", provider: "anthropic" },
    }));
    defaultConn.onMethod("profiles.configure", (p) =>
      p.model === "expensive-opus" && !p.confirm_expensive_model
        ? { ok: false, confirm_required: true, confirm_message: "Expensive model confirmation" }
        : { ok: true, applied: { model: true } },
    );
    feedbotConn.onMethod("model.options", () => ({
      providers: [
        {
          slug: "anthropic",
          name: "Anthropic",
          is_current: true,
          models: ["expensive-opus"],
          capabilities: {
            "expensive-opus": { reasoning: true, can_disable_reasoning: true },
          },
        },
      ],
    }));
    feedbotConn.onMethod("config.get", (p) =>
      p.key === "reasoning" ? { value: "medium", display: "show" } : {},
    );
    feedbotConn.onMethod("config.set", (p) => ({ key: p.key, value: p.value }));

    const { adapter } = makeAdapter({ default: defaultConn, feedbot: feedbotConn });

    const catalog = await adapter.models.getCatalog("feedbot", "sess-1");
    expect(catalog.current).toEqual({
      provider: "anthropic",
      model: "expensive-opus",
      reasoningEffort: "medium",
    });
    expect(feedbotConn.callsOf("config.get")[0]?.params).toEqual({
      key: "reasoning",
      session_id: "sess-1",
    });

    // Reasoning-only change skips `profiles.configure` so an already-selected expensive model never re-prompts.
    const updated = await adapter.models.select("feedbot", {
      sessionId: "sess-1",
      reasoningEffort: "xhigh",
      confirm: false,
    });
    expect(updated).toEqual({
      status: "applied",
      current: {
        provider: "anthropic",
        model: "expensive-opus",
        reasoningEffort: "xhigh",
      },
    });
    expect(defaultConn.callsOf("profiles.configure")).toEqual([]);
    expect(feedbotConn.callsOf("config.set")[0]?.params).toEqual({
      key: "reasoning",
      value: "xhigh",
      scope: "global",
      session_id: "sess-1",
    });

    // Invalid reasoning effort fails before touching `profiles.configure`.
    await expect(
      adapter.models.select("feedbot", {
        provider: "anthropic",
        model: "expensive-opus",
        reasoningEffort: "turbo",
        confirm: true,
      }),
    ).rejects.toMatchObject({ reason: "Invalid" });
    expect(defaultConn.callsOf("profiles.configure")).toEqual([]);
  });

  it("degrades missing catalog methods or reasoning keys but surfaces other RPC failures", async () => {
    const defaultConn = new FakeHermesConnection("default");
    const feedbotConn = new FakeHermesConnection("feedbot");
    defaultConn.onMethod("profiles.describe", () => ({
      name: "feedbot",
      model: { default: "gpt-5.4", provider: "openai" },
    }));
    feedbotConn.onMethod("model.options", () => {
      throw new HermesRpcError("provider_registry_unavailable", 5003);
    });
    const { adapter } = makeAdapter({ default: defaultConn, feedbot: feedbotConn });

    // A broken gateway must not read as "no models available".
    await expect(adapter.models.getCatalog("feedbot")).rejects.toMatchObject({
      reason: "Upstream",
    });

    feedbotConn.onMethod("model.options", () => ({
      providers: [{ slug: "openai", name: "OpenAI", is_current: true, models: ["gpt-5.4"] }],
    }));
    feedbotConn.onMethod("config.get", () => {
      throw new HermesRpcError("unknown_key", -32602);
    });
    const legacy = await adapter.models.getCatalog("feedbot");
    expect(legacy.current).toEqual({ provider: "openai", model: "gpt-5.4" });

    feedbotConn.onMethod("model.options", () => {
      throw new HermesRpcError("method_not_found", -32601);
    });
    expect((await adapter.models.getCatalog("feedbot")).providers).toEqual([]);
    for (const method of ["config.get", "model.options"]) {
      for (const error of [
        new HermesRpcError("invalid_params", -32602),
        new HermesRpcError("unsupported_transport", 5004),
      ]) {
        feedbotConn.onMethod(method, () => {
          throw error;
        });
        await expect(adapter.models.getCatalog("feedbot")).rejects.toMatchObject({
          message: error.message,
        });
      }
      feedbotConn.onMethod(method, () => ({}));
    }
  });

  it("patches config sections as Hermes profile fields", async () => {
    const defaultConn = new FakeHermesConnection("default");
    const feedbotConn = new FakeHermesConnection("feedbot");
    defaultConn.onMethod("profiles.describe", () => ({
      soul: "old",
      skills: [
        { name: "digest", enabled: true },
        { name: "scrape", enabled: true },
      ],
      toolsets: [
        { name: "web", enabled: true },
        { name: "terminal", enabled: true },
      ],
    }));
    defaultConn.onMethod("profiles.configure", () => ({ ok: true }));
    feedbotConn.onMethod("skills.manage", () => ({ skills: {} }));
    const { adapter } = makeAdapter({ default: defaultConn, feedbot: feedbotConn });

    await adapter.config.patch("feedbot", "persona", { kind: "document", text: "new soul" });
    await adapter.config.patch("feedbot", "skills", { kind: "toggleList", enabled: ["digest"] });
    await adapter.config.patch("feedbot", "toolsets", { kind: "toggleList", enabled: ["web"] });
    await adapter.config.patch("feedbot", "profile", {
      kind: "options",
      values: { description: "Daily news" },
    });
    expect(defaultConn.callsOf("profiles.configure").map((c) => c.params)).toEqual([
      { name: "feedbot", soul: "new soul" },
      { name: "feedbot", disabled_skills: ["scrape"] },
      { name: "feedbot", enabled_toolsets: ["web"] },
      { name: "feedbot", description: "Daily news" },
    ]);

    // An empty pin would silently re-enable every default toolset.
    await expect(
      adapter.config.patch("feedbot", "toolsets", { kind: "toggleList", enabled: [] }),
    ).rejects.toMatchObject({ reason: "Invalid" });
    await expect(
      adapter.config.patch("feedbot", "persona", { kind: "toggleList", enabled: [] }),
    ).rejects.toMatchObject({ reason: "Invalid" });
  });

  it("lists both live and stored sessions and follows the profile config on create", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("session.list", (p) =>
      p.scope === "live"
        ? { scope: "live", sessions: [{ session_id: "s-run", title: "Busy", running: true }] }
        : {
            scope: "stored",
            sessions: [{ session_id: "s-run", title: "Busy", last_active_at: 1700000300 }],
          },
    );
    feedbotConn.onMethod("session.create", () => ({ session_id: "s-new" }));
    feedbotConn.onMethod("slash.exec", () => ({ output: "ok" }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });

    expect(await adapter.listSessions("feedbot", { limit: 30 })).toEqual({
      sessions: [
        expect.objectContaining({
          sessionId: "s-run",
          running: true,
          lastActivityAt: 1700000300000,
        }),
      ],
      nextCursor: null,
    });
    expect(feedbotConn.callsOf("session.list").map((c) => c.params)).toEqual([
      { scope: "live", limit: 200, picker: true },
      { scope: "stored", limit: 30, picker: true },
    ]);

    const created = await adapter.createSession("feedbot", {
      title: "Planning",
      requestId: "create-1",
    });
    expect(created).toMatchObject({ sessionId: "s-new", title: "Planning" });
    // The title is set afterwards: a titled create would reuse a session of that name.
    expect(feedbotConn.callsOf("session.create")[0]?.params).toEqual({
      source: "gui",
      follow_profile_config: true,
      request_id: "create-1",
    });
    expect(feedbotConn.callsOf("slash.exec")[0]?.params).toMatchObject({
      session_id: "s-new",
      command: "/title Planning",
    });
  });

  it("maps Hermes failures to neutral error reasons", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("slash.exec", () => {
      throw new HermesRpcError("unsupported_command", 4010);
    });
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const failure = await adapter
      .sendMessage("feedbot", "s-1", "/sessions", {})
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PaError);
    expect(failure).toMatchObject({ reason: "Unsupported" });
    await expect(adapter.listSessions("ghost", { limit: 30 })).rejects.toMatchObject({
      reason: "Unavailable",
    });
    await expect(adapter.getMessages("feedbot", "../x", { limit: 10 })).rejects.toMatchObject({
      reason: "Invalid",
    });
  });

  it("runs plain text as a turn and returns command output that Hermes does not store", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("slash.exec", (p) =>
      p.command === "/brief" ? { type: "skill", message: "Expand the brief" } : { output: "Up" },
    );
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    expect(await adapter.sendMessage("feedbot", "s-1", "hello", { inputId: "in-1" })).toEqual({
      kind: "turn",
      sessionId: "s-1",
      submissionId: "adm-1",
    });
    expect(feedbotConn.callsOf("prompt.submit")[0]?.params).toEqual({
      session_id: "s-1",
      text: "hello",
      input_id: "in-1",
    });
    expect(await adapter.sendMessage("feedbot", "s-1", "/status", {})).toEqual({
      kind: "output",
      sessionId: "s-1",
      output: "Up",
    });
    expect(await adapter.sendMessage("feedbot", "s-1", "/brief", {})).toMatchObject({
      kind: "turn",
    });
    expect(feedbotConn.callsOf("prompt.submit")[1]?.params.text).toBe("Expand the brief");
  });

  it("subscribes before staging, preserves original files and reuses staging on a lost receipt", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pa-staging-"));
    try {
      const conn = makeFeedbotConn({ canonical: "canonical" });
      const { adapter } = makeAdapter({ feedbot: conn });
      const photo = Buffer.from("GIF89a");
      const path = NodePath.join(dir, "photo.gif");
      await NodeFSP.writeFile(path, photo);
      conn.onMethod("image.attach_bytes", () => ({ path: "/cache/upload.gif", mime: "image/gif" }));
      conn.onMethod("file.attach", () => ({
        ref_text: '@file:"stored/report 1.pdf"',
        ref_path: "stored/report 1.pdf",
      }));
      let attempts = 0;
      conn.onMethod("prompt.submit", () => {
        if (++attempts === 1) throw new HermesConnectionError("lost receipt");
        return { admission_id: "admission", submission_id: "transcript-id", status: "queued" };
      });
      const attachments = [
        {
          metadata: {
            type: "image" as const,
            id: "image",
            name: "photo.gif",
            mimeType: "image/gif",
            sizeBytes: photo.length,
          },
          path,
        },
        {
          metadata: {
            type: "file" as const,
            id: "pdf",
            name: "parent/report\u0001 1.pdf",
            mimeType: "application/pdf",
            sizeBytes: 5,
          },
          path: NodePath.join(dir, "original.pdf"),
        },
      ];
      await NodeFSP.writeFile(attachments[1]!.path, "paper");
      let durable: ReadonlyArray<PaStagedAttachment> = [];
      const options = {
        inputId: "same",
        queued: true,
        attachments,
        onStaged: (parts: ReadonlyArray<PaStagedAttachment>) => {
          durable = JSON.parse(JSON.stringify(parts));
        },
      };
      await expect(adapter.sendMessage("feedbot", "s", "", options)).rejects.toMatchObject({
        reason: "Unavailable",
      });
      await expect(adapter.sendMessage("feedbot", "s", "", options)).resolves.toMatchObject({
        queued: true,
        submissionId: "transcript-id",
        admissionId: "admission",
      });
      expect(conn.calls.map((call) => call.method)).toEqual([
        "session.resume",
        "image.attach_bytes",
        "file.attach",
        "prompt.submit",
        "prompt.submit",
      ]);
      expect(conn.callsOf("image.attach_bytes")[0]?.params).toEqual({
        session_id: "canonical",
        filename: "photo.gif",
        content_base64: photo.toString("base64"),
      });
      expect(conn.callsOf("file.attach")[0]?.params).toEqual({
        session_id: "canonical",
        path: expect.stringMatching(/pa-file-.*\/report 1\.pdf$/),
        name: "report 1.pdf",
      });
      expect(conn.callsOf("prompt.submit").map((call) => call.params)).toEqual(
        Array.from({ length: 2 }, () => ({
          session_id: "canonical",
          input_id: "same",
          queued: true,
          text: '@file:"stored/report 1.pdf"',
          attachments: [{ path: "/cache/upload.gif", mime: "image/gif" }],
        })),
      );
      await expect(
        adapter.sendMessage("feedbot", "s", "", { ...options, attachments: attachments.slice(1) }),
      ).rejects.toMatchObject({ reason: "Conflict" });
      await adapter.sendMessage("feedbot", "canonical", "", options);
      expect(conn.callsOf("file.attach")).toHaveLength(1);
      const rebuilt = makeAdapter({ feedbot: conn }).adapter;
      await rebuilt.sendMessage("feedbot", "s", "", { ...options, staged: durable });
      expect(conn.callsOf("image.attach_bytes")).toHaveLength(1);
      expect(conn.callsOf("file.attach")).toHaveLength(1);
      expect(conn.callsOf("prompt.submit").at(-1)?.params).toEqual(
        conn.callsOf("prompt.submit")[0]?.params,
      );
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });

  it.effect(
    "replays a disk-journaled file after the accepted submit loses its receipt and the service restarts",
    () =>
      Effect.gen(function* () {
        const dir = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pa-restart-")),
        );
        const conn = makeFeedbotConn({ canonical: "owner" });
        const restart = () =>
          makePaService({
            instances: [makeAdapter({ feedbot: conn }).adapter],
            store: new PaStore(dir),
            attachmentStore: new PaAttachmentStore(dir, dir),
          });
        try {
          const id = createPendingAttachmentId(".pdf");
          const input = {
            botId: "hermes:feedbot",
            sessionId: "owner",
            inputId: "once",
            text: "read",
            attachments: [
              {
                id,
                type: "file" as const,
                name: "paper.pdf",
                mimeType: "application/pdf",
                sizeBytes: 3,
              },
            ],
          };
          yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(dir, id + ".pdf"), "pdf"));
          conn.onMethod("file.attach", () => ({
            ref_text: "@file:paper.pdf",
            ref_path: "paper.pdf",
          }));
          conn.onMethod("prompt.submit", () => {
            expect(
              new PaAttachmentStore(dir, dir).find(input.botId, "owner", "once")?.staged?.[0]
                ?.fileRef,
            ).toBe("@file:paper.pdf");
            if (conn.callsOf("prompt.submit").length === 1)
              throw new HermesConnectionError("accepted, reply lost");
            return { admission_id: "queue-id", submission_id: "row-id", status: "terminal" };
          });
          const first = restart();
          try {
            expect(yield* Effect.flip(first.sendMessage(input))).toMatchObject({
              reason: "Unavailable",
            });
          } finally {
            first.dispose();
          }
          yield* Effect.promise(() => NodeFSP.rm(NodePath.join(dir, id + ".pdf")));
          const second = restart();
          try {
            conn.onMethod("session.transcript", () => ({
              rows: [
                {
                  role: "user",
                  row_id: 100,
                  submission_id: "row-id",
                  text: "read\n@file:paper.pdf",
                },
              ],
            }));
            const history = yield* second.getMessages({ botId: input.botId, sessionId: "segment" });
            expect(history.messages[0]?.attachments?.[0]?.id).toMatch(/^_pa-/);
            expect(history.messages[0]?.attachments?.[0]?.unavailable).toBeUndefined();
            expect(
              new PaAttachmentStore(dir, dir).find(input.botId, "owner", "once")?.rowId,
            ).toBeUndefined();
            const result = yield* second.sendMessage(input);
            expect(result).toMatchObject({
              settled: true,
              submissionId: "row-id",
              admissionId: "queue-id",
            });
            expect(conn.callsOf("file.attach")).toHaveLength(1);
            expect(conn.callsOf("prompt.submit")[1]?.params).toEqual(
              conn.callsOf("prompt.submit")[0]?.params,
            );
          } finally {
            second.dispose();
          }
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "reclaims only refused payloads and cancellations that never got an execution generation",
    () =>
      Effect.gen(function* () {
        const dir = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pa-cancel-")),
        );
        try {
          const conn = makeFeedbotConn();
          const storage = new PaAttachmentStore(dir, dir);
          const service = makePaService({
            instances: [makeAdapter({ feedbot: conn }).adapter],
            store: new PaStore(dir),
            attachmentStore: storage,
          });
          const session = { botId: "hermes:feedbot", sessionId: "s" };
          const id = createPendingAttachmentId(".pdf");
          yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(dir, id + ".pdf"), "pdf"));
          const attachments = [
            {
              id,
              name: "doc.pdf",
              mimeType: "application/pdf",
              type: "file" as const,
              sizeBytes: 3,
            },
          ];
          conn.onMethod("file.attach", () => ({ ref_text: "@file:doc.pdf", ref_path: "doc.pdf" }));
          yield* service.sendMessage({ ...session, text: "original", inputId: "same" });
          conn.onMethod("prompt.submit", () => {
            throw new HermesRpcError("admission_conflict", 4062);
          });
          expect(
            yield* Effect.flip(
              service.sendMessage({ ...session, text: "new", inputId: "same", attachments }),
            ),
          ).toMatchObject({ reason: "Conflict" });
          expect(storage.find(session.botId, "s", "same")).toBeUndefined();
          conn.onMethod("prompt.submit", (p) => ({
            admission_id: "adm-" + p.input_id,
            status: "queued",
          }));
          for (const generation of [null, 4]) {
            const inputId = "item-" + generation;
            yield* service.sendMessage({
              ...session,
              text: "read",
              inputId,
              attachments,
              queued: true,
            });
            conn.onMethod("prompt.cancel", (p) => ({
              admission_id: p.admission_id,
              outcome: "cancelled",
              status: "terminal",
              execution_generation: generation,
            }));
            yield* service.manageQueuedItem({
              ...session,
              itemId: "adm-" + inputId,
              action: "cancel",
            });
            expect(!!storage.find(session.botId, "s", inputId)).toBe(generation !== null);
          }
          const originals = (yield* Effect.promise(() => NodeFSP.readdir(dir))).filter((name) =>
            name.startsWith("_pa-"),
          );
          expect(originals).toHaveLength(1);
          const record = storage.record.bind(storage);
          storage.record = (botId, sessionId, inputId, patch) => {
            if (patch.submissionId) throw new Error("journal unavailable");
            record(botId, sessionId, inputId, patch);
          };
          expect(
            yield* service.sendMessage({
              ...session,
              text: "accepted",
              inputId: "fresh",
              attachments,
            }),
          ).toMatchObject({ kind: "turn", submissionId: "adm-fresh" });
          service.dispose();
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true }));
        }
      }),
  );

  it("copies when links are unsupported and replaces a symlinked in-place reference with an upload", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pa-link-"));
    try {
      const conn = makeFeedbotConn();
      const { adapter } = makeAdapter({ feedbot: conn });
      const path = NodePath.join(dir, "doc.pdf");
      await NodeFSP.writeFile(path, "pdf");
      const fsPromises: typeof NodeFSP = NodeModule.createRequire(import.meta.url)(
        "node:fs/promises",
      );
      using mocks = new DisposableStack();
      mocks.defer(NodeModule.syncBuiltinESMExports);
      mocks
        .use(vi.spyOn(fsPromises, "link"))
        .mockRejectedValue(Object.assign(new Error("no links"), { code: "EPERM" }));
      NodeModule.syncBuiltinESMExports();
      conn.onMethod("file.attach", async (params) => {
        if (typeof params.path === "string") {
          expect(await NodeFSP.readFile(params.path, "utf8")).toBe("pdf");
          const alias = NodePath.join(dir, "alias");
          await NodeFSP.symlink(NodePath.dirname(params.path), alias);
          return {
            ref_text: "@file:temporary",
            path: NodePath.join(alias, NodePath.basename(params.path)),
          };
        }
        expect(params.data_url).toBe("data:application/octet-stream;base64,cGRm");
        return { ref_text: "@file:uploaded", ref_path: "uploaded" };
      });
      await adapter.sendMessage("feedbot", "s", "", {
        inputId: "retry",
        attachments: [
          {
            path,
            metadata: {
              id: "pdf",
              type: "file",
              name: "doc.pdf",
              sizeBytes: 3,
              mimeType: "application/pdf",
            },
          },
        ],
      });
      expect(conn.callsOf("prompt.submit")[0]?.params.text).toBe("@file:uploaded");
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });

  it("falls back to original file bytes when the gateway cannot resolve the upload path", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pa-remote-file-"));
    try {
      const conn = makeFeedbotConn();
      const { adapter } = makeAdapter({ feedbot: conn });
      const path = NodePath.join(dir, "paper.pdf");
      const bytes = Buffer.from("%PDF-1.4\noriginal");
      await NodeFSP.writeFile(path, bytes);
      const options = {
        inputId: "remote-file",
        attachments: [
          {
            path,
            metadata: {
              type: "file" as const,
              id: "pdf",
              name: "report.pdf",
              mimeType: "application/pdf",
              sizeBytes: bytes.length,
            },
          },
        ],
      };
      conn.onMethod("file.attach", (params) => {
        if (params.path) throw new HermesRpcError("cannot read path", 5028);
        expect(params.data_url).toBe(
          "data:application/octet-stream;base64," + bytes.toString("base64"),
        );
        return { ref_text: "@file:report.pdf", ref_path: "report.pdf" };
      });
      await adapter.sendMessage("feedbot", "session", "", options);
      expect(conn.callsOf("prompt.submit")[0]?.params).toEqual({
        session_id: "session",
        text: "@file:report.pdf",
        input_id: "remote-file",
      });
      const [local, remote] = conn.callsOf("file.attach");
      expect(remote?.timeoutMs).toBe(60_000);
      await expect(NodeFSP.stat(String(local?.params.path))).rejects.toMatchObject({
        code: "ENOENT",
      });
      conn.onMethod("file.attach", () => {
        throw new HermesRpcError("permission_denied", 403);
      });
      await expect(
        adapter.sendMessage("feedbot", "session", "", {
          ...options,
          inputId: "denied",
        }),
      ).rejects.toMatchObject({ reason: "Forbidden" });
      expect(conn.callsOf("file.attach")).toHaveLength(3);
      conn.onMethod("file.attach", () => {
        throw new HermesRpcError("invalid_params", 400);
      });
      const file = options.attachments[0]!;
      await NodeFSP.truncate(path, 5 * 1024 * 1024 + 1);
      await expect(
        adapter.sendMessage("feedbot", "session", "", {
          ...options,
          inputId: "large",
          attachments: [
            { ...file, metadata: { ...file.metadata, sizeBytes: 5 * 1024 * 1024 + 1 } },
          ],
        }),
      ).rejects.toMatchObject({ reason: "Unsupported", message: expect.stringContaining("5 MiB") });
      expect(conn.callsOf("file.attach")).toHaveLength(4);
      expect(conn.callsOf("prompt.submit")).toHaveLength(1);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });

  it("reports the persisted user row and input id from the session's completion receipt", async () => {
    const conn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: conn });
    const rows: Array<[string, number]> = [];
    const viewer = collect();
    const stop = await adapter.subscribeSession(
      "feedbot",
      "s",
      {
        ...viewer.subscriber,
        onUserRowPersisted: (id, row) => {
          rows.push([id, row]);
          throw new Error("journal error");
        },
      },
      LIVE,
    );
    conn.emitEvent({
      event: "message.complete",
      session_id: "s",
      seq: 13,
      replay_epoch: "ep-A",
      payload: {
        status: "complete",
        persisted_turn: { submission_id: "input", user_row_id: 42 },
      },
    });
    expect(rows).toEqual([["input", 42]]);
    expect(viewer.events.at(-1)?.type).toBe("turn.completed");
    stop();
  });
});

describe("HermesPaAdapter streaming", () => {
  it("resumes a dropped feed: events.since before resume, then only the gap", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });

    const first = collect();
    const release = await adapter.subscribeSession("feedbot", "s-1", first.subscriber, LIVE);
    expect(first.events[0]).toEqual({
      type: "snapshot",
      sessionId: "s-1",
      running: true,
      openRequests: [],
      snapshotRequired: false,
    });
    // Already covered by the snapshot watermark (12).
    feedbotConn.emitEvent({
      event: "message.delta",
      session_id: "s-1",
      seq: 12,
      replay_epoch: "ep-A",
      payload: { text: "old" },
    });
    feedbotConn.emitEvent({
      event: "message.delta",
      session_id: "s-1",
      seq: 13,
      replay_epoch: "ep-A",
      payload: { text: "Hi" },
    });
    expect(first.events.slice(1)).toEqual([
      expect.objectContaining({ type: "text.delta", text: "Hi", role: "answer" }),
    ]);
    release();
    expect(feedbotConn.callsOf("session.detach")).toHaveLength(1);

    feedbotConn.onMethod("session.events.since", () => ({
      replay_epoch: "ep-A",
      snapshot_required: false,
      events: [
        {
          type: "tool.start",
          session_id: "s-1",
          seq: 14,
          payload: { tool_call_id: "c1", name: "web_search", context: "q" },
        },
      ],
    }));
    const resume = feedbotConn["handlers"].get("session.resume")!;
    feedbotConn.onMethod("session.resume", (p) => {
      // Resume's catch_up re-sends seq 14 on the socket ahead of its reply.
      feedbotConn.emitEvent({
        event: "tool.start",
        session_id: "s-1",
        seq: 14,
        replay_epoch: "ep-A",
        payload: { tool_call_id: "c1" },
      });
      feedbotConn.emitEvent({
        event: "tool.complete",
        session_id: "s-1",
        seq: 15,
        replay_epoch: "ep-A",
        payload: { tool_call_id: "c1", name: "web_search" },
      });
      return resume(p);
    });
    const second = collect();
    const callsBefore = feedbotConn.calls.length;
    const release2 = await adapter.subscribeSession("feedbot", "s-1", second.subscriber, {
      resume: true,
    });
    expect(feedbotConn.calls.slice(callsBefore).map((c) => c.method)).toEqual([
      "session.events.since",
      "session.resume",
    ]);
    expect(feedbotConn.callsOf("session.events.since")[0]?.params).toMatchObject({
      last_sequence: 13,
      replay_epoch: "ep-A",
    });
    // Replayed history first, then the snapshot that is current as of the resume, then live.
    expect(second.events.map((e) => (e.type === "tool.updated" ? e.status : e.type))).toEqual([
      "started",
      "snapshot",
      "completed",
    ]);
    expect(second.events[0]).toMatchObject({ toolId: "c1", toolCategory: "web-search" });
    release2();
  });

  it("asks for a reload when the replay epoch is gone", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const first = collect();
    (await adapter.subscribeSession("feedbot", "s-1", first.subscriber, LIVE))();
    feedbotConn.onMethod("session.events.since", () => ({ snapshot_required: true, events: [] }));
    const second = collect();
    const release = await adapter.subscribeSession("feedbot", "s-1", second.subscriber, {
      resume: true,
    });
    expect(second.events).toEqual([expect.objectContaining({ snapshotRequired: true })]);
    release();
  });

  it("rejects instead of faking an idle snapshot when session.resume fails", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("session.resume", () => {
      throw new HermesRpcError("not_found", 4004);
    });
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const feed = collect();
    await expect(
      adapter.subscribeSession("feedbot", "s-gone", feed.subscriber, LIVE),
    ).rejects.toMatchObject({ reason: "NotFound" });
    feedbotConn.emitEvent({
      event: "message.delta",
      session_id: "s-gone",
      seq: 1,
      payload: { text: "x" },
    });
    expect(feed.events).toEqual([]);
  });

  it("recovers from session.replay_gap: asks for a reload and ends the feed", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const feed = collect();
    await adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE);
    feedbotConn.emitEvent({
      event: "session.replay_gap",
      session_id: "s-1",
      payload: { replay_epoch: "ep-A", latest_seq: 40 },
    });
    expect(feed.events.at(-1)).toMatchObject({ type: "snapshot", snapshotRequired: true });
    expect(feed.closes).toEqual([undefined]);

    // The retired subscription is not reused: the next send re-attaches first.
    const resumesBefore = feedbotConn.callsOf("session.resume").length;
    await adapter.sendMessage("feedbot", "s-1", "hello", {});
    expect(feedbotConn.callsOf("session.resume").length).toBe(resumesBefore + 1);
  });

  it("ends the feed with a reason when the gateway socket closes", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const feed = collect();
    await adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE);
    feedbotConn.simulateClose();
    expect(feed.closes).toEqual(["Hermes gateway connection closed"]);
  });

  it("releases a cold history lookup without detaching an open owner feed", async () => {
    const conn = makeFeedbotConn({ canonical: "owner" });
    const { adapter, lookups } = makeAdapter({ feedbot: conn });
    const feed = collect();
    const stop = await adapter.subscribeSession("feedbot", "owner", feed.subscriber, LIVE);
    expect(await adapter.attachmentSessionId("feedbot", "segment", true)).toBe("owner");
    expect(await adapter.attachmentSessionId("feedbot", "segment", true)).toBe("owner");
    expect(lookups).toHaveLength(1);
    expect(lookups[0]?.isOpen()).toBe(false);
    expect(conn.isOpen()).toBe(true);
    expect(conn.callsOf("session.detach")).toHaveLength(0);
    conn.emitEvent({
      event: "message.delta",
      session_id: "owner",
      seq: 13,
      replay_epoch: "ep-A",
      payload: { text: "still running" },
    });
    expect(feed.events.at(-1)).toMatchObject({ type: "text.delta", text: "still running" });
    stop();
  });

  it("adopts the canonical session id session.resume redirects to", async () => {
    const feedbotConn = makeFeedbotConn({ canonical: "s-tip" });
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const feed = collect();
    const release = await adapter.subscribeSession("feedbot", "s-root", feed.subscriber, LIVE);
    feedbotConn.emitEvent({
      event: "message.delta",
      session_id: "s-tip",
      seq: 13,
      replay_epoch: "ep-A",
      payload: { text: "tip" },
    });
    feedbotConn.emitEvent({
      event: "message.delta",
      session_id: "s-other",
      seq: 14,
      replay_epoch: "ep-A",
      payload: { text: "leak" },
    });
    feedbotConn.emitRequest({
      request_id: "srq-1",
      method: "approval",
      session_id: "s-tip",
      params: { command: "ls" },
    });
    expect(feed.events.map((e) => e.type)).toEqual(["snapshot", "text.delta", "request.opened"]);

    await adapter.interruptSession("feedbot", "s-root");
    expect(feedbotConn.callsOf("session.interrupt")[0]?.params).toEqual({
      session_id: "s-tip",
      execution_generation: 5,
    });
    release();
    expect(feedbotConn.callsOf("session.detach")[0]?.params).toMatchObject({ session_id: "s-tip" });
  });

  it("keeps a shared subscription attached until the last redirected/canonical feed closes", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("session.resume", () => ({
      session_id: "canon-root",
      running: false,
      last_sequence: 10,
      replay_epoch: "ep-A",
      execution_generation: 3,
      subscription_id: "sub-shared",
    }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const releaseOld = await adapter.subscribeSession(
      "feedbot",
      "legacy-id",
      collect().subscriber,
      LIVE,
    );
    const releaseCanon = await adapter.subscribeSession(
      "feedbot",
      "canon-root",
      collect().subscriber,
      LIVE,
    );
    releaseOld();
    expect(feedbotConn.callsOf("session.detach")).toHaveLength(0);
    releaseCanon();
    expect(feedbotConn.callsOf("session.detach").map((c) => c.params)).toEqual([
      { session_id: "canon-root", subscription_id: "sub-shared" },
    ]);
  });
});

describe("HermesPaAdapter prompts", () => {
  it("answers only tracked requests of the same session, keyed by each question's id", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const a = collect();
    const b = collect();
    await adapter.subscribeSession("feedbot", "s-a", a.subscriber, LIVE);
    await adapter.subscribeSession("feedbot", "s-b", b.subscriber, LIVE);

    feedbotConn.emitRequest({
      request_id: "srq-batch",
      method: "clarify",
      session_id: "s-a",
      params: {
        session_id: "s-a",
        questions: [
          { qid: "q0", question: "Which env?", choices: ["staging", "prod"], multi_select: true },
          { qid: "q1", question: "Why?" },
        ],
      },
    });
    const opened = a.events.find((e) => e.type === "request.opened");
    expect(opened?.type === "request.opened" && opened.request.questions).toEqual([
      { id: "q0", prompt: "Which env?", options: ["staging", "prod"], multiSelect: true },
      { id: "q1", prompt: "Why?" },
    ]);
    expect(b.events.some((e) => e.type === "request.opened")).toBe(false);

    // Another session (or a stale id) can never answer it over the shared profile socket.
    await expect(
      adapter.requests.respond("feedbot", "s-b", { requestId: "srq-batch", answers: { q0: "x" } }),
    ).rejects.toMatchObject({ reason: "NotFound" });
    await expect(
      adapter.requests.respond("feedbot", "s-a", { requestId: "srq-nope", decision: "once" }),
    ).rejects.toThrow(/no longer open/);
    expect(feedbotConn.serverResponses).toEqual([]);

    await adapter.requests.respond("feedbot", "s-a", {
      requestId: "srq-batch",
      answers: { q0: ["staging", "prod"], q1: "release" },
    });
    expect(feedbotConn.serverResponses).toEqual([
      { requestId: "srq-batch", result: { answers: { q0: '["staging","prod"]', q1: "release" } } },
    ]);
    await expect(
      adapter.requests.respond("feedbot", "s-a", { requestId: "srq-batch", answers: {} }),
    ).rejects.toMatchObject({ reason: "NotFound" });
  });

  it("refuses an approval decision that is not one of the request's options", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE);
    feedbotConn.emitRequest({
      request_id: "srq-1",
      method: "approval",
      session_id: "s-1",
      params: { command: "ls" },
    });
    await expect(
      adapter.requests.respond("feedbot", "s-1", { requestId: "srq-1", decision: "always" }),
    ).rejects.toMatchObject({ reason: "Invalid" });
    await adapter.requests.respond("feedbot", "s-1", { requestId: "srq-1", decision: "session" });
    expect(feedbotConn.serverResponses).toEqual([
      { requestId: "srq-1", result: { choice: "session" } },
    ]);
  });

  it("answers canonical clarify prompts over clarify.respond with a JSON label array", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const feed = collect();
    await adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE);
    feedbotConn.emitEvent({
      event: "clarify.request",
      session_id: "s-1",
      seq: 13,
      replay_epoch: "ep-A",
      payload: {
        kind: "clarify",
        prompt_id: "clr-1",
        execution_generation: 6,
        question: "Deploy where?",
        choices: ["staging", "prod", "dev"],
        multi_select: true,
      },
    });
    const opened = feed.events.find((e) => e.type === "request.opened");
    expect(opened?.type === "request.opened" && opened.request).toMatchObject({
      requestId: "clr-1",
      detail: "Deploy where?",
      questions: [
        {
          id: "q0",
          prompt: "Deploy where?",
          options: ["staging", "prod", "dev"],
          multiSelect: true,
        },
      ],
    });

    await adapter.requests.respond("feedbot", "s-1", {
      requestId: "clr-1",
      answers: { q0: ["staging", "dev"] },
    });
    // Hermes `clarify_tool.py._clean_answer` parses multi-select JSON arrays verbatim.
    expect(feedbotConn.callsOf("clarify.respond")[0]?.params).toEqual({
      session_id: "s-1",
      execution_generation: 6,
      prompt_id: "clr-1",
      answer: JSON.stringify(["staging", "dev"]),
    });
  });

  it("preserves locked answers on a resumed batch clarify and prunes stale requests on snapshot", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("session.resume", () => ({
      session_id: "s-1",
      running: true,
      last_sequence: 5,
      replay_epoch: "ep-A",
      execution_generation: 2,
      subscription_id: "sub-locked",
      open_requests: [
        {
          id: "srq-batch",
          method: "clarify",
          params: {
            questions: [
              { qid: "q0", question: "Env?", choices: ["prod", "staging"], multi_select: true },
              { qid: "q1", question: "Speed?", choices: ["fast", "safe"] },
            ],
            answers: { q0: '["prod"]' },
          },
        },
      ],
    }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const feed = collect();
    const release1 = await adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE);
    // Another viewer locked q0, so this one is asked only q1.
    expect(feed.events[0]).toMatchObject({
      type: "snapshot",
      openRequests: [
        expect.objectContaining({
          requestId: "srq-batch",
          questions: [expect.objectContaining({ id: "q1" })],
        }),
      ],
    });

    // An empty multi-select for q0 is omitted too, so Hermes keeps the locked ["prod"].
    await adapter.requests.respond("feedbot", "s-1", {
      requestId: "srq-batch",
      answers: { q0: [], q1: "fast" },
    });
    expect(feedbotConn.serverResponses).toContainEqual({
      requestId: "srq-batch",
      result: { answers: { q1: "fast" } },
    });

    feedbotConn.emitRequest({
      request_id: "srq-stale",
      method: "approval",
      session_id: "s-1",
      params: { command: "ls" },
    });
    feedbotConn.onMethod("session.resume", () => ({
      session_id: "s-1",
      running: false,
      last_sequence: 6,
      replay_epoch: "ep-A",
      execution_generation: 2,
      subscription_id: "sub-locked",
      open_requests: [],
    }));
    const release2 = await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE);
    await expect(
      adapter.requests.respond("feedbot", "s-1", { requestId: "srq-stale", decision: "once" }),
    ).rejects.toMatchObject({ reason: "NotFound" });
    release1();
    release2();
  });
});

describe("HermesPaAdapter handshake and retries", () => {
  it("holds a prompt raised mid-handshake and opens it after the snapshot", async () => {
    const feedbotConn = makeFeedbotConn();
    const resume = feedbotConn["handlers"].get("session.resume")!;
    const midHandshake = {
      request_id: "srq-mid",
      method: "approval",
      session_id: "s-1",
      params: { command: "rm -rf build" },
    };
    feedbotConn.onMethod("session.resume", (p) => {
      feedbotConn.emitRequest(midHandshake);
      return resume(p);
    });
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const feed = collect();
    await adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE);
    expect(feed.events.map((e) => e.type)).toEqual(["snapshot", "request.opened"]);
    expect(feed.events[0]).toMatchObject({ openRequests: [] });

    await adapter.requests.respond("feedbot", "s-1", { requestId: "srq-mid", decision: "once" });
    expect(feedbotConn.serverResponses).toEqual([
      { requestId: "srq-mid", result: { choice: "once" } },
    ]);

    // Already in the snapshot: not opened a second time.
    const sameSession = collect();
    feedbotConn.onMethod("session.resume", (p) => {
      feedbotConn.emitRequest({ ...midHandshake, session_id: "s-3" });
      return {
        ...(resume(p) as object),
        open_requests: [{ id: "srq-mid", ...midHandshake, session_id: "s-3" }],
      };
    });
    await adapter.subscribeSession("feedbot", "s-3", sameSession.subscriber, LIVE);
    expect(sameSession.events.map((e) => e.type)).toEqual(["snapshot"]);
    expect(sameSession.events[0]).toMatchObject({
      openRequests: [expect.objectContaining({ requestId: "srq-mid" })],
    });
  });

  it("fails an open whose socket closes mid-handshake instead of ending the feed", async () => {
    const feedbotConn = makeFeedbotConn();
    const resume = feedbotConn["handlers"].get("session.resume")!;
    feedbotConn.onMethod("session.resume", (p) => {
      const snapshot = resume(p);
      feedbotConn.simulateClose();
      return snapshot;
    });
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const feed = collect();
    await expect(
      adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE),
    ).rejects.toMatchObject({ reason: "Unavailable" });
    // The hub owns the retry: no close callback, no events, and the dead socket is not kept.
    expect(feed.closes).toEqual([]);
    expect(feed.events).toEqual([]);
    feedbotConn.onMethod("session.resume", resume);
    const resumes = feedbotConn.callsOf("session.resume").length;
    await adapter.sendMessage("feedbot", "s-1", "hello", {});
    expect(feedbotConn.callsOf("session.resume").length).toBe(resumes + 1);
  });

  it("lets only one of two concurrent answers to a request through", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE);
    feedbotConn.emitRequest({
      request_id: "srq-1",
      method: "approval",
      session_id: "s-1",
      params: { command: "ls" },
    });
    const results = await Promise.allSettled([
      adapter.requests.respond("feedbot", "s-1", { requestId: "srq-1", decision: "once" }),
      adapter.requests.respond("feedbot", "s-1", { requestId: "srq-1", decision: "deny" }),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(results[1]).toMatchObject({ reason: expect.objectContaining({ reason: "Conflict" }) });
    expect(feedbotConn.serverResponses).toEqual([
      { requestId: "srq-1", result: { choice: "once" } },
    ]);
  });

  it("runs a retried slash command once and replays its result", async () => {
    const feedbotConn = makeFeedbotConn();
    let runs = 0;
    feedbotConn.onMethod("slash.exec", () => {
      runs += 1;
      return { output: `ran ${runs}` };
    });
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const [first, concurrent] = await Promise.all([
      adapter.sendMessage("feedbot", "s-1", "/plugin deploy", { inputId: "in-7" }),
      adapter.sendMessage("feedbot", "s-1", "/plugin deploy", { inputId: "in-7" }),
    ]);
    const retried = await adapter.sendMessage("feedbot", "s-1", " /plugin deploy ", {
      inputId: "in-7",
    });
    expect(runs).toBe(1);
    expect([first, concurrent, retried]).toEqual(
      Array.from({ length: 3 }, () => ({ kind: "output", sessionId: "s-1", output: "ran 1" })),
    );
    await expect(
      adapter.sendMessage("feedbot", "s-1", "/plugin rollback", { inputId: "in-7" }),
    ).rejects.toMatchObject({ reason: "Conflict" });
    await adapter.sendMessage("feedbot", "s-1", "/plugin deploy", { inputId: "in-8" });
    expect(runs).toBe(2);
  });

  it("reports a retried message whose turn already ended as settled", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("prompt.submit", () => ({
      admission_id: "adm-1",
      status: "terminal",
      outcome: "completed",
    }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    expect(await adapter.sendMessage("feedbot", "s-1", "hello", { inputId: "in-1" })).toEqual({
      kind: "turn",
      sessionId: "s-1",
      submissionId: "adm-1",
      settled: true,
    });
  });

  it("maps a stale generation or a conflicting admission to Conflict", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    feedbotConn.onMethod("prompt.submit", () => {
      throw new HermesRpcError("admission_conflict", 4090);
    });
    await expect(
      adapter.sendMessage("feedbot", "s-1", "hello", { inputId: "in-1" }),
    ).rejects.toMatchObject({ reason: "Conflict" });
    feedbotConn.onMethod("session.interrupt", () => {
      throw new HermesRpcError("stale_generation", 4009);
    });
    await expect(adapter.interruptSession("feedbot", "s-1")).rejects.toMatchObject({
      reason: "Conflict",
    });
  });

  it("replays from seq 0 when the session was empty as the feed dropped", async () => {
    const feedbotConn = makeFeedbotConn();
    const resume = feedbotConn["handlers"].get("session.resume")!;
    feedbotConn.onMethod("session.resume", (p) => ({
      ...(resume(p) as object),
      running: false,
      last_sequence: 0,
    }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    (await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE))();

    feedbotConn.onMethod("session.events.since", () => ({
      replay_epoch: "ep-A",
      events: [
        { type: "message.start", session_id: "s-1", seq: 1, payload: { turn_id: "t1" } },
        { type: "message.complete", session_id: "s-1", seq: 2, payload: { text: "First" } },
      ],
    }));
    feedbotConn.onMethod("session.resume", (p) => ({ ...(resume(p) as object), last_sequence: 2 }));
    const resumed = collect();
    const release = await adapter.subscribeSession("feedbot", "s-1", resumed.subscriber, {
      resume: true,
    });
    expect(feedbotConn.callsOf("session.events.since")[0]?.params).toMatchObject({
      last_sequence: 0,
      replay_epoch: "ep-A",
    });
    expect(resumed.events.map((e) => e.type)).toEqual([
      "turn.started",
      "turn.completed",
      "snapshot",
    ]);
    expect(resumed.events[2]).toMatchObject({ snapshotRequired: false });
    release();
  });

  it("asks for a reload when a resumed feed cannot replay what it missed", async () => {
    const feedbotConn = new FakeHermesConnection("feedbot");
    let lastSequence = 0;
    // A gateway that hands out no replay epoch cannot serve `session.events.since`.
    feedbotConn.onMethod("session.resume", (p) => ({
      session_id: p.session_id,
      running: false,
      last_sequence: lastSequence,
      subscription_id: "sub-1",
    }));
    feedbotConn.onMethod("session.detach", () => ({ ok: true }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    (await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE))();
    lastSequence = 3;
    const resumed = collect();
    await adapter.subscribeSession("feedbot", "s-1", resumed.subscriber, { resume: true });
    expect(feedbotConn.callsOf("session.events.since")).toEqual([]);
    expect(resumed.events).toEqual([expect.objectContaining({ snapshotRequired: true })]);
  });

  it("keeps a streaming segment's id across a gapless same-epoch reconnect", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const first = collect();
    const release = await adapter.subscribeSession("feedbot", "s-1", first.subscriber, LIVE);
    feedbotConn.emitEvent({
      event: "message.start",
      session_id: "s-1",
      seq: 13,
      replay_epoch: "ep-A",
      payload: {},
    });
    feedbotConn.emitEvent({
      event: "message.delta",
      session_id: "s-1",
      seq: 14,
      replay_epoch: "ep-A",
      payload: { text: "Hello", offset: 0 },
    });
    release();
    const streamed = first.events.at(-1);
    expect(streamed).toMatchObject({ type: "text.delta", text: "Hello" });

    feedbotConn.onMethod("session.events.since", () => ({
      replay_epoch: "ep-A",
      events: [
        {
          type: "message.delta",
          session_id: "s-1",
          seq: 15,
          payload: { text: "Hello world", offset: 0 },
        },
        {
          type: "message.interim",
          session_id: "s-1",
          seq: 16,
          payload: { text: "Hello world", already_streamed: true },
        },
      ],
    }));
    const second = collect();
    await adapter.subscribeSession("feedbot", "s-1", second.subscriber, { resume: true });
    const segmentId = streamed?.type === "text.delta" ? streamed.segmentId : undefined;
    // Only the unseen suffix streams, into the same segment, which then turns into commentary.
    expect(
      second.events.flatMap((e) =>
        e.type === "text.delta" ? [[e.role, e.text, e.segmentId]] : [],
      ),
    ).toEqual([
      ["answer", " world", segmentId],
      ["commentary", "", segmentId],
    ]);
  });

  it("refuses a model pick without a provider and one Hermes did not write", async () => {
    const defaultConn = new FakeHermesConnection("default");
    defaultConn.onMethod("profiles.configure", () => ({ ok: true, applied: {} }));
    const { adapter } = makeAdapter({ default: defaultConn });
    await expect(
      adapter.models.select("feedbot", { provider: " ", model: "m", confirm: false }),
    ).rejects.toMatchObject({ reason: "Invalid" });
    expect(defaultConn.callsOf("profiles.configure")).toEqual([]);
    await expect(
      adapter.models.select("feedbot", { provider: "openrouter", model: "m", confirm: false }),
    ).rejects.toMatchObject({ reason: "Upstream" });
    expect(defaultConn.callsOf("profiles.configure")[0]?.params).toMatchObject({
      name: "feedbot",
      provider: "openrouter",
      model: "m",
    });
  });
});

describe("HermesPaAdapter slash command retries", () => {
  it("re-submits a rewritten command on retry so Hermes reports its finished turn", async () => {
    const feedbotConn = makeFeedbotConn();
    let execs = 0;
    feedbotConn.onMethod("slash.exec", () => {
      execs += 1;
      return { type: "skill", message: "Expand the brief", notice: "Loaded skill" };
    });
    let turnEnded = false;
    feedbotConn.onMethod("prompt.submit", () =>
      turnEnded ? { admission_id: "adm-1", status: "terminal" } : { admission_id: "adm-1" },
    );
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    expect(await adapter.sendMessage("feedbot", "s-1", "/brief", { inputId: "in-1" })).toEqual({
      kind: "turn",
      sessionId: "s-1",
      submissionId: "adm-1",
      notice: "Loaded skill",
    });
    turnEnded = true;
    expect(await adapter.sendMessage("feedbot", "s-1", "/brief", { inputId: "in-1" })).toEqual({
      kind: "turn",
      sessionId: "s-1",
      submissionId: "adm-1",
      settled: true,
      notice: "Loaded skill",
    });
    expect(execs).toBe(1);
    expect(feedbotConn.callsOf("prompt.submit").map((c) => c.params)).toEqual([
      { session_id: "s-1", text: "Expand the brief", input_id: "in-1" },
      { session_id: "s-1", text: "Expand the brief", input_id: "in-1" },
    ]);
    expect(feedbotConn.callsOf("slash.exec")[0]?.timeoutMs).toBe(40_000);
  });

  it("does not leave a turn running when a stop phrase only ended voice chat", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("prompt.submit", () => ({ voice_stopped: true }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const result = await adapter.sendMessage("feedbot", "s-1", "stop", { inputId: "in-1" });
    expect(result).toMatchObject({ kind: "output", sessionId: "s-1" });
  });

  it("never re-runs a command whose first attempt may have reached Hermes", async () => {
    const feedbotConn = makeFeedbotConn();
    let execs = 0;
    feedbotConn.onMethod("slash.exec", (p) => {
      execs += 1;
      if (p.command === "/deploy") throw new HermesConnectionError("timed out");
      if (p.command === "/typo") throw new HermesRpcError("invalid_params", 4000);
      return { output: "ok" };
    });
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    await expect(
      adapter.sendMessage("feedbot", "s-1", "/deploy", { inputId: "in-1" }),
    ).rejects.toMatchObject({ reason: "Unavailable" });
    await expect(
      adapter.sendMessage("feedbot", "s-1", "/deploy", { inputId: "in-1" }),
    ).rejects.toMatchObject({ reason: "Conflict" });
    expect(execs).toBe(1);

    // A refusal ran nothing, so the same input id may try again.
    await expect(
      adapter.sendMessage("feedbot", "s-1", "/typo", { inputId: "in-2" }),
    ).rejects.toMatchObject({ reason: "Invalid" });
    await expect(
      adapter.sendMessage("feedbot", "s-1", "/typo", { inputId: "in-2" }),
    ).rejects.toMatchObject({ reason: "Invalid" });
    expect(execs).toBe(3);
  });

  it.each([
    ["unsupported_command", 4001],
    ["invalid_params", 4001],
    ["not_found", 4004],
    ["forbidden", 4003],
    ["permission_denied", 4003],
    ["profile_mismatch", 4001],
    ["method missing", -32601],
    ["invalid parameters", -32602],
  ] as const)(
    "allows a corrected retry after the pre-execution refusal %s",
    async (message, code) => {
      const conn = makeFeedbotConn();
      conn.onMethod("slash.exec", () => {
        throw new HermesRpcError(message, code);
      });
      const { adapter } = makeAdapter({ feedbot: conn });
      const send = () => adapter.sendMessage("feedbot", "s-1", "/run", { inputId: "in" });
      await expect(send()).rejects.toThrow();
      conn.onMethod("slash.exec", () => ({ output: "ok" }));
      await expect(send()).resolves.toMatchObject({ output: "ok" });
      expect(conn.callsOf("slash.exec")).toHaveLength(2);
    },
  );

  it("shares concurrent, settled and uncertain results across a redirect", async () => {
    const conn = makeFeedbotConn({ canonical: "s-tip" });
    conn.onMethod("slash.exec", ({ command }) => {
      if (command === "/deploy") throw new HermesRpcError("storage_unavailable", 5001);
      return { output: "ok" };
    });
    const { adapter } = makeAdapter({ feedbot: conn });
    const send = (sessionId: string, text: string) =>
      adapter.sendMessage("feedbot", sessionId, text, { inputId: text });
    await Promise.all([send("s-alias", "/run"), send("s-tip", "/run")]);
    await send("s-tip", "/run");
    await expect(send("s-alias", "/deploy")).rejects.toMatchObject({ reason: "Upstream" });
    await expect(send("s-tip", "/deploy")).rejects.toMatchObject({ reason: "Conflict" });
    expect(conn.callsOf("slash.exec")).toHaveLength(2);
  });

  it("keeps the last 256 settled results independently of uncertain commands and bounds outstanding runs", async () => {
    const conn = makeFeedbotConn();
    conn.onMethod("slash.exec", ({ command }) => {
      if (command === "/lost") throw new HermesRpcError("storage_unavailable", 5001);
      return { output: "done" };
    });
    const { adapter } = makeAdapter({ feedbot: conn });
    const send = (text: string, id: number) =>
      adapter.sendMessage("feedbot", "s-1", text, { inputId: String(id) });
    for (let i = 0; i < 255; i++)
      await expect(send("/lost", i)).rejects.toMatchObject({ reason: "Upstream" });
    for (let i = 255; i < 511; i++) await send("/ok", i);
    await send("/ok", 255);
    await expect(send("/lost", 511)).rejects.toMatchObject({ reason: "Upstream" });
    await expect(send("/new", 512)).rejects.toMatchObject({ reason: "Unavailable" });
    await expect(send("/lost", 0)).rejects.toMatchObject({ reason: "Conflict" });
    await send("/ok", 510);
    expect(conn.callsOf("slash.exec")).toHaveLength(512);
    adapter.dispose();
    await send("/ok", 510);
    expect(conn.callsOf("slash.exec")).toHaveLength(513);
  });

  it("evicts only finished runs when the result cache is full", async () => {
    const feedbotConn = makeFeedbotConn();
    let execs = 0;
    let finishSlow: (value: unknown) => void = () => undefined;
    feedbotConn.onMethod("slash.exec", (p) => {
      execs += 1;
      if (p.command === "/slow") return new Promise((resolve) => (finishSlow = resolve));
      if (p.command === "/lost") throw new HermesConnectionError("socket closed");
      return { output: `ran ${String(p.command)}` };
    });
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const slow = adapter.sendMessage("feedbot", "s-1", "/slow", { inputId: "in-slow" });
    await expect(
      adapter.sendMessage("feedbot", "s-1", "/lost", { inputId: "in-lost" }),
    ).rejects.toMatchObject({ reason: "Unavailable" });
    for (let i = 0; i < 300; i += 1) {
      await adapter.sendMessage("feedbot", "s-1", `/n${i}`, { inputId: `in-${i}` });
    }
    const before = execs;
    const slowRetry = adapter.sendMessage("feedbot", "s-1", "/slow", { inputId: "in-slow" });
    await expect(
      adapter.sendMessage("feedbot", "s-1", "/lost", { inputId: "in-lost" }),
    ).rejects.toMatchObject({ reason: "Conflict" });
    finishSlow({ output: "slow done" });
    expect(await slow).toEqual({ kind: "output", sessionId: "s-1", output: "slow done" });
    expect(await slowRetry).toEqual({ kind: "output", sessionId: "s-1", output: "slow done" });
    expect(execs).toBe(before);
  });
});

describe("HermesPaAdapter answer claims", () => {
  const approval = (requestId: string, sessionId = "s-1") => ({
    request_id: requestId,
    method: "approval",
    session_id: sessionId,
    params: { command: "ls" },
  });

  it("releases the claim when sending fails, and after a reconnect snapshot", async () => {
    const feedbotConn = makeFeedbotConn();
    const resume = feedbotConn["handlers"].get("session.resume")!;
    feedbotConn.onMethod("session.resume", (p) => ({
      ...(resume(p) as object),
      open_requests: [{ id: "srq-1", method: "approval", params: { command: "ls" } }],
    }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE);
    const original = feedbotConn.respondServerRequest.bind(feedbotConn);
    let failSend = true;
    feedbotConn.respondServerRequest = (requestId, result) => {
      if (failSend) throw new HermesConnectionError("send failed");
      original(requestId, result);
    };
    await expect(
      adapter.requests.respond("feedbot", "s-1", { requestId: "srq-1", decision: "once" }),
    ).rejects.toMatchObject({ reason: "Unavailable" });
    failSend = false;

    // The card survives a reconnect: the new feed's snapshot still lists it, and it is answerable.
    await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE);
    await adapter.requests.respond("feedbot", "s-1", { requestId: "srq-1", decision: "once" });
    expect(feedbotConn.serverResponses).toEqual([
      { requestId: "srq-1", result: { choice: "once" } },
    ]);
  });

  it("lets only one answer through across a session alias and its canonical id", async () => {
    const feedbotConn = makeFeedbotConn({ canonical: "s-tip" });
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    await adapter.subscribeSession("feedbot", "s-root", collect().subscriber, LIVE);
    await adapter.subscribeSession("feedbot", "s-tip", collect().subscriber, LIVE);
    feedbotConn.emitRequest(approval("srq-1", "s-tip"));
    const results = await Promise.allSettled([
      adapter.requests.respond("feedbot", "s-root", { requestId: "srq-1", decision: "once" }),
      adapter.requests.respond("feedbot", "s-tip", { requestId: "srq-1", decision: "deny" }),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(results[1]).toMatchObject({ reason: expect.objectContaining({ reason: "Conflict" }) });
    expect(feedbotConn.serverResponses).toEqual([
      { requestId: "srq-1", result: { choice: "once" } },
    ]);
    // Answered for every alias: the other viewer's later click finds nothing open.
    await expect(
      adapter.requests.respond("feedbot", "s-tip", { requestId: "srq-1", decision: "deny" }),
    ).rejects.toMatchObject({ reason: "NotFound" });
  });

  it("keeps the canonical answer claimed while an alias detaches and reattaches", async () => {
    const conn = makeFeedbotConn({ canonical: "s-tip" });
    const started = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<{ status: string }>();
    conn.onMethod("approval.respond", () => {
      started.resolve();
      return conn.callsOf("approval.respond").length === 1 ? reply.promise : { status: "resolved" };
    });
    const resume = conn["handlers"].get("session.resume")!;
    conn.onMethod("session.resume", (p) => ({
      ...(resume(p) as object),
      prompts: [{ prompt_id: "apr", kind: "approval" }],
    }));
    const { adapter } = makeAdapter({ feedbot: conn });
    await adapter.subscribeSession("feedbot", "s-tip", collect().subscriber, LIVE);
    const detach = await adapter.subscribeSession("feedbot", "s-root", collect().subscriber, LIVE);
    const answer = { requestId: "apr", decision: "once" };
    const first = adapter.requests.respond("feedbot", "s-tip", answer);
    await started.promise;
    detach();
    conn.emitEvent({ event: "approval.settled", session_id: "s-tip", payload: { id: "apr" } });
    await adapter.subscribeSession("feedbot", "s-root", collect().subscriber, LIVE);
    await expect(adapter.requests.respond("feedbot", "s-root", answer)).rejects.toMatchObject({
      reason: "Conflict",
    });
    reply.resolve({ status: "resolved" });
    await first;
    expect(conn.callsOf("approval.respond")).toHaveLength(1);
  });

  it("answers a server request only on the socket and open card that supplied it", async () => {
    const conn = makeFeedbotConn();
    const replacement = makeFeedbotConn();
    const connections = { feedbot: conn };
    const { adapter } = makeAdapter(connections);
    await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE);
    conn.emitRequest(approval("srq-1"));
    const answer = { requestId: "srq-1", decision: "once" };
    connections.feedbot = replacement;
    const respond = () => adapter.requests.respond("feedbot", "s-1", answer);
    await expect(respond()).rejects.toMatchObject({ reason: "Unavailable" });
    // A separate RPC attached the new socket without rebuilding the old feed's cards.
    await adapter.interruptSession("feedbot", "s-1");
    await expect(respond()).rejects.toMatchObject({ reason: "Unavailable" });
    expect(replacement.serverResponses).toEqual([]);
    const resume = replacement["handlers"].get("session.resume")!;
    replacement.onMethod("session.resume", (p) => ({
      ...(resume(p) as object),
      open_requests: [{ id: "srq-1", method: "approval" }],
    }));
    await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE);
    conn.simulateClose();
    const cancelled = respond();
    replacement.emitEvent({ event: "request.cancel", session_id: "s-1", payload: { id: "srq-1" } });
    await expect(cancelled).rejects.toMatchObject({ reason: "Unavailable" });
    expect(replacement.serverResponses).toEqual([]);
    await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE);
    await respond();
    expect(replacement.serverResponses).toEqual([
      { requestId: "srq-1", result: { choice: "once" } },
    ]);
  });

  it.each(["message.start", "message.complete", "error"])(
    "keeps a plugin choice answerable across %s and retires the turn prompt",
    async (event) => {
      const conn = makeFeedbotConn();
      const { adapter } = makeAdapter({ feedbot: conn });
      const feed = collect();
      await adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE);
      conn.emitRequest({ request_id: "srq-choice", method: "clarify", session_id: "s-1" });
      expect(feed.events.at(-1)).toMatchObject({
        type: "request.opened",
        request: { requestId: "srq-choice", scope: "session" },
      });
      conn.emitEvent({ event: "approval.request", payload: { prompt_id: "apr" } });
      conn.emitEvent({ event });
      await expect(
        adapter.requests.respond("feedbot", "s-1", { requestId: "apr" }),
      ).rejects.toMatchObject({ reason: "NotFound" });
      await adapter.requests.respond("feedbot", "s-1", {
        requestId: "srq-choice",
        answers: { q0: "first" },
      });
      expect(conn.serverResponses).toEqual([
        { requestId: "srq-choice", result: { answers: { q0: "first" } } },
      ]);
    },
  );

  it("reports a canonical prompt another viewer already answered as a conflict", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("approval.respond", (p) => ({
      status: "already_resolved",
      prompt_id: p.prompt_id,
    }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE);
    feedbotConn.emitEvent({
      event: "approval.request",
      session_id: "s-1",
      seq: 13,
      replay_epoch: "ep-A",
      payload: { prompt_id: "apr-1", command: "ls" },
    });
    await expect(
      adapter.requests.respond("feedbot", "s-1", { requestId: "apr-1", decision: "once" }),
    ).rejects.toMatchObject({ reason: "Conflict" });
    await expect(
      adapter.requests.respond("feedbot", "s-1", { requestId: "apr-1", decision: "once" }),
    ).rejects.toMatchObject({ reason: "NotFound" });
  });
});

describe("HermesPaAdapter bootstrap buffering", () => {
  it("keeps a prompt raised for the canonical id before resume names it", async () => {
    const feedbotConn = makeFeedbotConn({ canonical: "s-tip" });
    const resume = feedbotConn["handlers"].get("session.resume")!;
    feedbotConn.onMethod("session.resume", (p) => {
      feedbotConn.emitRequest({
        request_id: "srq-early",
        method: "approval",
        session_id: "s-tip",
        params: { command: "ls" },
      });
      feedbotConn.emitRequest({
        request_id: "srq-other",
        method: "approval",
        session_id: "s-other",
        params: { command: "ls" },
      });
      return resume(p);
    });
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const feed = collect();
    await adapter.subscribeSession("feedbot", "s-root", feed.subscriber, LIVE);
    expect(
      feed.events.flatMap((e) => (e.type === "request.opened" ? [e.request.requestId] : [])),
    ).toEqual(["srq-early"]);
  });

  it("does not open a buffered prompt that a later buffered frame already cancelled", async () => {
    const feedbotConn = makeFeedbotConn();
    const resume = feedbotConn["handlers"].get("session.resume")!;
    feedbotConn.onMethod("session.resume", (p) => {
      feedbotConn.emitRequest({
        request_id: "srq-gone",
        method: "approval",
        session_id: "s-1",
        params: { command: "ls" },
      });
      // Already covered by the snapshot watermark (12), yet it still settles the buffered prompt.
      feedbotConn.emitEvent({
        event: "request.cancel",
        session_id: "s-1",
        seq: 11,
        replay_epoch: "ep-A",
        payload: { request_id: "srq-gone" },
      });
      return resume(p);
    });
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const feed = collect();
    await adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE);
    expect(feed.events.some((e) => e.type === "request.opened")).toBe(false);
    await expect(
      adapter.requests.respond("feedbot", "s-1", { requestId: "srq-gone", decision: "once" }),
    ).rejects.toMatchObject({ reason: "NotFound" });
  });

  it("keeps the snapshot's new prompt when the replay ends the previous turn", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    (await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE))();

    feedbotConn.onMethod("session.events.since", () => ({
      replay_epoch: "ep-A",
      events: [{ type: "message.complete", session_id: "s-1", seq: 13, payload: { text: "Old" } }],
    }));
    const resume = feedbotConn["handlers"].get("session.resume")!;
    feedbotConn.onMethod("session.resume", (p) => ({
      ...(resume(p) as object),
      last_sequence: 13,
      open_requests: [{ id: "srq-new", method: "approval", params: { command: "ls" } }],
    }));
    const resumed = collect();
    await adapter.subscribeSession("feedbot", "s-1", resumed.subscriber, { resume: true });
    expect(resumed.events.map((e) => e.type)).toEqual(["turn.completed", "snapshot"]);
    expect(resumed.events.at(-1)).toMatchObject({
      running: true,
      openRequests: [expect.objectContaining({ requestId: "srq-new", scope: "session" })],
    });
    await adapter.requests.respond("feedbot", "s-1", { requestId: "srq-new", decision: "once" });
    expect(feedbotConn.serverResponses).toEqual([
      { requestId: "srq-new", result: { choice: "once" } },
    ]);
  });
  it("delivers catch-up before the authoritative snapshot, then drains live and reentrant frames", async () => {
    const conn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: conn });
    (await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE))();
    conn.onMethod("session.events.since", () => ({
      replay_epoch: "ep-A",
      events: [{ type: "message.delta", seq: 13, payload: { text: "old" } }],
    }));
    conn.onMethod("session.resume", () => {
      conn.emitEvent({ event: "message.complete", seq: 14, execution_generation: 4 });
      conn.emitEvent({ event: "notice", seq: 15, payload: { text: "live" }, replay_epoch: "ep-A" });
      return {
        last_sequence: 14,
        replay_epoch: "ep-A",
        running: true,
        subscription_id: "sub",
        execution_generation: 7,
        prompts: [{ prompt_id: "new", kind: "clarify" }],
      };
    });
    const feed = collect();
    await adapter.subscribeSession(
      "feedbot",
      "s-1",
      {
        ...feed.subscriber,
        onEvent(event) {
          feed.subscriber.onEvent(event);
          if (event.type === "snapshot")
            conn.emitEvent({ event: "notice", seq: 16, payload: { text: "during snapshot" } });
        },
      },
      { resume: true },
    );
    expect(feed.events.map((e) => (e.type === "notice" ? e.message : e.type))).toEqual([
      "text.delta",
      "turn.completed",
      "snapshot",
      "live",
      "during snapshot",
    ]);
    expect(feed.events[2]).toMatchObject({
      snapshotRequired: false,
      openRequests: [expect.objectContaining({ requestId: "new" })],
    });
    await adapter.requests.respond("feedbot", "s-1", { requestId: "new" });
    expect(conn.callsOf("clarify.respond")[0]?.params.execution_generation).toBe(7);
  });

  it("reloads and resets the mapper and watermark when catch-up silently omits frames", async () => {
    const conn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: conn });
    const detach = await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, LIVE);
    conn.emitEvent({ event: "message.delta", seq: 13, payload: { offset: 0, text: "old text" } });
    detach();
    conn.onMethod("session.events.since", () => ({ replay_epoch: "ep-A", events: [] }));
    conn.onMethod("session.resume", () => ({
      last_sequence: 18,
      replay_epoch: "ep-A",
      running: true,
      subscription_id: "sub",
    }));
    const resumed = collect();
    const release = await adapter.subscribeSession("feedbot", "s-1", resumed.subscriber, {
      resume: true,
    });
    expect(resumed.events).toEqual([
      expect.objectContaining({ type: "snapshot", snapshotRequired: true }),
    ]);
    conn.emitEvent({ event: "notice", seq: 18, payload: { text: "old" } });
    conn.emitEvent({ event: "message.delta", seq: 19, payload: { offset: 0, text: "new" } });
    expect(resumed.events.slice(1)).toEqual([
      expect.objectContaining({ type: "text.delta", text: "new" }),
    ]);
    release();
    await adapter.subscribeSession("feedbot", "s-1", collect().subscriber, { resume: true });
    expect(conn.callsOf("session.events.since").at(-1)?.params.last_sequence).toBe(19);
  });
});

describe("HermesPaAdapter paging", () => {
  it("searches and pages only the stored scope, filtering live rows on the first page", async () => {
    const conn = makeFeedbotConn();
    conn.onMethod("session.list", (p) => {
      if (p.scope === "live") {
        return {
          scope: "live",
          sessions: [
            { session_id: "s-live", title: "Trip plan", running: true },
            { session_id: "s-other", title: "Groceries", running: true },
          ],
        };
      }
      return p.cursor === "c-2"
        ? {
            scope: "stored",
            sessions: [{ session_id: "s-old", title: "Old trip" }],
            next_cursor: null,
          }
        : {
            scope: "stored",
            sessions: [{ session_id: "s-stored", title: "Trip budget", last_active_at: 5 }],
            next_cursor: "c-2",
          };
    });
    const { adapter } = makeAdapter({ feedbot: conn });

    const first = await adapter.listSessions("feedbot", { query: "trip", limit: 20 });
    expect(first.sessions.map((s) => s.sessionId).sort()).toEqual(["s-live", "s-stored"]);
    expect(first.nextCursor).toBe("c-2");
    const next = await adapter.listSessions("feedbot", { query: "trip", cursor: "c-2", limit: 20 });
    expect(next).toEqual({
      sessions: [expect.objectContaining({ sessionId: "s-old" })],
      nextCursor: null,
    });
    expect(conn.callsOf("session.list").map((c) => c.params)).toEqual([
      { scope: "live", limit: 200, picker: true },
      { scope: "stored", limit: 20, picker: true, query: "trip" },
      { scope: "stored", limit: 20, picker: true, query: "trip", cursor: "c-2" },
    ]);
  });

  it("searches all live sessions before paging", async () => {
    const conn = makeFeedbotConn();
    conn.onMethod("session.list", (p) => ({
      sessions:
        p.scope === "live"
          ? Array.from({ length: 35 }, (_, i) => ({
              session_id: "s-" + i,
              title: "Live " + i,
            })).slice(0, Number(p.limit))
          : [],
    }));
    const { adapter } = makeAdapter({ feedbot: conn });
    const first = await adapter.listSessions("feedbot", { limit: 30 });
    expect(first.sessions).toHaveLength(30);
    expect(
      (await adapter.listSessions("feedbot", { limit: 30, cursor: first.nextCursor! })).sessions,
    ).toHaveLength(5);
    expect(
      (await adapter.listSessions("feedbot", { limit: 30, query: "s-34" })).sessions.map(
        (s) => s.sessionId,
      ),
    ).toEqual(["s-34"]);
  });

  it("reads transcript pages backwards and reports a stale cursor's reset", async () => {
    const conn = makeFeedbotConn();
    conn.onMethod("session.transcript", (p) =>
      p.cursor === undefined
        ? {
            session_id: "s-1",
            rows: [
              { role: "user", text: "again", row_id: 7, row_kind: "message" },
              {
                role: "system",
                text: "Summary",
                row_id: 8,
                row_kind: "compaction",
                compacted_messages: 40,
              },
            ],
            next_cursor: "older-1",
            reset: true,
          }
        : {
            session_id: "s-1",
            rows: [{ role: "assistant", text: "head", row_kind: "message", truncated: true }],
            next_cursor: null,
            reset: p.cursor === "stale",
          },
    );
    const { adapter } = makeAdapter({ feedbot: conn });

    const latest = await adapter.getMessages("feedbot", "s-1", { limit: 50 });
    // A cursor-less read always starts from the newest page: its `reset` is not a reset.
    expect(latest).toMatchObject({ nextCursor: "older-1", reset: false });
    expect(latest.messages.map((m) => [m.id, m.rowId, m.rowKind, m.compactedMessages])).toEqual([
      ["row-7", 7, "message", undefined],
      ["row-8", 8, "compaction", 40],
    ]);
    const older = await adapter.getMessages("feedbot", "s-1", { limit: 50, cursor: "older-1" });
    expect(older).toMatchObject({ nextCursor: null, reset: false });
    expect(older.messages[0]).toMatchObject({ text: "head", truncated: true });
    expect(older.messages[0]?.id).toMatch(/^h-/);
    const stale = await adapter.getMessages("feedbot", "s-1", { limit: 50, cursor: "stale" });
    expect(stale.reset).toBe(true);
    expect(conn.callsOf("session.transcript").map((c) => c.params)).toEqual([
      { session_id: "s-1", limit: 50, order: "latest", inline_images: false },
      { session_id: "s-1", limit: 50, order: "latest", inline_images: false, cursor: "older-1" },
      { session_id: "s-1", limit: 50, order: "latest", inline_images: false, cursor: "stale" },
    ]);
  });
});

describe("HermesPaAdapter session rename", () => {
  function makeRenameConn(revision: number) {
    const conn = makeFeedbotConn();
    const resume = conn["handlers"].get("session.resume")!;
    conn.onMethod("session.resume", (p) => ({ ...(resume(p) as object), revision }));
    return conn;
  }

  it("fences the rename without subscribing and keeps it across a retried request", async () => {
    const conn = makeRenameConn(3);
    let committed = false;
    conn.onMethod("session.mutate", (p) => {
      committed = true;
      return { session_id: p.session_id, operation: "rename", revision: 4, title: "Trip" };
    });
    const { adapter } = makeAdapter({ feedbot: conn });

    expect(
      await adapter.renameSession("feedbot", "s-1", { title: " Trip ", requestId: "rn-1" }),
    ).toEqual({ title: "Trip" });
    // The response was lost: the same request id must resend the same fence to be replayed.
    expect(
      await adapter.renameSession("feedbot", "s-1", { title: "Trip", requestId: "rn-1" }),
    ).toEqual({ title: "Trip" });
    expect(committed).toBe(true);
    expect(conn.callsOf("session.mutate").map((c) => c.params)).toEqual([
      {
        session_id: "s-1",
        request_id: "rn-1",
        expected_revision: 0,
        operation: "rename",
        payload: { title: "Trip" },
      },
      {
        session_id: "s-1",
        request_id: "rn-1",
        expected_revision: 0,
        operation: "rename",
        payload: { title: "Trip" },
      },
    ]);
    await expect(
      adapter.renameSession("feedbot", "s-1", { title: "Other", requestId: "rn-1" }),
    ).rejects.toMatchObject({ reason: "Conflict" });
  });

  it("replays the negotiated rename revision after a lost receipt and a service restart", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pa-rename-"));
    try {
      const conn = makeRenameConn(9);
      let committed = false;
      conn.onMethod("session.mutate", (p) => {
        if (p.expected_revision !== 9)
          throw new HermesRpcError(
            committed ? "admission_conflict" : "revision_conflict",
            4001,
            undefined,
            9,
          );
        if (!committed) {
          committed = true;
          throw new HermesConnectionError("lost receipt");
        }
        return { title: "Trip", revision: 10 };
      });
      const rename = () =>
        makeAdapter({ feedbot: conn }, new PaStore(dir)).adapter.renameSession("feedbot", "s-1", {
          requestId: "same",
          title: "Trip",
        });
      await expect(rename()).rejects.toMatchObject({ reason: "Unavailable" });
      await expect(rename()).resolves.toEqual({ title: "Trip" });
      expect(conn.callsOf("session.mutate").map((c) => c.params.expected_revision)).toEqual([
        0, 9, 9,
      ]);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });

  it("renames the selected compressed row without changing shared feed ownership", async () => {
    const conn = makeFeedbotConn({ canonical: "owner" });
    const { adapter } = makeAdapter({ feedbot: conn });
    const stop = await adapter.subscribeSession("feedbot", "segment", collect().subscriber, LIVE);
    conn.onMethod("session.mutate", (p) => {
      expect(p.session_id).toBe("segment");
      return { revision: 11, title: "Segment" };
    });
    await adapter.renameSession("feedbot", "segment", { title: "Segment", requestId: "same" });
    expect(conn.callsOf("session.resume")).toHaveLength(1);
    expect(conn.callsOf("session.detach")).toHaveLength(0);
    stop();
  });

  it("retries a revision conflict once on the fence the refusal carries", async () => {
    const conn = makeRenameConn(3);
    conn.onMethod("session.mutate", (p) => {
      if (p.expected_revision === 0) {
        throw new HermesRpcError("revision_conflict", 4001, undefined, 9);
      }
      return { session_id: p.session_id, operation: "rename", revision: 10, title: "Trip" };
    });
    const { adapter } = makeAdapter({ feedbot: conn });

    expect(
      await adapter.renameSession("feedbot", "s-1", { title: "Trip", requestId: "rn-2" }),
    ).toEqual({ title: "Trip" });
    expect(conn.callsOf("session.mutate").map((c) => c.params.expected_revision)).toEqual([0, 9]);

    // A conflict that persists on the fresh fence is reported, not retried forever.
    conn.onMethod("session.mutate", () => {
      throw new HermesRpcError("revision_conflict", 4001, undefined, 12);
    });
    await expect(
      adapter.renameSession("feedbot", "s-1", { title: "Again", requestId: "rn-3" }),
    ).rejects.toMatchObject({ reason: "Conflict" });
    expect(conn.callsOf("session.mutate")).toHaveLength(4);
    expect(conn.callsOf("session.resume")).toHaveLength(0);
  });
});

describe("HermesPaAdapter credential prompts", () => {
  const prompts: Array<{
    method: string;
    params: Record<string, unknown>;
    fields: Array<string>;
    values: Record<string, string>;
    value: string;
  }> = [
    {
      method: "sudo",
      params: { command: "apt install jq" },
      fields: ["password"],
      values: { password: "hunter2" },
      value: "hunter2",
    },
    {
      method: "secret",
      params: { env_var: "TAVILY_API_KEY", prompt: "Paste your Tavily key" },
      fields: ["value"],
      values: { value: "tvly-1" },
      value: "tvly-1",
    },
    {
      method: "vault.unlock_prompt",
      params: { backend: "bitwarden", display_name: "Bitwarden" },
      fields: ["password"],
      values: { password: "master" },
      value: "master",
    },
    {
      method: "vault.code",
      params: { site: "github.com", hint: "Check your authenticator" },
      fields: ["code"],
      values: { code: "123456" },
      value: "123456",
    },
    {
      method: "vault.save_login",
      params: { origin: "https://github.com", site: "github.com" },
      fields: ["identifier", "password"],
      values: { identifier: "me@example.com", password: "pw" },
      value: JSON.stringify({ identifier: "me@example.com", password: "pw" }),
    },
  ];

  it.each(prompts)("opens $method as a secret card and answers {value}", async (prompt) => {
    const conn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: conn });
    const feed = collect();
    await adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE);
    conn.emitRequest({
      request_id: "srq-secret",
      method: prompt.method,
      session_id: "s-1",
      params: { session_id: "s-1", ...prompt.params },
    });
    const opened = feed.events.at(-1);
    expect(opened).toMatchObject({
      type: "request.opened",
      request: { requestId: "srq-secret", kind: "secret", scope: "session" },
    });
    expect(
      opened?.type === "request.opened" && opened.request.fields?.map((field) => field.id),
    ).toEqual(prompt.fields);
    expect(adapter.requests.kindOf("feedbot", "s-1", "srq-secret")).toBe("secret");

    // A missing required value is refused without answering, and the error never echoes values.
    const missing = await adapter.requests
      .respond("feedbot", "s-1", { requestId: "srq-secret", values: {} })
      .catch((error: unknown) => error);
    expect(missing).toMatchObject({ reason: "Invalid" });
    expect(conn.serverResponses).toEqual([]);

    await adapter.requests.respond("feedbot", "s-1", {
      requestId: "srq-secret",
      values: prompt.values,
    });
    expect(conn.serverResponses).toEqual([
      { requestId: "srq-secret", result: { value: prompt.value } },
    ]);
    expect(adapter.requests.kindOf("feedbot", "s-1", "srq-secret")).toBeNull();
  });

  it("declines with an empty value and tells the viewer where a secret is saved", async () => {
    const conn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: conn });
    const feed = collect();
    await adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE);
    conn.emitRequest({
      request_id: "srq-key",
      method: "secret",
      session_id: "s-1",
      params: { session_id: "s-1", env_var: "API_KEY", prompt: "Key?" },
    });
    expect(feed.events.at(-1)).toMatchObject({
      type: "request.opened",
      request: { sideEffectNotice: expect.stringContaining(".env") },
    });
    await adapter.requests.respond("feedbot", "s-1", { requestId: "srq-key", skip: true });
    expect(conn.serverResponses).toEqual([{ requestId: "srq-key", result: { value: "" } }]);
  });

  it("leaves Hermes Desktop's own requests unanswered so Desktop can still settle them", async () => {
    const conn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: conn });
    const feed = collect();
    await adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE);
    for (const method of ["theme.set", "preview.open", "window.read", "terminal.read", "tour"]) {
      conn.emitRequest({ request_id: `srq-${method}`, method, session_id: "s-1", params: {} });
    }
    expect(feed.events.some((event) => event.type === "request.opened")).toBe(false);
    expect(conn.serverResponses).toEqual([]);
    expect(conn.serverRejections).toEqual([]);
  });
});

describe("HermesPaAdapter queue and steering", () => {
  it("reports a send made behind a running turn as queued, and only that one", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("prompt.submit", () => ({ admission_id: "adm-2", status: "queued" }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    expect(
      await adapter.sendMessage("feedbot", "s-1", "after this", { inputId: "in-2", queued: true }),
    ).toEqual({ kind: "turn", sessionId: "s-1", submissionId: "adm-2", queued: true });
    expect(feedbotConn.callsOf("prompt.submit")[0]?.params).toEqual({
      session_id: "s-1",
      text: "after this",
      input_id: "in-2",
      queued: true,
    });
    // An idle session's admission also answers `queued` until the drain claims it.
    expect(await adapter.sendMessage("feedbot", "s-1", "hello", { inputId: "in-3" })).toEqual({
      kind: "turn",
      sessionId: "s-1",
      submissionId: "adm-2",
    });
  });

  it("steers on the running claim's fresh generation and never re-sends an unconfirmed steer", async () => {
    const feedbotConn = makeFeedbotConn();
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    let ack: Record<string, unknown> = { status: "queued", execution_generation: 5 };
    feedbotConn.onMethod("session.steer", () => ack);

    expect(await adapter.steerSession("feedbot", "s-1", "  focus on tests ")).toEqual({
      status: "delivered",
    });
    expect(feedbotConn.callsOf("session.steer")[0]?.params).toEqual({
      session_id: "s-1",
      execution_generation: 5,
      text: "focus on tests",
    });
    // Refreshed first: a generation tracked while idle goes stale.
    expect(feedbotConn.callsOf("session.resume")).toHaveLength(1);

    ack = { voice_stopped: true };
    expect(await adapter.steerSession("feedbot", "s-1", "stop")).toEqual({
      status: "voiceStopped",
    });
    ack = { status: "rejected", delivered: false };
    expect(await adapter.steerSession("feedbot", "s-1", "late")).toEqual({
      status: "notDelivered",
    });
    ack = { status: "rejected" };
    await expect(adapter.steerSession("feedbot", "s-1", "maybe seen")).rejects.toMatchObject({
      reason: "Conflict",
    });
    feedbotConn.onMethod("session.steer", () => {
      throw new HermesRpcError("stale_generation", 4009);
    });
    expect(await adapter.steerSession("feedbot", "s-1", "too late")).toEqual({
      status: "notDelivered",
    });
    await expect(adapter.steerSession("feedbot", "s-1", "   ")).rejects.toMatchObject({
      reason: "Invalid",
    });
  });

  it("cancels, steers and resolves queued admissions by their Hermes ids", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("session.resume", (p) => ({
      session_id: p.session_id,
      running: true,
      last_sequence: 12,
      replay_epoch: "ep-A",
      execution_generation: 8,
      subscription_id: "sub-1",
      open_requests: [],
      prompts: [],
      pending: [{ admission_id: "adm-lost", status: "unknown", execution_generation: 6 }],
    }));
    feedbotConn.onMethod("prompt.cancel", () => ({ status: "terminal" }));
    feedbotConn.onMethod("prompt.steer_queued", () => ({ status: "started" }));
    feedbotConn.onMethod("prompt.resolve_unknown", () => ({ status: "terminal" }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });

    await adapter.manageQueuedItem("feedbot", "s-1", { itemId: "adm-q", action: "cancel" });
    await adapter.manageQueuedItem("feedbot", "s-1", { itemId: "adm-q2", action: "steer" });
    await adapter.manageQueuedItem("feedbot", "s-1", {
      itemId: "adm-lost",
      action: "resolveUnknown",
    });
    expect(feedbotConn.callsOf("prompt.cancel")[0]?.params).toEqual({
      session_id: "s-1",
      admission_id: "adm-q",
    });
    expect(feedbotConn.callsOf("prompt.steer_queued")[0]?.params).toEqual({
      session_id: "s-1",
      admission_id: "adm-q2",
    });
    // Fenced on the lost admission's own generation, not the session's current one.
    expect(feedbotConn.callsOf("prompt.resolve_unknown")[0]?.params).toEqual({
      session_id: "s-1",
      admission_id: "adm-lost",
      execution_generation: 6,
    });
    feedbotConn.onMethod("prompt.steer_queued", () => {
      throw new HermesRpcError("steer_unavailable", 4009);
    });
    await expect(
      adapter.manageQueuedItem("feedbot", "s-1", { itemId: "adm-q3", action: "steer" }),
    ).rejects.toMatchObject({ reason: "Conflict" });
  });

  it("opens a feed with the queue, usage and todo plan the resume reports", async () => {
    const feedbotConn = makeFeedbotConn();
    feedbotConn.onMethod("session.resume", (p) => ({
      session_id: p.session_id,
      running: true,
      last_sequence: 12,
      replay_epoch: "ep-A",
      execution_generation: 5,
      subscription_id: "sub-1",
      open_requests: [],
      prompts: [],
      pending: [
        { admission_id: "adm-run", status: "started", text: "first" },
        { admission_id: "adm-q", status: "queued", text: "second", controls: ["steer"] },
      ],
      info: { usage: { input: 10, total: 10, context_used: 2_000, context_max: 10_000 } },
      todo_state: { revision: 2, todos: [{ id: "1", content: "Plan", status: "in_progress" }] },
    }));
    const { adapter } = makeAdapter({ feedbot: feedbotConn });
    const feed = collect();
    await adapter.subscribeSession("feedbot", "s-1", feed.subscriber, LIVE);
    expect(feed.events[0]).toEqual({
      type: "snapshot",
      sessionId: "s-1",
      running: true,
      openRequests: [],
      snapshotRequired: false,
      queuedItems: [{ id: "adm-q", text: "second", status: "queued", canSteer: true }],
      usage: {
        contextUsed: 2_000,
        contextMax: 10_000,
        contextPercent: 20,
        inputTokens: 10,
        totalTokens: 10,
      },
      todos: { revision: 2, items: [{ id: "1", text: "Plan", status: "in_progress" }] },
    });

    // The cancelled queued row completes under its own id; the running turn keeps streaming.
    feedbotConn.emitEvent({
      event: "message.complete",
      session_id: "s-1",
      seq: 13,
      replay_epoch: "ep-A",
      admission_id: "adm-q",
      payload: { text: "", admission_id: "adm-q", outcome: "cancelled" },
    });
    feedbotConn.emitEvent({
      event: "todo.updated",
      session_id: "s-1",
      seq: 14,
      replay_epoch: "ep-A",
      payload: { revision: 1, todos: [] },
    });
    feedbotConn.emitEvent({
      event: "session.info",
      session_id: "s-1",
      seq: 15,
      replay_epoch: "ep-A",
      payload: { pending: [{ admission_id: "adm-run", status: "started" }] },
    });
    expect(feed.events.slice(1)).toEqual([{ type: "queue.updated", sessionId: "s-1", items: [] }]);
  });
});
