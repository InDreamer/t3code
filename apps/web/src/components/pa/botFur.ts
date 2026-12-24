import type { PaAvatarShape } from "@t3tools/contracts";

const files = import.meta.glob<string>("../../../../../assets/bot-fur/*.webp", {
  eager: true,
  import: "default",
  query: "?url",
});

/** The fur's silhouette, filled with the Bot's color, and the shading laid over it. */
export function botFur(shape: PaAvatarShape) {
  const file = (layer: "mask" | "shade") =>
    files[`../../../../../assets/bot-fur/${shape}-${layer}.webp`];
  return { mask: file("mask"), shade: file("shade") };
}
