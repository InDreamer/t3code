import { describe, expect, it } from "vite-plus/test";

import { hasPaContextUsage, paContextMeter, paContextWindowSnapshot } from "./sessionStatus.ts";

describe("PA context usage", () => {
  it("measures occupancy against the window and never against cumulative totals", () => {
    const snapshot = paContextWindowSnapshot({
      contextUsed: 30_000,
      contextMax: 120_000,
      contextPercent: 25,
      totalTokens: 900_000,
      cacheReadTokens: 2_000,
    });
    expect(snapshot).toMatchObject({
      usedTokens: 30_000,
      maxTokens: 120_000,
      usedPercentage: 25,
      remainingTokens: 90_000,
      remainingPercentage: 75,
      totalProcessedTokens: 900_000,
      cachedInputTokens: 2_000,
    });
    expect(
      paContextWindowSnapshot({ contextUsed: 5_000, contextMax: null, contextPercent: null }),
    ).toMatchObject({ usedTokens: 5_000, maxTokens: null, usedPercentage: null });
  });

  it("shows no meter until the engine reports occupancy or a window", () => {
    expect(hasPaContextUsage(null)).toBe(false);
    expect(hasPaContextUsage({ contextUsed: 0, contextMax: null, contextPercent: null })).toBe(
      false,
    );
    expect(hasPaContextUsage({ contextUsed: 0, contextMax: 8_000, contextPercent: 0 })).toBe(true);
  });

  it("lights the edge to the reported share and warns from 80%", () => {
    expect(paContextMeter({ contextUsed: 10, contextMax: 100, contextPercent: 79.9 })).toEqual({
      percent: 79.9,
      edge: { percent: 79.9, fade: 7 / 79.9 },
      warning: false,
    });
    expect(paContextMeter({ contextUsed: 80, contextMax: 100, contextPercent: null })).toEqual({
      percent: 80,
      edge: { percent: 80, fade: 7 / 80 },
      warning: true,
    });
    expect(paContextMeter({ contextUsed: 500, contextMax: 100, contextPercent: 140 })).toEqual({
      percent: 100,
      edge: { percent: 100, fade: 0.07 },
      warning: true,
    });
    expect(paContextMeter({ contextUsed: 5, contextMax: null, contextPercent: 50 })).toEqual({
      percent: null,
      edge: null,
      warning: false,
    });
    expect(paContextMeter({ contextUsed: 1, contextMax: 100, contextPercent: 1 })).toEqual({
      percent: 1,
      edge: { percent: 14, fade: 0.5 },
      warning: false,
    });
  });
});
