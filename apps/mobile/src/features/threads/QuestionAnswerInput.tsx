import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { TextInputInstance } from "react-native";

import { AppTextInput as TextInput } from "../../components/ui/AppText";

/** The typed answer under a question's options. */
export function QuestionAnswerInput(props: {
  readonly multiline?: boolean;
  readonly maxLength?: number | undefined;
  readonly disabled: boolean;
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly onInputFocusChange?: ((focused: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const focusedRef = useRef(false);
  const onInputFocusChange = props.onInputFocusChange;
  // Unmounted inputs never emit onBlur; explicitly release keyboard ownership.
  const releaseFocus = useEffectEvent(() => {
    if (focusedRef.current) onInputFocusChange?.(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases keyboard ownership on unmount, since an unmounted native input never emits blur
  useEffect(() => () => releaseFocus(), []);
  // A controlled value makes Fabric rebuild the native text on every keystroke, which discards
  // iOS's pending autocorrection. The input owns its text; the only outside write is an option
  // selection clearing the draft.
  const inputRef = useRef<TextInputInstance>(null);
  const [initialText] = useState(props.value);
  const nativeText = useRef(props.value);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes an option selection's cleared draft into the uncontrolled native input
  useEffect(() => {
    if (props.value !== "" || nativeText.current === "") return;
    nativeText.current = "";
    inputRef.current?.clear();
  }, [props.value]);
  return (
    <TextInput
      ref={inputRef}
      defaultValue={initialText}
      multiline={props.multiline}
      submitBehavior={props.multiline ? "newline" : undefined}
      editable={!props.disabled}
      onChangeText={(text) => {
        nativeText.current = text;
        props.onChangeText(text);
      }}
      onFocus={() => {
        focusedRef.current = true;
        onInputFocusChange?.(true);
      }}
      onBlur={() => {
        focusedRef.current = false;
        onInputFocusChange?.(false);
      }}
      maxLength={props.maxLength}
      placeholder={gt("Or type a custom answer")}
      className="min-h-[54px] rounded-2xl border border-input-border bg-input px-3.5 py-3 font-sans text-base text-foreground"
    />
  );
}
