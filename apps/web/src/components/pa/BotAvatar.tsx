import {
  isPaAvatarObsidian,
  PA_AVATAR_VIEWBOX,
  paAvatarAnimates,
  paAvatarDrawing,
  paAvatarFrameTick,
  sanitizePaAvatarColor,
  type PaAvatarTone,
} from "@t3tools/client-runtime/pa/avatar";
import type { PaAvatarShape, PaAvatarStyle } from "@t3tools/contracts";
import { useId, useState, useSyncExternalStore } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { observeIntersection } from "../../lib/observeIntersection";
import { cn } from "../../lib/utils";
import { botFur } from "./botFur";

const STILL = () => () => {};
const documentVisible = () => getDocumentActivity().visible;
const FIRST_FRAME = () => 0;

const TONES: Record<Exclude<PaAvatarTone, "body">, string> = {
  eye: "fill-white",
  shade: "fill-black/25",
  crown: "fill-amber-400",
  warn: "fill-warning-foreground",
  mark: "fill-background",
  success: "fill-success",
};

/** The current frame of a working avatar; still when reduced motion is on or it is off screen. */
function useAvatarFrame(working: boolean) {
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [onScreen, setOnScreen] = useState(true);
  const visible = useSyncExternalStore(
    working ? subscribeDocumentActivity : STILL,
    documentVisible,
    () => true,
  );
  const animate = working && visible && onScreen && !reducedMotion;
  const frame = useSyncExternalStore(
    animate ? paAvatarFrameTick.subscribe : STILL,
    animate ? paAvatarFrameTick.getSnapshot : FIRST_FRAME,
    FIRST_FRAME,
  );
  const ref = working
    ? (node: SVGSVGElement | null) => {
        if (!node) return;
        return observeIntersection(node, (entry) => setOnScreen(entry.isIntersecting));
      }
    : undefined;
  return { frame, ref };
}

export function BotAvatar({
  color,
  shape,
  avatarStyle,
  size = "md",
  online = true,
  running = false,
  visible = true,
  awaiting = false,
  unread = false,
  starred = false,
  className,
}: {
  readonly color: string;
  readonly shape: PaAvatarShape;
  readonly avatarStyle: PaAvatarStyle;
  readonly size?: "sm" | "md" | "lg";
  readonly online?: boolean;
  readonly running?: boolean;
  readonly visible?: boolean;
  readonly awaiting?: boolean;
  readonly unread?: boolean;
  /** The default Bot, drawn with a small crown. */
  readonly starred?: boolean;
  readonly className?: string;
}) {
  const status = { online, working: running, awaiting, unread, isDefault: starred };
  const { frame, ref } = useAvatarFrame(visible && paAvatarAnimates(status));
  const maskId = `pa-avatar-${useId().replace(/[^\w-]/gu, "")}`;
  const drawing = paAvatarDrawing(avatarStyle, shape, status, frame);
  const obsidian = isPaAvatarObsidian(color);
  const dimension = size === "lg" ? "size-20" : size === "sm" ? "size-8" : "size-11";
  const bodyFill = drawing.offline
    ? { className: "fill-muted-foreground" }
    : obsidian
      ? { className: "fill-foreground" }
      : { fill: sanitizePaAvatarColor(color) };
  const { fur } = drawing;
  const furBox = fur && { x: fur.x, y: fur.y, width: fur.size, height: fur.size };
  const images = fur && botFur(shape);

  return (
    <svg
      ref={ref}
      viewBox={PA_AVATAR_VIEWBOX}
      className={cn("shrink-0", dimension, className)}
      aria-hidden="true"
    >
      <g opacity={drawing.offline ? 0.6 : undefined}>
        <path d={drawing.body} {...bodyFill} />
        {furBox && images ? (
          <>
            <mask id={maskId} maskUnits="userSpaceOnUse" {...furBox}>
              <image href={images.mask} {...furBox} />
            </mask>
            <rect mask={`url(#${maskId})`} {...furBox} {...bodyFill} />
            <image href={images.shade} {...furBox} />
          </>
        ) : null}
      </g>
      {drawing.layers.map((layer) => (
        <path
          key={layer.d}
          d={layer.d}
          {...(layer.tone === "body"
            ? bodyFill
            : {
                className: layer.tone === "eye" && obsidian ? "fill-background" : TONES[layer.tone],
              })}
        />
      ))}
    </svg>
  );
}

const EMPTY_STATE_BOTS = [
  { shape: "ghost", color: "#8b5cf6" },
  { shape: "squircle", color: "#14b8a6" },
  { shape: "octopus", color: "#f97316" },
] as const;

/** Three Bots side by side, for empty states. */
export function BotAvatarTrio({ size = "md" }: { readonly size?: "sm" | "md" }) {
  return (
    <div className="flex items-end" aria-hidden="true">
      {EMPTY_STATE_BOTS.map((bot, index) => (
        <BotAvatar
          key={bot.shape}
          color={bot.color}
          shape={bot.shape}
          avatarStyle="plush"
          size={size}
          className={cn(index === 1 ? "-mx-1 -translate-y-1.5" : "opacity-80")}
        />
      ))}
    </div>
  );
}
