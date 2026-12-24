import type { ContextWindowSnapshot } from "../state/contextWindow.ts";
import type { PaContextUsage } from "@t3tools/contracts";

/** Nothing worth a meter: no occupancy reported and no window to measure it against. */
export function hasPaContextUsage(usage: PaContextUsage | null): usage is PaContextUsage {
  return usage !== null && (usage.contextUsed > 0 || usage.contextMax !== null);
}

/** The thread context meter's input, from what the engine reports as current occupancy. */
export function paContextWindowSnapshot(usage: PaContextUsage): ContextWindowSnapshot {
  const max = usage.contextMax !== null && usage.contextMax > 0 ? usage.contextMax : null;
  const percent = max === null ? null : usage.contextPercent;
  return {
    usedTokens: usage.contextUsed,
    totalProcessedTokens: usage.totalTokens ?? null,
    maxTokens: max,
    inputTokens: usage.inputTokens ?? null,
    cachedInputTokens: usage.cacheReadTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: null,
    autoCompactThreshold: null,
    cost: null,
    remainingTokens: max === null ? null : Math.max(0, max - usage.contextUsed),
    usedPercentage: percent,
    remainingPercentage: percent === null ? null : Math.max(0, 100 - percent),
    updatedAt: "",
  };
}

/** At this share of the window the context meter turns to a warning. */
const PA_CONTEXT_WARNING_PERCENT = 80;

/** The shortest edge that clears the composer's rounded corner, so a new session still shows one. */
const PA_CONTEXT_MIN_EDGE_PERCENT = 14;
/** How much of the composer's width each end of the lit edge takes to fade. */
const PA_CONTEXT_EDGE_FADE_PERCENT = 7;

/**
 * The composer's context meter: how full it reads, whether that warrants a warning, and the
 * composer's lit edge: its span as a percent of the width, and each end's fade as a share of that.
 */
export function paContextMeter(usage: PaContextUsage): {
  readonly percent: number | null;
  readonly edge: { readonly percent: number; readonly fade: number } | null;
  readonly warning: boolean;
} {
  const max = usage.contextMax !== null && usage.contextMax > 0 ? usage.contextMax : null;
  const reported = max === null ? null : (usage.contextPercent ?? (usage.contextUsed / max) * 100);
  const percent = reported === null ? null : Math.min(100, Math.max(0, reported));
  const span = percent === null ? null : Math.max(PA_CONTEXT_MIN_EDGE_PERCENT, percent);
  return {
    percent,
    edge: span === null ? null : { percent: span, fade: PA_CONTEXT_EDGE_FADE_PERCENT / span },
    warning: percent !== null && percent >= PA_CONTEXT_WARNING_PERCENT,
  };
}
