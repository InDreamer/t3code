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
  Pressable: (props: {
    children: ReactNode;
    className?: string;
    accessibilityLabel: string;
    accessibilityState: { expanded: boolean };
    onPress: () => void;
  }) => (
    <button
      className={props.className}
      aria-label={props.accessibilityLabel}
      aria-expanded={props.accessibilityState.expanded}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: ({ children }: { children: ReactNode }) => <div>{children}</div> },
}));
vi.mock("react-native-svg", () => ({
  default: ({ children }: { children: ReactNode }) => <svg>{children}</svg>,
  Defs: "defs",
  LinearGradient: "linearGradient",
  Rect: "rect",
  Stop: ({ stopColor }: { stopColor: string }) => <stop stopColor={stopColor} />,
}));
vi.mock("uniwind", () => ({
  withUniwind:
    (Component: (props: { color: string }) => ReactNode) =>
    ({ colorClassName, ...props }: { colorClassName: string }) => (
      <Component {...props} color={colorClassName} />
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
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ComposerAttachmentStrip", () => ({
  ComposerAttachmentStrip: () => <button>Remove attachment</button>,
}));
vi.mock("../threads/ComposerAttachmentButton", () => ({
  ComposerAttachmentButton: () => <button>Attach</button>,
}));
vi.mock("../threads/ComposerPopoverAnchor", () => ({ ComposerPopoverAnchor: () => null }));
vi.mock("../settings/appearance/useScaledTextRole", () => ({ useComposerTextRole: () => ({}) }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("./PaSlashCommandPopover", () => ({ PaSlashCommandPopover: () => null }));
vi.mock("./PaRequestCards", () => ({ PaClarifyRequestCard: () => <aside>Clarify</aside> }));
vi.mock("./usePaAttachments", () => ({ usePaAttachments: () => ({ items: [{}], enabled: true }) }));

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
  const citeRef: Props["citeRef"] = { current: null };
  const liveTurn = createInitialPaLiveTurn("session");
  const props: Props = {
    environmentId: "env",
    bot: { botId: "bot", name: "Bot" } as Props["bot"],
    capabilities: {
      models: { supported: true },
      commands: { supported: false },
      execution: {},
    } as Props["capabilities"],
    chat: {
      getDraftFor: read,
      setDraftForSession: write,
      isDisposed: () => false,
      getState: () => ({ activeSessionId: "session" }),
    } as unknown as Props["chat"],
    citeRef,
    sending: false,
    slashCommands: [],
    respondingIds: new Set(),
    queueBusyIds: new Set(),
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
    requestMaxHeight: 400,
    onOpenModel: vi.fn(),
    onFocusChange: vi.fn(),
    onHeightChange: vi.fn(),
    hidden: false,
    onGoToCitation: vi.fn(),
    onCiteAvailabilityChange: available,
  };
  const render = (patch: Partial<typeof liveTurn> = {}) =>
    act(() =>
      root.render(
        <PaComposer {...props} view={{ ...props.view, liveTurn: { ...liveTurn, ...patch } }} />,
      ),
    );
  render();
  return {
    container,
    read,
    write,
    available,
    citeRef,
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

it("gives context usage its own strip above the attachment and composer controls", () => {
  using screen = mount();
  const toggle = () =>
    screen.container.querySelector<HTMLButtonElement>('button[aria-label^="Context usage"]');
  expect(toggle()).toBeNull();
  screen.render({ usage: { contextUsed: 1, contextMax: 4, contextPercent: 25 } });
  const strip = toggle()!;
  const surface = strip.nextElementSibling!;
  expect(surface.getAttribute("aria-label")).toBe("Composer surface");
  expect(strip.classList.contains("absolute")).toBe(false);
  expect([...surface.querySelectorAll("button")].map((b) => b.textContent)).toEqual(
    expect.arrayContaining([
      "Remove attachment",
      "Attach",
      "Send",
      "Model and reasoning settings, Model",
    ]),
  );
  act(() => strip.click());
  expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
});

it("lights the composer's own outline to the used share, rounded like the one-row pill", () => {
  using screen = mount();
  const edge = () => {
    const surface = screen.container.querySelector('[aria-label="Composer surface"]')!;
    const rect = surface.querySelector('[data-testid="pa-context-edge"] rect');
    return (
      rect && {
        radius: rect.getAttribute("rx"),
        end: surface.querySelector("linearGradient")?.getAttribute("x2"),
        color: surface.querySelector("stop")?.getAttribute("stop-color"),
      }
    );
  };
  expect(edge()).toBeNull();
  screen.render({ usage: { contextUsed: 1, contextMax: 4, contextPercent: 25 } });
  expect(edge()).toEqual({ radius: "24", end: "0.25", color: "accent-foreground" });
  screen.render({ usage: { contextUsed: 9, contextMax: 10, contextPercent: 90 } });
  expect(edge()).toEqual({ radius: "24", end: "0.9", color: "accent-warning" });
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
