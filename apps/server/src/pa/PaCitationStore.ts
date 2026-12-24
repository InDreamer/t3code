// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";

import type { PaMessage } from "@t3tools/contracts";
import { expandPaCitationsForEngine } from "@t3tools/shared/paCitations";
import * as Schema from "effect/Schema";

import { HERMES_STEER_MARKER } from "./adapters/hermes/HermesNormalizers.ts";

const CitedMessage = Schema.Struct({
  sessionId: Schema.String,
  /** Digest of the trimmed text the engine stored for this message. */
  digest: Schema.String,
  /** The draft as sent, with its `t3-citation:` links. */
  text: Schema.String,
  inputId: Schema.optionalKey(Schema.String),
  submissionId: Schema.optionalKey(Schema.String),
  admissionId: Schema.optionalKey(Schema.String),
  steer: Schema.optionalKey(Schema.Literal(true)),
  at: Schema.Finite,
});
type CitedMessage = typeof CitedMessage.Type;

const StoreFile = Schema.Struct({
  version: Schema.Literal(1),
  bots: Schema.Record(Schema.String, Schema.Array(CitedMessage)),
});
type StoreFile = typeof StoreFile.Type;
const decodeStoreFile = Schema.decodeUnknownOption(StoreFile);

/** Per Bot; the oldest cited message falls back to the engine's plain quotes. */
const MAX_CITED_MESSAGES_PER_BOT = 512;

const digest = (text: string) =>
  NodeCrypto.createHash("sha256").update(text.trim()).digest("base64url");

/** One record, or several that restore the same text; otherwise the row keeps its plain quote. */
const unambiguous = (candidates: ReadonlyArray<CitedMessage>) =>
  candidates.length > 0 && candidates.every((entry) => entry.text === candidates[0]!.text)
    ? candidates[0]
    : undefined;

function restoreCombinedSteer(body: string, expansions: ReadonlyMap<string, string>): string {
  // Hermes joins whole steers with a newline. Match against the original body so one
  // replacement cannot become the input to another.
  const framed = `\n${body}\n`;
  const matches: Array<{ start: number; end: number; text: string }> = [];
  for (const [text, plain] of expansions) {
    const needle = `\n${plain}\n`;
    const start = framed.indexOf(needle);
    if (start !== -1 && framed.indexOf(needle, start + 1) === -1)
      matches.push({ start, end: start + plain.length, text });
  }
  matches.sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let cursor = 0;
  let previousEnd = 0;
  for (const [index, match] of matches.entries()) {
    // Overlapping drafts (including different links for the same quote) have no unique source.
    if (match.start >= previousEnd && (matches[index + 1]?.start ?? Infinity) >= match.end) {
      parts.push(body.slice(cursor, match.start), match.text);
      cursor = match.end;
    }
    previousEnd = Math.max(previousEnd, match.end);
  }
  return parts.length ? parts.join("") + body.slice(cursor) : body;
}

/**
 * The engine owns the transcript and stores only plain quotes, so the rich user message a client
 * sent is kept here and restored on every read of that row. A row's submission id is its identity;
 * the text digest only finds a record no other row can claim.
 */
export class PaCitationStore {
  private readonly filePath: string;
  private cache: StoreFile | null = null;

  constructor(stateDir: string) {
    this.filePath = NodePath.join(stateDir, "pa-citations.json");
  }

  private load(): StoreFile {
    if (this.cache) return this.cache;
    let raw: unknown = undefined;
    try {
      raw = JSON.parse(NodeFS.readFileSync(this.filePath, "utf8"));
    } catch {
      raw = undefined;
    }
    const decoded = decodeStoreFile(raw);
    this.cache = decoded._tag === "Some" ? decoded.value : { version: 1, bots: {} };
    return this.cache;
  }

  private persist(data: StoreFile): void {
    NodeFS.mkdirSync(NodePath.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${NodeCrypto.randomUUID()}.tmp`;
    try {
      NodeFS.writeFileSync(tmpPath, `${JSON.stringify(data)}\n`, "utf8");
      NodeFS.renameSync(tmpPath, this.filePath);
      this.cache = data;
    } catch (error) {
      NodeFS.rmSync(tmpPath, { force: true });
      throw error;
    }
  }

  private write(botId: string, update: (rows: ReadonlyArray<CitedMessage>) => CitedMessage[]) {
    const data = this.load();
    const rows = update(data.bots[botId] ?? []).slice(-MAX_CITED_MESSAGES_PER_BOT);
    this.persist({ version: 1, bots: { ...data.bots, [botId]: rows } });
  }

  /** The first draft owns its input id, even if a conflicting replay reaches the engine. */
  remember(
    botId: string,
    input: {
      readonly sessionId: string;
      readonly engineText: string;
      readonly text: string;
      readonly inputId: string;
      readonly steer?: true;
      readonly at: number;
    },
  ): boolean {
    if (
      this.load().bots[botId]?.some(
        (entry) => entry.inputId === input.inputId && entry.sessionId === input.sessionId,
      )
    )
      return false;
    this.write(botId, (rows) => [
      ...rows,
      {
        sessionId: input.sessionId,
        digest: digest(input.engineText),
        text: input.text,
        inputId: input.inputId,
        ...(input.steer ? { steer: true } : {}),
        at: input.at,
      },
    ]);
    return true;
  }

  admitted(
    botId: string,
    sessionId: string,
    inputId: string,
    submissionId?: string,
    admissionId?: string,
  ): void {
    const matches = (entry: CitedMessage) =>
      entry.sessionId === sessionId &&
      entry.inputId === inputId &&
      ((submissionId !== undefined && !entry.submissionId) ||
        (admissionId !== undefined && !entry.admissionId));
    if (!this.load().bots[botId]?.some(matches)) return;
    this.write(botId, (rows) =>
      rows.map((entry) =>
        matches(entry)
          ? {
              ...entry,
              ...(submissionId && !entry.submissionId ? { submissionId } : {}),
              ...(admissionId && !entry.admissionId ? { admissionId } : {}),
            }
          : entry,
      ),
    );
  }

  /** A queued send promoted to steer arrives in the transcript as a steer row without a submission id. */
  markSteered(botId: string, sessionId: string, id: string): void {
    const matches = (entry: CitedMessage) =>
      entry.sessionId === sessionId &&
      !entry.steer &&
      (entry.admissionId === id || entry.submissionId === id || entry.inputId === id);
    if (!this.load().bots[botId]?.some(matches)) return;
    this.write(botId, (rows) =>
      rows.map((entry) => (matches(entry) ? { ...entry, steer: true } : entry)),
    );
  }

  forgetPending(botId: string, sessionId: string, inputId: string, text: string): void {
    const matches = (entry: CitedMessage) =>
      entry.sessionId === sessionId &&
      entry.inputId === inputId &&
      entry.text === text &&
      !entry.submissionId;
    if (this.load().bots[botId]?.some(matches))
      this.write(botId, (rows) => rows.filter((entry) => !matches(entry)));
  }

  /** A refused or cancelled send left nothing in the transcript to restore. */
  forget(botId: string, sessionId: string, id: string): void {
    const matches = (entry: CitedMessage) =>
      entry.sessionId === sessionId &&
      (entry.inputId === id || entry.submissionId === id || entry.admissionId === id);
    if (!(this.load().bots[botId] ?? []).some(matches)) return;
    this.write(botId, (rows) => rows.filter((entry) => !matches(entry)));
  }

  /** User rows the engine stored for a cited message get back their citation links. */
  hydrate(
    botId: string,
    sessionId: string,
    messages: ReadonlyArray<PaMessage>,
  ): ReadonlyArray<PaMessage> {
    const rows = this.load().bots[botId];
    if (!rows?.length || !messages.some((message) => message.role === "user")) return messages;
    const local = rows.filter((entry) => entry.sessionId === sessionId);
    const steers = local.filter((entry) => entry.steer);
    const regular = local.filter((entry) => !entry.steer);
    let expansions: Map<string, string> | undefined;
    let changed = false;
    const hydrated = messages.map((message) => {
      if (message.role !== "user" || message.rowKind !== "message") return message;
      const submissionId = message.submissionId;
      let text: string | undefined;
      if (submissionId !== undefined) {
        const identity = rows.filter(
          (entry) =>
            !entry.steer && (entry.submissionId === submissionId || entry.inputId === submissionId),
        );
        const sameSession = identity.filter((entry) => entry.sessionId === sessionId);
        // Compression may move an identified submission to a new session, but an independent
        // session reusing an input id must never inherit another conversation's draft.
        const crossSession =
          sameSession.length === 0
            ? identity.filter((entry) => entry.digest === digest(message.text))
            : [];
        text = unambiguous(sameSession.length ? sameSession : crossSession)?.text;
      } else {
        const wrapper = HERMES_STEER_MARKER.exec(message.text);
        const body = wrapper?.[2] ?? message.text;
        const steer = message.steer === true || wrapper !== null;
        const candidates = steer ? steers : regular;
        const textDigest = digest(body);
        const whole = candidates.filter((entry) => entry.digest === textDigest);
        text = unambiguous(whole)?.text;
        if (steer && !whole.length && steers.length && body.includes("\n")) {
          expansions ??= new Map(
            steers.map(({ text }) => [text, expandPaCitationsForEngine(text)]),
          );
          text = restoreCombinedSteer(body, expansions);
        }
        if (wrapper && text !== undefined) text = wrapper[1] + text + wrapper[3];
      }
      if (text === undefined || text === message.text) return message;
      changed = true;
      return { ...message, text };
    });
    return changed ? hydrated : messages;
  }
}
