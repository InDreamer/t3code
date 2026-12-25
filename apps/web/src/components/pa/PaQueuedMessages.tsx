import type { PaQueuedItem } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, ChevronDownIcon, Clock3Icon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

// A longer queue shows its first messages and a button that shows the rest, as Code's queue does.
const QUEUE_VISIBLE_ROWS = 3;

/** Messages waiting behind the running turn, as the engine holds them, drawn like Code's queue. */
export function PaQueuedMessages({
  items,
  canOperate,
  canSteer,
  busyIds,
  onSteer,
  onCancel,
  onResolveUnknown,
}: {
  readonly items: ReadonlyArray<PaQueuedItem>;
  readonly canOperate: boolean;
  readonly canSteer: boolean;
  readonly busyIds: ReadonlySet<string>;
  readonly onSteer: (item: PaQueuedItem) => void;
  readonly onCancel: (item: PaQueuedItem) => void;
  readonly onResolveUnknown: (item: PaQueuedItem) => void;
}) {
  const gt = useGT();
  const listId = useId();
  const [showAll, setShowAll] = useState(false);
  if (items.length === 0) return null;
  const collapsible = items.length > QUEUE_VISIBLE_ROWS;
  // A message of unknown outcome holds the rest back, so folding never hides its way out.
  const visibleItems =
    collapsible && !showAll
      ? items.filter((item, index) => index < QUEUE_VISIBLE_ROWS - 1 || item.status === "unknown")
      : items;
  return (
    <section
      aria-label={gt(
        "{count, plural, one {{count} queued message} other {{count} queued messages}}",
        { count: items.length },
      )}
      // Anchors the sr-only live region, which would otherwise make the chat column scroll.
      className="relative flex w-full flex-col gap-2 pb-4"
    >
      <span className="sr-only" aria-live="polite">
        {gt("{count, plural, one {{count} queued} other {{count} queued}}", {
          count: items.length,
        })}
      </span>
      <ol className="flex flex-col items-end gap-3" id={listId}>
        {visibleItems.map((item) => {
          const busy = !canOperate || busyIds.has(item.id);
          const unknown = item.status === "unknown";
          return (
            <li key={item.id} className="flex w-full flex-col items-end gap-1">
              {/* Dashed and unfilled: a message the agent has not taken yet. */}
              <div
                className={cn(
                  "min-w-0 max-w-[80%] rounded-2xl border border-dashed px-3 py-2 text-sm text-muted-foreground",
                  unknown ? "border-warning/60" : "border-muted-foreground/40",
                )}
              >
                <p className="whitespace-pre-wrap wrap-anywhere">
                  {item.text ||
                    (item.attachmentCount
                      ? gt("{count} attachments", { count: item.attachmentCount })
                      : gt("Queued message"))}
                </p>
              </div>
              {unknown ? (
                <div
                  role="alert"
                  className="flex max-w-[80%] flex-wrap items-center justify-end gap-x-2 gap-y-1 pe-1 text-xs text-warning-foreground"
                >
                  <span className="inline-flex items-center gap-1">
                    <TriangleAlertIcon aria-hidden className="size-3 shrink-0 text-warning" />
                    <T>The interrupted task has an unknown outcome. Later messages are waiting.</T>
                  </span>
                  <InlineButton disabled={busy} onClick={() => onResolveUnknown(item)}>
                    <T>Skip task and resume queue</T>
                  </InlineButton>
                </div>
              ) : (
                <div className="flex items-center gap-0.5 pe-1 text-xs text-muted-foreground">
                  {item.status === "steering" ? (
                    <span className="flex items-center gap-1 px-1">
                      <Clock3Icon aria-hidden className="size-3" />
                      <T>Moving into the current turn</T>
                    </span>
                  ) : (
                    <>
                      {canSteer && item.canSteer ? (
                        <SharedTooltipTrigger
                          render={<span className="flex shrink-0" />}
                          label={gt("Send into the current turn")}
                        >
                          <Button
                            size="xs"
                            variant="ghost-muted"
                            disabled={busy}
                            onClick={() => onSteer(item)}
                          >
                            <ArrowUpIcon />
                            <T>Send now</T>
                          </Button>
                        </SharedTooltipTrigger>
                      ) : null}
                      <SharedTooltipTrigger
                        render={
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={gt("Remove queued message")}
                            disabled={busy}
                            onClick={() => onCancel(item)}
                          />
                        }
                        label={<T>Remove from queue</T>}
                      >
                        <XIcon />
                      </SharedTooltipTrigger>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {collapsible ? (
        <div className="self-end pe-1 text-xs">
          <InlineButton
            tone="muted"
            aria-expanded={showAll}
            aria-controls={listId}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setShowAll((value) => !value)}
          >
            {showAll
              ? gt("Show fewer")
              : gt(
                  "{count, plural, one {Show all {count} queued} other {Show all {count} queued}}",
                  { count: items.length },
                )}
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                showAll && "rotate-180",
              )}
            />
          </InlineButton>
        </div>
      ) : null}
    </section>
  );
}
