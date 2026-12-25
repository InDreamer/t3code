import { paApprovalChoices, paRequestDetail } from "@t3tools/client-runtime/pa/requests";
import type { PaPendingRequest } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ShieldIcon, TerminalIcon } from "lucide-react";

import { ApprovalText } from "../chat/ApprovalText";
import { ApprovalChoiceActions } from "../chat/ComposerPendingApprovalActions";
import { WorkLogRow } from "../chat/WorkLog";

/** An approval in the timeline, drawn like Code's own pending approval row. */
export function PaApprovalRow({
  request,
  disabled,
  onRespond,
}: {
  readonly request: PaPendingRequest;
  readonly disabled: boolean;
  readonly onRespond: (decision: string) => void;
}) {
  const gt = useGT();
  const detail = paRequestDetail(request);
  return (
    <WorkLogRow
      role="group"
      aria-label={request.title || gt("Command approval")}
      data-pa-request="approval"
      wrapLabel
      icon={<TerminalIcon className="block size-4 shrink-0 stroke-2 text-icon-muted opacity-70" />}
      label={
        <ApprovalText
          text={request.command ?? detail ?? request.title}
          label={gt("Command", { $context: "noun, shell command awaiting approval" })}
        />
      }
    >
      <div className="ms-7.5 flex min-w-0 flex-col gap-1 pb-1 text-xs">
        {request.command !== undefined && detail !== null ? (
          <span className="text-muted-foreground select-text wrap-anywhere">{detail}</span>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="inline-flex items-center gap-1 text-warning">
            <ShieldIcon aria-hidden className="size-3 shrink-0" />
            <T>Waiting for approval</T>
          </span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <ApprovalChoiceActions
            presentation="inline"
            disabled={disabled}
            choices={paApprovalChoices(request)}
            onChoose={onRespond}
          />
        </div>
      </div>
    </WorkLogRow>
  );
}
