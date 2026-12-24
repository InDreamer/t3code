import {
  isPaAvatarObsidian,
  PA_AVATAR_SHAPES,
  PA_AVATAR_STYLES,
  paAvatarColorOptions,
} from "@t3tools/client-runtime/pa/avatar";
import type { PaAvatarShape, PaAvatarStyle } from "@t3tools/contracts";
import { T, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { BotAvatar } from "./BotAvatar";

export interface BotAvatarChoice {
  readonly avatarColor: string;
  readonly avatarShape: PaAvatarShape;
  readonly avatarStyle: PaAvatarStyle;
}

export function BotAvatarPicker(props: {
  readonly value: BotAvatarChoice;
  /** Stays selectable even when it is not one of the built-in swatches. */
  readonly savedColor: string;
  readonly disabled?: boolean;
  readonly onChange: (value: BotAvatarChoice) => void;
}) {
  const messages = useMessages();
  const { value, disabled = false } = props;
  const color = value.avatarColor.toLowerCase();
  return (
    <View className="gap-3">
      <Text className="px-1 text-xs font-t3-medium text-foreground-muted">
        <T>Avatar appearance</T>
      </Text>
      <SegmentedControl
        role="button"
        options={PA_AVATAR_STYLES.map((item) => ({
          value: item.value,
          label: messages(item.label),
        }))}
        selected={value.avatarStyle}
        onSelect={(avatarStyle) => {
          if (!disabled) props.onChange({ ...value, avatarStyle });
        }}
      />
      <View className="flex-row flex-wrap gap-1.5">
        {PA_AVATAR_SHAPES.map((item) => (
          <Pressable
            key={item.value}
            accessibilityRole="radio"
            accessibilityLabel={messages(item.label)}
            accessibilityState={{ checked: value.avatarShape === item.value, disabled }}
            disabled={disabled}
            onPress={() => props.onChange({ ...value, avatarShape: item.value })}
            className={cn(
              "size-11 items-center justify-center rounded-xl border",
              value.avatarShape === item.value ? "border-primary bg-subtle" : "border-transparent",
            )}
          >
            <BotAvatar
              color={value.avatarColor}
              shape={item.value}
              avatarStyle={value.avatarStyle}
              size="sm"
            />
          </Pressable>
        ))}
      </View>
      <View className="flex-row flex-wrap gap-2.5">
        {paAvatarColorOptions(props.savedColor).map((swatch) => (
          <Pressable
            key={swatch.value}
            accessibilityRole="radio"
            accessibilityLabel={messages(swatch.label)}
            accessibilityState={{ checked: color === swatch.value, disabled }}
            disabled={disabled}
            onPress={() => props.onChange({ ...value, avatarColor: swatch.value })}
            className={cn(
              "size-9 items-center justify-center rounded-full",
              color === swatch.value && "border-2 border-foreground",
            )}
          >
            <View
              className={cn(
                "size-7 rounded-full",
                isPaAvatarObsidian(swatch.value) && "bg-foreground",
              )}
              style={
                isPaAvatarObsidian(swatch.value) ? undefined : { backgroundColor: swatch.value }
              }
            />
          </Pressable>
        ))}
      </View>
    </View>
  );
}
