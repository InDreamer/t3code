import { act, useLayoutEffect, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { SecretTextInputProps } from "../../components/ui/SecretTextInput.types";
import { PaClarifyRequestCard, PaSecretRequestCard } from "./PaRequestCards";

vi.mock("react-native", () => ({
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
  AppTextInput: (props: {
    accessibilityLabel: string;
    value: string;
    maxLength?: number;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      maxLength={props.maxLength}
      value={props.value}
      onChange={(event) => props.onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenWebLink: () => undefined }));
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
        maxHeight={400}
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
          maxHeight={420}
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
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(custom, "hotfix");
    custom.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(drafts).toEqual({ q: { customAnswer: "hotfix" } });
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="release"]')!.click());
  expect(drafts).toEqual({ q: { customAnswer: "", selectedOptionValues: ["release"] } });
  expect(custom.value).toBe("");
  expect(submitButton().disabled).toBe(false);
  act(() => submitButton().click());
  expect(submit).toHaveBeenCalledOnce();

  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click());
  expect(stop).toHaveBeenCalledOnce();
  act(() =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Collapse user input"]')!.click(),
  );
  expect(container.textContent).not.toContain("Question 1");
  expect(container.textContent).toContain("User input needed");
});
