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

/** The composer's context hairline: how full it reads, and whether that warrants a warning. */
export function paContextMeter(usage: PaContextUsage): {
  readonly percent: number | null;
  readonly warning: boolean;
} {
  const max = usage.contextMax !== null && usage.contextMax > 0 ? usage.contextMax : null;
  const reported = max === null ? null : (usage.contextPercent ?? (usage.contextUsed / max) * 100);
  const percent = reported === null ? null : Math.min(100, Math.max(0, reported));
  return { percent, warning: percent !== null && percent >= PA_CONTEXT_WARNING_PERCENT };
}
