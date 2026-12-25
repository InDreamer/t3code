// Adapted from Alma's electron/screen-frame-flow.test.ts (https://github.com/yetone/alma).
// Copyright (c) 2025-2026 yetone. MIT License; see third-party-licenses.config.json.
import { describe, expect, it } from "vite-plus/test";

import { FLOW_TIERS, FrameFlow } from "./frameFlow.ts";

describe("FrameFlow", () => {
  it("holds two pictures in flight, and an ack for the newer one releases both", () => {
    const flow = new FrameFlow();
    flow.sent(1, 100_000, 0);
    expect(flow.canSend(0)).toBe(true);
    flow.sent(2, 100_000, 0);
    expect(flow.canSend(0)).toBe(false);
    flow.acked(2, 100);
    expect(flow.canSend(100)).toBe(true);
    // The overtaken ack changes nothing when it does arrive.
    flow.acked(1, 120);
    expect(flow.summary()).toMatchObject({ sent: 2, acked: 1, lost: 0 });
  });

  it("holds one large picture instead of two", () => {
    const flow = new FrameFlow();
    flow.sent(1, 650_000, 0);
    expect(flow.canSend(0)).toBe(false);
  });

  it("keeps more video pictures on the way, until they arrive slowly", () => {
    const flow = new FrameFlow();
    flow.video = true;
    for (let sequence = 1; sequence <= 6; sequence++) {
      expect(flow.canSend(0)).toBe(true);
      flow.sent(sequence, 5_000, 0);
    }
    expect(flow.canSend(0)).toBe(false);
    flow.acked(6, 800);
    flow.sent(7, 5_000, 800);
    expect(flow.canSend(800)).toBe(false);
  });

  it("does not wait forever for a lost ack", () => {
    const flow = new FrameFlow();
    flow.sent(1, 100, 0);
    flow.sent(2, 100, 0);
    expect(flow.canSend(2_999)).toBe(false);
    expect(flow.canSend(3_000)).toBe(true);
    expect(flow.summary().lost).toBe(2);
  });

  it("keeps the picture current on a slow link, and sharpens it again on a fast one", () => {
    const flow = new FrameFlow();
    let now = 0;
    let sequence = 0;
    /** Sends each picture as soon as the flow allows, over a link that carries `rate` bytes/ms. */
    const run = (until: number, rate: number) => {
      const ages: number[] = [];
      while (now < until) {
        if (!flow.canSend(now)) {
          now += 50;
          continue;
        }
        const bytes = flow.tier().maxWidth ** 2 / 20;
        flow.sent(++sequence, bytes, now);
        const delivery = 40 + bytes / rate;
        now += delivery;
        flow.acked(sequence, now);
        ages.push(delivery);
      }
      return ages;
    };
    const slow = run(30_000, 100);
    expect(flow.tier()).not.toBe(FLOW_TIERS[0]);
    // Alma's old rule left pictures 35 seconds behind on such a link.
    expect(Math.max(...slow.slice(-5))).toBeLessThan(1_300);
    run(90_000, 10_000);
    expect(flow.tier()).toBe(FLOW_TIERS[0]);
  });
});
