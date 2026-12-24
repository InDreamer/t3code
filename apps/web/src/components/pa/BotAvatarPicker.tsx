import {
  isPaAvatarObsidian,
  PA_AVATAR_SHAPES,
  PA_AVATAR_STYLES,
  paAvatarColorOptions,
} from "@t3tools/client-runtime/pa/avatar";
import type { PaAvatarShape, PaAvatarStyle } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";

import { cn } from "../../lib/utils";
import { Label } from "../ui/label";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { BotAvatar } from "./BotAvatar";

export interface BotAvatarChoice {
  readonly avatarColor: string;
  readonly avatarShape: PaAvatarShape;
  readonly avatarStyle: PaAvatarStyle;
}

export function BotAvatarPicker({
  value,
  savedColor,
  disabled = false,
  onChange,
}: {
  readonly value: BotAvatarChoice;
  /** Stays selectable even when it is not one of the built-in swatches. */
  readonly savedColor: string;
  readonly disabled?: boolean;
  readonly onChange: (value: BotAvatarChoice) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const color = value.avatarColor.toLowerCase();
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <Label>
          <T>Avatar appearance</T>
        </Label>
        <ToggleGroup
          aria-label={gt("Avatar style")}
          disabled={disabled}
          value={[value.avatarStyle]}
          onValueChange={([next]) => {
            const style = PA_AVATAR_STYLES.find((item) => item.value === next);
            if (style) onChange({ ...value, avatarStyle: style.value });
          }}
        >
          {PA_AVATAR_STYLES.map((item) => (
            <Toggle key={item.value} value={item.value}>
              {m(item.label)}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      <div className="grid grid-cols-7 gap-1">
        {PA_AVATAR_SHAPES.map((item) => (
          <Tooltip key={item.value}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={m(item.label)}
                  aria-pressed={value.avatarShape === item.value}
                  disabled={disabled}
                  onClick={() => onChange({ ...value, avatarShape: item.value })}
                  className={cn(
                    "flex aspect-square items-center justify-center rounded-lg border transition-colors",
                    value.avatarShape === item.value
                      ? "border-primary bg-primary/10"
                      : "border-transparent hover:bg-muted/50",
                  )}
                />
              }
            >
              <BotAvatar
                color={value.avatarColor}
                shape={item.value}
                avatarStyle={value.avatarStyle}
                size="sm"
              />
            </TooltipTrigger>
            <TooltipPopup>{m(item.label)}</TooltipPopup>
          </Tooltip>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {paAvatarColorOptions(savedColor).map((swatch) => (
          <button
            key={swatch.value}
            type="button"
            aria-label={m(swatch.label)}
            aria-pressed={color === swatch.value}
            disabled={disabled}
            onClick={() => onChange({ ...value, avatarColor: swatch.value })}
            className={cn(
              "size-6 rounded-full pointer-coarse:size-8",
              isPaAvatarObsidian(swatch.value) && "bg-foreground",
              color === swatch.value &&
                "ring-2 ring-foreground ring-offset-2 ring-offset-background",
            )}
            style={isPaAvatarObsidian(swatch.value) ? undefined : { backgroundColor: swatch.value }}
          />
        ))}
      </div>
    </div>
  );
}
