import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type RemoteScreenTouchMode, TouchGestures } from "./touchGestures.ts";

function setup(mode: RemoteScreenTouchMode) {
  const log: string[] = [];
  const gestures = new TouchGestures(mode, {
    click: (at, button, count) => log.push(`${button} ${count} @${at.x},${at.y}`),
    drag: (phase, at) => log.push(`drag ${phase} @${at.x},${at.y}`),
    movePointer: (dx, dy) => log.push(`pointer ${dx},${dy}`),
    scroll: (_, dx, dy) => log.push(`scroll ${dx},${dy}`),
    pinch: (_, factor, dx, dy) => log.push(`pinch ${factor.toFixed(2)} ${dx},${dy}`),
    held: () => log.push("held"),
  });
  const tap = (x: number, y: number, time: number) => {
    gestures.down(1, { x, y }, time);
    gestures.up(1, time + 40);
  };
  return { gestures, log, tap };
}

describe("remote screen touch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("turns two quick taps near each other into a double click on one spot", () => {
    const { log, tap } = setup("direct");
    tap(100, 100, 0);
    tap(108, 95, 200);
    tap(300, 300, 400);
    expect(log).toEqual(["left 1 @100,100", "left 2 @100,100", "left 1 @300,300"]);
  });

  it("scrolls with one finger in direct mode, and drags after a hold", () => {
    const { gestures, log } = setup("direct");
    gestures.down(1, { x: 0, y: 0 }, 0);
    gestures.move(1, { x: 0, y: 5 });
    gestures.move(1, { x: 0, y: 20 });
    gestures.up(1, 100);
    expect(log.splice(0)).toEqual(["scroll 0,20"]);

    gestures.down(1, { x: 0, y: 0 }, 1_000);
    vi.advanceTimersByTime(500);
    gestures.move(1, { x: 30, y: 0 });
    gestures.up(1, 2_000);
    expect(log).toEqual(["held", "drag start @0,0", "drag move @30,0", "drag end @30,0"]);
  });

  it("right-clicks on a long press, and on a two-finger tap", () => {
    const { gestures, log } = setup("direct");
    gestures.down(1, { x: 10, y: 10 }, 0);
    vi.advanceTimersByTime(500);
    gestures.up(1, 500);
    expect(log.splice(0)).toEqual(["held", "right 1 @10,10"]);

    gestures.down(1, { x: 0, y: 0 }, 1_000);
    gestures.down(2, { x: 20, y: 0 }, 1_010);
    gestures.up(1, 1_100);
    gestures.up(2, 1_110);
    expect(log).toEqual(["right 1 @10,0"]);
  });

  it("moves the pointer in trackpad mode, and drags on tap-then-hold", () => {
    const { gestures, log, tap } = setup("trackpad");
    gestures.down(1, { x: 0, y: 0 }, 0);
    gestures.move(1, { x: 10, y: 0 });
    gestures.up(1, 100);
    expect(log.splice(0)).toEqual(["pointer 10,0"]);

    tap(0, 0, 1_000);
    gestures.down(1, { x: 50, y: 50 }, 1_150);
    gestures.move(1, { x: 70, y: 50 });
    gestures.up(1, 1_400);
    expect(log).toEqual([
      "left 1 @0,0",
      "drag start @50,50",
      "drag move @70,50",
      "drag end @70,50",
    ]);
  });

  it("tells two-finger scrolling from pinching", () => {
    const { gestures, log } = setup("trackpad");
    gestures.down(1, { x: 0, y: 0 }, 0);
    gestures.down(2, { x: 100, y: 0 }, 5);
    gestures.move(1, { x: 0, y: 20 });
    gestures.move(2, { x: 100, y: 20 });
    gestures.up(1, 500);
    // The finger still down does nothing on its own.
    gestures.move(2, { x: 300, y: 300 });
    gestures.up(2, 600);
    expect(log.splice(0)).toEqual(["scroll 0,10", "scroll 0,10"]);

    gestures.down(1, { x: 0, y: 0 }, 1_000);
    gestures.down(2, { x: 100, y: 0 }, 1_005);
    gestures.move(2, { x: 150, y: 0 });
    expect(log).toEqual(["pinch 1.50 25,0"]);
  });

  it("still pinches when the first finger moved before the second landed", () => {
    const { gestures, log } = setup("direct");
    gestures.down(1, { x: 0, y: 0 }, 0);
    gestures.move(1, { x: 10, y: 0 });
    log.length = 0;
    gestures.down(2, { x: 110, y: 0 }, 50);
    gestures.move(2, { x: 210, y: 0 });
    gestures.up(2, 100);
    gestures.up(1, 110);
    expect(log).toEqual(["pinch 2.00 50,0"]);
  });

  it("releases a drag the system interrupts", () => {
    const { gestures, log } = setup("direct");
    gestures.down(1, { x: 0, y: 0 }, 0);
    vi.advanceTimersByTime(500);
    gestures.move(1, { x: 30, y: 0 });
    gestures.cancel();
    gestures.up(1, 900);
    expect(log.at(-1)).toBe("drag end @30,0");
  });
});
