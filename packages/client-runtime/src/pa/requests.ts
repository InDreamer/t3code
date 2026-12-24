import type { PaClarifyAnswer, PaPendingRequest } from "@t3tools/contracts";

import {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
  type PendingUserInputQuestion,
} from "../state/pendingUserInput.ts";

/** A clarify request's draft, per question, in Code's pending-user-input shape. */
export type PaClarifyDrafts = Readonly<Record<string, PendingUserInputDraftAnswer>>;

type PaQuestion = NonNullable<PaPendingRequest["questions"]>[number];

const same = (left: string | undefined, right: string | undefined) =>
  left !== undefined &&
  right !== undefined &&
  left.replace(/\s+/g, " ").trim().toLowerCase() ===
    right.replace(/\s+/g, " ").trim().toLowerCase();

/** The question as Code's answer logic reads it: options are labels, a typed answer is allowed. */
export function paClarifyQuestion(question: PaQuestion): PendingUserInputQuestion {
  return {
    id: question.id,
    options: (question.options ?? []).map((label) => ({ label })),
    multiSelect: question.multiSelect === true,
  };
}

/** A question's text, falling back to the request's detail when the engine sent only that. */
export function paClarifyPrompt(request: PaPendingRequest, question: PaQuestion): string {
  return question.prompt.trim() || request.detail.trim() || request.title.trim();
}

/** The request's detail unless it only repeats its title, command or a question. */
export function paRequestDetail(request: PaPendingRequest): string | null {
  const detail = request.detail.trim();
  if (!detail) return null;
  if (same(detail, request.title) || same(detail, request.command)) return null;
  const questions = request.questions ?? [];
  if (questions.some((question) => same(detail, paClarifyPrompt(request, question)))) return null;
  return detail;
}

/** The request's title unless it only repeats a question, which the card already shows. */
export function paRequestTitle(request: PaPendingRequest): string | null {
  const title = request.title.trim();
  if (!title) return null;
  const questions = request.questions ?? [];
  return questions.some((question) => same(title, paClarifyPrompt(request, question)))
    ? null
    : title;
}

/** Answers keyed by question id, or null while a question is unanswered. */
export function buildPaClarifyAnswers(
  request: PaPendingRequest,
  drafts: PaClarifyDrafts | undefined,
): Record<string, PaClarifyAnswer> | null {
  return buildPendingUserInputAnswers((request.questions ?? []).map(paClarifyQuestion), {
    ...drafts,
  });
}
