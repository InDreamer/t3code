import {
  buildPaClarifyAnswers,
  paClarifyPrompt,
  paClarifyQuestion,
  paRequestDetail,
  paRequestTitle,
  type PaClarifyDrafts,
} from "@t3tools/client-runtime/pa/requests";
import {
  isPendingUserInputOptionSelected,
  resolvePendingUserInputAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { PaPendingRequest } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, MessageCircleQuestionIcon, SquareIcon, TerminalIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { isEditableFocused } from "~/lib/editableFocus";
import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";

/** A request card whose header and actions stay put while only its body scrolls. */
export const PA_REQUEST_CARD =
  "flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-border/80 bg-card/95 shadow-sm backdrop-blur-md";
export const PA_REQUEST_BODY =
  "min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain px-3.5 pb-3";
export const PA_REQUEST_FOOTER =
  "flex shrink-0 flex-wrap items-center justify-end gap-1.5 border-t border-border/50 px-3.5 py-2.5";

function RequestHeader({
  icon,
  title,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2 px-3.5 pt-3 pb-2 text-sm font-medium text-foreground">
      {icon}
      <span className="min-w-0 flex-1 break-words">{title}</span>
      {children}
    </div>
  );
}

export function PaRequestCommand({ command }: { readonly command: string }) {
  const gt = useGT();
  return (
    <div className="relative rounded-lg border border-border/60 bg-muted/40 px-3 py-2">
      <div className="flex items-start justify-between gap-2">
        <pre className="flex-1 whitespace-pre-wrap break-words font-mono text-xs leading-5 text-foreground select-text">
          {command}
        </pre>
        <MessageCopyButton text={command} label={gt("Copy command")} variant="ghost" />
      </div>
    </div>
  );
}

export function PaApprovalRequest({
  req,
  responding,
  className,
  onRespond,
}: {
  readonly req: PaPendingRequest;
  readonly responding: boolean;
  readonly className?: string;
  readonly onRespond: (decision: string) => void;
}) {
  const gt = useGT();
  const detail = paRequestDetail(req);
  return (
    <div className={cn(PA_REQUEST_CARD, className)} data-pa-request="approval">
      <RequestHeader
        icon={<TerminalIcon className="size-4 shrink-0 text-warning" />}
        title={req.title || gt("Approval required")}
      />
      {detail || req.command ? (
        <div className={PA_REQUEST_BODY}>
          {detail ? (
            <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
              {detail}
            </p>
          ) : null}
          {req.command ? <PaRequestCommand command={req.command} /> : null}
        </div>
      ) : null}
      <div className={PA_REQUEST_FOOTER}>
        {(req.options ?? []).map((option, index) => (
          <Button
            key={option.id}
            type="button"
            size="xs"
            variant={option.intent === "deny" ? "outline" : index === 0 ? "default" : "secondary"}
            disabled={responding}
            onClick={() => onRespond(option.id)}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

// Drawn like ui/radio-group: a real Radio would add arrow-key selection that trips auto-advance.
function OptionRadio({ checked }: { readonly checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-foreground/55 bg-background dark:bg-input/32",
        checked ? "shadow-none" : "shadow-xs/5",
      )}
    >
      {checked ? (
        <span className="-inset-px absolute flex items-center justify-center rounded-full bg-primary before:size-1.5 before:rounded-full before:bg-primary-foreground" />
      ) : null}
    </span>
  );
}

/**
 * The engine's questions one at a time, like Code's pending-input banner: an option or a typed
 * answer per question, digits pick an option while nothing editable has focus.
 */
export function PaClarifyRequest({
  req,
  responding,
  drafts,
  className,
  canInterrupt,
  onDraftChange,
  onSubmit,
  onInterrupt,
}: {
  readonly req: PaPendingRequest;
  readonly responding: boolean;
  readonly drafts: PaClarifyDrafts;
  readonly className?: string;
  readonly canInterrupt: boolean;
  readonly onDraftChange: (questionId: string, draft: PendingUserInputDraftAnswer) => void;
  readonly onSubmit: () => void;
  readonly onInterrupt: () => void;
}) {
  const gt = useGT();
  const questions = req.questions ?? [];
  const [index, setIndex] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const advanceTimer = useRef<number | null>(null);
  const questionIndex = Math.min(index, Math.max(0, questions.length - 1));
  const question = questions[questionIndex];
  const detail = paRequestDetail(req);
  const shape = question ? paClarifyQuestion(question) : null;
  const draft = question ? drafts[question.id] : undefined;
  const answered = shape ? resolvePendingUserInputAnswer(shape, draft) !== null : false;
  const complete = buildPaClarifyAnswers(req, drafts) !== null;
  const isLast = questionIndex >= questions.length - 1;
  const title = paRequestTitle(req) ?? gt("User input needed");

  const clearAdvance = () => {
    if (advanceTimer.current === null) return;
    window.clearTimeout(advanceTimer.current);
    advanceTimer.current = null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pending auto-advance must not fire after the card unmounts
  useEffect(
    () => () => {
      if (advanceTimer.current !== null) window.clearTimeout(advanceTimer.current);
    },
    [],
  );

  const next = () => {
    clearAdvance();
    if (responding) return;
    if (!isLast) {
      if (answered) setIndex(questionIndex + 1);
      return;
    }
    if (complete) onSubmit();
  };

  const pick = (label: string) => {
    if (!question || !shape || responding) return;
    onDraftChange(question.id, togglePendingUserInputOptionSelection(shape, draft, label));
    if (shape.multiSelect || isLast) return;
    clearAdvance();
    advanceTimer.current = window.setTimeout(() => {
      advanceTimer.current = null;
      setIndex((current) => Math.min(current + 1, questions.length - 1));
    }, 200);
  };
  const pickFromShortcut = useEffectEvent(pick);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for 1–9 on the document while an option question is answerable
  useEffect(() => {
    if (!question?.options?.length || responding || collapsed) return;
    const options = question.options;
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableFocused(event.target)) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest('[role="dialog"], [role="menu"], [data-slot$="popup"]')
      )
        return;
      const digit = Number.parseInt(event.key, 10);
      if (Number.isNaN(digit) || digit < 1 || digit > Math.min(9, options.length)) return;
      event.preventDefault();
      pickFromShortcut(options[digit - 1]!);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [question, responding, collapsed]);

  const prompt = question ? paClarifyPrompt(req, question) : "";
  return (
    <div
      className={cn(PA_REQUEST_CARD, className)}
      data-pa-request="clarify"
      data-collapsed={collapsed || undefined}
    >
      <div className="flex shrink-0 items-center gap-1 px-1.5 py-1">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-xl px-2 py-1.5 text-left text-sm outline-none hover:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <MessageCircleQuestionIcon className="size-4 shrink-0 text-info" />
          <span
            className={cn(
              "min-w-0 font-medium text-foreground",
              collapsed ? "max-w-1/2 shrink-0 truncate" : "flex-1 break-words",
            )}
          >
            {title}
          </span>
          {collapsed ? (
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{prompt}</span>
          ) : null}
          {questions.length > 1 ? (
            <span className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
              {questionIndex + 1}/{questions.length}
            </span>
          ) : null}
          <ChevronDownIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              collapsed && "rotate-180",
            )}
          />
        </button>
        {canInterrupt ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-destructive"
            aria-label={gt("Stop generating")}
            title={gt("Stop generating")}
            onClick={onInterrupt}
          >
            <SquareIcon className="size-3 fill-current" />
          </Button>
        ) : null}
      </div>
      {collapsed ? null : (
        <>
          {question && shape ? (
            <div className={PA_REQUEST_BODY}>
              {detail ? (
                <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
                  {detail}
                </p>
              ) : null}
              <ChatMarkdown
                text={prompt}
                cwd={undefined}
                lineBreaks
                className="text-foreground/85"
              />
              {question.options?.length ? (
                <div className="-mx-1.5" role="group" aria-label={prompt}>
                  {question.options.map((option, optionIndex) => {
                    const selected = isPendingUserInputOptionSelected(shape, draft, option);
                    return (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={selected}
                        disabled={responding}
                        onClick={() => pick(option)}
                        className={cn(
                          "flex w-full items-start gap-2.5 rounded-md px-1.5 py-1.5 text-left outline-none transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/25 disabled:cursor-not-allowed disabled:opacity-50",
                          selected
                            ? "bg-primary/8 text-foreground"
                            : "text-foreground/75 hover:bg-muted/40",
                        )}
                      >
                        <span className="flex h-5 shrink-0 items-center">
                          {shape.multiSelect ? (
                            <CheckboxMark checked={selected} variant="contrast" />
                          ) : (
                            <OptionRadio checked={selected} />
                          )}
                        </span>
                        <span className="min-w-0 flex-1 break-words text-sm font-medium">
                          {option}
                        </span>
                        {optionIndex < 9 ? (
                          <span className="flex h-5 w-6 shrink-0 items-center justify-center max-sm:hidden">
                            <Kbd>{optionIndex + 1}</Kbd>
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <Input
                size="sm"
                aria-label={gt("Custom answer")}
                placeholder={
                  question.options?.length
                    ? gt("Or type a custom answer…")
                    : gt("Type your answer…")
                }
                disabled={responding}
                maxLength={16000}
                value={draft?.customAnswer ?? ""}
                onChange={(event) =>
                  onDraftChange(
                    question.id,
                    setPendingUserInputCustomAnswer(shape, draft, event.target.value),
                  )
                }
                onKeyDown={(event) => {
                  if (
                    event.key !== "Enter" ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229
                  )
                    return;
                  event.preventDefault();
                  next();
                }}
              />
            </div>
          ) : null}
          <div className={PA_REQUEST_FOOTER}>
            {questionIndex > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={responding}
                onClick={() => {
                  clearAdvance();
                  setIndex(questionIndex - 1);
                }}
              >
                <T>Back</T>
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              className="max-sm:flex-1"
              disabled={responding || (isLast ? !complete : !answered)}
              onClick={next}
            >
              {isLast ? <T>Submit answers</T> : <T>Next</T>}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
