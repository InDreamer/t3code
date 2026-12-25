import { act, useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { EnvironmentId } from "@t3tools/contracts";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { SecretTextInputProps } from "../../components/ui/SecretTextInput.types";
import { PaApprovalRequestCard, PaClarifyRequestCard, PaSecretRequestCard } from "./PaRequestCards";

vi.mock("react-native-reanimated", () => {
  const Box = ({ children }: { children?: ReactNode }) => <section>{children}</section>;
  return {
    default: { View: Box, ScrollView: Box },
    Easing: { out: () => undefined },
    runOnJS: (callback: unknown) => callback,
    useAnimatedReaction: () => undefined,
    useAnimatedStyle: () => ({}),
    useDerivedValue: () => ({ value: 1 }),
    useSharedValue: (value: number) => ({ value, set: () => undefined }),
    withTiming: (value: number) => value,
  };
});
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Keyboard: { dismiss: () => undefined },
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  ScrollView: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
    accessibilityState,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
    accessibilityState?: { checked?: boolean };
  }) => (
    <button
      aria-label={accessibilityLabel}
      aria-checked={accessibilityState?.checked}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/ControlPill", () => ({
  ControlPill: (props: { accessibilityLabel: string; onPress: () => void }) => (
    <button aria-label={props.accessibilityLabel} onClick={props.onPress} />
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput(props: {
    ref: Ref<{ clear: () => void }>;
    defaultValue: string;
    maxLength?: number;
    onChangeText: (value: string) => void;
  }) {
    const input = useRef<HTMLInputElement>(null);
    useImperativeHandle(props.ref, () => ({
      clear: () => {
        input.current!.value = "";
      },
    }));
    return (
      <input
        ref={input}
        aria-label="Custom answer"
        maxLength={props.maxLength}
        defaultValue={props.defaultValue}
        onInput={(event) => props.onChangeText(event.currentTarget.value)}
      />
    );
  },
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../threads/QuestionAttachments", () => ({ QuestionAttachments: () => null }));
vi.mock("../../state/entities", () => ({ useLiveThreadLinkLabels: (text: string) => text }));
vi.mock("../../native/useOpenPullRequest", () => ({ useOpenPullRequest: () => () => undefined }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../files/FileMarkdownPreview", () => ({
  useMarkdownPreviewStyles: () => ({ nativeTextStyle: {} }),
}));
vi.mock("../../native/SelectableMarkdownText", () => ({
  SelectableMarkdownText: (props: { markdown: string }) => <p>{props.markdown}</p>,
}));
vi.mock("../../components/ui/SecretTextInput", () => ({
  SecretTextInput(props: SecretTextInputProps) {
    const ref = useRef<HTMLInputElement>(null);
    useLayoutEffect(() => {
      props.onMount?.({ focus: () => ref.current?.focus() });
      return () => props.onMount?.(null);
    }, [props.onMount]);
    return (
      <input
        ref={ref}
        aria-label={props.accessibilityLabel}
        defaultValue={props.value}
        onInput={(event) => props.onChangeText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") props.onSubmitEditing(event.currentTarget.value);
        }}
      />
    );
  },
}));

it("advances to the next secret and includes the native Done event's final character", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  using _root = {
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
  const answer = vi.fn(async () => true);
  act(() =>
    root.render(
      <PaSecretRequestCard
        request={{
          kind: "secret",
          requestId: "login",
          title: "Login",
          detail: "",
          fields: [
            { id: "user", label: "User", required: true },
            { id: "key", label: "Key", required: true },
          ],
        }}
        responding={false}
        onAnswer={answer}
      />,
    ),
  );
  const [user, key] = container.querySelectorAll("input");
  act(() => {
    user!.value = "sam";
    user!.dispatchEvent(new Event("input", { bubbles: true }));
    user!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(document.activeElement).toBe(key);
  expect(answer).not.toHaveBeenCalled();
  await act(async () => {
    key!.value = "complete";
    key!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(answer).toHaveBeenCalledWith({ type: "submit", values: { user: "sam", key: "complete" } });
});

it("renders a clarify question once and keeps an option apart from a typed answer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  using _root = {
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
  let drafts = {};
  const submit = vi.fn();
  const stop = vi.fn();
  const request = {
    kind: "clarify" as const,
    requestId: "branch",
    title: "Which branch?",
    detail: "Which branch?",
    questions: [{ id: "q", prompt: "Which branch?", options: ["main", "release"] }],
  };
  const show = () =>
    act(() =>
      root.render(
        <PaClarifyRequestCard
          request={request}
          responding={false}
          canOperate
          drafts={drafts}
          environmentId={EnvironmentId.make("env")}
          maxHeight={{ value: 420 } as never}
          topInset={0}
          lift={{ value: 0, set: () => undefined } as never}
          onCoverageChange={() => undefined}
          onInputFocusChange={() => undefined}
          onDraftChange={(questionId, draft) => {
            drafts = { ...drafts, [questionId]: draft };
            show();
          }}
          onSubmit={submit}
          onStop={stop}
        />,
      ),
    );
  show();
  expect(container.textContent?.match(/Which branch\?/g)).toHaveLength(1);
  expect(container.textContent).toContain("Fill in the pending answers");
  expect(container.textContent).toContain("Question 1");
  const submitButton = () =>
    [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Submit answers",
    )!;
  expect(submitButton().disabled).toBe(true);

  const custom = container.querySelector<HTMLInputElement>('input[aria-label="Custom answer"]')!;
  expect(custom.maxLength).toBe(16000);
  act(() => {
    custom.value = "hotfix";
    custom.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(drafts).toEqual({ q: { customAnswer: "hotfix" } });
  const option = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
  act(() => option("release").click());
  expect(drafts).toEqual({ q: { customAnswer: "", selectedOptionValues: ["release"] } });
  expect(custom.value).toBe("");
  expect(submitButton().disabled).toBe(false);
  act(() => submitButton().click());
  expect(submit).toHaveBeenCalledOnce();

  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click());
  expect(stop).toHaveBeenCalledOnce();
});

it("offers a Bot's approval choices with Code's card and sends the picked one", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const respond = vi.fn();
  act(() =>
    root.render(
      <PaApprovalRequestCard
        request={{
          kind: "approval",
          requestId: "run",
          title: "Run command",
          detail: "Needs network access",
          command: "gh workflow run",
          options: [
            { id: "once", label: "Allow once", intent: "allow" },
            { id: "deny", label: "Deny", intent: "deny" },
          ],
        }}
        responding={false}
        canOperate
        maxHeight={{ value: 420 } as never}
        onRespond={respond}
      />,
    ),
  );
  expect(container.textContent).toContain("gh workflow run");
  expect(container.textContent).toContain("Needs network access");
  act(() =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === "Deny")!.click(),
  );
  expect(respond).toHaveBeenCalledWith("deny");
});
