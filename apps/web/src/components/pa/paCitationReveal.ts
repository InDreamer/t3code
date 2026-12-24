import type { AssistantCitation } from "@t3tools/contracts";

import { resolveAssistantCitationRange } from "~/lib/assistantTextSelection";

const HIGHLIGHT_NAME = "t3-assistant-citation";
const HIGHLIGHT_OPACITY = "--assistant-citation-highlight-opacity";
const HIGHLIGHT_PEAK = 0.45;
const HIGHLIGHT_MS = 2400;

export function findPaCitationSource(
  viewport: HTMLElement,
  citation: Pick<AssistantCitation, "messageId">,
): HTMLElement | null {
  return (
    [...viewport.querySelectorAll<HTMLElement>("[data-assistant-citation-source]")].find(
      (element) => element.dataset.assistantCitationSource === citation.messageId,
    ) ?? null
  );
}

/**
 * Scrolls a Bot reply into view and briefly highlights the quoted text. The Bot timeline is a
 * plain scroll container, unlike Code's virtual list, so the row is already in the DOM.
 * Returns false when the quote no longer matches the reply; the reply is still shown.
 */
export function revealPaCitation(source: HTMLElement, citation: AssistantCitation): boolean {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const range = resolveAssistantCitationRange(source, citation);
  const target = range?.startContainer.parentElement ?? source;
  target.scrollIntoView({ block: "center", behavior: reducedMotion ? "auto" : "smooth" });
  source.focus({ preventScroll: true });
  if (!range || typeof Highlight === "undefined" || typeof CSS === "undefined" || !CSS.highlights)
    return range !== null;
  const highlight = new Highlight(range);
  CSS.highlights.set(HIGHLIGHT_NAME, highlight);
  const animation = source.animate(
    [
      { offset: 0, [HIGHLIGHT_OPACITY]: reducedMotion ? HIGHLIGHT_PEAK : 0 },
      { offset: 0.15, [HIGHLIGHT_OPACITY]: HIGHLIGHT_PEAK },
      { offset: 0.8, [HIGHLIGHT_OPACITY]: HIGHLIGHT_PEAK },
      { offset: 1, [HIGHLIGHT_OPACITY]: 0 },
    ],
    { duration: HIGHLIGHT_MS, easing: "ease-in-out" },
  );
  const clear = () => {
    if (CSS.highlights.get(HIGHLIGHT_NAME) === highlight) CSS.highlights.delete(HIGHLIGHT_NAME);
  };
  void animation.finished.then(clear, clear);
  return true;
}
