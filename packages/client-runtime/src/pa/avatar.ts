// @effect-diagnostics globalDate:off - Animation clock for React hooks, outside an Effect runtime.

import type { PaAvatarShape, PaAvatarStyle } from "@t3tools/contracts";
import { msg } from "gt-i18n";

import { type ClockStore, makeTickStore } from "../clock.ts";

/** The monochrome swatch: stored as a plain hex, drawn in the theme's foreground. */
const PA_AVATAR_OBSIDIAN = "#71717a";

export const PA_AVATAR_COLORS = [
  { label: msg("Obsidian", { $context: "bot avatar color" }), value: PA_AVATAR_OBSIDIAN },
  { label: msg("Teal"), value: "#14b8a6" },
  { label: msg("Violet"), value: "#8b5cf6" },
  { label: msg("Ocean blue"), value: "#3b82f6" },
  { label: msg("Orange"), value: "#f97316" },
  { label: msg("Emerald"), value: "#10b981" },
  { label: msg("Amber"), value: "#f59e0b" },
  { label: msg("Crimson"), value: "#ef4444" },
] as const;

export const PA_AVATAR_STYLES = [
  { label: msg("Plush", { $context: "bot avatar style" }), value: "plush" },
  { label: msg("Flat", { $context: "bot avatar style" }), value: "flat" },
] as const satisfies ReadonlyArray<{ readonly label: string; readonly value: PaAvatarStyle }>;

export const PA_AVATAR_SHAPES = [
  { label: msg("Circle", { $context: "bot avatar shape" }), value: "circle" },
  { label: msg("Squircle", { $context: "bot avatar shape" }), value: "squircle" },
  { label: msg("Square", { $context: "bot avatar shape" }), value: "square" },
  { label: msg("Capsule", { $context: "bot avatar shape" }), value: "capsule" },
  { label: msg("Triangle", { $context: "bot avatar shape" }), value: "triangle" },
  { label: msg("Diamond", { $context: "bot avatar shape" }), value: "diamond" },
  { label: msg("Pentagon", { $context: "bot avatar shape" }), value: "pentagon" },
  { label: msg("Hexagon", { $context: "bot avatar shape" }), value: "hexagon" },
  { label: msg("Pebble", { $context: "bot avatar shape" }), value: "pebble" },
  { label: msg("Droplet", { $context: "bot avatar shape" }), value: "droplet" },
  { label: msg("Cloud", { $context: "bot avatar shape" }), value: "cloud" },
  { label: msg("Ghost", { $context: "bot avatar shape" }), value: "ghost" },
  { label: msg("Jellyfish", { $context: "bot avatar shape" }), value: "jellyfish" },
  { label: msg("Octopus", { $context: "bot avatar shape" }), value: "octopus" },
] as const satisfies ReadonlyArray<{ readonly label: string; readonly value: PaAvatarShape }>;

/** What a new Bot starts with in the create form. */
export const PA_DEFAULT_AVATAR = { color: "#14b8a6", shape: "squircle", style: "plush" } as const;

const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** A stored color reaches an SVG fill, so anything but a plain hex falls back to the first swatch. */
export function sanitizePaAvatarColor(color: string): string {
  return SAFE_HEX_COLOR_RE.test(color) ? color : PA_AVATAR_COLORS[0].value;
}

export function paAvatarColorOptions(storedColor: string) {
  const value = sanitizePaAvatarColor(storedColor).toLowerCase();
  return PA_AVATAR_COLORS.some((option) => option.value === value)
    ? PA_AVATAR_COLORS
    : [...PA_AVATAR_COLORS, { value, label: msg("Current color") }];
}

export function isPaAvatarObsidian(color: string): boolean {
  return sanitizePaAvatarColor(color).toLowerCase() === PA_AVATAR_OBSIDIAN;
}

/** What the avatar shows; each client maps its Bot fields onto this. */
export interface PaAvatarStatus {
  /** `false` draws the faded, sleeping avatar. */
  readonly online?: boolean;
  readonly working?: boolean;
  /** The Bot is blocked on the user (an approval, a question). */
  readonly awaiting?: boolean;
  readonly unread?: boolean;
  /** The default Bot wears a small crown. */
  readonly isDefault?: boolean;
}

type Mode = "online" | "working" | "awaiting" | "offline";

function resolveMode(status: PaAvatarStatus): Mode {
  if (status.online === false) return "offline";
  if (status.awaiting) return "awaiting";
  if (status.working) return "working";
  return "online";
}

/** Whether this status moves; only working avatars do, and only while not awaiting or offline. */
export function paAvatarAnimates(status: PaAvatarStatus): boolean {
  return resolveMode(status) === "working";
}

/** Working motion loops over this many frames. */
export const PA_AVATAR_WORKING_FRAMES = 8;
const PA_AVATAR_FRAME_MS = 180;

export const paAvatarFrameTick: ClockStore<number> = makeTickStore(
  () => Math.floor(Date.now() / PA_AVATAR_FRAME_MS) % PA_AVATAR_WORKING_FRAMES,
  PA_AVATAR_FRAME_MS,
);

function workingFrame(mode: Mode, tick: number): number {
  if (mode !== "working" || !Number.isFinite(tick)) return 0;
  const frame = Math.trunc(tick) % PA_AVATAR_WORKING_FRAMES;
  return frame < 0 ? frame + PA_AVATAR_WORKING_FRAMES : frame;
}

interface Outline {
  /**
   * Distances from the center, in thousandths of the body radius, clockwise from the right. Coarser
   * steps leave visible corners on large flat avatars.
   */
  readonly radii: string;
  /** Centers of the left and right eye, in hundredths of the body radius. */
  readonly eyes: readonly [readonly [number, number], readonly [number, number]];
}

// Outlines and eye positions come from Bloub (MIT): https://github.com/meowsora/bloub
// The fur in assets/bot-fur is cut to the same outlines, so the two must change together.
const OUTLINES: Readonly<Record<PaAvatarShape, Outline>> = {
  circle: {
    radii:
      "1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000 1000",
    eyes: [
      [-17, -9],
      [37, -13],
    ],
  },
  squircle: {
    radii:
      "959 964 978 1001 1032 1070 1108 1138 1150 1138 1108 1070 1032 1001 978 964 959 964 978 1001 1032 1070 1108 1138 1150 1138 1108 1070 1032 1001 978 964 959 964 978 1001 1032 1070 1108 1138 1150 1138 1108 1070 1032 1001 978 964 959 964 978 1001 1032 1070 1108 1138 1150 1138 1108 1070 1032 1001 978 964",
    eyes: [
      [-19, -10],
      [38, -14],
    ],
  },
  square: {
    radii:
      "919 923 937 960 995 1042 1105 1176 1200 1176 1105 1042 995 960 937 923 919 923 937 960 995 1042 1105 1176 1200 1176 1105 1042 995 960 937 923 919 923 937 960 995 1042 1105 1176 1200 1176 1105 1042 995 960 937 923 919 923 937 960 995 1042 1105 1176 1200 1176 1105 1042 995 960 937 923",
    eyes: [
      [-18, -10],
      [37, -13],
    ],
  },
  capsule: {
    radii:
      "1040 1036 1026 1009 987 958 923 884 841 795 746 703 671 648 632 623 620 623 632 648 671 703 746 795 841 884 923 958 987 1009 1026 1036 1040 1036 1026 1009 987 958 923 884 841 795 746 703 671 648 632 623 620 623 632 648 671 703 746 795 841 884 923 958 987 1009 1026 1036",
    eyes: [
      [-17, -9],
      [37, -13],
    ],
  },
  triangle: {
    radii:
      "843 898 971 1048 1097 1117 1114 1083 1025 944 878 828 790 763 744 734 730 734 744 763 790 828 878 944 1025 1083 1114 1117 1097 1048 971 898 843 801 771 750 736 730 732 740 756 780 814 860 920 999 1068 1106 1120 1106 1068 999 920 860 814 780 756 740 732 730 736 750 771 801",
    eyes: [
      [-13, -7],
      [28, -10],
    ],
  },
  diamond: {
    radii:
      "1140 1124 1075 1014 968 934 911 898 894 898 911 934 968 1014 1075 1124 1140 1124 1075 1014 968 934 911 898 894 898 911 934 968 1014 1075 1124 1140 1124 1075 1014 968 934 911 898 894 898 911 934 968 1014 1075 1124 1140 1124 1075 1014 968 934 911 898 894 898 911 934 968 1014 1075 1124",
    eyes: [
      [-16, -9],
      [37, -13],
    ],
  },
  pentagon: {
    radii:
      "975 949 934 927 930 942 963 996 1040 1074 1077 1050 1004 969 945 932 927 932 945 969 1004 1050 1077 1074 1040 996 963 942 930 927 934 949 975 1012 1058 1079 1070 1031 988 958 939 929 928 936 954 981 1021 1065 1080 1065 1021 981 954 936 928 929 939 958 988 1031 1070 1079 1058 1012",
    eyes: [
      [-18, -9],
      [40, -14],
    ],
  },
  hexagon: {
    radii:
      "1040 1025 988 961 944 936 938 948 969 1000 1033 1038 1013 978 954 940 935 940 954 978 1013 1038 1033 1000 969 948 938 936 944 961 988 1025 1040 1025 988 961 944 936 938 948 969 1000 1033 1038 1013 978 954 940 935 940 954 978 1013 1038 1033 1000 969 948 938 936 944 961 988 1025",
    eyes: [
      [-16, -9],
      [36, -13],
    ],
  },
  pebble: {
    radii:
      "977 961 946 932 919 908 900 894 890 888 888 889 891 893 895 897 899 900 902 904 908 912 918 925 934 944 955 967 979 990 999 1006 1009 1009 1005 996 984 968 949 928 906 886 867 851 839 831 830 833 842 856 874 894 916 939 961 980 997 1009 1017 1020 1018 1013 1003 991",
    eyes: [
      [-17, -9],
      [38, -13],
    ],
  },
  droplet: {
    radii:
      "615 644 674 704 735 766 795 825 852 877 900 920 936 950 960 965 968 965 960 950 936 920 900 877 852 825 795 766 735 704 674 644 615 588 566 551 542 538 539 546 558 577 602 637 683 743 824 935 1040 935 824 743 683 637 602 577 558 546 539 538 542 551 566 588",
    eyes: [
      [-9, -5],
      [20, -7],
    ],
  },
  cloud: {
    radii:
      "916 950 976 992 999 996 983 961 929 889 840 859 875 887 894 898 897 892 883 869 852 835 884 927 963 990 1009 1019 1020 1013 996 972 939 898 851 796 777 806 830 847 858 862 859 850 835 813 785 752 714 671 656 697 734 764 788 806 818 822 819 810 794 771 820 872",
    eyes: [
      [-14, -7],
      [30, -10],
    ],
  },
  ghost: {
    radii:
      "784 788 799 819 848 889 943 1027 1082 1100 1084 1029 908 805 867 900 911 900 867 805 908 1029 1084 1100 1082 1027 943 889 848 819 799 788 784 788 798 810 821 832 843 853 862 871 879 886 891 896 899 901 901 901 899 896 891 886 879 871 862 853 843 832 821 810 798 788",
    eyes: [
      [-14, -8],
      [30, -11],
    ],
  },
  jellyfish: {
    radii:
      "1042 1047 1063 1089 1100 1076 978 841 827 781 668 651 663 660 641 604 541 604 641 660 663 651 668 781 827 841 978 1076 1100 1089 1063 1047 1042 996 973 951 929 908 889 870 853 838 824 813 804 796 791 788 787 788 791 796 804 813 824 838 853 870 889 908 929 951 973 996",
    eyes: [
      [-16, -8],
      [35, -12],
    ],
  },
  octopus: {
    radii:
      "749 732 715 964 1067 1100 1088 1025 698 747 810 840 846 827 780 684 592 684 780 827 846 840 810 747 698 1025 1088 1100 1067 964 715 732 749 767 785 803 820 838 854 870 885 899 911 922 931 938 943 947 948 947 943 938 931 922 911 899 885 870 854 838 820 803 785 767",
    eyes: [
      [-14, -8],
      [30, -11],
    ],
  },
};

export const PA_AVATAR_SIZE = 20;
export const PA_AVATAR_VIEWBOX = `0 0 ${PA_AVATAR_SIZE} ${PA_AVATAR_SIZE}`;

/** Fur images span this many body radii, centered on the body. */
const FUR_SPAN = 2.5;

interface Pose {
  readonly cy: number;
  readonly radius: number;
}
const CENTER_X = PA_AVATAR_SIZE / 2;
const REST: Pose = { cy: 10.4, radius: 8 };
/** Smaller and lower, leaving room for the dots overhead. */
const WORKING: Pose = { cy: 11.6, radius: 7 };

const round = (value: number) => Math.round(value * 100) / 100;
const at = (x: number, y: number) => `${round(x)} ${round(y)}`;

function outlinePoints(shape: PaAvatarShape, pose: Pose, scale = 1) {
  const radii = (OUTLINES[shape] ?? OUTLINES.squircle).radii.split(" ").map(Number);
  return radii.map((value, index) => {
    const angle = (index / radii.length) * Math.PI * 2;
    const distance = (value / 1000) * pose.radius * scale;
    return [CENTER_X + Math.cos(angle) * distance, pose.cy + Math.sin(angle) * distance] as const;
  });
}

/** A closed curve through every point. */
function smoothPath(points: ReadonlyArray<readonly [number, number]>): string {
  const point = (index: number) => points[(index + points.length) % points.length]!;
  const curves = points.map((from, index) => {
    const [before, to, after] = [point(index - 1), point(index + 1), point(index + 2)];
    const c1 = at(from[0] + (to[0] - before[0]) / 6, from[1] + (to[1] - before[1]) / 6);
    const c2 = at(to[0] - (after[0] - from[0]) / 6, to[1] - (after[1] - from[1]) / 6);
    return `C${c1} ${c2} ${at(to[0], to[1])}`;
  });
  return `M${at(...point(0))}${curves.join("")}Z`;
}

function circlePath(cx: number, cy: number, r: number): string {
  return `M${at(cx - r, cy)}A${r} ${r} 0 1 1 ${at(cx + r, cy)}A${r} ${r} 0 1 1 ${at(cx - r, cy)}Z`;
}

/** A rectangle with fully rounded ends, turned by `degrees` around its center. */
function pillPath(cx: number, cy: number, width: number, height: number, degrees = 0): string {
  const r = round(Math.min(width, height) / 2);
  const [w, h, turn] = [width / 2, height / 2, (degrees * Math.PI) / 180];
  const p = (x: number, y: number) =>
    at(cx + x * Math.cos(turn) - y * Math.sin(turn), cy + x * Math.sin(turn) + y * Math.cos(turn));
  const arc = (x: number, y: number) => `A${r} ${r} 0 0 1 ${p(x, y)}`;
  return (
    `M${p(r - w, -h)}L${p(w - r, -h)}${arc(w, r - h)}L${p(w, h - r)}${arc(w - r, h)}` +
    `L${p(r - w, h)}${arc(-w, h - r)}L${p(-w, r - h)}${arc(r - w, -h)}Z`
  );
}

const GLANCE = [-1, -1, 0, 1, 1, 1, 0, -1] as const;

function eyePaths(shape: PaAvatarShape, mode: Mode, frame: number, pose: Pose) {
  const [left, right] = (OUTLINES[shape] ?? OUTLINES.squircle).eyes;
  // Eyes that widen or close must still clear each other on the narrow shapes.
  const room = right[0] - left[0] - 5;
  const unit = pose.radius / 100;
  const [width, height, tilt] =
    mode === "awaiting"
      ? [Math.min(34, room), 48, -3]
      : mode === "offline"
        ? [Math.min(30, room), 8, 0]
        : [23, 45, -5];
  const [dx, dy] = mode === "working" ? [GLANCE[frame]! * 7, -5] : [0, 0];
  const draw = (grow: number, drop: number) =>
    [left, right]
      .map(([x, y]) =>
        pillPath(
          CENTER_X + (x + dx) * unit,
          pose.cy + (y + dy + drop) * unit,
          (width + grow) * unit,
          (height + grow) * unit,
          tilt,
        ),
      )
      .join("");
  return { eyes: draw(0, 0), shade: draw(5, 2.5) };
}

/** Three dots overhead; one at a time swells, with a rest before the wave repeats. */
function thinkingDots(top: number, frame: number): string {
  const lit = Math.floor(frame / 2);
  const cy = Math.max(1.5, top - 1.9);
  return [0, 1, 2]
    .map((index) => circlePath(CENTER_X + (index - 1) * 3.1, cy, index === lit ? 1.2 : 0.8))
    .join("");
}

function crownPath(top: number): string {
  const y = Math.max(3.4, top + 0.9);
  const points = [
    [6.7, 0],
    [6.2, -2.6],
    [8.4, -1.4],
    [10, -3.2],
    [11.6, -1.4],
    [13.8, -2.6],
    [13.3, 0],
  ] as const;
  return `M${points.map(([x, dy]) => at(x, y + dy)).join("L")}Z`;
}

/**
 * Body: the Bot's color. Eye: what contrasts with it. Shade: the soft shadow around felt eyes.
 * Mark: the page background, for the sign on a badge.
 */
export type PaAvatarTone = "body" | "eye" | "shade" | "crown" | "warn" | "mark" | "success";

export interface PaAvatarLayer {
  readonly tone: PaAvatarTone;
  readonly d: string;
}

export interface PaAvatarDrawing {
  /** The silhouette. Under fur it sits just inside, so it only shows until the images load. */
  readonly body: string;
  /** An offline Bot loses its color and fades. */
  readonly offline: boolean;
  /** Where the square fur images go; `null` for a flat avatar. */
  readonly fur: { readonly x: number; readonly y: number; readonly size: number } | null;
  /** Drawn over the body, in order. */
  readonly layers: ReadonlyArray<PaAvatarLayer>;
}

const drawingCache = new Map<string, PaAvatarDrawing>();

/**
 * One frame of an avatar, cached since every Bot list draws the same few. `tick` only matters
 * while working.
 */
export function paAvatarDrawing(
  style: PaAvatarStyle,
  shape: PaAvatarShape,
  status: PaAvatarStatus,
  tick = 0,
): PaAvatarDrawing {
  const mode = resolveMode(status);
  const frame = workingFrame(mode, tick);
  const unread = status.unread === true && mode !== "working" && mode !== "awaiting";
  const crown = status.isDefault === true;
  const cacheKey = `${style}|${shape}|${mode}|${frame}|${unread}|${crown}`;
  const cached = drawingCache.get(cacheKey);
  if (cached) return cached;

  const pose = mode === "working" ? WORKING : REST;
  const plush = style === "plush";
  const top = Math.min(...outlinePoints(shape, pose).map(([, y]) => y));
  const { eyes, shade } = eyePaths(shape, mode, frame, pose);
  const layers: PaAvatarLayer[] = [];
  if (plush) layers.push({ tone: "shade", d: shade });
  layers.push({ tone: "eye", d: eyes });
  if (crown) layers.push({ tone: "crown", d: crownPath(top) });
  else if (mode === "working") layers.push({ tone: "body", d: thinkingDots(top, frame) });
  if (mode === "working") layers.push({ tone: "warn", d: circlePath(17.6, 17.6, 2) });
  if (mode === "awaiting") {
    layers.push({ tone: "warn", d: circlePath(16.7, 3.4, 3.2) });
    layers.push({
      tone: "mark",
      d: pillPath(16.7, 2.7, 1.2, 2.6) + circlePath(16.7, 5.1, 0.65),
    });
  }
  if (unread) layers.push({ tone: "success", d: circlePath(17.6, 17.6, 2) });

  const size = FUR_SPAN * pose.radius;
  const drawing: PaAvatarDrawing = {
    body: smoothPath(outlinePoints(shape, pose, plush ? 0.92 : 1)),
    offline: mode === "offline",
    fur: plush ? { x: round(CENTER_X - size / 2), y: round(pose.cy - size / 2), size } : null,
    layers,
  };
  drawingCache.set(cacheKey, drawing);
  return drawing;
}

// The nav mark: the squircle Bot as a line icon, on the 24×24 grid line icons share.
export const PA_BOTS_MARK_VIEWBOX = "0 0 24 24";
export const PA_BOTS_MARK_PATH =
  "M8 4h8a5 5 0 0 1 5 5v6a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V9a5 5 0 0 1 5-5ZM9.5 10v4M14.5 10v4";
