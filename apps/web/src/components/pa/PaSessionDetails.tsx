import {
  hasPaContextUsage,
  paContextWindowSnapshot,
  paTaskSteps,
} from "@t3tools/client-runtime/pa/session-status";
import type { PaContextUsage, PaTodoState } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { SquareMenuIcon } from "lucide-react";
import { useState } from "react";

import { ThreadDetailsTasks } from "../chat/ThreadDetailsTasks";
import { ThreadDetailsContext } from "../chat/ThreadDetailsUsage";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";

/** The conversation's tasks and context window, behind the header toggle Code's threads use. */
export function PaSessionDetails({
  todos,
  usage,
}: {
  readonly todos: PaTodoState | null;
  readonly usage: PaContextUsage | null;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const steps = paTaskSteps(todos);
  const hasUsage = hasPaContextUsage(usage);
  if (steps.length === 0 && !hasUsage) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={<span className="flex shrink-0" />}
        label={gt("Toggle conversation details")}
        side="bottom"
      >
        <PopoverTrigger
          render={
            <Toggle
              className="shrink-0"
              pressed={open}
              aria-label={gt("Toggle conversation details")}
              variant="ghost"
              size="sm"
            />
          }
        >
          <SquareMenuIcon className="size-4" />
        </PopoverTrigger>
      </SharedTooltipTrigger>
      <PopoverPopup align="end" side="bottom" width="md" padding="none">
        {steps.length > 0 ? <ThreadDetailsTasks plan={{ steps }} compact={false} /> : null}
        {hasUsage ? <ThreadDetailsContext usage={paContextWindowSnapshot(usage)} /> : null}
      </PopoverPopup>
    </Popover>
  );
}
