import { RuntimeRequestId, type PaClarifyAnswer, type PaPendingRequest } from "@t3tools/contracts";

import {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
  type PendingUserInputQuestion,
} from "../state/pendingUserInput.ts";
import type { ThreadPendingUserInput } from "../state/threadRequests.ts";

/** A clarify request's draft, per question, in Code's pending-user-input shape. */
export type PaClarifyDrafts = Readonly<Record<string, PendingUserInputDraftAnswer>>;

type PaQuestion = NonNullable<PaPendingRequest["questions"]>[number];

const same = (left: string | undefined, right: string | undefined) =>
  left !== undefined &&
  right !== undefined &&
  left.replace(/\s+/g, " ").trim().toLowerCase() ===
    right.replace(/\s+/g, " ").trim().toLowerCase();

/** The question as Code's answer logic reads it: options are labels, a typed answer is allowed. */
function paClarifyQuestion(question: PaQuestion): PendingUserInputQuestion {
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

/** A clarify request as Code's question panel reads it; `header` names a question when the request has no title. */
export function paPendingUserInput(
  request: PaPendingRequest,
  header: (number: number) => string,
): ThreadPendingUserInput {
  const detail = paRequestDetail(request);
  return {
    requestId: RuntimeRequestId.make(request.requestId),
    createdAt: "",
    questions: (request.questions ?? []).map((question, index) => ({
      ...paClarifyQuestion(question),
      header: paRequestTitle(request) ?? header(index + 1),
      question: [detail, paClarifyPrompt(request, question)].filter(Boolean).join("\n\n"),
      options: (question.options ?? []).map((label) => ({ label, description: "" })),
      multiSelect: question.multiSelect === true,
    })),
    responseCapability: "live",
    dismissible: false,
  };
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

/**
 * The engine's approval choices, each with the weight Code gives it. Engines list the narrowest
 * answer of a kind first, so the first allow and the first deny lead and the rest are secondary.
 */
export function paApprovalChoices(request: PaPendingRequest) {
  const options = request.options ?? [];
  const decline = options.find((option) => option.intent === "deny");
  const accept = options.find((option) => option.intent !== "deny");
  return options.map((option) => ({
    id: option.id,
    label: option.label,
    role:
      option === accept
        ? ("accept" as const)
        : option === decline
          ? ("decline" as const)
          : ("more" as const),
  }));
}
