import {
  PA_MESSAGE_MAX_CHARS,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type AssistantCitation,
} from "@t3tools/contracts";

import { collectAssistantCitations } from "./assistantCitations.ts";

const PA_CITATION_THREAD_PREFIX = "pa/";

/**
 * PA citations reuse Code's `AssistantCitation`: the Bot session stands in for the thread, so
 * composer chips and parsing work unchanged. This id never names a Code thread.
 */
export function paCitationThreadId(botId: string, sessionId: string): string {
  return `${PA_CITATION_THREAD_PREFIX}${encodeURIComponent(botId)}/${encodeURIComponent(sessionId)}`;
}

export function parsePaCitationThreadId(
  threadId: string,
): { readonly botId: string; readonly sessionId: string } | null {
  if (!threadId.startsWith(PA_CITATION_THREAD_PREFIX)) return null;
  const parts = threadId.slice(PA_CITATION_THREAD_PREFIX.length).split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    return { botId: decodeURIComponent(parts[0]), sessionId: decodeURIComponent(parts[1]) };
  } catch {
    return null;
  }
}

export function isPaCitation(citation: Pick<AssistantCitation, "threadId">): boolean {
  return parsePaCitationThreadId(citation.threadId) !== null;
}

function quoteLines(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line.trimEnd()}` : ">"))
    .join("\n");
}

/**
 * The engine keeps its own transcript, readable in its CLI and chat platforms, so a cited message
 * reaches it as plain Markdown quotes instead of `t3-citation:` links.
 */
export function expandPaCitationsForEngine(text: string): string {
  const matches = collectAssistantCitations(text);
  if (matches.length === 0) return text;
  const parts: string[] = [];
  let cursor = 0;
  for (const match of matches) {
    parts.push(text.slice(cursor, match.start).trim());
    const { comment } = match.citation;
    parts.push(
      [
        "Quoting your earlier reply:",
        quoteLines(match.citation.text),
        ...(comment?.trim() ? [`My note on this quote: ${comment.trim()}`] : []),
      ].join("\n"),
    );
    cursor = match.end;
  }
  parts.push(text.slice(cursor).trim());
  return parts.filter(Boolean).join("\n\n");
}

/**
 * A PA draft fits when the wire takes its raw text, links included, and the engine takes the
 * plain quotes those links expand into.
 */
export function fitsPaMessageLimits(text: string): boolean {
  return (
    text.length <= PROVIDER_SEND_TURN_MAX_INPUT_CHARS &&
    expandPaCitationsForEngine(text).length <= PA_MESSAGE_MAX_CHARS
  );
}
