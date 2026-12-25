import { createInitialPaLiveTurn } from "@t3tools/client-runtime/pa/timeline";
import { EnvironmentId, MessageId, PA_MESSAGE_MAX_CHARS, ThreadId } from "@t3tools/contracts";
import { act, type ComponentProps, type ReactNode, type Ref } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { PaComposer } from "./PaComposer";

const ui = vi.hoisted(() => ({
  session: { cancel: vi.fn(), controller: { currentState: { phase: "idle" } } },
  start: vi.fn(),
  flush: vi.fn<() => Promise<void>>(),
  alert: vi.fn(),
}));

vi.mock("@effect/atom-react", () => ({ useAtomValue: () => ui }));
vi.mock("../voice-input/VoiceInputProvider", () => ({ voiceInputAtom: {} }));
vi.mock("../voice-input/useVoiceInputController", () => ({
  useVoiceInputController: () => ({
    state: ui.session.controller.currentState,
    blocksSubmission: ui.session.controller.currentState.phase === "recording",
    freezesEditor: ui.session.controller.currentState.phase === "recording",
    isAvailable: true,
    start: ui.start,
  }),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: (props: { children?: ReactNode; testID?: string; onLayout?: (event: object) => void }) => (
    <div
      data-testid={props.testID}
      ref={(node) => {
        if (node && props.testID) props.onLayout?.({ nativeEvent: { layout: { height: 48 } } });
      }}
    >
      {props.children}
    </div>
  ),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: ({ children }: { children: ReactNode }) => <div>{children}</div> },
  FadeInDown: { duration: () => undefined },
  FadeOut: { duration: () => undefined },
  useDerivedValue: () => ({ value: 0 }),
}));
vi.mock("../../state/preferences", () => ({ mobilePreferencesAtom: {} }));
vi.mock("../threads/ComposerErrorNotice", () => ({ ComposerErrorNotice: () => null }));
vi.mock("../threads/SendActionButton", () => ({
  FOLLOW_UP_ACTION_LABEL: {},
  SendActionButton: (props: {
    accessibilityLabel: string;
    disabled: boolean;
    onSend: (followUp?: "queue") => void;
  }) => (
    <>
      <button disabled={props.disabled} onClick={() => props.onSend()}>
        {props.accessibilityLabel}
      </button>
      <button onClick={() => props.onSend("queue")}>Queue instead</button>
    </>
  ),
}));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardController: {} }));
vi.mock("../../components/ComposerSurface", () => ({
  COMPOSER_BOTTOM_GUTTER: 8,
  INLINE_EDITOR_MIN_WIDTH: 80,
  ComposerSurface: ({ children }: { children: ReactNode }) => (
    <section aria-label="Composer surface">{children}</section>
  ),
  useCompactComposerEditor: () => ({}),
  useComposerChrome: () => ({ borderRadius: 27 }),
  useComposerTextStyle: () => ({}),
}));
vi.mock("../../components/ComposerEditor", async () => {
  const { useImperativeHandle } = await import("react");
  return {
    ComposerEditor: ({ ref }: { ref: Ref<{ flushPendingInput: typeof ui.flush }> }) => {
      useImperativeHandle(ref, () => ({ flushPendingInput: ui.flush }));
      return <textarea />;
    },
  };
});
vi.mock("../../components/ComposerToolbar", () => {
  const action = ({ accessibilityLabel }: { accessibilityLabel: string }) => (
    <button>{accessibilityLabel}</button>
  );
  return {
    ComposerActionButton: action,
    ComposerInlineControl: action,
    ComposerToolbarRow: () => null,
  };
});
vi.mock("../voice-input/ComposerDictationControl", () => ({
  ComposerDictationDraftContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ComposerDictationStartAction: ({ onStart }: { onStart: () => void }) => (
    <button onClick={onStart}>Dictate</button>
  ),
  ComposerDictationToolbar: () => null,
  ComposerDictationError: () => null,
  ComposerDictationCancelAction: () => null,
  ComposerDictationStatus: () => null,
  ComposerDictationPrimaryAction: () => null,
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: ui.alert }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ComposerAttachmentStrip", () => ({
  ComposerAttachmentStrip: () => <button>Remove attachment</button>,
}));
vi.mock("../threads/CompactComposerAttachments", () => ({
  CompactComposerAttachments: () => null,
}));
vi.mock("../threads/ComposerAttachmentButton", () => ({
  ComposerAttachmentButton: () => <button>Attach</button>,
}));
vi.mock("../threads/ComposerPopoverAnchor", () => ({ ComposerPopoverAnchor: () => null }));
vi.mock("../settings/appearance/useScaledTextRole", () => ({ useComposerTextRole: () => ({}) }));
vi.mock("./PaSlashCommandPopover", () => ({ PaSlashCommandPopover: () => null }));
vi.mock("./PaRequestCards", () => ({
  PaApprovalRequestCard: () => <aside>Approval</aside>,
  PaClarifyRequestCard: () => <aside>Clarify</aside>,
}));
vi.mock("./usePaAttachments", () => ({
  usePaAttachments: () => ({ items: [], pastingCount: 0, enabled: true, upload: async () => [] }),
}));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  ui.session.controller.currentState.phase = "idle";
});

function mount() {
  type Props = ComponentProps<typeof PaComposer>;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const write = vi.fn();
  const read = vi.fn(() => "");
  const available = vi.fn();
  const steer = vi.fn(async () => undefined);
  const send = vi.fn(async () => true);
  const citeRef: Props["citeRef"] = { current: null };
  const liveTurn = createInitialPaLiveTurn("session");
  let chatState = {};
  const props: Props = {
    environmentId: "env",
    bot: { botId: "bot", name: "Bot" } as Props["bot"],
    capabilities: {
      models: { supported: true },
      commands: { supported: false },
      execution: { queue: true, steer: true },
    } as Props["capabilities"],
    chat: {
      getDraftFor: read,
      setDraftForSession: write,
      isDisposed: () => false,
      failedAttachmentKey: () => null,
      getState: () => chatState,
      steer,
      send,
    } as unknown as Props["chat"],
    citeRef,
    sending: false,
    slashCommands: [],
    respondingIds: new Set(),
    clarifyAnswers: {},
    view: { sessionId: "session", running: false, draft: "", liveTurn },
    canSelectModel: true,
    canOperate: true,
    onSend: vi.fn(),
    modelLabel: "Model",
    modelProvider: null,
    modelId: null,
    reasoningLabel: null,
    bottomInset: 0,
    requestMaxHeight: { value: 400 } as Props["requestMaxHeight"],
    questionLift: { value: 0 } as Props["questionLift"],
    onQuestionCoverageChange: vi.fn(),
    onOpenModel: vi.fn(),
    onFocusChange: vi.fn(),
    onHeightChange: vi.fn(),
    hidden: false,
    onGoToCitation: vi.fn(),
    onCiteAvailabilityChange: available,
  };
  const render = (patch: Partial<typeof liveTurn> = {}, draft = "") => {
    const turn = { ...liveTurn, ...patch };
    const window = { messages: [], olderCursor: null };
    chatState = {
      activeSessionId: "session",
      drafts: { session: draft },
      sessions: [],
      sessionCache: {},
      localBySession: {},
      messages: { sessionId: "session", window },
      liveTurnsBySession: { session: turn },
    };
    const view = { ...props.view, draft, liveTurn: turn, running: turn.phase === "running" };
    act(() => root.render(<PaComposer {...props} view={view} />));
  };
  render();
  return {
    container,
    read,
    write,
    available,
    citeRef,
    steer,
    send,
    render,
    [Symbol.dispose]() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

const clarify = {
  requestId: "r",
  title: "Question",
  kind: "clarify" as const,
  detail: "",
  questions: [{ id: "q", prompt: "Which?" }],
};

it("cancels the session's recording when Clarify takes over and restores Cite when it closes", () => {
  using screen = mount();
  ui.session.controller.currentState.phase = "recording";
  screen.render();
  expect(screen.available).toHaveBeenLastCalledWith(false);
  expect(screen.citeRef.current).toBeNull();
  screen.render({ openRequests: [clarify] });
  expect(ui.session.cancel).toHaveBeenCalledWith(JSON.stringify(["pa", "env", "bot", "session"]));
  ui.session.controller.currentState.phase = "idle";
  screen.render({ openRequests: [clarify] });
  expect(screen.citeRef.current).toBeNull();
  screen.render();
  expect(screen.available).toHaveBeenLastCalledWith(true);
});

it("drops a dictation start still waiting for native editor input when Clarify arrives", async () => {
  using screen = mount();
  const pending = Promise.withResolvers<void>();
  ui.flush.mockReturnValueOnce(pending.promise);
  act(() =>
    [...screen.container.querySelectorAll("button")]
      .find((b) => b.textContent === "Dictate")!
      .click(),
  );
  expect(ui.flush).toHaveBeenCalledOnce();
  screen.render({ openRequests: [clarify] });
  await act(async () => pending.resolve());
  expect(ui.start).not.toHaveBeenCalled();
});

it("steers a running turn by default, queues on request, and leaves the button to Stop", async () => {
  using screen = mount();
  const button = (label: string) =>
    [...screen.container.querySelectorAll("button")].find((item) => item.textContent === label);
  const phase = "running";
  screen.render({ phase });
  expect(button("Stop agent")).toBeDefined();
  expect(button("Steer")).toBeUndefined();

  screen.render({ phase }, "Use the new API");
  expect(button("Stop agent")).toBeUndefined();
  await act(async () => button("Steer")!.click());
  expect(screen.steer).toHaveBeenCalledWith("Use the new API");
  await act(async () => button("Queue instead")!.click());
  expect(screen.send).toHaveBeenCalledWith(
    "Use the new API",
    expect.objectContaining({ queued: true }),
  );

  // The turn waits on an answer, so a draft cannot go anywhere yet.
  screen.render(
    { phase, openRequests: [{ requestId: "a", title: "Run", kind: "approval", detail: "" }] },
    "Use the new API",
  );
  expect(button("Stop agent")).toBeDefined();
});

it("refuses to insert a quote that would put the expanded PA draft over its limit", () => {
  using screen = mount();
  screen.read.mockReturnValue("x".repeat(PA_MESSAGE_MAX_CHARS - 1));
  act(() =>
    screen.citeRef.current?.({
      version: 1,
      environmentId: EnvironmentId.make("env"),
      threadId: ThreadId.make("pa/bot/session"),
      messageId: MessageId.make("row"),
      text: "quote",
      start: 0,
      end: 5,
      prefix: "",
      suffix: "",
    }),
  );
  expect(screen.write).not.toHaveBeenCalled();
  expect(ui.alert).toHaveBeenCalledWith("Could not add quote", expect.stringContaining("too long"));
});
