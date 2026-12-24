import type { PaAvatarShape } from "@t3tools/contracts";
import type { ImageRequireSource } from "react-native";

/** The fur's silhouette, tinted with the Bot's color, and the shading laid over it. */
export const BOT_FUR: Record<
  PaAvatarShape,
  { readonly mask: ImageRequireSource; readonly shade: ImageRequireSource }
> = {
  circle: {
    mask: require("../../../../../assets/bot-fur/circle-mask.webp"),
    shade: require("../../../../../assets/bot-fur/circle-shade.webp"),
  },
  squircle: {
    mask: require("../../../../../assets/bot-fur/squircle-mask.webp"),
    shade: require("../../../../../assets/bot-fur/squircle-shade.webp"),
  },
  square: {
    mask: require("../../../../../assets/bot-fur/square-mask.webp"),
    shade: require("../../../../../assets/bot-fur/square-shade.webp"),
  },
  capsule: {
    mask: require("../../../../../assets/bot-fur/capsule-mask.webp"),
    shade: require("../../../../../assets/bot-fur/capsule-shade.webp"),
  },
  triangle: {
    mask: require("../../../../../assets/bot-fur/triangle-mask.webp"),
    shade: require("../../../../../assets/bot-fur/triangle-shade.webp"),
  },
  diamond: {
    mask: require("../../../../../assets/bot-fur/diamond-mask.webp"),
    shade: require("../../../../../assets/bot-fur/diamond-shade.webp"),
  },
  pentagon: {
    mask: require("../../../../../assets/bot-fur/pentagon-mask.webp"),
    shade: require("../../../../../assets/bot-fur/pentagon-shade.webp"),
  },
  hexagon: {
    mask: require("../../../../../assets/bot-fur/hexagon-mask.webp"),
    shade: require("../../../../../assets/bot-fur/hexagon-shade.webp"),
  },
  pebble: {
    mask: require("../../../../../assets/bot-fur/pebble-mask.webp"),
    shade: require("../../../../../assets/bot-fur/pebble-shade.webp"),
  },
  droplet: {
    mask: require("../../../../../assets/bot-fur/droplet-mask.webp"),
    shade: require("../../../../../assets/bot-fur/droplet-shade.webp"),
  },
  cloud: {
    mask: require("../../../../../assets/bot-fur/cloud-mask.webp"),
    shade: require("../../../../../assets/bot-fur/cloud-shade.webp"),
  },
  ghost: {
    mask: require("../../../../../assets/bot-fur/ghost-mask.webp"),
    shade: require("../../../../../assets/bot-fur/ghost-shade.webp"),
  },
  jellyfish: {
    mask: require("../../../../../assets/bot-fur/jellyfish-mask.webp"),
    shade: require("../../../../../assets/bot-fur/jellyfish-shade.webp"),
  },
  octopus: {
    mask: require("../../../../../assets/bot-fur/octopus-mask.webp"),
    shade: require("../../../../../assets/bot-fur/octopus-shade.webp"),
  },
};
