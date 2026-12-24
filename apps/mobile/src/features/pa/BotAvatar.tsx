import {
  isPaAvatarObsidian,
  PA_AVATAR_SIZE,
  PA_AVATAR_VIEWBOX,
  paAvatarAnimates,
  paAvatarDrawing,
  paAvatarFrameTick,
  sanitizePaAvatarColor,
  type PaAvatarTone,
} from "@t3tools/client-runtime/pa/avatar";
import type { PaAvatarShape, PaAvatarStyle } from "@t3tools/contracts";
import { Image } from "expo-image";
import { useSyncExternalStore } from "react";
import { View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

import { useReduceMotionEnabled } from "../../lib/appState";
import { BOT_FUR } from "./botFur";

const ThemedPath = withUniwind(Path);
const ThemedImage = withUniwind(Image);

const SIZES = { sm: 32, md: 44, lg: 80 } as const;
const OFFLINE_OPACITY = 0.6;

const STILL = () => () => {};
const FIRST_FRAME = () => 0;

const THEMED_TONES: Partial<Record<PaAvatarTone, string>> = {
  warn: "accent-warning-foreground",
  mark: "accent-screen",
  success: "accent-adaptive-emerald-600-400",
};

const PLAIN_TONES: Partial<Record<PaAvatarTone, { fill: string; fillOpacity?: number }>> = {
  eye: { fill: "#ffffff" },
  shade: { fill: "#000000", fillOpacity: 0.25 },
  crown: { fill: "#fbbf24" },
};

export function BotAvatar(props: {
  readonly color: string;
  readonly shape: PaAvatarShape;
  readonly avatarStyle: PaAvatarStyle;
  readonly size?: keyof typeof SIZES;
  readonly online?: boolean;
  readonly running?: boolean;
  readonly visible?: boolean;
  readonly awaiting?: boolean;
  readonly unread?: boolean;
  /** The default Bot, drawn with a small crown. */
  readonly starred?: boolean;
}) {
  const dimension = SIZES[props.size ?? "md"];
  const status = {
    online: props.online ?? true,
    working: props.running ?? false,
    awaiting: props.awaiting ?? false,
    unread: props.unread ?? false,
    isDefault: props.starred ?? false,
  };
  const reducedMotion = useReduceMotionEnabled();
  const animate = paAvatarAnimates(status) && props.visible === true && !reducedMotion;
  const frame = useSyncExternalStore(
    animate ? paAvatarFrameTick.subscribe : STILL,
    animate ? paAvatarFrameTick.getSnapshot : FIRST_FRAME,
  );
  const drawing = paAvatarDrawing(props.avatarStyle, props.shape, status, frame);
  const obsidian = isPaAvatarObsidian(props.color);
  const bodyClassName = drawing.offline
    ? "accent-foreground-muted"
    : obsidian
      ? "accent-foreground"
      : null;
  const bodyColor = sanitizePaAvatarColor(props.color);
  const bodyPath = (key: string, d: string, opacity?: number) =>
    bodyClassName ? (
      <ThemedPath
        key={key}
        d={d}
        colorClassName={bodyClassName}
        fill="currentColor"
        fillOpacity={opacity}
      />
    ) : (
      <Path key={key} d={d} fill={bodyColor} />
    );
  const { fur } = drawing;
  const unit = dimension / PA_AVATAR_SIZE;
  const furStyle = fur && {
    position: "absolute" as const,
    left: fur.x * unit,
    top: fur.y * unit,
    width: fur.size * unit,
    height: fur.size * unit,
    opacity: drawing.offline ? OFFLINE_OPACITY : 1,
  };

  return (
    <View style={{ width: dimension, height: dimension, flexShrink: 0 }}>
      {furStyle ? (
        <>
          {bodyClassName ? (
            <ThemedImage
              source={BOT_FUR[props.shape].mask}
              style={furStyle}
              tintColorClassName={bodyClassName}
            />
          ) : (
            <Image source={BOT_FUR[props.shape].mask} style={furStyle} tintColor={bodyColor} />
          )}
          <Image source={BOT_FUR[props.shape].shade} style={furStyle} />
        </>
      ) : null}
      <Svg width={dimension} height={dimension} viewBox={PA_AVATAR_VIEWBOX}>
        {fur ? null : bodyPath("body", drawing.body, drawing.offline ? OFFLINE_OPACITY : 1)}
        {drawing.layers.map((layer) => {
          if (layer.tone === "body") return bodyPath(layer.d, layer.d);
          const themed =
            layer.tone === "eye" && obsidian ? "accent-screen" : THEMED_TONES[layer.tone];
          return themed ? (
            <ThemedPath key={layer.d} d={layer.d} colorClassName={themed} fill="currentColor" />
          ) : (
            <Path key={layer.d} d={layer.d} {...PLAIN_TONES[layer.tone]} />
          );
        })}
      </Svg>
    </View>
  );
}
