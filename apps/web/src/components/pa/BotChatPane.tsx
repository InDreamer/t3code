import { useAtomValue } from "@effect/atom-react";
import { paBotChatView } from "@t3tools/client-runtime/pa/bot-chat";
import { paLiveTurnScrollSignature, selectPaQuickCommands } from "@t3tools/client-runtime/pa/chat";
import {
  formatPaSessionSource,
  summarizePaLiveActivity,
} from "@t3tools/client-runtime/pa/presentation";
import { paCitationThreadId, parsePaCitationThreadId } from "@t3tools/shared/paCitations";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  ThreadId,
  type AssistantCitation,
  type PaBotSummary,
  type PaCapabilities,
  type PaSlashCommand,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { Loader2Icon, Settings2Icon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { isElectron } from "~/env";
import { useSoftwareKeyboardOpen } from "~/hooks/useSoftwareKeyboardOpen";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { cn } from "../../lib/utils";
import {
  useConnectedEnvironmentIds,
  useEnvironment,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { AssistantCitationOpenContext } from "../chat/AssistantCitationChip";
import { AssistantSelectionToolbar } from "../chat/AssistantSelectionToolbar";
import { ThreadErrorBanner } from "../chat/ThreadErrorBanner";
import { ScrollToEndButton } from "../chat/TimelineOverlays";
import { WorkLogBlock } from "../chat/WorkLog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { useMobileSidebarSheetMounted } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { BotAvatar } from "./BotAvatar";
import {
  paSelectModelPermissionAtom,
  paSendPermissionAtom,
  paUpdateMetaPermissionAtom,
} from "./paApi";
import { findPaCitationSource, revealPaCitation } from "./paCitationReveal";
import { PaComposer, type PaComposerCite } from "./PaComposer";
import { PaQueuedMessages } from "./PaQueuedMessages";
import { PaApprovalRow } from "./PaRequestRows";
import { PaSecretRequestForm } from "./PaSecretRequestForm";
import { PaSessionDetails } from "./PaSessionDetails";
import { PaSessionPicker } from "./PaSessionPicker";
import {
  PaAssistantMessageRow,
  PaCompactionRow,
  PaLiveTurnView,
  PaSystemOutputRow,
  PaUserMessageRow,
  PaWorkGroupRow,
} from "./PaTimelineRows";
import { usePaBotChat } from "./usePaBotChat";

const NO_SLASH_COMMANDS: ReadonlyArray<PaSlashCommand> = [];
const SCROLL_NEAR_BOTTOM_PX = 96;
/** How many older pages a citation jump loads before giving up on finding its message. */
const CITATION_JUMP_MAX_PAGES = 20;

export function BotChatPane({
  bot,
  capabilities,
  selectedSessionId,
  obscured = false,
  onSelectSession,
  onOpenSettings,
  onActivity,
}: {
  readonly bot: PaBotSummary;
  readonly capabilities: PaCapabilities | null;
  readonly selectedSessionId: string | null;
  readonly obscured?: boolean;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onOpenSettings: () => void;
  readonly onActivity: (patch?: { running?: true; awaiting?: true }) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const connected =
    environmentId !== null &&
    (environment === null || connectedEnvironmentIds.includes(environmentId));
  const canSelectModel = useAtomValue(paSelectModelPermissionAtom(environmentId));
  const canMarkRead = useAtomValue(paUpdateMetaPermissionAtom(environmentId));
  const canOperate = useAtomValue(paSendPermissionAtom(environmentId));
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const readDenied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationReadScope);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [modelPicker, setModelPicker] = useState({ open: false, query: "" });

  const stableSelectSession = useStableCallback(onSelectSession);
  const stableOnActivity = useStableCallback(onActivity);
  const handleVoiceStopped = useStableCallback(() => {
    toastManager.add({ type: "info", title: gt("Voice chat stopped.") });
  });

  const { chat, state } = usePaBotChat(environmentId, bot.botId, {
    selectedSessionId,
    onActivity: stableOnActivity,
    onSessionSelected: stableSelectSession,
    onVoiceStopped: handleVoiceStopped,
  });

  const view = paBotChatView(state);
  const activeSessionId = view.sessionId;
  const transcript = view.transcript;
  const messages = transcript.messages;
  const olderForSession = view.older;
  const liveTurn = view.liveTurn;
  const running = view.running;
  const online = bot.online && connected;
  const openRequests = liveTurn.openRequests;
  const timelineRequests = openRequests.filter((request) => request.kind !== "clarify");
  const composerDisabled = !activeSessionId || !canOperate || !connected || view.readDenied;
  const streamError = liveTurn.error;
  const timelineItems = view.timelineItems;
  const hasLiveTurn = view.hasLiveTurn;
  const activeSession = view.activeSession;
  const draft = view.draft;
  const loadingChat =
    !view.readDenied &&
    ((activeSessionId === null && state.loadingSessions) || view.loadingMessages);

  const commandsSupported = capabilities?.commands.supported !== false;
  const canCreateSession = canOperate && capabilities?.sessions.create !== false;
  const canRenameSession = canOperate && capabilities?.sessions.renameExisting === true;
  const canSteer = capabilities?.execution.steer === true;
  const commands = commandsSupported ? state.slashCommands : NO_SLASH_COMMANDS;
  const slashCommands = commands.filter(
    (command) => canSelectModel || command.handling !== "client:model-picker",
  );
  const quickCommands = selectPaQuickCommands(slashCommands);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  // The selection toolbar subscribes to the viewport element, so it lives in state.
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const citeRef = useRef<PaComposerCite | null>(null);
  const citationJumpRef = useRef<{
    readonly citation: AssistantCitation;
    readonly sessionId: string;
    readonly pagesLeft: number;
  } | null>(null);
  const composerOverlayRef = useRef<HTMLDivElement | null>(null);
  const [composerHeight, setComposerHeight] = useState(116);
  const keyboardOpen = useSoftwareKeyboardOpen();
  const isNearBottomRef = useRef<boolean>(true);
  const lastScrolledSessionRef = useRef<string | null>(null);
  const [scrolledUpForSession, setScrolledUpForSession] = useState<string | null>(null);
  const showScrollToBottom = activeSessionId !== null && scrolledUpForSession === activeSessionId;
  const bottomRef = useRef<HTMLDivElement | null>(null);

  /** Where the reader was before older rows went in above them, restored before paint. */
  const pendingPrependRef = useRef<{
    readonly sessionId: string;
    readonly anchorId: string;
    readonly timelineCount: number;
    readonly scrollHeight: number;
    readonly scrollTop: number;
  } | null>(null);

  const documentActivity = useSyncExternalStore(
    subscribeDocumentActivity,
    getDocumentActivity,
    getDocumentActivity,
  );
  const sidebarMounted = useMobileSidebarSheetMounted();
  const covered = obscured || sidebarMounted;
  const reading = documentActivity.visible && documentActivity.focused && !covered;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only a visible, focused, uncovered chat acknowledges unread replies or creates a missing primary session
  useEffect(() => (reading ? chat.holdVisible() : undefined), [chat, reading]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- feeds latest Bot metadata, primary session hint, and permissions into the retained chat controller
  useEffect(() => {
    chat.setContext({
      capabilities,
      canOperate,
      canMarkRead,
      readDenied,
      unread: bot.unread,
      connected,
      primarySessionId: bot.primarySessionId,
    });
  }, [
    chat,
    capabilities,
    canOperate,
    canMarkRead,
    readDenied,
    bot.unread,
    connected,
    bot.primarySessionId,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connects the controller's /model slash action to this pane's picker state
  useEffect(() => {
    if (!canSelectModel) {
      chat.setOpenModelPicker(null);
      return;
    }
    chat.setOpenModelPicker((query) => setModelPicker({ open: true, query }));
    return () => chat.setOpenModelPicker(null);
  }, [chat, canSelectModel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the floating composer height so the timeline bottom clearance and scroll-to-end pill stay aligned
  useLayoutEffect(() => {
    const el = composerOverlayRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.ceil(el.getBoundingClientRect().height);
      if (next > 0) setComposerHeight((prev) => (prev === next ? prev : next));
    };
    measure();
    return observeResize(el, measure);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores the DOM scroll offset before paint so rows inserted above the viewport do not move what the reader is looking at
  useLayoutEffect(() => {
    const pending = pendingPrependRef.current;
    const el = scrollContainerRef.current;
    if (!pending || !el) return;
    if (pending.sessionId !== activeSessionId) {
      pendingPrependRef.current = null;
      return;
    }
    if (messages[0]?.id === pending.anchorId) return;
    pendingPrependRef.current = null;
    if (!messages.some((message) => message.id === pending.anchorId)) return;
    if (timelineItems.length > pending.timelineCount) {
      // Rows going in above must not read as new rows to follow at the bottom.
      isNearBottomRef.current = false;
      el.scrollTop = pending.scrollTop + (el.scrollHeight - pending.scrollHeight);
    }
  }, [messages, timelineItems.length, activeSessionId]);

  const scrollTargetScore = timelineItems.length * 1000 + paLiveTurnScrollSignature(liveTurn);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- snaps to the end before first paint on initial load / session switch so the top of a long transcript never flashes
  useLayoutEffect(() => {
    const isInitialForSession = lastScrolledSessionRef.current !== activeSessionId;
    if (!isInitialForSession) return;
    isNearBottomRef.current = true;
    if (scrollTargetScore > 0) {
      lastScrolledSessionRef.current = activeSessionId;
      bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
    }
  }, [scrollTargetScore, activeSessionId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows live appends smoothly once the session's initial bottom snap has settled
  useEffect(() => {
    if (
      lastScrolledSessionRef.current === activeSessionId &&
      scrollTargetScore > 0 &&
      isNearBottomRef.current
    ) {
      bottomRef.current?.scrollIntoView({
        behavior: running ? "auto" : "smooth",
        block: "end",
      });
    }
  }, [scrollTargetScore, running, activeSessionId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the software keyboard shrinks the timeline viewport, so a reader following the end would lose the latest message under it
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (keyboardOpen && el && isNearBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [keyboardOpen]);

  const citationThreadRef =
    environmentId && activeSessionId
      ? {
          environmentId,
          threadId: ThreadId.make(paCitationThreadId(bot.botId, activeSessionId)),
        }
      : null;

  const formatSourceLabel = (source: string): string => formatPaSessionSource(source, m);

  const loadOlderMessages = async () => {
    const sessionId = activeSessionId;
    const anchorId = messages[0]?.id;
    if (!sessionId || !transcript.olderCursor || olderForSession?.loading) return;
    const el = scrollContainerRef.current;
    pendingPrependRef.current =
      el && anchorId !== undefined
        ? {
            sessionId,
            anchorId,
            timelineCount: timelineItems.length,
            scrollHeight: el.scrollHeight,
            scrollTop: el.scrollTop,
          }
        : null;
    await chat.loadOlderMessages();
    if (pendingPrependRef.current?.sessionId === sessionId) {
      // If the older page added nothing or was stale, release the guard so bottom-follow stays active.
      const latestFirstId = paBotChatView(chat.getState()).transcript.messages[0]?.id;
      if (latestFirstId === anchorId) pendingPrependRef.current = null;
    }
  };

  /** Reveals a pending citation's message once its row is in the DOM, reading older pages first. */
  const advanceCitationJump = () => {
    const jump = citationJumpRef.current;
    if (!jump) return;
    if (jump.sessionId !== activeSessionId) {
      if (!state.sessions.some((session) => session.sessionId === jump.sessionId)) {
        citationJumpRef.current = null;
      }
      return;
    }
    if (view.loadingMessages || olderForSession?.loading) return;
    const el = scrollContainerRef.current;
    const source = el ? findPaCitationSource(el, jump.citation) : null;
    if (source) {
      citationJumpRef.current = null;
      isNearBottomRef.current = false;
      if (!revealPaCitation(source, jump.citation)) {
        toastManager.add({
          type: "warning",
          title: gt("The quoted text has changed"),
          description: gt("Showing the source message. The saved quote is unchanged."),
        });
      }
      return;
    }
    const pageFailed = jump.pagesLeft < CITATION_JUMP_MAX_PAGES && olderForSession?.error;
    if (transcript.olderCursor && jump.pagesLeft > 0 && !pageFailed) {
      citationJumpRef.current = { ...jump, pagesLeft: jump.pagesLeft - 1 };
      void loadOlderMessages();
      return;
    }
    citationJumpRef.current = null;
    toastManager.add({ type: "warning", title: gt("Could not find the quoted message") });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a citation jump waits for its message's row to reach the DOM after each page or session load
  useLayoutEffect(advanceCitationJump);

  const openCitation = async (citation: AssistantCitation) => {
    const target = parsePaCitationThreadId(citation.threadId);
    const sameBot =
      target !== null && target.botId === bot.botId && citation.environmentId === environmentId;
    // The session may sit past the conversations loaded so far.
    const session =
      sameBot && target.sessionId !== activeSessionId
        ? await chat.findSession(target.sessionId)
        : undefined;
    if (!sameBot || (target.sessionId !== activeSessionId && !session)) {
      toastManager.add({
        type: "warning",
        title: gt("Could not find the quoted message"),
        description: gt("It belongs to a conversation this Bot no longer lists."),
      });
      return;
    }
    citationJumpRef.current = {
      citation,
      sessionId: target.sessionId,
      pagesLeft: CITATION_JUMP_MAX_PAGES,
    };
    if (session) chat.selectSession(session);
    else advanceCitationJump();
  };

  const handleViewportScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < SCROLL_NEAR_BOTTOM_PX;
    isNearBottomRef.current = nearBottom;
    const nextScrolledUp = nearBottom ? null : activeSessionId;
    setScrolledUpForSession((prev) => (prev === nextScrolledUp ? prev : nextScrolledUp));
  };

  // Dragging or tapping the open timeline closes the keyboard, as chat apps do.
  const dismissSoftwareKeyboard = () => {
    const active = document.activeElement;
    if (
      keyboardOpen &&
      active instanceof HTMLElement &&
      composerOverlayRef.current?.contains(active)
    ) {
      active.blur();
    }
  };

  const handleTimelineClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (
      target === event.currentTarget ||
      target === event.currentTarget.firstElementChild ||
      target === bottomRef.current
    ) {
      dismissSoftwareKeyboard();
    }
  };

  const scrollToBottom = () => {
    isNearBottomRef.current = true;
    setScrolledUpForSession(null);
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  };

  const followNewestMessage = () => {
    isNearBottomRef.current = true;
    setScrolledUpForSession(null);
  };

  const controllerReasoning = activeSessionId ? state.sessionReasoning[activeSessionId] : undefined;
  const liveReasoningEffort =
    controllerReasoning?.settingsVersion === state.settingsVersion
      ? controllerReasoning.effort
      : null;

  const scrollToEndSummary = summarizePaLiveActivity(liveTurn, m);

  return (
    <AssistantCitationOpenContext value={(citation) => void openCitation(citation)}>
      <div className="relative flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <BotAvatar
              color={bot.avatarColor}
              shape={bot.avatarShape}
              avatarStyle={bot.avatarStyle}
              size="sm"
              online={online}
              running={running}
              visible={!covered}
              awaiting={openRequests.length > 0}
              starred={bot.isDefault}
            />
            <WorkspaceBreadcrumb ariaLabel={gt("Conversation breadcrumb")} className="flex-1">
              <WorkspaceBreadcrumbItem className="shrink">
                <WorkspaceBreadcrumbText>{bot.name}</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbItem current className="min-w-10 flex-1 gap-2">
                <PaSessionPicker
                  botId={bot.botId}
                  open={sessionsOpen}
                  onOpenChange={setSessionsOpen}
                  triggerLabel={
                    activeSession?.title ||
                    (activeSession?.isPrimary ? gt("Primary conversation") : gt("Conversation"))
                  }
                  sessions={state.sessions}
                  hasMoreSessions={state.sessionsCursor !== null}
                  loadingMoreSessions={state.loadingMoreSessions}
                  activeSessionId={activeSessionId}
                  canCreateSession={canCreateSession}
                  canRenameSession={canRenameSession}
                  formatSourceLabel={formatSourceLabel}
                  onSelectSession={(session) => {
                    setSessionsOpen(false);
                    chat.selectSession(session);
                  }}
                  onCreateSession={() => {
                    setSessionsOpen(false);
                    void chat.createSession();
                  }}
                  onLoadMoreSessions={() => void chat.loadMoreSessions()}
                  onSessionRenamed={(sessionId, title) => chat.patchSession(sessionId, { title })}
                  onError={(message) => chat.setError(message)}
                />
                {online ? null : (
                  <Badge variant="secondary" size="sm">
                    <T>Offline</T>
                  </Badge>
                )}
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <PaSessionDetails todos={liveTurn.todos} usage={liveTurn.usage} />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label={gt("Bot settings")}
              onClick={onOpenSettings}
            >
              <Settings2Icon className="size-4" />
            </Button>
          </div>
        </WorkspacePageHeader>

        {/* The safe-area padding clears a landscape notch; the absolute composer lane adds its own. */}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col pl-safe pr-safe">
          <div className="chat-banner-lane pointer-events-none absolute top-0 z-30 flex flex-col">
            <ThreadErrorBanner
              error={streamError ?? state.initializationError}
              onDismiss={() => chat.dismissError()}
            />
          </div>
          <div
            ref={(element) => {
              scrollContainerRef.current = element;
              setViewport(element);
            }}
            data-assistant-citation-viewport="true"
            onScroll={handleViewportScroll}
            onTouchMove={dismissSoftwareKeyboard}
            onClick={handleTimelineClick}
            className="scrollbar-gutter-both min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain px-3 pt-4 sm:px-8"
          >
            <div className="chat-content-lane flex flex-col">
              {loadingChat ? (
                <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
                  <Loader2Icon className="mr-2 size-4 animate-spin" />
                  <T>Loading conversation…</T>
                </div>
              ) : null}

              {view.readDenied ? (
                <div className="flex flex-col items-center justify-center py-12 text-center text-sm text-muted-foreground">
                  {gt("Could not load messages")}
                </div>
              ) : null}

              {!view.readDenied && !loadingChat && timelineItems.length === 0 && !hasLiveTurn ? (
                <div
                  className={cn(
                    "flex flex-col items-center justify-center text-center",
                    // Keeps the Bot in view above an open keyboard.
                    keyboardOpen ? "gap-2 py-4" : "gap-3 py-16",
                  )}
                >
                  <BotAvatar
                    color={bot.avatarColor}
                    shape={bot.avatarShape}
                    avatarStyle={bot.avatarStyle}
                    size={keyboardOpen ? "md" : "lg"}
                    online={online}
                    running={running}
                    visible={!covered}
                    awaiting={openRequests.length > 0}
                    starred={bot.isDefault}
                  />
                  <div className="space-y-1">
                    <div className="text-base font-semibold">{bot.name}</div>
                    <p className="max-w-xs text-xs text-muted-foreground">
                      {bot.description ||
                        (slashCommands.length > 0
                          ? gt("Start chatting or type / to use {engine} commands.", {
                              engine: bot.engineLabel,
                            })
                          : gt("Start chatting."))}
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-1.5 pt-1">
                    {quickCommands.map((cmd) => (
                      <button
                        key={cmd}
                        type="button"
                        disabled={!canOperate}
                        onClick={() => void chat.send(cmd)}
                        className="rounded-full border border-border/70 bg-muted/40 px-3 py-1 font-mono text-xs text-muted-foreground transition-colors enabled:hover:bg-muted enabled:hover:text-foreground disabled:opacity-50"
                      >
                        {cmd}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {!view.readDenied &&
              !view.loadingMessages &&
              (transcript.olderCursor !== null || olderForSession?.error) ? (
                <div className="flex flex-col gap-1.5 pb-2">
                  {transcript.olderCursor !== null ? (
                    <button
                      type="button"
                      disabled={olderForSession?.loading === true}
                      onClick={() => void loadOlderMessages()}
                      className="flex w-full cursor-pointer items-center gap-3 py-1.5 text-muted-foreground text-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
                    >
                      <span aria-hidden="true" className="h-px flex-1 bg-border/70" />
                      <span className="shrink-0">
                        {olderForSession?.loading
                          ? gt("Loading earlier messages…")
                          : gt("Load earlier messages")}
                      </span>
                      <span aria-hidden="true" className="h-px flex-1 bg-border/70" />
                    </button>
                  ) : null}
                  {olderForSession?.error ? (
                    <p role="status" className="text-center text-muted-foreground text-xs">
                      {olderForSession.error}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {view.readDenied
                ? null
                : timelineItems.map((item) => {
                    switch (item.kind) {
                      case "user":
                        return (
                          <PaUserMessageRow
                            key={item.id}
                            message={item.message}
                            environmentId={environmentId}
                          />
                        );
                      case "work-group":
                        return (
                          <PaWorkGroupRow
                            key={item.id}
                            steps={item.steps}
                            timestamp={item.timestamp}
                          />
                        );
                      case "assistant":
                        return (
                          <PaAssistantMessageRow
                            key={item.id}
                            citationSource={
                              citationThreadRef && !item.isCommentary
                                ? { messageId: item.message.id, ...citationThreadRef }
                                : undefined
                            }
                            text={item.message.text}
                            timestamp={item.message.timestamp}
                            alwaysShowMeta={item.isLatestAssistant && !hasLiveTurn}
                            commentary={item.isCommentary}
                          />
                        );
                      case "compaction":
                        return <PaCompactionRow key={item.id} message={item.message} />;
                      case "system-output":
                        return <PaSystemOutputRow key={item.id} message={item.message} />;
                    }
                  })}

              {hasLiveTurn && !view.readDenied ? <PaLiveTurnView liveTurn={liveTurn} /> : null}

              {view.readDenied || timelineRequests.length === 0 ? null : (
                <WorkLogBlock>
                  {timelineRequests.map((request) =>
                    request.kind === "approval" ? (
                      <PaApprovalRow
                        key={request.requestId}
                        request={request}
                        disabled={composerDisabled || state.respondingIds.has(request.requestId)}
                        onRespond={(decision) => void chat.respondRequest(request, decision)}
                      />
                    ) : composerDisabled || !canManageProviders ? (
                      <p
                        key={request.requestId}
                        className="py-1 text-sm text-muted-foreground"
                        role="status"
                      >
                        <T>
                          You need permission to operate this chat and manage providers to answer
                          this credential request.
                        </T>
                      </p>
                    ) : (
                      <PaSecretRequestForm
                        key={request.requestId}
                        req={request}
                        responding={state.respondingIds.has(request.requestId)}
                        onAnswer={(answer) => chat.respondSecret(request, answer)}
                      />
                    ),
                  )}
                </WorkLogBlock>
              )}

              {view.readDenied ? null : (
                <PaQueuedMessages
                  items={liveTurn.queuedItems}
                  canOperate={canOperate}
                  canSteer={running && canSteer && canOperate}
                  busyIds={state.queueBusyIds}
                  onSteer={(item) => void chat.manageQueuedItem(item, "steer")}
                  onCancel={(item) => void chat.manageQueuedItem(item, "cancel")}
                  onResolveUnknown={(item) => void chat.manageQueuedItem(item, "resolveUnknown")}
                />
              )}

              <div ref={bottomRef} aria-hidden style={{ height: composerHeight + 20 }} />
            </div>
          </div>

          {citationThreadRef && canOperate ? (
            <AssistantSelectionToolbar
              viewport={viewport}
              threadRef={citationThreadRef}
              onCite={(citation, anchor) => citeRef.current?.(citation, anchor) ?? false}
            />
          ) : null}

          {showScrollToBottom ? (
            <ScrollToEndButton
              bottom={composerHeight + 8}
              summary={scrollToEndSummary}
              onScrollToEnd={scrollToBottom}
            />
          ) : null}

          <div
            ref={composerOverlayRef}
            className="chat-composer-lane pointer-events-none absolute inset-x-0 bottom-0 z-20 min-w-0 bg-gradient-to-t from-background via-background/85 to-transparent pt-4"
          >
            <PaComposer
              key={JSON.stringify([environmentId, activeSessionId])}
              environmentId={environmentId}
              bot={bot}
              capabilities={capabilities}
              sessionId={activeSessionId}
              sessionModel={activeSession?.model ?? null}
              draft={draft}
              hasPaneDraft={Object.values(state.drafts).some((text) => text.trim().length > 0)}
              onDraftChange={(value) => chat.setDraft(value)}
              running={running}
              turnKey={liveTurn.startedAt === null ? null : String(liveTurn.startedAt)}
              sending={state.sending}
              canOperate={canOperate && activeSessionId !== null && !view.readDenied}
              connected={connected}
              disabled={composerDisabled}
              slashCommands={commands}
              openRequests={openRequests}
              respondingIds={state.respondingIds}
              canSelectModel={canSelectModel}
              clarifyDrafts={state.clarifyAnswers}
              onClarifyDraftChange={(requestId, questionId, value) =>
                chat.setClarifyAnswer(requestId, questionId, value)
              }
              onSubmitAnswers={(request) => void chat.respondRequest(request)}
              citeRef={citeRef}
              onSend={({ textOverride, ...options }) => {
                followNewestMessage();
                return chat.send(undefined, { ...options, draftText: textOverride });
              }}
              onSteer={(textOverride) => {
                followNewestMessage();
                void chat.steer(textOverride);
              }}
              onInterrupt={() => void chat.interrupt()}
              modelPickerOpen={modelPicker.open}
              onModelPickerOpenChange={(open) =>
                setModelPicker((prev) => (open ? { ...prev, open } : { open: false, query: "" }))
              }
              modelQuery={modelPicker.query}
              onModelQueryChange={(query) => setModelPicker((prev) => ({ ...prev, query }))}
              liveReasoningEffort={liveReasoningEffort}
              modelRefreshVersion={state.settingsVersion}
              onReasoningChanged={(effort) => chat.setReasoning(activeSessionId, effort)}
              onModelChanged={(model, targetSessionId) => {
                if (capabilities?.models.scope === "session" && targetSessionId) {
                  chat.patchSession(targetSessionId, { model });
                }
                onActivity();
              }}
            />
            <div
              aria-hidden
              // The open keyboard already covers the home indicator.
              className={keyboardOpen ? "h-2" : "h-[max(0.75rem,env(safe-area-inset-bottom))]"}
            />
          </div>
        </div>
      </div>
    </AssistantCitationOpenContext>
  );
}
