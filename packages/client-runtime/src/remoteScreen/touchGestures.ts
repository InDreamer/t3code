// @effect-diagnostics globalTimers:off - This runs in a browser or WebView without an Effect runtime.
import type { Point } from "./view.ts";

/** `direct`: the finger is the mouse. `trackpad`: the finger moves the pointer from anywhere. */
export type RemoteScreenTouchMode = "direct" | "trackpad";

export interface TouchActions {
  /** `at` is where the finger is; in trackpad mode the pointer is used instead. */
  readonly click: (at: Point, button: "left" | "right", count: number) => void;
  readonly drag: (phase: "start" | "move" | "end", at: Point, dx: number, dy: number) => void;
  /** Trackpad mode only. */
  readonly movePointer: (dx: number, dy: number) => void;
  /** How far the content follows the fingers. */
  readonly scroll: (at: Point, dx: number, dy: number) => void;
  readonly pinch: (focal: Point, factor: number, dx: number, dy: number) => void;
  /** A long press took hold: releasing now is a right click, moving drags. */
  readonly held: () => void;
}

interface Finger {
  readonly id: number;
  start: Point;
  last: Point;
}

const SLOP_PX = 8;
const PINCH_SLOP_PX = 14;
const HOLD_MS = 450;
const MULTI_TAP_MS = 350;
const MULTI_TAP_PX = 28;
const TWO_FINGER_TAP_MS = 350;

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

type Phase =
  | "idle"
  /** One finger down that has not decided yet. */
  | "pressed"
  | "held"
  | "moving"
  | "dragging"
  | "two"
  | "scrolling"
  | "pinching"
  /** The gesture is over but fingers remain; they do nothing until all are up. */
  | "spent";

/** Turns fingers into mouse actions. */
export class TouchGestures {
  private readonly fingers: Finger[] = [];
  private phase: Phase = "idle";
  private pressedAt = 0;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTap: { readonly at: Point; readonly time: number; readonly count: number } | null =
    null;

  private mode: RemoteScreenTouchMode;
  private readonly actions: TouchActions;

  constructor(mode: RemoteScreenTouchMode, actions: TouchActions) {
    this.mode = mode;
    this.actions = actions;
  }

  setMode(mode: RemoteScreenTouchMode): void {
    this.cancel();
    this.mode = mode;
  }

  down(id: number, at: Point, time: number): void {
    if (this.fingers.length === 2) return;
    const [first] = this.fingers;
    if (first !== undefined) first.start = first.last;
    this.fingers.push({ id, start: at, last: at });
    if (this.fingers.length === 2) {
      this.clearHold();
      if (this.phase === "dragging") this.actions.drag("end", this.fingers[0]!.last, 0, 0);
      // Fingers seldom land together, and the first may already be moving when the second does.
      if (this.phase === "moving") this.pressedAt = Number.NEGATIVE_INFINITY;
      this.phase = this.phase === "pressed" || this.phase === "moving" ? "two" : "spent";
      return;
    }
    this.phase = "pressed";
    this.pressedAt = time;
    if (this.mode === "direct") {
      this.holdTimer = setTimeout(() => {
        this.holdTimer = null;
        this.phase = "held";
        this.actions.held();
      }, HOLD_MS);
    }
  }

  move(id: number, at: Point): void {
    const finger = this.fingers.find((candidate) => candidate.id === id);
    if (finger === undefined) return;
    const [first, second] = this.fingers;
    const dx = at.x - finger.last.x;
    const dy = at.y - finger.last.y;
    if (first !== undefined && second !== undefined) {
      const before = middle(first.last, second.last);
      const span = distance(first.last, second.last);
      finger.last = at;
      this.moveTwo(first, second, before, span);
      return;
    }
    if (this.phase === "pressed" || this.phase === "held") {
      if (distance(finger.start, at) < SLOP_PX) return;
      this.clearHold();
      const drags = this.phase === "held" || (this.mode === "trackpad" && this.tapped(finger));
      this.phase = drags ? "dragging" : "moving";
      if (drags) this.actions.drag("start", finger.start, 0, 0);
    }
    finger.last = at;
    if (this.phase === "dragging") this.actions.drag("move", at, dx, dy);
    else if (this.phase === "moving") {
      if (this.mode === "direct") this.actions.scroll(finger.start, dx, dy);
      else this.actions.movePointer(dx, dy);
    }
  }

  up(id: number, time: number): void {
    const index = this.fingers.findIndex((candidate) => candidate.id === id);
    if (index === -1) return;
    const [finger] = this.fingers.splice(index, 1);
    this.clearHold();
    const at = finger!.last;
    switch (this.phase) {
      case "pressed":
        this.tap(finger!, time);
        break;
      case "held":
        this.actions.click(at, "right", 1);
        break;
      case "dragging":
        this.actions.drag("end", at, 0, 0);
        break;
      case "two":
        if (time - this.pressedAt < TWO_FINGER_TAP_MS) {
          this.actions.click(middle(at, this.fingers[0]?.last ?? at), "right", 1);
        }
        break;
      default:
        break;
    }
    this.phase = this.fingers.length === 0 ? "idle" : "spent";
  }

  /** The system took the touch, or the connection dropped. */
  cancel(): void {
    this.clearHold();
    if (this.phase === "dragging") this.actions.drag("end", this.fingers[0]!.last, 0, 0);
    this.fingers.length = 0;
    this.phase = "idle";
    this.lastTap = null;
  }

  private moveTwo(first: Finger, second: Finger, before: Point, span: number): void {
    const now = middle(first.last, second.last);
    const nextSpan = distance(first.last, second.last);
    if (this.phase === "two") {
      const spread = Math.abs(nextSpan - distance(first.start, second.start));
      const travel = distance(now, middle(first.start, second.start));
      if (spread < PINCH_SLOP_PX && travel < SLOP_PX) return;
      // Zoomed in, two fingers also carry the view; a trackpad scrolls with them instead.
      this.phase = this.mode === "trackpad" && spread < PINCH_SLOP_PX ? "scrolling" : "pinching";
    }
    const dx = now.x - before.x;
    const dy = now.y - before.y;
    if (this.phase === "scrolling") this.actions.scroll(now, dx, dy);
    else if (this.phase === "pinching" && span > 0) {
      this.actions.pinch(before, nextSpan / span, dx, dy);
    }
  }

  private tap(finger: Finger, time: number): void {
    const again = this.lastTap !== null && this.tapped(finger) ? this.lastTap : null;
    const count = again === null || again.count === 3 ? 1 : again.count + 1;
    // Fingers land a little off each time; a double click needs one spot.
    const at = again?.at ?? finger.start;
    this.lastTap = { at, time, count };
    this.actions.click(at, "left", count);
  }

  private tapped(finger: Finger): boolean {
    return (
      this.lastTap !== null &&
      this.pressedAt - this.lastTap.time < MULTI_TAP_MS &&
      // A trackpad tap lands on the pointer, wherever the finger is.
      (this.mode === "trackpad" || distance(this.lastTap.at, finger.start) < MULTI_TAP_PX)
    );
  }

  private clearHold(): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }
}
