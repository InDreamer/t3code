import {
  secretRequestValue,
  type SecretRequestInput,
} from "@t3tools/client-runtime/secret-request";
import { useGT } from "gt-react-native";
import { useRef, type ReactNode } from "react";
import { View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import type { SecretTextInputHandle } from "../../components/ui/SecretTextInput.types";

const PRIVATE_SYMBOL: AppSymbolName = { ios: "checkmark.shield", android: "lock" };

type SecretValues = Readonly<Record<string, string>>;

/** The secret request card both chats draw in their timeline, around its inputs. */
export function SecretRequestFrame(props: {
  readonly title: string;
  readonly reason: string | null;
  readonly error?: string | null;
  readonly submitLabel: string;
  readonly canSubmit: boolean;
  readonly submitting: boolean;
  readonly note: string;
  readonly onSubmit: () => void;
  readonly onDecline: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <View className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      <View className="gap-1">
        <Text className="font-t3-bold text-base text-foreground">{props.title}</Text>
        {props.reason ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted" selectable>
            {props.reason}
          </Text>
        ) : null}
      </View>
      {props.children}
      {props.error ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-sm text-danger-foreground"
        >
          {props.error}
        </Text>
      ) : null}
      <Button
        label={props.submitLabel}
        tone="primary"
        fullWidth
        disabled={props.submitting || !props.canSubmit}
        onPress={props.onSubmit}
      />
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-1 flex-row items-center gap-1.5">
          <SymbolView
            name={PRIVATE_SYMBOL}
            size={13}
            tintColorClassName="accent-icon-subtle"
            type="monochrome"
          />
          <Text className="flex-1 font-sans text-xs text-foreground-muted">{props.note}</Text>
        </View>
        <Button
          label={gt("Decline", { $context: "verb, refuses the secret request" })}
          tone="text"
          disabled={props.submitting}
          onPress={props.onDecline}
        />
      </View>
    </View>
  );
}

export function SecretRequestFields(props: {
  readonly title: string;
  /** False for a single input, which the card title labels. */
  readonly labelled: boolean;
  readonly inputs: ReadonlyArray<SecretRequestInput>;
  readonly values: SecretValues;
  readonly disabled: boolean;
  readonly maxLength?: number;
  readonly onChange: (update: (current: SecretValues) => SecretValues) => void;
  readonly onSubmit: (values: SecretValues) => void;
}) {
  const inputRefs = useRef<Array<SecretTextInputHandle | null>>([]);
  return props.inputs.map((input, index) => {
    const last = index === props.inputs.length - 1;
    const field = (
      <SecretTextInput
        key={input.key}
        accessibilityLabel={props.labelled ? input.label : props.title}
        secret={input.secret}
        {...(props.maxLength === undefined ? {} : { maxLength: props.maxLength })}
        onMount={(handle) => {
          inputRefs.current[index] = handle;
        }}
        placeholder={input.placeholder}
        value={secretRequestValue(props.values, input.key)}
        onChangeText={(value) => props.onChange((current) => ({ ...current, [input.key]: value }))}
        editable={!props.disabled}
        returnKeyType={last ? "done" : "next"}
        onSubmitEditing={(value) =>
          last
            ? props.onSubmit({ ...props.values, [input.key]: value })
            : inputRefs.current[index + 1]?.focus()
        }
      />
    );
    return props.labelled ? (
      <View key={input.key} className="gap-1.5">
        <Text className="font-t3-medium text-sm text-foreground-muted">{input.label}</Text>
        {field}
      </View>
    ) : (
      field
    );
  });
}
