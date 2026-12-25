import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { useLayoutEffect, useId, useRef, useState, type RefObject } from "react";

import { useSoftwareKeyboardOpen } from "../../hooks/useSoftwareKeyboardOpen";
import { cn } from "../../lib/utils";
import {
  collapseExpandedComposerCursor,
  composerRequiresModifier,
  composerSubmissionIntentForKey,
  extendReplacementRangeForTrailingSpace,
  formatAssistantCitationForComposer,
  replaceTextRange,
} from "../../composer-logic";
import {
  listContinuationForEnter,
  listIndentForTab,
  listOutdentForTab,
  type ComposerListEdit,
} from "../../composer-list-continuation";
import { isElectron } from "../../env";
import { useClientSettings } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import { derivePendingUserInputProgress } from "../../pendingUserInput";
import { primaryServerKeybindingsAtom } from "../../state/server";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "../composerContextPresentation";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { ComposerBanner } from "../chat/ComposerBanner";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { ComposerPrimaryActions } from "../chat/ComposerPrimaryActions";
import { ComposerPromptLengthValidation } from "../chat/ComposerPromptLengthValidation";
import { ComposerSurface } from "../chat/ComposerSurface";
import { DeferredComposerCommandMenuLayer } from "../chat/ComposerCommandMenuLayer";
import { composerSuggestionOptionId } from "../chat/ComposerCommandMenu";
import {
  ComposerAttachInput,
  ComposerAttachButton,
  ComposerAttachmentMediaRow,
  ComposerAttachmentFileList,
  ComposerFilePreviewDialog,
} from "../chat/ComposerAttachmentStrip";
import { ComposerSpeechButton, ComposerSpeechRecordingPill } from "../chat/ComposerSpeechButton";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import {
  clipboardHtmlImageContent,
  shouldHandleComposerAttachmentPaste,
} from "../chat/composerAttachmentFiles";
import { useTheme } from "../../hooks/useTheme";
import { usePaAttachments } from "./usePaAttachments";
import {
  isCompletePaSlashCommand,
  parsePaClientSlashAction,
  rankPaSlashCommands,
} from "@t3tools/client-runtime/pa/slash";
import { paPendingUserInput, type PaClarifyDrafts } from "@t3tools/client-runtime/pa/requests";
import {
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type {
  AssistantCitation,
  EnvironmentId,
  PaAttachment,
  PaBotSummary,
  PaCapabilities,
  PaPendingRequest,
  PaSlashCommand,
} from "@t3tools/contracts";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts";
import {
  PA_MESSAGE_TOO_LONG,
  resolvePaComposerSendMode,
} from "@t3tools/client-runtime/pa/composer";
import { fitsPaMessageLimits } from "@t3tools/shared/paCitations";
import { PaModelPicker } from "./PaModelPicker";
import { PaSlashCommandMenu } from "./PaSlashCommandMenu";
import { VoiceInputSetup } from "../chat/VoiceInputSetup";
import { useDictationSubmissionShortcut } from "../../speech/useDictationSubmissionShortcut";
import { SpeechTextField, type TextFieldSpeech } from "../../speech/useTextFieldSpeech";

/** Puts a quote of one of the session's replies at the caret, opening its comment editor. */
export type PaComposerCite = (
  citation: AssistantCitation,
  sourceAnchor: AssistantCitationSourceAnchor,
) => boolean;

type PaComposerProps = {
  readonly environmentId: EnvironmentId | null;
  readonly bot: PaBotSummary;
  readonly capabilities: PaCapabilities | null;
  readonly sessionId: string | null;
  readonly sessionModel: string | null;
  readonly draft: string;
  /** Any session in the pane holds unsent text that navigating away from Bots would discard. */
  readonly hasPaneDraft?: boolean | undefined;
  readonly onDraftChange: (value: string) => void;
  readonly running: boolean;
  /** Names the running turn, so a stop asked of one never carries over to the next. */
  readonly turnKey: string | null;
  readonly sending: boolean;
  readonly canOperate: boolean;
  readonly connected: boolean;
  readonly disabled: boolean;
  readonly slashCommands: ReadonlyArray<PaSlashCommand>;
  readonly openRequests: ReadonlyArray<PaPendingRequest>;
  readonly respondingIds: ReadonlySet<string>;
  readonly canSelectModel: boolean;
  readonly clarifyDrafts: Readonly<Record<string, PaClarifyDrafts>>;
  readonly onClarifyDraftChange: (
    requestId: string,
    questionId: string,
    draft: PendingUserInputDraftAnswer,
  ) => void;
  readonly onSubmitAnswers: (req: PaPendingRequest) => void;
  /** `queued`: the draft waits behind the running turn. */
  readonly onSend: (options: {
    readonly queued: boolean;
    readonly attachments: ReadonlyArray<PaAttachment>;
    /** The draft as dictation just finished it, newer than the `draft` this render saw. */
    readonly textOverride?: string | undefined;
  }) => Promise<boolean | undefined>;
  /** Hands the draft to the running turn; `textOverride` as in `onSend`. */
  readonly onSteer: (textOverride?: string) => void;
  readonly onInterrupt: () => void;
  readonly modelPickerOpen: boolean;
  readonly onModelPickerOpenChange: (open: boolean) => void;
  readonly modelQuery: string;
  readonly onModelQueryChange: (value: string) => void;
  readonly liveReasoningEffort?: string | null | undefined;
  readonly modelRefreshVersion?: number | undefined;
  readonly onReasoningChanged?: ((effort: string) => void) | undefined;
  readonly onModelChanged: (model: string, sessionId: string | null) => void;
  /** Set while mounted: the pane's selection toolbar cites into this draft. */
  readonly citeRef?: RefObject<PaComposerCite | null> | undefined;
};

/** Answers past this never fit the wire; see `PaClarifyAnswer`. */
const MAX_ANSWER_LENGTH = 16_000;

export function PaComposer(props: PaComposerProps) {
  const gt = useGT();
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const fieldRef = useRef<HTMLDivElement | null>(null);
  const { environmentId, sessionId } = props;
  const uploads = usePaAttachments(environmentId, props.capabilities?.attachments);

  // A question borrows the composer for its typed answer; the message draft waits behind it.
  const request = props.openRequests.find((item) => item.kind === "clarify") ?? null;
  const [questionPosition, setQuestionPosition] = useState({ requestId: "", index: 0 });
  const pendingInput = request ? paPendingUserInput(request, () => gt("User input needed")) : null;
  const answers = request ? (props.clarifyDrafts[request.requestId] ?? {}) : {};
  const readProgress = (drafts: PaClarifyDrafts) =>
    derivePendingUserInputProgress(
      pendingInput?.questions ?? [],
      { ...drafts },
      questionPosition.requestId === request?.requestId ? questionPosition.index : 0,
    );
  const progress = readProgress(answers);
  const question = progress.activeQuestion;
  const responding =
    request !== null && (props.disabled || props.respondingIds.has(request.requestId));

  const withCustomAnswer = (text: string): PaClarifyDrafts =>
    question
      ? {
          ...answers,
          [question.id]: setPendingUserInputCustomAnswer(question, answers[question.id], text),
        }
      : answers;
  const moveToQuestion = (index: number) => {
    if (request) setQuestionPosition({ requestId: request.requestId, index });
  };
  const answer: PaComposerAnswer | null =
    request && pendingInput
      ? {
          pendingInput,
          answers,
          progress,
          responding,
          tooLong: progress.customAnswer.length > MAX_ANSWER_LENGTH,
          toggleOption: (questionId, option) => {
            const target = pendingInput.questions.find((item) => item.id === questionId);
            if (!target) return;
            props.onClarifyDraftChange(
              request.requestId,
              questionId,
              togglePendingUserInputOptionSelection(target, answers[questionId], option),
            );
          },
          advance: (finalText) => {
            const latest =
              finalText === undefined ? progress : readProgress(withCustomAnswer(finalText));
            if (responding || latest.customAnswer.length > MAX_ANSWER_LENGTH) return;
            if (!latest.isLastQuestion) {
              if (latest.canAdvance) moveToQuestion(latest.questionIndex + 1);
            } else if (latest.isComplete) props.onSubmitAnswers(request);
          },
          previous: () => moveToQuestion(Math.max(0, progress.questionIndex - 1)),
        }
      : null;

  const literalText = question !== null;
  const field = {
    key: JSON.stringify([
      "pa",
      environmentId,
      props.bot.botId,
      sessionId,
      ...(request && question ? [request.requestId, question.id] : []),
    ]),
    text: question ? progress.customAnswer : props.draft,
    onChange: (text: string) => {
      if (request && question) {
        props.onClarifyDraftChange(
          request.requestId,
          question.id,
          setPendingUserInputCustomAnswer(question, answers[question.id], text),
        );
      } else props.onDraftChange(text);
    },
  };
  const cursorAtEnd = () =>
    collapseExpandedComposerCursor(field.text, field.text.length, literalText, true);
  const [caret, setCaret] = useState(() => ({ key: field.key, cursor: cursorAtEnd() }));
  if (caret.key !== field.key) setCaret({ key: field.key, cursor: cursorAtEnd() });

  const hasUnsentContent =
    props.hasPaneDraft === true || props.draft.trim().length > 0 || uploads.items.length > 0;
  const view = {
    ...props,
    draft: field.text,
    onDraftChange: field.onChange,
    draftKey: field.key,
    answer,
    literalText,
    editorRef,
    fieldRef,
    cursor: caret.cursor,
    setCursor: (cursor: number) => setCaret({ key: field.key, cursor }),
    uploads,
    allowVoiceSettingsNavigation: !hasUnsentContent,
  };
  // The pane keys this composer by environment and session, so this branch never flips in place.
  if (!environmentId || !sessionId) return <PaComposerView {...view} speech={null} />;
  return (
    <SpeechTextField
      environmentId={environmentId}
      ownerKey={field.key}
      label={props.bot.name}
      text={field.text}
      textareaRef={fieldRef}
      selection={{
        read: () => {
          const fallback = field.text.length;
          return editorRef.current?.readSelectionRange() ?? { start: fallback, end: fallback };
        },
        restore: (text, selection) => {
          const next = collapseExpandedComposerCursor(text, selection.start, literalText, true);
          view.setCursor(next);
          window.requestAnimationFrame(() => editorRef.current?.focusAt(next));
        },
      }}
      onTextChange={field.onChange}
      disabled={props.disabled || props.sending || responding}
      modelPickerOpen={props.modelPickerOpen}
      // Navigating to Voice settings unmounts the Bots route; only offer it when nothing would be lost.
      offerSetup={!hasUnsentContent}
    >
      {(speech) => <PaComposerView {...view} speech={speech} />}
    </SpeechTextField>
  );
}

/** The question the composer is answering, in the shape Code's question panel reads. */
interface PaComposerAnswer {
  readonly pendingInput: ReturnType<typeof paPendingUserInput>;
  readonly answers: PaClarifyDrafts;
  readonly progress: ReturnType<typeof derivePendingUserInputProgress>;
  readonly responding: boolean;
  readonly tooLong: boolean;
  readonly toggleOption: (questionId: string, option: string) => void;
  /** Goes to the next question or submits; `finalText` is dictation this render has not seen. */
  readonly advance: (finalText?: string) => void;
  readonly previous: () => void;
}

function PaComposerView({
  environmentId,
  bot,
  capabilities,
  sessionId,
  sessionModel,
  draft,
  draftKey,
  onDraftChange,
  running,
  turnKey,
  sending,
  canOperate,
  connected,
  disabled,
  slashCommands,
  openRequests,
  canSelectModel,
  answer,
  literalText,
  onSend,
  onSteer,
  onInterrupt,
  modelPickerOpen,
  onModelPickerOpenChange,
  modelQuery,
  onModelQueryChange,
  liveReasoningEffort,
  modelRefreshVersion,
  onReasoningChanged,
  onModelChanged,
  citeRef,
  editorRef,
  fieldRef,
  cursor,
  setCursor,
  uploads,
  allowVoiceSettingsNavigation,
  speech,
}: PaComposerProps & {
  readonly draftKey: string;
  readonly answer: PaComposerAnswer | null;
  /** A typed answer is plain text: no quotes, commands or list editing. */
  readonly literalText: boolean;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly fieldRef: RefObject<HTMLDivElement | null>;
  readonly cursor: number;
  readonly setCursor: (cursor: number) => void;
  readonly uploads: ReturnType<typeof usePaAttachments>;
  readonly allowVoiceSettingsNavigation: boolean;
  /** Null until the composer has an environment and a session to dictate into. */
  readonly speech: TextFieldSpeech | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const formRef = useRef<HTMLFormElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const followUpBehavior = useClientSettings((settings) => settings.followUpBehavior);
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const richTextEnabled = useClientSettings((settings) => settings.composerRichTextEnabled);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const voiceInputActive = speech?.blocksSubmission === true;
  const voicePreparing = speech?.preparing === true;
  const freezesEditor = speech?.freezesEditor === true;
  // Phones give the dictation capsule the footer row beside the primary actions.
  const dictating = speech !== null && speech.state.phase !== "idle";
  const dictationDisabled = disabled || sending || answer?.responding === true;
  const canAttach = uploads.enabled && !disabled && !sending && !freezesEditor && answer === null;
  const hasAttachments = uploads.items.length > 0;
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const previewFile = uploads.files.find((item) => item.id === previewFileId);
  const { resolvedTheme } = useTheme();
  const maxFileBytes = capabilities?.attachments?.maxFileBytes ?? PROVIDER_SEND_TURN_MAX_FILE_BYTES;
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLDivElement | null>(null);
  const slashListId = useId();
  const keyboardOpen = useSoftwareKeyboardOpen();
  // The editor reports changes after this render's draft; async callers read the newest one.
  const draftRef = useRef(draft);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the newest committed draft for editor callbacks and dictation that run after this render
  useLayoutEffect(() => {
    draftRef.current = draft;
  });

  const slashQuery =
    answer === null &&
    !hasAttachments &&
    !freezesEditor &&
    !slashDismissed &&
    draft.startsWith("/") &&
    !/\s/.test(draft)
      ? draft.slice(1)
      : null;
  const availableCommands = canSelectModel
    ? slashCommands
    : slashCommands.filter((command) => command.handling !== "client:model-picker");
  const matchingCommands =
    slashQuery === null ? [] : rankPaSlashCommands(availableCommands, slashQuery);
  const showSlashMenu = matchingCommands.length > 0;
  const clampedSlashIndex =
    matchingCommands.length === 0 ? 0 : Math.min(slashIndex, matchingCommands.length - 1);
  const canSteer = capabilities?.execution.steer === true && !hasAttachments;
  const resolveSend = (text: string, alternateModifier: boolean) =>
    resolvePaComposerSendMode({
      running,
      draft: text,
      // Client commands (/stop, /new, /model) run at once.
      isClientCommand: !hasAttachments && parsePaClientSlashAction(text, slashCommands) !== null,
      hasOpenRequests: openRequests.length > 0,
      canQueue: capabilities?.execution.queue === true,
      canSteer,
      followUpBehavior,
      alternateModifier,
      hasAttachments,
      attachmentsBlocked: uploads.blocked,
    });
  const sendMode = resolveSend(draft, false);
  const uploadsPending = hasAttachments && uploads.blocked;
  // A draft the turn cannot take yet leaves the button to Stop.
  const hasSendableContent = voiceInputActive || sendMode !== "blocked" || uploadsPending;
  const canInterrupt = running && capabilities?.execution.interrupt !== false;
  const sendText = (text: string, alternateModifier: boolean, textOverride?: string) => {
    if (disabled || sending) return;
    const mode = resolveSend(text, alternateModifier);
    if (mode === "blocked") return;
    if (mode === "steer") {
      onSteer(textOverride);
      return;
    }
    const finish = uploads.handoff();
    void onSend({ queued: mode === "queue", attachments: uploads.ready, textOverride }).then(
      (accepted) => finish(Boolean(accepted)),
      () => finish(false),
    );
  };
  const submitAfterDictationRef = useRef<(text: string, alternate: boolean) => void>(() => {});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed send to the asynchronous dictation completion, and drops it on unmount
  useLayoutEffect(() => {
    submitAfterDictationRef.current = (text, alternate) => {
      if (answer) answer.advance(text);
      else sendText(text, alternate, text);
    };
    return () => {
      submitAfterDictationRef.current = () => {};
    };
  });
  const submit = (alternateModifier: boolean) => {
    setSlashDismissed(false);
    if (voiceInputActive) {
      if (voicePreparing || dictationDisabled || uploads.blocked) return;
      // The transcript is not in the draft yet, so the real check waits for its final text.
      speech?.submitAfterDictation((finalText) =>
        submitAfterDictationRef.current(finalText, alternateModifier),
      );
      return;
    }
    if (answer) answer.advance();
    else sendText(draftRef.current, alternateModifier);
  };
  const shortcutContext = {
    composerFocus: true,
    editableFocus: true,
    turnRunning: running,
    modelPickerOpen,
    isWeb: !isElectron,
    isDesktop: isElectron,
  };
  const submissionIntent = (event: KeyboardEvent) =>
    composerSubmissionIntentForKey({
      event,
      keybindings,
      context: shortcutContext,
      isSoftwareKeyboardOpen: keyboardOpen,
      isDraftThread: false,
      isRunning: running,
      sendShortcut,
      prompt: draftRef.current,
    });
  useDictationSubmissionShortcut({
    enabled: voiceInputActive && !voicePreparing,
    formRef,
    onKeyDown: (event) => {
      const intent = submissionIntent(event);
      if (intent !== "foreground" && intent !== "alternate") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      submit(intent === "alternate");
    },
  });

  const replaceDraft = (text: string, expandedCursor: number) => {
    const next = collapseExpandedComposerCursor(text, expandedCursor, literalText, true);
    draftRef.current = text;
    onDraftChange(text);
    setCursor(next);
    return next;
  };

  const [quoteTooLong, setQuoteTooLong] = useState(false);
  const validation =
    uploads.error ??
    (answer?.tooLong ? m(PA_MESSAGE_TOO_LONG) : null) ??
    (quoteTooLong
      ? gt(
          "This quote would make the message too long to send. Shorten the draft or select less text.",
        )
      : null);
  const cite: PaComposerCite = (citation, sourceAnchor) => {
    if (disabled || freezesEditor || answer || !editorRef.current) return false;
    const text = formatAssistantCitationForComposer(citation, citation.comment);
    const current = draftRef.current;
    const at = editorRef.current.readSnapshot().expandedCursor;
    const leadingSpace = at > 0 && !/\s/.test(current[at - 1] ?? "");
    const rangeEnd = extendReplacementRangeForTrailingSpace(current, at, text);
    const next = replaceTextRange(current, at, rangeEnd, leadingSpace ? ` ${text}` : text);
    if (!fitsPaMessageLimits(next.text)) {
      setQuoteTooLong(true);
      return false;
    }
    setQuoteTooLong(false);
    editorRef.current.requestCitationComment({
      previousValue: current,
      value: next.text,
      citationStart: at + (leadingSpace ? 1 : 0),
      sourceAnchor,
      insertedSpaces: { before: leadingSpace, after: rangeEnd === at },
    });
    replaceDraft(next.text, next.cursor);
    return true;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the pane's selection toolbar this draft's insertion point while mounted
  useLayoutEffect(() => {
    if (!citeRef) return;
    citeRef.current = cite;
    return () => {
      if (citeRef.current === cite) citeRef.current = null;
    };
  });

  const pickCommand = (command: PaSlashCommand) => {
    setSlashIndex(0);
    // Opening the picker has no side effect, so it runs on pick; every other command only completes.
    if (
      command.handling === "client:model-picker" &&
      canSelectModel &&
      capabilities?.models.supported
    ) {
      replaceDraft("", 0);
      onModelQueryChange("");
      onModelPickerOpenChange(true);
      return;
    }
    const completion = `${command.name} `;
    const next = replaceDraft(completion, completion.length);
    window.requestAnimationFrame(() => editorRef.current?.focusAt(next));
  };

  const applyListEdit = (
    edit: (value: string, start: number, end: number) => ComposerListEdit | null,
  ): boolean => {
    if (!richTextEnabled || literalText) return false;
    const selection = editorRef.current?.readSelectionRange();
    const current = draftRef.current;
    if (!selection || selection.start !== selection.end) return false;
    const change = edit(current, selection.start, selection.end);
    if (!change) return false;
    const next = replaceDraft(
      replaceTextRange(current, change.start, change.end, change.replacement).text,
      change.cursorAfter,
    );
    window.requestAnimationFrame(() => editorRef.current?.focusAt(next));
    return true;
  };

  const handleCommandKey = (key: string, event: KeyboardEvent, isTaskItem = false): boolean => {
    if (event.isComposing || event.keyCode === 229) return false;
    const intent = submissionIntent(event);
    if (matchingCommands.length > 0 && !event.shiftKey) {
      if (key === "Escape") {
        setSlashDismissed(true);
        return true;
      }
      if (key === "ArrowDown") {
        setSlashIndex((clampedSlashIndex + 1) % matchingCommands.length);
        return true;
      }
      if (key === "ArrowUp") {
        setSlashIndex((clampedSlashIndex - 1 + matchingCommands.length) % matchingCommands.length);
        return true;
      }
      const picked = matchingCommands[clampedSlashIndex];
      // Enter on a typed full command runs it; on a partial token it completes the highlighted one.
      if (
        picked &&
        (key === "Tab" ||
          (key === "Enter" &&
            intent !== "alternate" &&
            !isCompletePaSlashCommand(draftRef.current, slashCommands)))
      ) {
        pickCommand(picked);
        return true;
      }
    }
    if (intent) {
      // A conversation has no background send, so that shortcut does nothing here.
      if (intent !== "background") submit(intent === "alternate");
      return true;
    }
    if (key === "Tab") return applyListEdit(event.shiftKey ? listOutdentForTab : listIndentForTab);
    if (key === "Enter" && !isTaskItem) return applyListEdit(listContinuationForEnter);
    return false;
  };

  const question = answer?.progress.activeQuestion ?? null;
  const [isDragOver, setIsDragOver] = useState(false);

  return (
    <div className="pointer-events-auto relative">
      {expandedImage ? (
        <ExpandedImageDialog preview={expandedImage} onClose={() => setExpandedImage(null)} />
      ) : null}
      {previewFile ? (
        <ComposerFilePreviewDialog
          file={previewFile}
          onRemove={uploads.remove}
          onPreviewFileIdChange={setPreviewFileId}
        />
      ) : null}
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          <form
            ref={formRef}
            data-chat-composer-form="true"
            className="w-full min-w-0"
            onSubmit={(event) => {
              event.preventDefault();
              submit(false);
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              if (canAttach) setIsDragOver(true);
            }}
            onDragLeave={(event) => {
              const next = event.relatedTarget;
              if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
                setIsDragOver(false);
              }
            }}
            onDrop={(event) => {
              setIsDragOver(false);
              if (!event.dataTransfer.files.length) return;
              event.preventDefault();
              if (canAttach) void uploads.add(Array.from(event.dataTransfer.files));
            }}
          >
            {answer ? (
              <ComposerBanner.Dock>
                <ComposerBanner.Column>
                  <ComposerBanner.Attachment>
                    <ComposerBanner.Root data-pa-request="clarify" variant="info">
                      {question ? (
                        <ComposerPendingUserInputPanel
                          pendingUserInputs={[answer.pendingInput]}
                          cwd={undefined}
                          disabled={disabled}
                          respondingRequestIds={
                            answer.responding ? [answer.pendingInput.requestId] : []
                          }
                          answers={{ ...answer.answers }}
                          questionIndex={answer.progress.questionIndex}
                          onToggleOption={answer.toggleOption}
                          onAdvance={() => answer.advance()}
                          onDismiss={() => {}}
                        />
                      ) : (
                        <ComposerBanner.Row>
                          <ComposerBanner.Content>{gt("User input needed")}</ComposerBanner.Content>
                        </ComposerBanner.Row>
                      )}
                    </ComposerBanner.Root>
                  </ComposerBanner.Attachment>
                </ComposerBanner.Column>
              </ComposerBanner.Dock>
            ) : null}
            <ComposerSurface.Main ref={setMenuAnchor}>
              <div
                className={cn(
                  "rounded-2xl",
                  isDragOver && "bg-accent/45 ring-1 ring-inset ring-primary/70",
                )}
              >
                <DeferredComposerCommandMenuLayer open={showSlashMenu} anchor={menuAnchor}>
                  <PaSlashCommandMenu
                    listId={slashListId}
                    commands={matchingCommands}
                    activeName={matchingCommands[clampedSlashIndex]?.name ?? null}
                    onHighlight={(name) => {
                      const index = matchingCommands.findIndex((command) => command.name === name);
                      if (index >= 0) setSlashIndex(index);
                    }}
                    onSelect={pickCommand}
                  />
                </DeferredComposerCommandMenuLayer>
                <div className="relative px-4 pt-3.5 pb-2 sm:pt-4">
                  {environmentId && hasAttachments ? (
                    <div inert={sending}>
                      {uploads.images.length || uploads.preparing.length ? (
                        <ComposerAttachmentMediaRow
                          images={uploads.images}
                          expandedImages={uploads.images}
                          preparingImages={uploads.preparing}
                          videos={[]}
                          pendingSnapShotAnimations={[]}
                          pendingSnapShotIds={[]}
                          uncommittedSnapShotIds={[]}
                          nonPersistedImageIds={[]}
                          snapShotAnimations={false}
                          supportsAttachmentUploads
                          maxFileAttachmentBytes={maxFileBytes}
                          environmentId={environmentId}
                          canOperateThread={canAttach}
                          onExpandImage={setExpandedImage}
                          onCopySnapshot={async () => {}}
                          onFileOpen={() => {}}
                          onRemoveImage={uploads.remove}
                          onRemoveFile={uploads.remove}
                        />
                      ) : null}
                      {uploads.files.length ? (
                        <ComposerAttachmentFileList
                          files={uploads.files}
                          resolvedTheme={resolvedTheme}
                          supportsAttachmentUploads
                          maxFileAttachmentBytes={maxFileBytes}
                          fileStagingLimit={maxFileBytes}
                          environmentId={environmentId}
                          canOperateThread={canAttach}
                          onPreviewFile={setPreviewFileId}
                          onRemoveFile={uploads.remove}
                        />
                      ) : null}
                    </div>
                  ) : null}
                  <div ref={fieldRef} className="min-w-0">
                    <ComposerPromptEditorTiptap
                      draftKey={draftKey}
                      value={draft}
                      cursor={cursor}
                      citationsOnly
                      literalText={literalText}
                      richTextEnabled={richTextEnabled}
                      validateCitationDraft={(value) => {
                        const fits = fitsPaMessageLimits(value);
                        setQuoteTooLong(!fits);
                        return fits;
                      }}
                      contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
                      skills={NO_SKILLS}
                      disabled={
                        disabled ||
                        answer?.responding === true ||
                        (sending && hasAttachments) ||
                        freezesEditor
                      }
                      ariaLabel={gt("Message {name}", { name: bot.name })}
                      placeholder={
                        question
                          ? question.options.length === 0
                            ? gt("Type your answer")
                            : gt(
                                "Type your own answer, or leave this blank to use the selected option",
                              )
                          : availableCommands.length > 0
                            ? gt("Message {name}, or type / for commands…", { name: bot.name })
                            : gt("Message {name}", { name: bot.name })
                      }
                      suggestionListId={showSlashMenu ? slashListId : undefined}
                      activeSuggestionId={
                        showSlashMenu
                          ? composerSuggestionOptionId(
                              slashListId,
                              matchingCommands[clampedSlashIndex]!.name,
                            )
                          : undefined
                      }
                      editorRef={editorRef}
                      onChange={(
                        value,
                        nextCursor,
                        _expanded,
                        _adjacent,
                        _contextIds,
                        textChanged,
                      ) => {
                        setCursor(nextCursor);
                        if (!textChanged) return;
                        setQuoteTooLong(false);
                        uploads.dismissError();
                        draftRef.current = value;
                        onDraftChange(value);
                        setSlashIndex(0);
                        setSlashDismissed(false);
                      }}
                      onCommandKeyDown={handleCommandKey}
                      onCitationSubmitAndSend={() => {
                        if (sendMode === "blocked" || disabled || sending) return false;
                        submit(false);
                        return true;
                      }}
                      onPaste={(event) => {
                        if (!canAttach) return;
                        const files = Array.from(event.clipboardData.files);
                        if (!files.length) return;
                        const plainText = event.clipboardData.getData("text/plain");
                        if (
                          !shouldHandleComposerAttachmentPaste({
                            files,
                            plainText,
                            htmlIsOnlyImage:
                              clipboardHtmlImageContent(
                                event.clipboardData.getData("text/html"),
                              ) === "only-image",
                          })
                        )
                          return;
                        event.preventDefault();
                        void uploads.add(files);
                      }}
                    />
                  </div>
                </div>

                <ComposerPromptLengthValidation message={validation} />

                {speech?.preview ? (
                  // column-reverse pins the scroll to the bottom; the single inner div keeps the text in normal order.
                  <div
                    role="status"
                    aria-label={gt("Live transcription")}
                    className="mx-3 mb-3 flex max-h-32 flex-col-reverse overflow-y-auto rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap sm:mx-4"
                  >
                    <div>
                      <span>{speech.preview.committed}</span>
                      <span className="text-muted-foreground">{speech.preview.tentative}</span>
                    </div>
                  </div>
                ) : null}

                <div
                  data-chat-composer-footer="true"
                  className={cn(
                    "flex min-w-0 flex-nowrap items-center overflow-visible px-2 pb-2",
                    answer && "pt-2",
                  )}
                >
                  {canAttach ? (
                    <div className={cn("me-2", dictating && "max-sm:hidden")}>
                      <ComposerAttachInput
                        ref={picker}
                        addComposerAttachments={uploads.add}
                        focusComposer={() => editorRef.current?.focus()}
                      />
                      <ComposerAttachButton onOpenPicker={() => picker.current?.click()} />
                    </div>
                  ) : null}

                  <div className="flex min-w-0 flex-1 flex-nowrap items-center justify-end gap-2">
                    {canSelectModel && capabilities?.models.supported ? (
                      <div
                        className={cn(
                          "relative flex min-w-0 flex-1 items-center justify-end",
                          dictating && "max-sm:hidden",
                        )}
                      >
                        <PaModelPicker
                          environmentId={environmentId}
                          bot={bot}
                          sessionId={sessionId}
                          modelScope={capabilities.models.scope}
                          sessionModel={sessionModel}
                          open={modelPickerOpen}
                          onOpenChange={onModelPickerOpenChange}
                          query={modelQuery}
                          onQueryChange={onModelQueryChange}
                          liveReasoningEffort={liveReasoningEffort}
                          refreshVersion={modelRefreshVersion}
                          onReasoningChanged={onReasoningChanged}
                          onModelChanged={onModelChanged}
                        />
                      </div>
                    ) : null}

                    <ComposerPrimaryActions
                      compact={false}
                      canOperateThread={canOperate}
                      pendingAction={
                        answer
                          ? {
                              questionIndex: answer.progress.questionIndex,
                              isLastQuestion: answer.progress.isLastQuestion,
                              canAdvance: answer.progress.canAdvance,
                              isResponding: answer.responding,
                              isComplete: answer.progress.isComplete,
                            }
                          : null
                      }
                      // A command goes to the engine as it is, neither steering nor queueing.
                      isRunning={running && sendMode !== "send"}
                      canInterrupt={canInterrupt}
                      runId={turnKey}
                      followUpBehavior={followUpBehavior}
                      canSteer={canSteer}
                      alternateShortcutLabel={shortcutLabelForCommand(
                        keybindings,
                        "composer.sendAlternate",
                        {
                          context: {
                            ...shortcutContext,
                            turnRunning: true,
                            composerRequiresModifier: composerRequiresModifier(sendShortcut, draft),
                          },
                        },
                      )}
                      voiceInputActive={voiceInputActive}
                      isSendBusy={sending}
                      sendDisabledReason={
                        uploadsPending
                          ? gt("Attachments still uploading")
                          : answer?.tooLong
                            ? m(PA_MESSAGE_TOO_LONG)
                            : voicePreparing
                              ? gt("Preparing voice input")
                              : null
                      }
                      isEnvironmentUnavailable={!connected}
                      isPreparingWorktree={false}
                      hasSendableContent={hasSendableContent}
                      // Keeps the mobile keyboard up between sends.
                      preserveComposerFocusOnPointerDown
                      onSubmitMessage={(event) => {
                        event.preventDefault();
                        submit(event.metaKey || event.ctrlKey);
                      }}
                      onPreviousPendingQuestion={() => answer?.previous()}
                      onInterrupt={onInterrupt}
                    >
                      {speech ? (
                        <>
                          {speech.available ? (
                            <>
                              <ComposerSpeechRecordingPill
                                state={speech.state}
                                progress={null}
                                finishShortcutLabel={speech.shortcutLabel}
                                cancelShortcutLabel="Esc"
                                level={speech.level}
                                recordingStartedAt={speech.recordingStartedAt}
                                disabled={dictationDisabled}
                                onStart={() => void speech.start()}
                                onStop={() => void speech.stop()}
                                onCancel={speech.cancel}
                                onSkipPostProcessing={speech.skipPostProcessing}
                              />
                              <ComposerSpeechButton
                                state={speech.state}
                                shortcutLabel={speech.shortcutLabel}
                                disabled={dictationDisabled}
                                onStart={() => void speech.start()}
                              />
                            </>
                          ) : null}
                          <VoiceInputSetup
                            environmentId={speech.transcriptionEnvironmentId}
                            open={speech.setup.open}
                            step={speech.setup.step}
                            status={speech.status}
                            model={speech.setup.model}
                            language={speech.setup.language}
                            downloading={speech.setup.downloading}
                            error={speech.setup.error}
                            onOpenChange={speech.setup.setOpen}
                            onRetryCatalog={speech.setup.retryCatalog}
                            onDownload={() => void speech.setup.download()}
                            onCancelDownload={() => void speech.setup.cancelDownload()}
                            onStartRecording={() => void speech.setup.startRecording()}
                            allowSettingsNavigation={allowVoiceSettingsNavigation}
                          />
                        </>
                      ) : null}
                    </ComposerPrimaryActions>
                  </div>
                </div>
              </div>
            </ComposerSurface.Main>
          </form>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}

const NO_SKILLS: ReadonlyArray<never> = [];
