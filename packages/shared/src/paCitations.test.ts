import { EnvironmentId, MessageId, ThreadId, type AssistantCitation } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { serializeAssistantCitation } from "./assistantCitations.ts";
import {
  expandPaCitationsForEngine,
  fitsPaMessageLimits,
  isPaCitation,
  paCitationThreadId,
  parsePaCitationThreadId,
} from "./paCitations.ts";

const citation = (text: string, comment?: string): AssistantCitation => ({
  version: 1,
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make(paCitationThreadId("hermes:main", "session/1")),
  messageId: MessageId.make("row-7"),
  text,
  start: 0,
  end: text.length,
  prefix: "",
  suffix: "",
  ...(comment ? { comment } : {}),
});

it("round-trips a Bot session through the citation thread id", () => {
  const threadId = paCitationThreadId("hermes:main", "session/1");
  expect(parsePaCitationThreadId(threadId)).toEqual({
    botId: "hermes:main",
    sessionId: "session/1",
  });
  expect(isPaCitation({ threadId: ThreadId.make(threadId) })).toBe(true);
  expect(parsePaCitationThreadId("thread-1")).toBeNull();
  expect(parsePaCitationThreadId("pa/only")).toBeNull();
});

it("sends quotes to the engine as readable Markdown without citation links", () => {
  const prompt = `Why is this?\n${serializeAssistantCitation(
    citation("Line one\nLine two", "Explain"),
  )} and ${serializeAssistantCitation(citation("Second"))}`;
  const expanded = expandPaCitationsForEngine(prompt);
  expect(expanded).not.toContain("t3-citation:");
  expect(expanded).toBe(
    [
      "Why is this?",
      "Quoting your earlier reply:\n> Line one\n> Line two\nMy note on this quote: Explain",
      "and",
      "Quoting your earlier reply:\n> Second",
    ].join("\n\n"),
  );
  expect(expandPaCitationsForEngine("plain text")).toBe("plain text");
});

it("checks a PA draft against both the raw wire limit and its expanded quotes", () => {
  expect(fitsPaMessageLimits("x".repeat(64_000))).toBe(true);
  expect(fitsPaMessageLimits("x".repeat(64_001))).toBe(false);
  const link = serializeAssistantCitation(citation("q".repeat(8_000)));
  const draft = `${"x".repeat(56_000)} ${link}`;
  expect(draft.length).toBeLessThan(120_000);
  expect(expandPaCitationsForEngine(draft).length).toBeGreaterThan(64_000);
  expect(fitsPaMessageLimits(draft)).toBe(false);
  expect(fitsPaMessageLimits(`hi ${link}`)).toBe(true);
  const encoded = serializeAssistantCitation(citation("語".repeat(8_000)));
  const wireOverflow = `${encoded} ${encoded}`;
  expect(wireOverflow.length).toBeGreaterThan(120_000);
  expect(expandPaCitationsForEngine(wireOverflow).length).toBeLessThan(64_000);
  expect(fitsPaMessageLimits(wireOverflow)).toBe(false);
});
