import { T, useGT } from "gt-react";
import {
  ArrowUpIcon,
  CircleAlertIcon,
  CornerUpRightIcon,
  ListPlusIcon,
  Loader2Icon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { useSoftwareKeyboardOpen } from "../../hooks/useSoftwareKeyboardOpen";
import { cn } from "../../lib/utils";
import {
  collapseExpandedComposerCursor,
  extendReplacementRangeForTrailingSpace,
  formatAssistantCitationForComposer,
  replaceTextRange,
} from "../../composer-logic";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "../composerContextPresentation";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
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
import { AuthProvidersManageScope, type AssistantCitation } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
import {
  clipboardHtmlImageContent,
  shouldHandleComposerAttachmentPaste,
} from "../chat/composerAttachmentFiles";
import { useTheme } from "../../hooks/useTheme";
import { usePaAttachments } from "./usePaAttachments";
import { Button } from "../ui/button";
import {
  isCompletePaSlashCommand,
  parsePaClientSlashAction,
  rankPaSlashCommands,
} from "@t3tools/client-runtime/pa/slash";
import type { PaClarifyDrafts } from "@t3tools/client-runtime/pa/requests";
import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import type {
  EnvironmentId,
  PaAttachment,
  PaBotSummary,
  PaCapabilities,
  PaContextUsage,
  PaPendingRequest,
  PaSlashCommand,
} from "@t3tools/contracts";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts";
import { resolvePaComposerSendMode } from "@t3tools/client-runtime/pa/composer";
import { fitsPaMessageLimits } from "@t3tools/shared/paCitations";
import { PaModelPicker } from "./PaModelPicker";
import { PaApprovalRequest, PaClarifyRequest } from "./PaRequestPanel";
import { PaContextHairline } from "./PaSessionStatus";
import { PaSlashCommandMenu } from "./PaSlashCommandMenu";
import { PaSecretRequestForm, type PaSecretAnswer } from "./PaSecretRequestForm";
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
  readonly sending: boolean;
  readonly disabled: boolean;
  readonly slashCommands: ReadonlyArray<PaSlashCommand>;
  readonly openRequests: ReadonlyArray<PaPendingRequest>;
  readonly contextUsage: PaContextUsage | null;
  readonly respondingIds: ReadonlySet<string>;
  readonly canSelectModel: boolean;
  readonly clarifyDrafts: Readonly<Record<string, PaClarifyDrafts>>;
  readonly onClarifyDraftChange: (
    requestId: string,
    questionId: string,
    draft: PendingUserInputDraftAnswer,
  ) => void;
  readonly onRespondRequest: (req: PaPendingRequest, decision?: string) => void;
  /** Resolves `true` once the engine took the answer; typed values never leave the form until then. */
  readonly onRespondSecret: (req: PaPendingRequest, answer: PaSecretAnswer) => Promise<boolean>;
  /** `queued`: the draft waits behind the running turn. */
  readonly onSend: (options: {
    readonly queued: boolean;
    readonly attachments: ReadonlyArray<PaAttachment>;
    /** The draft as dictation just finished it, newer than the `draft` this render saw. */
    readonly textOverride?: string | undefined;
  }) => Promise<boolean | undefined>;
  /** Hands the draft to the running turn. */
  readonly onSteer: () => void;
  readonly onInterrupt: () => void;
  /** Session status (todos, queue) shown above the composer, in its lane. */
  readonly statusSlot?: ReactNode;
  readonly error: string | null;
  readonly onDismissError: () => void;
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

export function PaComposer(props: PaComposerProps) {
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const fieldRef = useRef<HTMLDivElement | null>(null);
  const [cursor, setCursor] = useState(() =>
    collapseExpandedComposerCursor(props.draft, props.draft.length, false, true),
  );
  const { environmentId, sessionId } = props;
  const uploads = usePaAttachments(environmentId, props.capabilities?.attachments);
  const hasUnsentContent =
    props.hasPaneDraft === true || props.draft.trim().length > 0 || uploads.items.length > 0;
  const view = {
    ...props,
    editorRef,
    fieldRef,
    cursor,
    setCursor,
    uploads,
    allowVoiceSettingsNavigation: !hasUnsentContent,
  };
  // The pane keys this composer by environment and session, so this branch never flips in place.
  if (!environmentId || !sessionId) return <PaComposerView {...view} speech={null} />;
  return (
    <SpeechTextField
      environmentId={environmentId}
      ownerKey={JSON.stringify(["pa", environmentId, props.bot.botId, sessionId])}
      label={props.bot.name}
      text={props.draft}
      textareaRef={fieldRef}
      selection={{
        read: () => {
          const fallback = props.draft.length;
          return editorRef.current?.readSelectionRange() ?? { start: fallback, end: fallback };
        },
        restore: (text, selection) => {
          const next = collapseExpandedComposerCursor(text, selection.start, false, true);
          setCursor(next);
          window.requestAnimationFrame(() => editorRef.current?.focusAt(next));
        },
      }}
      onTextChange={props.onDraftChange}
      disabled={props.disabled || props.sending}
      modelPickerOpen={props.modelPickerOpen}
      // Navigating to Voice settings unmounts the Bots route; only offer it when nothing would be lost.
      offerSetup={!hasUnsentContent}
    >
      {(speech) => <PaComposerView {...view} speech={speech} />}
    </SpeechTextField>
  );
}

function PaComposerView({
  environmentId,
  bot,
  capabilities,
  sessionId,
  sessionModel,
  draft,
  onDraftChange,
  running,
  sending,
  disabled,
  slashCommands,
  openRequests,
  contextUsage,
  respondingIds,
  canSelectModel,
  clarifyDrafts,
  onClarifyDraftChange,
  onRespondRequest,
  onRespondSecret,
  onSend,
  onSteer,
  onInterrupt,
  statusSlot,
  error,
  onDismissError,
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
  const rootRef = useRef<HTMLDivElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const voiceInputActive = speech?.blocksSubmission === true;
  const voicePreparing = speech?.preparing === true;
  const freezesEditor = speech?.freezesEditor === true;
  // Phones give the dictation capsule the footer row beside the primary actions.
  const dictating = speech !== null && speech.state.phase !== "idle";
  const dictationDisabled = disabled || sending;
  const canAttach = uploads.enabled && !disabled && !sending && !freezesEditor;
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
  const resolveSend = (text: string) => {
    // Client commands (/stop, /new, /model) run at once; plain text queues behind a running turn.
    const isClientCommand =
      !hasAttachments && parsePaClientSlashAction(text, slashCommands) !== null;
    const sendMode = resolvePaComposerSendMode({
      running,
      draft: text,
      isClientCommand,
      hasOpenRequests: openRequests.length > 0,
      canQueue: capabilities?.execution.queue === true,
      hasAttachments,
      attachmentsBlocked: uploads.blocked,
    });
    return { isClientCommand, sendMode, canSend: sendMode !== "blocked" && !disabled && !sending };
  };
  const { isClientCommand, sendMode, canSend: canSendDraft } = resolveSend(draft);
  const hasDraft = draft.trim().length > 0 || hasAttachments;
  // The transcript is not in the draft yet, so dictation defers the real check to its final text.
  const canSend = voiceInputActive
    ? !voicePreparing && !dictationDisabled && !uploads.blocked
    : canSendDraft;
  const canInterrupt = capabilities?.execution.interrupt !== false;
  const canSteer =
    !hasAttachments &&
    !voiceInputActive &&
    sendMode === "queue" &&
    capabilities?.execution.steer === true;
  // While a turn runs with nothing to send, the primary slot is the stop button.
  const showStopOnly =
    running &&
    !isClientCommand &&
    canInterrupt &&
    !voiceInputActive &&
    (!hasDraft || sendMode === "blocked");
  const sendText = (text: string, textOverride?: string) => {
    const resolved = resolveSend(text);
    if (!resolved.canSend) return;
    const finish = uploads.handoff();
    void onSend({
      queued: resolved.sendMode === "queue",
      attachments: uploads.ready,
      textOverride,
    }).then(
      (accepted) => finish(Boolean(accepted)),
      () => finish(false),
    );
  };
  const sendAfterDictationRef = useRef<(text: string) => void>(() => {});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed send to the asynchronous dictation completion, and drops it on unmount
  useLayoutEffect(() => {
    sendAfterDictationRef.current = (text) => sendText(text, text);
    return () => {
      sendAfterDictationRef.current = () => {};
    };
  });
  const send = () => {
    setSlashDismissed(false);
    if (!canSend) return;
    if (voiceInputActive) {
      speech?.submitAfterDictation((finalText) => sendAfterDictationRef.current(finalText));
      return;
    }
    sendText(draftRef.current);
  };
  useDictationSubmissionShortcut({
    enabled: voiceInputActive && !voicePreparing,
    formRef: rootRef,
    onKeyDown: (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      if (keyboardOpen && !event.metaKey && !event.ctrlKey) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      send();
    },
  });

  const replaceDraft = (text: string, expandedCursor: number) => {
    const next = collapseExpandedComposerCursor(text, expandedCursor, false, true);
    draftRef.current = text;
    onDraftChange(text);
    setCursor(next);
    return next;
  };

  const [quoteTooLong, setQuoteTooLong] = useState(false);
  const notice =
    error ??
    uploads.error ??
    (quoteTooLong
      ? gt(
          "This quote would make the message too long to send. Shorten the draft or select less text.",
        )
      : null);
  const cite: PaComposerCite = (citation, sourceAnchor) => {
    if (disabled || freezesEditor || !editorRef.current) return false;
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

  const handleCommandKey = (key: string, event: KeyboardEvent): boolean => {
    if (event.isComposing || event.keyCode === 229) return false;
    if (matchingCommands.length > 0) {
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
      if (key === "Tab" && picked) {
        pickCommand(picked);
        return true;
      }
      // Enter on a typed full command runs it; on a partial token it completes the highlighted one.
      if (
        key === "Enter" &&
        !event.shiftKey &&
        picked &&
        !isCompletePaSlashCommand(draftRef.current, slashCommands)
      ) {
        pickCommand(picked);
        return true;
      }
    }
    // A soft keyboard has no Shift+Enter, so there Return types a newline and the button sends.
    if (key === "Enter" && !event.shiftKey && (!keyboardOpen || event.metaKey || event.ctrlKey)) {
      if (canSend) send();
      return true;
    }
    return false;
  };

  const request = openRequests[0] ?? null;
  const responding = request ? disabled || respondingIds.has(request.requestId) : false;
  // iOS overlays the keyboard on the layout viewport, so viewport units ignore it.
  const requestHeight = keyboardOpen ? "max-h-[min(16rem,32svh)]" : "max-h-[min(26rem,55dvh)]";

  return (
    <div
      ref={rootRef}
      className="pointer-events-auto relative mx-auto w-full min-w-0 max-w-(--chat-content-max-width)"
    >
      {statusSlot}
      {request ? (
        <div className="mb-2 flex min-w-0 flex-col">
          {request.kind === "secret" ? (
            disabled || !canManageProviders ? (
              <p className="rounded-xl bg-card p-3 text-sm" role="status">
                <T>
                  You need permission to operate this chat and manage providers to answer this
                  credential request.
                </T>
              </p>
            ) : (
              <PaSecretRequestForm
                key={request.requestId}
                req={request}
                className={requestHeight}
                responding={responding}
                onAnswer={(answer) => onRespondSecret(request, answer)}
              />
            )
          ) : request.kind === "clarify" ? (
            <PaClarifyRequest
              key={request.requestId}
              req={request}
              className={requestHeight}
              responding={responding}
              drafts={clarifyDrafts[request.requestId] ?? {}}
              canInterrupt={running && canInterrupt && !disabled}
              onDraftChange={(questionId, value) =>
                onClarifyDraftChange(request.requestId, questionId, value)
              }
              onSubmit={() => onRespondRequest(request)}
              onInterrupt={onInterrupt}
            />
          ) : (
            <PaApprovalRequest
              key={request.requestId}
              req={request}
              className={requestHeight}
              responding={responding}
              onRespond={(decision) => onRespondRequest(request, decision)}
            />
          )}
          {openRequests.length > 1 ? (
            <p className="px-3 pt-1 text-2xs text-muted-foreground">
              {gt("{count} more requests waiting", { count: openRequests.length - 1 })}
            </p>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <div
          role="alert"
          className="mb-2 flex min-w-0 items-start gap-2 rounded-xl border border-destructive/30 bg-card/95 px-3 py-2.5 text-xs text-destructive shadow-sm backdrop-blur-md"
        >
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words leading-relaxed">{notice}</span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Dismiss error")}
            onClick={() => {
              uploads.dismissError();
              setQuoteTooLong(false);
              onDismissError();
            }}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      ) : null}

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
      <div
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          if (canAttach) void uploads.add(Array.from(event.dataTransfer.files));
        }}
      >
        <ComposerSurface.Shell>
          <ComposerSurface.Host>
            <ComposerSurface.Main ref={setMenuAnchor}>
              <PaContextHairline usage={contextUsage} />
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
              <div className="px-3.5 pt-3 pb-1.5">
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
                    draftKey={JSON.stringify(["pa", environmentId, bot.botId, sessionId])}
                    value={draft}
                    cursor={cursor}
                    citationsOnly
                    validateCitationDraft={(value) => {
                      const fits = fitsPaMessageLimits(value);
                      setQuoteTooLong(!fits);
                      return fits;
                    }}
                    contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
                    skills={NO_SKILLS}
                    disabled={disabled || (sending && hasAttachments) || freezesEditor}
                    ariaLabel={gt("Message {name}", { name: bot.name })}
                    placeholder={
                      availableCommands.length > 0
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
                    className="max-h-44 min-h-6 leading-6"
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
                      draftRef.current = value;
                      onDraftChange(value);
                      setSlashIndex(0);
                      setSlashDismissed(false);
                    }}
                    onCommandKeyDown={handleCommandKey}
                    onCitationSubmitAndSend={() => {
                      if (!canSend) return false;
                      send();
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
                            clipboardHtmlImageContent(event.clipboardData.getData("text/html")) ===
                            "only-image",
                        })
                      )
                        return;
                      event.preventDefault();
                      void uploads.add(files);
                    }}
                  />
                </div>
              </div>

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

              <div className="flex min-w-0 items-center justify-between gap-2 px-2 pb-2">
                <div
                  className={cn("flex shrink-0 items-center gap-1", dictating && "max-sm:hidden")}
                >
                  {canAttach ? (
                    <>
                      <ComposerAttachInput
                        ref={picker}
                        addComposerAttachments={uploads.add}
                        focusComposer={() => editorRef.current?.focus()}
                      />
                      <ComposerAttachButton onOpenPicker={() => picker.current?.click()} />
                    </>
                  ) : null}
                </div>

                <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 overflow-hidden">
                  {canSelectModel && capabilities?.models.supported ? (
                    <div className={cn("contents", dictating && "max-sm:hidden")}>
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

                  <div className="flex shrink-0 items-center gap-1">
                    {running && !isClientCommand && canInterrupt ? (
                      <Button
                        type="button"
                        size="icon-sm-pill"
                        variant={showStopOnly ? "destructive" : "ghost-destructive"}
                        disabled={disabled}
                        aria-label={gt("Stop generating")}
                        onClick={onInterrupt}
                      >
                        <SquareIcon className="size-3 fill-current" />
                      </Button>
                    ) : null}
                    {canSteer && hasDraft ? (
                      <Button
                        type="button"
                        size="icon-sm-pill"
                        variant="secondary"
                        aria-label={gt("Steer the current turn")}
                        title={gt("Steer the current turn")}
                        disabled={!canSend}
                        onPointerDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setSlashDismissed(false);
                          onSteer();
                        }}
                      >
                        <CornerUpRightIcon className="size-4" />
                      </Button>
                    ) : null}
                    {showStopOnly ? null : (
                      <Button
                        type="button"
                        size="icon-sm-pill"
                        aria-label={sendMode === "queue" ? gt("Queue message") : gt("Send")}
                        title={sendMode === "queue" ? gt("Send after the current turn") : undefined}
                        disabled={!canSend}
                        // Keeps the mobile keyboard up between sends.
                        onPointerDown={(e) => e.preventDefault()}
                        onClick={send}
                      >
                        {sending ? (
                          <Loader2Icon className="size-4 animate-spin" />
                        ) : sendMode === "queue" ? (
                          <ListPlusIcon className="size-4" />
                        ) : (
                          <ArrowUpIcon className="size-4 stroke-2" />
                        )}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </ComposerSurface.Main>
          </ComposerSurface.Host>
        </ComposerSurface.Shell>
      </div>
    </div>
  );
}

const NO_SKILLS: ReadonlyArray<never> = [];
