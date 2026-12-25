import { useAtomValue } from "@effect/atom-react";
import { resolvePaComposerSendMode } from "@t3tools/client-runtime/pa/composer";
import { paProviderIconKey } from "@t3tools/client-runtime/pa/models";
import type { ActiveTurnComposerAction } from "@t3tools/client-runtime/state/composer-dispatch";
import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import {
  isCompletePaSlashCommand,
  parsePaClientSlashAction,
  rankPaSlashCommands,
} from "@t3tools/client-runtime/pa/slash";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { fitsPaMessageLimits } from "@t3tools/shared/paCitations";
import {
  EnvironmentId,
  type AssistantCitation,
  type PaBotSummary,
  type PaCapabilities,
  type PaSlashCommand,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react-native";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Platform, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, {
  FadeInDown,
  FadeOut,
  useDerivedValue,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";

import { ComposerAttachmentStrip } from "../../components/ComposerAttachmentStrip";
import {
  ComposerEditor,
  type ComposerEditorHandle,
  type ComposerEditorSelection,
} from "../../components/ComposerEditor";
import {
  COMPOSER_BOTTOM_GUTTER,
  ComposerSurface,
  INLINE_EDITOR_MIN_WIDTH,
  useCompactComposerEditor,
  useComposerChrome,
  useComposerTextStyle,
} from "../../components/ComposerSurface";
import {
  ComposerActionButton,
  ComposerInlineControl,
  ComposerToolbarRow,
} from "../../components/ComposerToolbar";
import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { DEFAULT_FOLLOW_UP_BEHAVIOR } from "../../lib/followUpBehavior";
import { useMountedRef } from "../../lib/useMountedRef";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useComposerTextRole } from "../settings/appearance/useScaledTextRole";
import {
  CompactComposerAttachments,
  COMPOSER_ATTACHMENT_ENTERING,
} from "../threads/CompactComposerAttachments";
import { ComposerAttachmentButton } from "../threads/ComposerAttachmentButton";
import { ComposerErrorNotice } from "../threads/ComposerErrorNotice";
import { ComposerPopoverAnchor } from "../threads/ComposerPopoverAnchor";
import { resolveComposerSendPresentation } from "../threads/composerSendPresentation";
import { FOLLOW_UP_ACTION_LABEL, SendActionButton } from "../threads/SendActionButton";
import {
  ComposerDictationCancelAction,
  ComposerDictationDraftContent,
  ComposerDictationError,
  ComposerDictationPrimaryAction,
  ComposerDictationStartAction,
  ComposerDictationStatus,
  ComposerDictationToolbar,
} from "../voice-input/ComposerDictationControl";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { voiceInputAtom } from "../voice-input/VoiceInputProvider";
import { resolveVoiceComposerPresentation } from "../voice-input/voiceInputPresentation";
import { paBotChatView, type PaBotChat, type PaBotChatState } from "./paBotChat";
import { PaApprovalRequestCard, PaClarifyRequestCard } from "./PaRequestCards";
import { PaSlashCommandPopover } from "./PaSlashCommandPopover";
import { usePaAttachments } from "./usePaAttachments";

const EDITOR_LEADING_INSET = 14;
const COMPOSER_TOP_PADDING = 6;
/** The composer's own height that a card above it leaves room for. */
const COMPOSER_SURFACE_ALLOWANCE = 72;

/** The Bot page's foot: an open request or an error above the composer, as in Code's chat. */
export function PaComposer(props: {
  readonly environmentId: string;
  readonly bot: PaBotSummary;
  readonly capabilities: PaCapabilities | null;
  readonly chat: PaBotChat;
  readonly sending: boolean;
  readonly slashCommands: PaBotChatState["slashCommands"];
  readonly respondingIds: PaBotChatState["respondingIds"];
  readonly clarifyAnswers: PaBotChatState["clarifyAnswers"];
  readonly view: Pick<
    ReturnType<typeof paBotChatView>,
    "draft" | "sessionId" | "liveTurn" | "running"
  >;
  readonly canSelectModel: boolean;
  readonly onSend: () => void;
  readonly canOperate: boolean;
  readonly modelLabel: string | null;
  readonly modelProvider: string | null;
  readonly modelId: string | null;
  readonly reasoningLabel: string | null;
  readonly bottomInset: number;
  /** The tallest a request card may grow between the header and the keyboard. */
  readonly requestMaxHeight: DerivedValue<number>;
  /** Raises the floating controls over an open question. */
  readonly questionLift: SharedValue<number>;
  readonly onQuestionCoverageChange: (coverage: number) => void;
  readonly contentMaxWidth?: number;
  readonly onOpenModel: () => void;
  readonly onHeightChange: (height: number) => void;
  readonly onFocusChange: (focused: boolean) => void;
  /** True while the page stays mounted out of sight, so it does not claim the microphone. */
  readonly hidden: boolean;
  /** Set while the draft can take a quote of one of the session's replies. */
  readonly citeRef: RefObject<((citation: AssistantCitation) => void) | null>;
  readonly onCiteAvailabilityChange: (available: boolean) => void;
  /** "Go to message" on a quote chip in the draft. */
  readonly onGoToCitation: (citation: AssistantCitation) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { chat, view, capabilities } = props;
  const editorRef = useRef<ComposerEditorHandle>(null);
  const inFlight = useRef(false);
  const mounted = useMountedRef();
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const [selection, setSelection] = useState<ComposerEditorSelection>({ start: 0, end: 0 });
  const [focused, setFocused] = useState(false);
  const bodyText = useComposerTextRole();
  const textStyle = useComposerTextStyle(bodyText);
  const chrome = useComposerChrome();
  const draft = view.draft;
  const compactEditor = useCompactComposerEditor(bodyText, draft, Platform.OS === "ios" && focused);
  const uploads = usePaAttachments(props.environmentId, capabilities?.attachments);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const followUpBehavior = AsyncResult.isSuccess(preferences)
    ? (preferences.value.followUpBehavior ?? DEFAULT_FOLLOW_UP_BEHAVIOR)
    : DEFAULT_FOLLOW_UP_BEHAVIOR;
  const disabled = view.sessionId === null || !props.canOperate;
  const [rowWidth, setRowWidth] = useState(0);
  const busy = props.sending || uploads.uploading || uploads.pastingCount > 0;
  // A recording belongs to the session it started in, even after the page shows another one.
  const voiceSessionId = view.sessionId;
  const ownerKey = voiceSessionId
    ? JSON.stringify(["pa", props.environmentId, props.bot.botId, voiceSessionId])
    : null;
  // A secret prompt sits in the timeline, as in Code.
  const request = view.liveTurn.openRequests.find((item) => item.kind !== "secret") ?? null;
  // A question takes the composer's place, as in Code; nothing else can be sent meanwhile.
  const clarify = request?.kind === "clarify" ? request : null;
  // Dictation writes into the composer, so a question that replaces it also ends the recording.
  const voiceBlocked = props.hidden || clarify !== null;
  const { session: recording } = useAtomValue(voiceInputAtom);
  const startableOwner = disabled || busy || voiceBlocked ? null : ownerKey;
  const startableOwnerRef = useRef(startableOwner);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native input may finish flushing after the owner or its permission changes
  useLayoutEffect(() => {
    startableOwnerRef.current = startableOwner;
  }, [startableOwner]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the global recorder outlives a hidden or unmounted Bot chat that owns its draft
  useLayoutEffect(() => {
    if (voiceBlocked && voiceInputBlocksSubmission(recording.controller.currentState)) {
      recording.cancel(ownerKey);
    }
    return () => {
      if (voiceInputBlocksSubmission(recording.controller.currentState)) recording.cancel(ownerKey);
    };
  }, [recording, ownerKey, voiceBlocked]);
  const voiceInput = useVoiceInputController({
    ownerKey,
    label: props.bot.name,
    readDraftMessage: () =>
      voiceSessionId === null || chat.isDisposed() ? null : chat.getDraftFor(voiceSessionId),
    selection,
    disabled: disabled || busy || voiceBlocked,
    hidden: props.hidden,
    onChangeDraftMessage: (text) => {
      if (voiceSessionId !== null) chat.setDraftForSession(voiceSessionId, text);
    },
    onChangeSelection: setSelection,
  });
  const startDictation = async () => {
    await editorRef.current?.flushPendingInput();
    if (
      !mounted.current ||
      ownerKey !== startableOwnerRef.current ||
      !voiceSessionId ||
      chat.isDisposed() ||
      chat.getState().activeSessionId !== voiceSessionId
    )
      return;
    voiceInput.start();
  };
  const voicePresentation = resolveVoiceComposerPresentation(
    voiceInput.state,
    voiceInput.elapsedSeconds,
  );
  const isVoiceInputPresented = voicePresentation.statusKind === "active";
  const locked = voiceInput.blocksSubmission || voiceInput.freezesEditor;
  const hasAttachments = uploads.items.length > 0;
  const commands = capabilities?.commands.supported === false ? [] : props.slashCommands;
  const slashCommands = commands.filter(
    (command) => props.canSelectModel || command.handling !== "client:model-picker",
  );
  const slashQuery =
    focused && !hasAttachments && !locked && draft.startsWith("/") && !/\s/.test(draft)
      ? draft.slice(1)
      : null;
  const matchingCommands =
    slashQuery === null ? [] : rankPaSlashCommands(slashCommands, slashQuery);
  const clientAction = hasAttachments ? null : parsePaClientSlashAction(draft, commands);
  const isClientCommand = clientAction !== null;
  const liveTurn = view.liveTurn;
  const canSteer = capabilities?.execution.steer === true && !hasAttachments;
  const sendMode = resolvePaComposerSendMode({
    running: view.running,
    draft,
    isClientCommand,
    hasOpenRequests: liveTurn.openRequests.length > 0,
    canQueue: capabilities?.execution.queue === true,
    canSteer,
    followUpBehavior,
    hasAttachments,
    attachmentsBlocked: hasAttachments && !uploads.enabled,
  });
  const hasDraft = draft.trim().length > 0 || hasAttachments;
  const canSend =
    sendMode !== "blocked" &&
    !disabled &&
    !busy &&
    !locked &&
    hasDraft &&
    (props.canSelectModel || clientAction?.kind !== "model-picker");
  const sendPresentation = resolveComposerSendPresentation(
    {
      editingQueuedMessage: false,
      running: view.running && sendMode !== "send",
      canSteer,
      followUpBehavior,
      deliveryDeferred: false,
    },
    messages,
  );
  const canInterrupt = capabilities?.execution.interrupt !== false;
  // The turn takes nothing from this draft yet, so the one button stops it.
  const showStopAction = view.running && canInterrupt && sendMode === "blocked";

  const sendToSession = async (sessionId: string, followUp?: ActiveTurnComposerAction) => {
    const current = () =>
      mounted.current && !chat.isDisposed() && chat.getState().activeSessionId === sessionId;
    await editorRef.current?.flushPendingInput();
    if (!current()) return;
    const text = chat.getState().drafts[sessionId] ?? "";
    const action = parsePaClientSlashAction(text, commands);
    if (!hasAttachments && action?.kind === "model-picker" && !props.canSelectModel) return;
    const attachments = await uploads.upload(chat.failedAttachmentKey(sessionId, text));
    if (!current() || attachments === null) return;
    const live = paBotChatView(chat.getState());
    const mode = resolvePaComposerSendMode({
      running: live.running,
      draft: text,
      isClientCommand: !attachments.length && action !== null,
      hasOpenRequests: live.liveTurn.openRequests.length > 0,
      canQueue: capabilities?.execution.queue === true,
      canSteer: capabilities?.execution.steer === true,
      followUpBehavior,
      alternateModifier: followUp !== undefined && followUp !== followUpBehavior,
      hasAttachments: attachments.length > 0,
      attachmentsBlocked: !uploads.enabled && attachments.length > 0,
    });
    if (mode === "blocked") return;
    props.onSend();
    if (mode === "steer") {
      await chat.steer(text);
      return;
    }
    const accepted = await chat.send(text, {
      restoreDraft: true,
      queued: mode === "queue",
      attachments,
    });
    if (accepted && attachments.length) uploads.clear(attachments);
  };
  const send = (followUp?: ActiveTurnComposerAction) => {
    if (!view.sessionId || !canSend || inFlight.current) return;
    inFlight.current = true;
    return sendToSession(view.sessionId, followUp).finally(() => {
      inFlight.current = false;
    });
  };
  // Like Code's settings sheet: the keyboard leaves first, so the sheet does not open over it.
  const openModel = () => {
    void KeyboardController.dismiss({ animated: true });
    editorRef.current?.blur();
    props.onOpenModel();
  };
  const pickCommand = (command: PaSlashCommand) => {
    // Opening the picker has no side effect, so it runs on pick; every other command only completes.
    if (
      command.handling === "client:model-picker" &&
      props.canSelectModel &&
      capabilities?.models.supported
    ) {
      chat.setDraft("");
      openModel();
      return;
    }
    const completion = `${command.name} `;
    chat.setDraft(completion);
    setSelection({ start: completion.length, end: completion.length });
    editorRef.current?.focus();
  };

  const error = liveTurn.error ?? uploads.error;
  const canCite = !disabled && !locked && !voiceBlocked && voiceSessionId !== null;
  const citeIntoDraft = !canCite
    ? null
    : (citation: AssistantCitation) => {
        const text = chat.getDraftFor(voiceSessionId);
        const start = Math.min(selection.start, text.length);
        const end = Math.min(Math.max(selection.end, start), text.length);
        const prefix = start > 0 && !/\s/.test(text[start - 1]!) ? " " : "";
        const value = `${prefix}${serializeAssistantCitation(citation)} `;
        const next = text.slice(0, start) + value + text.slice(end);
        if (!fitsPaMessageLimits(next)) {
          Dialog.alert(
            gt("Could not add quote"),
            gt(
              "This quote would make the message too long to send. Shorten the draft or select less text.",
            ),
          );
          return;
        }
        chat.setDraftForSession(voiceSessionId, next);
        const cursor = start + value.length;
        setSelection({ start: cursor, end: cursor });
        editorRef.current?.focus();
      };
  const { citeRef, onCiteAvailabilityChange } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes whether the native text selection menu can offer Cite
  useLayoutEffect(() => {
    onCiteAvailabilityChange(canCite);
  }, [canCite, onCiteAvailabilityChange]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the timeline's cite action this draft's insertion point while mounted
  useLayoutEffect(() => {
    citeRef.current = citeIntoDraft;
    return () => {
      if (citeRef.current === citeIntoDraft) citeRef.current = null;
    };
  });
  const { requestMaxHeight } = props;
  const approvalMaxHeight = useDerivedValue(() =>
    Math.max(160, requestMaxHeight.value - COMPOSER_SURFACE_ALLOWANCE),
  );
  const stopButton = (
    <ComposerActionButton
      size={chrome.controlSize}
      accessibilityLabel={gt("Stop agent")}
      icon="stop.fill"
      variant="danger"
      disabled={disabled}
      onPress={() => void chat.interrupt()}
    />
  );

  return (
    <Animated.View
      onLayout={(event) => props.onHeightChange(event.nativeEvent.layout.height)}
      className="px-[12px] android:bg-screen"
      style={{
        paddingTop: COMPOSER_TOP_PADDING,
        paddingBottom: props.bottomInset + COMPOSER_BOTTOM_GUTTER,
      }}
    >
      <View
        className="absolute inset-0 bg-linear-to-b from-screen/0 via-screen/60 to-screen/90 android:hidden"
        pointerEvents="none"
      />
      <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
      <View className="w-full gap-2 self-center" style={{ maxWidth: props.contentMaxWidth }}>
        {error ? (
          <Animated.View
            className="-mx-[12px] shrink-0"
            entering={FadeInDown.duration(180)}
            exiting={FadeOut.duration(120)}
          >
            <ComposerErrorNotice
              message={error}
              onDismiss={() => {
                uploads.dismissError();
                chat.dismissError();
              }}
            />
          </Animated.View>
        ) : null}
        {request && !clarify ? (
          <PaApprovalRequestCard
            key={request.requestId}
            request={request}
            maxHeight={approvalMaxHeight}
            canOperate={!disabled}
            responding={props.respondingIds.has(request.requestId)}
            onRespond={(decision) => void chat.respondRequest(request, decision)}
          />
        ) : null}
        {clarify ? (
          <PaClarifyRequestCard
            key={clarify.requestId}
            environmentId={EnvironmentId.make(props.environmentId)}
            request={clarify}
            maxHeight={requestMaxHeight}
            topInset={COMPOSER_TOP_PADDING}
            lift={props.questionLift}
            onCoverageChange={props.onQuestionCoverageChange}
            onInputFocusChange={props.onFocusChange}
            canOperate={!disabled}
            responding={props.respondingIds.has(clarify.requestId)}
            drafts={props.clarifyAnswers[clarify.requestId] ?? {}}
            onDraftChange={(questionId, value) =>
              chat.setClarifyAnswer(clarify.requestId, questionId, value)
            }
            onSubmit={() => void chat.respondRequest(clarify)}
            onStop={view.running && canInterrupt ? () => void chat.interrupt() : undefined}
          />
        ) : (
          <View>
            {matchingCommands.length > 0 ? (
              <ComposerPopoverAnchor>
                <PaSlashCommandPopover commands={matchingCommands} onSelect={pickCommand} />
              </ComposerPopoverAnchor>
            ) : null}
            <ComposerSurface
              animateLayout={false}
              style={{
                borderRadius: chrome.borderRadius,
                borderCurve: "circular",
                overflow: "hidden",
                paddingVertical: chrome.paddingVertical,
              }}
            >
              <ComposerDictationError
                error={voiceInput.state.phase === "error" ? voiceInput.state.error : null}
                onDismiss={voiceInput.cancel}
              />
              {focused && (hasAttachments || uploads.pastingCount > 0) ? (
                <Animated.View
                  className="px-[14px] pb-2.5 pt-2"
                  entering={COMPOSER_ATTACHMENT_ENTERING}
                  exiting={FadeOut.duration(120)}
                >
                  <ComposerAttachmentStrip
                    environmentId={EnvironmentId.make(props.environmentId)}
                    attachments={uploads.items}
                    pendingImageCount={uploads.pastingCount}
                    removalDisabled={busy || locked}
                    onRemove={(id) => {
                      if (!inFlight.current && !locked) uploads.remove(id);
                    }}
                    onPressPreview={setPreview}
                    onPressDocument={(attachment) =>
                      setPreview({
                        kind: attachment.mimeType === "application/pdf" ? "pdf" : "document",
                        attachment,
                        name: attachment.name,
                        mimeType: attachment.mimeType,
                      })
                    }
                  />
                </Animated.View>
              ) : null}
              <View
                onLayout={(event) => {
                  compactEditor.onRowLayout(event);
                  setRowWidth(event.nativeEvent.layout.width);
                }}
              >
                <ComposerDictationDraftContent
                  className="flex-row items-end"
                  compact
                  hidden={isVoiceInputPresented}
                >
                  {uploads.enabled ? (
                    <ComposerAttachmentButton
                      size={chrome.controlSize}
                      disabled={disabled || busy || locked}
                      supportsImages={
                        capabilities?.attachments?.images === true &&
                        uploads.imageCount < (capabilities.attachments.maxImages ?? Infinity)
                      }
                      supportsFiles={capabilities?.attachments?.files === true}
                      onPickMedia={() => uploads.pick("media")}
                      onPickFiles={() => uploads.pick("files")}
                    />
                  ) : (
                    <View style={{ width: EDITOR_LEADING_INSET - 8 }} />
                  )}
                  <Animated.View
                    className="min-w-0 flex-1"
                    onLayout={compactEditor.onEditorLayout}
                    style={[
                      {
                        minWidth:
                          compactEditor.isExpanded || hasAttachments ? 0 : INLINE_EDITOR_MIN_WIDTH,
                      },
                      compactEditor.containerStyle,
                      compactEditor.isExpanded ? { flex: 0, width: 0 } : undefined,
                    ]}
                  />
                  {/* TalkBack orders siblings by position; outside this row the editor reads after Send. */}
                  <Animated.View
                    style={[
                      compactEditor.editorStyle,
                      // iOS destroys a view under display: none; the editor would lose its focus and caret.
                      Platform.OS === "android" && isVoiceInputPresented
                        ? { display: "none" }
                        : undefined,
                    ]}
                  >
                    <ComposerEditor
                      ref={editorRef}
                      onGoToCitation={props.onGoToCitation}
                      draftWithinLimit={fitsPaMessageLimits}
                      multiline
                      value={draft}
                      readOnly={view.sessionId === null || (busy && hasAttachments) || locked}
                      selection={selection}
                      onChangeText={(text) => {
                        if (!locked && voiceSessionId !== null) {
                          chat.setDraftForSession(voiceSessionId, text);
                        }
                      }}
                      onSelectionChange={setSelection}
                      onPasteImages={(uris) => {
                        if (!disabled && !busy && !locked) void uploads.paste(uris);
                      }}
                      placeholder={
                        slashCommands.length > 0
                          ? gt("Message {name}, or type / for commands…", { name: props.bot.name })
                          : gt("Message {name}", { name: props.bot.name })
                      }
                      onFocus={() => {
                        setFocused(true);
                        props.onFocusChange(true);
                      }}
                      onBlur={() => {
                        setFocused(false);
                        props.onFocusChange(false);
                      }}
                      onSubmit={(alternate) => {
                        const first = matchingCommands[0];
                        if (first && !isCompletePaSlashCommand(draft, slashCommands))
                          pickCommand(first);
                        else {
                          void send(
                            alternate ? (sendPresentation.alternate ?? undefined) : undefined,
                          );
                        }
                      }}
                      submitTitle={sendPresentation.label}
                      alternateSubmitTitle={
                        sendPresentation.alternate === null
                          ? sendPresentation.label
                          : messages(FOLLOW_UP_ACTION_LABEL[sendPresentation.alternate])
                      }
                      {...compactEditor.editorProps}
                      textStyle={textStyle}
                    />
                  </Animated.View>
                  {!focused ? (
                    <CompactComposerAttachments
                      environmentId={EnvironmentId.make(props.environmentId)}
                      attachments={uploads.items}
                      rowWidth={rowWidth}
                      onPressPreview={busy || locked ? undefined : setPreview}
                    />
                  ) : null}
                  <View
                    className="min-w-0 shrink flex-row items-center"
                    style={
                      compactEditor.isExpanded ? { flex: 1, justifyContent: "flex-end" } : undefined
                    }
                  >
                    {props.canSelectModel && capabilities?.models.supported ? (
                      <Animated.View
                        key={compactEditor.isExpanded ? "expanded" : "compact"}
                        className="min-w-0 shrink flex-row items-center"
                        entering={compactEditor.toolbarControlsEntering}
                      >
                        {/* Only the expanded label can truncate; shrinking the icon-only control clips the icon. */}
                        <View className={compactEditor.isExpanded ? "min-w-0 shrink" : "shrink-0"}>
                          <PaComposerModelControl
                            size={chrome.controlSize}
                            label={props.modelLabel}
                            provider={props.modelProvider}
                            model={props.modelId}
                            reasoningLabel={props.reasoningLabel}
                            iconOnly={!compactEditor.isExpanded}
                            onPress={openModel}
                          />
                        </View>
                      </Animated.View>
                    ) : null}
                    <ComposerDictationStartAction
                      size={chrome.controlSize}
                      state={voiceInput.state}
                      isAvailable={voiceInput.isAvailable}
                      disabled={disabled || busy || locked}
                      onStart={() => void startDictation()}
                      onCancel={voiceInput.cancel}
                    />
                    {showStopAction ? (
                      stopButton
                    ) : (
                      <SendActionButton
                        size={chrome.controlSize}
                        accessibilityLabel={sendPresentation.label}
                        presentation={sendPresentation}
                        disabled={!canSend}
                        onSend={(followUp) => void send(followUp)}
                      />
                    )}
                  </View>
                </ComposerDictationDraftContent>
              </View>
              <Animated.View
                accessibilityElementsHidden={!isVoiceInputPresented}
                collapsable={false}
                importantForAccessibility={isVoiceInputPresented ? "auto" : "no-hide-descendants"}
                pointerEvents={isVoiceInputPresented ? "auto" : "none"}
                style={{ position: "absolute", bottom: chrome.paddingVertical, left: 0, right: 0 }}
              >
                <ComposerDictationToolbar
                  showsDictation={isVoiceInputPresented}
                  visible={isVoiceInputPresented}
                >
                  <ComposerToolbarRow
                    paddingBottom={0}
                    paddingHorizontal={0}
                    paddingTop={0}
                    style={{ gap: 0 }}
                  >
                    <ComposerDictationCancelAction
                      size={chrome.controlSize}
                      presentation={voicePresentation}
                      onCancel={voiceInput.cancel}
                    />
                    <ComposerDictationStatus
                      audioLevels={voiceInput.audioLevels}
                      elapsedSeconds={voiceInput.elapsedSeconds}
                      phase={voiceInput.state.phase}
                      presentation={voicePresentation}
                    />
                    <View className="shrink-0 flex-row items-center">
                      <ComposerDictationPrimaryAction
                        size={chrome.controlSize}
                        state={voiceInput.state}
                        presentation={voicePresentation}
                        isAvailable={voiceInput.isAvailable}
                        disabled={disabled || busy}
                        onStart={() => void startDictation()}
                        onConfirm={voiceInput.stop}
                        onCancel={voiceInput.cancel}
                      />
                      {showStopAction ? stopButton : null}
                    </View>
                  </ComposerToolbarRow>
                </ComposerDictationToolbar>
              </Animated.View>
            </ComposerSurface>
            {!props.canOperate ? (
              <Text className="pt-2 text-xs text-foreground-muted">
                <T>This connection cannot control this task. You can still edit your draft.</T>
              </Text>
            ) : null}
          </View>
        )}
      </View>
    </Animated.View>
  );
}

/** The Code composer's model trigger, fed by a PA engine's provider and model ids. */
function PaComposerModelControl(props: {
  readonly size: "regular" | "large";
  readonly label: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly reasoningLabel: string | null;
  readonly iconOnly: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const iconKey = paProviderIconKey(props.provider, props.model);
  const label = props.label ?? gt("Choose model");
  return (
    <ComposerInlineControl
      accessibilityLabel={[gt("Model and reasoning settings"), label, props.reasoningLabel]
        .filter(Boolean)
        .join(", ")}
      size={props.size}
      emphasized
      icon={iconKey ? undefined : "brain"}
      renderIcon={iconKey ? (size) => <ProviderIcon provider={iconKey} size={size} /> : undefined}
      label={label}
      iconOnly={props.iconOnly}
      suffix={
        props.reasoningLabel ? (
          <Text
            className={
              props.size === "large"
                ? "text-sm text-foreground-muted"
                : "text-xs text-foreground-muted"
            }
            numberOfLines={1}
          >
            {props.reasoningLabel}
          </Text>
        ) : undefined
      }
      maxWidth="100%"
      onPress={props.onPress}
    />
  );
}
