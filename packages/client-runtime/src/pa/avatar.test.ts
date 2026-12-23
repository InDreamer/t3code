import { PaAvatarShape, PaAvatarStyle } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  isPaAvatarObsidian,
  PA_AVATAR_COLORS,
  PA_AVATAR_SHAPES,
  PA_AVATAR_SIZE,
  PA_AVATAR_STYLES,
  PA_AVATAR_WORKING_FRAMES,
  paAvatarAnimates,
  paAvatarColorOptions,
  paAvatarDrawing,
  paAvatarFrameTick,
  sanitizePaAvatarColor,
  type PaAvatarStatus,
} from "./avatar.ts";

const SHAPES = PaAvatarShape.literals;
const STYLES = PaAvatarStyle.literals;

const tones = (status: PaAvatarStatus) =>
  paAvatarDrawing("flat", "circle", status).layers.map((layer) => layer.tone);

/** Every coordinate a path visits; arc flags and radii are left out. */
function points(d: string): number[] {
  return d
    .replace(/A[\d.]+ [\d.]+ 0 [01] [01] /g, "L")
    .match(/-?\d+(\.\d+)?/g)!
    .map(Number);
}

describe("PA avatar choices", () => {
  it("offers every shape and style the server accepts, and only valid colors", () => {
    expect(PA_AVATAR_SHAPES.map((shape) => shape.value).toSorted()).toEqual([...SHAPES].toSorted());
    expect(PA_AVATAR_STYLES.map((style) => style.value)).toEqual([...STYLES]);
    for (const swatch of PA_AVATAR_COLORS) expect(swatch.value).toMatch(/^#[0-9a-fA-F]{6}$/);
  });

  it("keeps a stored custom color selectable without duplicating built-in colors", () => {
    expect(paAvatarColorOptions("#64748B").at(-1)?.value).toBe("#64748b");
    expect(paAvatarColorOptions("#14B8A6")).toBe(PA_AVATAR_COLORS);
    expect(paAvatarColorOptions("url(#x)")).toBe(PA_AVATAR_COLORS);
  });

  it("draws Obsidian, and anything unsafe, in theme colors", () => {
    expect(isPaAvatarObsidian("#71717A")).toBe(true);
    expect(isPaAvatarObsidian("url(#x)")).toBe(true);
    expect(sanitizePaAvatarColor("red")).toBe(PA_AVATAR_COLORS[0].value);
  });
});

describe("PA avatar drawing", () => {
  it("gives every shape its own silhouette", () => {
    const bodies = SHAPES.map((shape) => paAvatarDrawing("flat", shape, {}).body);
    expect(new Set(bodies).size).toBe(SHAPES.length);
  });

  it.each(["circle", "capsule", "triangle", "hexagon", "droplet"] as const)(
    "draws a flat %s without dents along its edge",
    (shape) => {
      const curves = paAvatarDrawing("flat", shape, {}).body.split("C").slice(1);
      const edge = curves.map((curve) => points(curve).slice(-2) as [number, number]);
      const turns = edge.map(([x, y], index) => {
        const [bx, by] = edge.at(index - 1)!;
        const [ax, ay] = edge[(index + 1) % edge.length]!;
        const turn = Math.atan2(ay - y, ax - x) - Math.atan2(y - by, x - bx);
        return (Math.atan2(Math.sin(turn), Math.cos(turn)) * 180) / Math.PI;
      });
      expect(Math.min(...turns)).toBeGreaterThan(-2);
    },
  );

  it("keeps every shape and mark on the canvas in every state and frame", () => {
    const states: PaAvatarStatus[] = [
      { isDefault: true, unread: true },
      { working: true },
      { working: true, isDefault: true },
      { awaiting: true },
      { online: false },
    ];
    for (const shape of SHAPES) {
      for (const status of states) {
        for (let tick = 0; tick < PA_AVATAR_WORKING_FRAMES; tick++) {
          const { body, layers } = paAvatarDrawing("flat", shape, status, tick);
          for (const value of [body, ...layers.map((layer) => layer.d)].flatMap(points)) {
            expect(value, `${shape} ${JSON.stringify(status)}`).toBeGreaterThanOrEqual(0);
            expect(value, `${shape} ${JSON.stringify(status)}`).toBeLessThanOrEqual(PA_AVATAR_SIZE);
          }
        }
      }
    }
  });

  it("gives only plush avatars fur and a shadow around the eyes", () => {
    const plush = paAvatarDrawing("plush", "ghost", {});
    expect(plush.fur).toEqual({ x: 0, y: 0.4, size: 20 });
    expect(plush.layers.map((layer) => layer.tone)).toEqual(["shade", "eye"]);
    const flat = paAvatarDrawing("flat", "ghost", {});
    expect(flat.fur).toBeNull();
    expect(flat.layers.map((layer) => layer.tone)).toEqual(["eye"]);
  });

  it("moves only while working, looping over a fixed number of frames", () => {
    for (const style of STYLES) {
      const working = (tick: number) => paAvatarDrawing(style, "octopus", { working: true }, tick);
      const frames = Array.from({ length: PA_AVATAR_WORKING_FRAMES }, (_, tick) => working(tick));
      expect(new Set(frames).size).toBe(PA_AVATAR_WORKING_FRAMES);
      expect(working(PA_AVATAR_WORKING_FRAMES)).toBe(working(0));
      // The body holds still, so fur images are never moved by the animation.
      expect(new Set(frames.map((frame) => frame.body)).size).toBe(1);
      expect(paAvatarDrawing(style, "octopus", {}, 3)).toBe(paAvatarDrawing(style, "octopus", {}));
    }
    expect(paAvatarAnimates({ working: true })).toBe(true);
    expect(paAvatarAnimates({ working: true, awaiting: true })).toBe(false);
    expect(paAvatarAnimates({ working: true, online: false })).toBe(false);
  });

  it.each([
    [NaN, 0],
    [Infinity, 0],
    [-1.8, 7],
    [9.8, 1],
    [-8, 0],
  ])("normalizes frame %s before drawing or caching", (invalid, expected) => {
    const status = { working: true };
    expect(paAvatarDrawing("flat", "pebble", status, invalid)).toBe(
      paAvatarDrawing("flat", "pebble", status, expected),
    );
  });

  it("marks running and waiting Bots amber, unread finished Bots green, and idle Bots not at all", () => {
    expect(tones({})).toEqual(["eye"]);
    expect(tones({ unread: true })).toEqual(["eye", "success"]);
    expect(tones({ working: true, unread: true })).toEqual(["eye", "body", "warn"]);
    expect(tones({ working: true, awaiting: true, unread: true })).toEqual(["eye", "warn", "mark"]);
    expect(tones({ online: false, working: true })).toEqual(["eye"]);
    expect(tones({ online: false, unread: true })).toEqual(["eye", "success"]);
  });

  it("gives the default Bot a crown, which takes the place of the thinking dots", () => {
    expect(tones({ isDefault: true })).toEqual(["eye", "crown"]);
    expect(tones({ isDefault: true, working: true })).toEqual(["eye", "crown", "warn"]);
  });

  it("closes the eyes of an offline Bot and fades it", () => {
    const awake = paAvatarDrawing("flat", "cloud", {});
    const asleep = paAvatarDrawing("flat", "cloud", { online: false });
    expect([awake.offline, asleep.offline]).toEqual([false, true]);
    const height = (d: string) => {
      const ys = points(d).filter((_, index) => index % 2 === 1);
      return Math.max(...ys) - Math.min(...ys);
    };
    expect(height(asleep.layers[0]!.d)).toBeLessThan(height(awake.layers[0]!.d) / 2);
  });
});

it("shares one frame timer and releases it when the last visible avatar leaves", () => {
  vi.useFakeTimers({ now: 0 });
  try {
    const first = paAvatarFrameTick.subscribe(() => {});
    const last = paAvatarFrameTick.subscribe(() => last());
    expect(vi.getTimerCount()).toBe(1);
    first();
    vi.advanceTimersByTime(180);
    expect(vi.getTimerCount()).toBe(0);
    const resume = paAvatarFrameTick.subscribe(() => {});
    vi.advanceTimersByTime(180);
    expect(paAvatarFrameTick.getSnapshot()).toBe(2);
    resume();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
