import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { EnvironmentId, MessageId, ThreadId, type AssistantCitation } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { PaAssistantMessageRow, PaUserMessageRow } from "./PaTimelineRows";

const ui = vi.hoisted(() => ({
  cite: null as ((text: string) => void) | null,
  openThread: vi.fn(),
  alert: vi.fn(),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("../threads/useOpenLinkedThread", () => ({ useOpenLinkedThread: () => ui.openThread }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: ui.alert }));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: (props: { label: string; onPress: () => void }) => (
    <button onClick={props.onPress}>{props.label}</button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenWebLink: () => undefined }));
vi.mock("../../lib/copyTextWithHaptic", () => ({}));
vi.mock("../../lib/assetImageSource", () => ({ assetImageSource: () => null }));
vi.mock("../../state/assets", () => ({ useAssetUrl: () => null }));
vi.mock("../threads/messageTimestamp", () => ({ formatMessageTimestamp: () => "" }));
vi.mock("../threads/CopyTextButton", () => ({ CopyTextButton: () => null }));
vi.mock("../threads/CollapsibleUserMessageBody", () => ({
  CollapsibleUserMessageBody: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../threads/use-visible-second-clock", () => ({ useVisibleSecondClock: () => 0 }));
vi.mock("../threads/threadMarkdownStyles", () => ({
  hasWideMessageBlock: () => false,
  useThreadMarkdownStyles: () => ({ user: {}, assistant: {} }),
  useUserBubbleColor: () => "",
}));
vi.mock("../../native/SelectableMarkdownText", () => ({
  SelectableMarkdownText: (props: { markdown: string; onCiteText?: (text: string) => void }) => {
    ui.cite = props.onCiteText ?? null;
    return <p>{props.markdown}</p>;
  },
}));

const source = {
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("pa/hermes%3Amain/deep"),
  messageId: MessageId.make("row-1"),
};

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  return {
    container,
    root,
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

it("cites a selected passage of a stored reply, asking which one when it repeats", () => {
  using screen = mount();
  const onCite = vi.fn();
  act(() =>
    screen.root.render(
      <PaAssistantMessageRow
        text="Ship it today. Then ship it again, ship it."
        citationSource={source}
        onCite={onCite}
      />,
    ),
  );
  act(() => ui.cite?.("Then"));
  expect(onCite).toHaveBeenCalledWith(
    expect.objectContaining({ version: 1, ...source, text: "Then" }),
  );
  act(() => ui.cite?.("ship it"));
  expect(onCite).toHaveBeenCalledTimes(1);
  const second = [...screen.container.querySelectorAll("button")].find(
    (item) => item.textContent === "Occurrence 2 of 2",
  )!;
  act(() => second.click());
  expect(onCite).toHaveBeenLastCalledWith(expect.objectContaining({ text: "ship it" }));
  expect(onCite.mock.lastCall?.[0].start).toBeGreaterThan(onCite.mock.calls[0]![0].start);

  act(() => screen.root.render(<PaAssistantMessageRow text="Streaming reply" streaming />));
  expect(ui.cite).toBeNull();
});

it("cites text after a collapsed <details> block", () => {
  using screen = mount();
  const onCite = vi.fn();
  act(() =>
    screen.root.render(
      <PaAssistantMessageRow
        text={
          "Intro line.\n\n<details>\n<summary>Log</summary>\n\nInside it.\n\n</details>\n\nAfter the log."
        }
        citationSource={source}
        onCite={onCite}
      />,
    ),
  );
  act(() => ui.cite?.("After the log."));
  expect(onCite).toHaveBeenCalledWith(expect.objectContaining({ text: "After the log." }));
  act(() => ui.cite?.("Inside it."));
  expect(onCite).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Inside it." }));
  expect(ui.alert).not.toHaveBeenCalled();
});

it.each(["PA", "Code"])("opens a sent %s quote at its original message", (kind) => {
  using screen = mount();
  const citation: AssistantCitation = {
    version: 1,
    ...source,
    threadId: kind === "PA" ? source.threadId : ThreadId.make("code-thread"),
    text: "Ship it today.",
    prefix: "",
    suffix: " Then",
    start: 0,
    end: 14,
    comment: "Why today?",
  };
  const open = vi.fn();
  ui.openThread.mockClear();
  act(() =>
    screen.root.render(
      <PaUserMessageRow
        environmentId={source.environmentId}
        onOpenCitation={open}
        message={{
          id: "row-2",
          role: "user",
          rowKind: "message",
          text: `Before ${serializeAssistantCitation(citation)} after`,
          timestamp: 1,
        }}
      />,
    ),
  );
  expect(screen.container.textContent).not.toContain("t3-citation://");
  expect(screen.container.textContent).toContain("Before");
  expect(screen.container.textContent).toContain("Why today?");
  expect(screen.container.textContent).toContain("after");
  act(() =>
    screen.container
      .querySelector<HTMLButtonElement>('button[aria-label^="Go to quoted response"]')!
      .click(),
  );
  const go = [...screen.container.querySelectorAll("button")].find(
    (item) => item.textContent === "Go to message",
  )!;
  act(() => go.click());
  if (kind === "PA") {
    expect(open).toHaveBeenCalledWith(citation);
    expect(ui.openThread).not.toHaveBeenCalled();
  } else {
    expect(ui.openThread).toHaveBeenCalledWith(citation);
    expect(open).not.toHaveBeenCalled();
  }
});
