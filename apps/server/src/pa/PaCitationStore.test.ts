import { EnvironmentId, MessageId, ThreadId, type PaMessage } from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { expandPaCitationsForEngine } from "@t3tools/shared/paCitations";
import { afterEach, describe, expect, it } from "@effect/vitest";
// @effect-diagnostics nodeBuiltinImport:off -- The store fixture creates and removes its own on-disk journal.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics nodeBuiltinImport:off -- The synchronous store takes a native directory path.
import * as NodePath from "node:path";

import { PaCitationStore } from "./PaCitationStore.ts";
import { normalizeTranscriptRows } from "./adapters/hermes/HermesNormalizers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

const makeStore = () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-pa-citation-store-"));
  dirs.push(dir);
  return new PaCitationStore(dir);
};

const user = (id: string, text: string, submissionId?: string): PaMessage => ({
  id,
  role: "user",
  text,
  timestamp: 1,
  rowKind: "message",
  ...(submissionId ? { submissionId } : {}),
});

const texts = (messages: ReadonlyArray<PaMessage>) => messages.map((message) => message.text);

describe("PaCitationStore", () => {
  it("keeps two messages quoting the same words from different replies apart", () => {
    const store = makeStore();
    store.remember("bot", {
      sessionId: "s",
      engineText: "plain",
      text: "A",
      inputId: "in-1",
      at: 1,
    });
    store.admitted("bot", "s", "in-1", "sub-1");
    store.remember("bot", {
      sessionId: "s",
      engineText: "plain",
      text: "B",
      inputId: "in-2",
      at: 2,
    });
    store.admitted("bot", "s", "in-2", "sub-2");
    expect(
      texts(
        store.hydrate("bot", "s", [
          user("r1", "plain", "sub-1"),
          user("r2", "plain", "sub-2"),
          // Another submission never takes a record admitted as one of these.
          user("r3", "plain", "sub-3"),
          // Without an identity, two different records for the same text are ambiguous.
          user("r4", "plain"),
        ]),
      ),
    ).toEqual(["A", "B", "plain", "plain"]);
  });

  it("matches by text only within a session, and never for a row with a submission id", () => {
    const store = makeStore();
    store.remember("bot", { sessionId: "old", engineText: "q", text: "Old", inputId: "a", at: 1 });
    expect(texts(store.hydrate("bot", "new", [user("r", "q")]))).toEqual(["q"]);
    store.remember("bot", { sessionId: "new", engineText: "q", text: "New", inputId: "b", at: 2 });
    expect(texts(store.hydrate("bot", "new", [user("r", "q")]))).toEqual(["New"]);
    expect(texts(store.hydrate("bot", "other", [user("r", "q")]))).toEqual(["q"]);
    expect(texts(store.hydrate("bot", "new", [user("r", "q", "unknown")]))).toEqual(["q"]);
    store.admitted("bot", "new", "b", "sub");
    expect(
      texts(store.hydrate("bot", "compacted", [user("r", "q", "sub"), user("r2", "q", "b")])),
    ).toEqual(["New", "New"]);
  });

  it("restores only unambiguous same-session quotes in a combined steer", () => {
    const store = makeStore();
    const remember = (id: string, quote: string, sessionId = "s", steer = true) => {
      const text = serializeAssistantCitation({
        version: 1,
        environmentId: EnvironmentId.make("env"),
        threadId: ThreadId.make("pa/bot/s"),
        messageId: MessageId.make(id),
        text: quote,
        start: 0,
        end: quote.length,
        prefix: "",
        suffix: "",
      });
      const plain = expandPaCitationsForEngine(text);
      store.remember("bot", {
        sessionId,
        text,
        engineText: plain,
        inputId: id,
        at: 1,
        ...(steer ? { steer: true } : {}),
      });
      return { text, plain };
    };
    const first = remember("a", "One");
    const last = remember("b", "Two\nlines");
    const conflict = remember("c", "Who?");
    remember("d", "Who?");
    const repeated = remember("r", "Again");
    const foreign = remember("e", "Elsewhere", "other");
    const regular = remember("f", "Normal", "s", false);
    const middle = [
      conflict.plain,
      repeated.plain,
      "plain steer",
      repeated.plain,
      foreign.plain,
      regular.plain,
    ].join("\n");
    const body = [first.plain, middle, last.plain].join("\n");
    const restored = [first.text, middle, last.text].join("\n");
    const wrap = (value: string) =>
      `\n\n[OUT-OF-BAND USER MESSAGE — direct]\n${value}\n[/OUT-OF-BAND USER MESSAGE]`;
    const projected = normalizeTranscriptRows([
      { role: "user", display_kind: "steer", text: wrap(body) },
    ]);
    expect(
      texts(
        store.hydrate("bot", "s", [
          user("batch", wrap(body)),
          ...projected,
          user("single", wrap(first.plain)),
          user("normal", first.plain),
          user("submitted", first.plain, "unknown"),
        ]),
      ),
    ).toEqual([wrap(restored), restored, wrap(first.text), first.plain, first.plain]);
  });

  it("keeps a replayed input's submission and forgets by input or submission id", () => {
    const store = makeStore();
    store.remember("bot", { sessionId: "s", engineText: "q", text: "Rich", inputId: "in", at: 1 });
    store.admitted("bot", "s", "in", "sub");
    store.remember("bot", { sessionId: "s", engineText: "q", text: "Rich", inputId: "in", at: 2 });
    expect(texts(store.hydrate("bot", "s", [user("r", "edited", "sub")]))).toEqual(["Rich"]);
    expect(
      store.remember("bot", {
        sessionId: "s",
        engineText: "different",
        text: "Replay",
        inputId: "in",
        at: 3,
      }),
    ).toBe(false);
    store.forgetPending("bot", "s", "in", "Replay");
    store.forgetPending("bot", "s", "in", "Rich");
    expect(texts(store.hydrate("bot", "s", [user("r", "q", "sub")]))).toEqual(["Rich"]);
    store.forget("bot", "s", "sub");
    expect(texts(store.hydrate("bot", "s", [user("r", "q")]))).toEqual(["q"]);
  });

  it("isolates reused input ids across sessions and restores queued messages promoted to steer", () => {
    const store = makeStore();
    store.remember("bot", {
      sessionId: "session-a",
      engineText: "Quoting A",
      text: "Rich A",
      inputId: "shared-id",
      at: 1,
    });
    store.admitted("bot", "session-a", "shared-id", "sub-a", "adm-a");
    // Session B sends different uncited text with the same input id: it must never inherit A.
    expect(
      texts(store.hydrate("bot", "session-b", [user("r-b", "Different plain text", "shared-id")])),
    ).toEqual(["Different plain text"]);
    // Cancelling in session B never forgets session A's citation.
    store.forget("bot", "session-b", "shared-id");
    expect(texts(store.hydrate("bot", "session-a", [user("r-a", "Quoting A", "sub-a")]))).toEqual([
      "Rich A",
    ]);
    // Promoting a queued citation to steer lets the steer transcript row hydrate without submissionId.
    store.markSteered("bot", "session-a", "adm-a");
    const wrapped =
      "\n\n[OUT-OF-BAND USER MESSAGE — direct]\nQuoting A\n[/OUT-OF-BAND USER MESSAGE]";
    expect(texts(store.hydrate("bot", "session-a", [user("r-steer", wrapped)]))).toEqual([
      "\n\n[OUT-OF-BAND USER MESSAGE — direct]\nRich A\n[/OUT-OF-BAND USER MESSAGE]",
    ]);
  });
});
