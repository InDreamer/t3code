import {
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type RuntimeRequestId,
} from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { memo } from "react";
import { EllipsisIcon, TriangleAlertIcon } from "lucide-react";
import { Button, InlineButton } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { composerFloatingLayerProps } from "./composerEventScope";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

interface ComposerPendingApprovalActionsProps {
  presentation?: "composer" | "inline";
  requestId: RuntimeRequestId;
  isResponding: boolean;
  canRespond: boolean;
  disabled?: boolean;
  options?: ReadonlyArray<ProviderApprovalOption> | undefined;
  onRespondToApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

const DEFAULT_APPROVAL_OPTIONS = [
  {
    decision: "cancel",
    label: msg("Cancel", { $context: "verb, response to an approval request" }),
  },
  {
    decision: "decline",
    label: msg("Decline", { $context: "verb, response to an approval request" }),
  },
  { decision: "acceptForSession", label: msg("Always allow this session") },
  {
    decision: "accept",
    label: msg("Approve", { $context: "verb, response to an approval request" }),
  },
] satisfies ReadonlyArray<ProviderApprovalOption>;

export const ComposerPendingApprovalActions = memo(function ComposerPendingApprovalActions({
  presentation = "composer",
  requestId,
  isResponding,
  canRespond,
  disabled = false,
  options = DEFAULT_APPROVAL_OPTIONS,
  onRespondToApproval,
}: ComposerPendingApprovalActionsProps) {
  const m = useMessages();
  return (
    <ApprovalChoiceActions
      presentation={presentation}
      disabled={disabled || isResponding || !canRespond}
      choices={options.map((option) => ({
        id: option.decision,
        // Provider options carry server-authored labels; only the built-in defaults are translated.
        label: options === DEFAULT_APPROVAL_OPTIONS ? m(option.label) : option.label,
        warning: option.warning,
        role:
          option.decision === "accept" || option.decision === "decline" ? option.decision : "more",
      }))}
      onChoose={(decision) => void onRespondToApproval(requestId, decision)}
    />
  );
});

interface ApprovalChoice<Id extends string> {
  readonly id: Id;
  readonly label: string;
  readonly warning?: string | undefined;
  /** Accept and decline show as buttons; every other choice waits in the More menu. */
  readonly role: "accept" | "decline" | "more";
}

/** An approval's choices, for any request that names its own answers. */
export function ApprovalChoiceActions<Id extends string>({
  presentation,
  disabled,
  choices,
  onChoose,
}: {
  readonly presentation: "composer" | "inline";
  readonly disabled: boolean;
  readonly choices: ReadonlyArray<ApprovalChoice<Id>>;
  readonly onChoose: (id: Id) => void;
}) {
  const gt = useGT();
  const moreChoices = choices.filter((choice) => choice.role === "more");

  return (
    <>
      {choices.map((choice) => {
        if (choice.role === "more") return null;
        const buttonProps = {
          disabled,
          "aria-description": choice.warning,
          onClick: () => {
            if (!disabled) onChoose(choice.id);
          },
        };
        const content = (
          <>
            {choice.warning ? <TriangleAlertIcon className="size-3 shrink-0" /> : null}
            <span className={presentation === "inline" ? "whitespace-normal" : "max-w-40 truncate"}>
              {choice.label}
            </span>
          </>
        );
        const button =
          presentation === "inline" ? (
            <InlineButton
              key={choice.id}
              {...buttonProps}
              tone={choice.role === "accept" ? "default" : "muted"}
            >
              {content}
            </InlineButton>
          ) : (
            <Button
              key={choice.id}
              {...buttonProps}
              size="xs"
              variant={choice.role === "accept" ? "default" : "outline"}
            >
              {content}
            </Button>
          );
        return choice.warning ? (
          <SharedTooltipTrigger key={choice.id} render={button} label={choice.warning} />
        ) : (
          button
        );
      })}
      {moreChoices.length > 0 ? (
        <Menu>
          <MenuTrigger
            disabled={disabled}
            render={
              presentation === "inline" ? (
                <InlineButton tone="muted" aria-label={gt("More approval options")} />
              ) : (
                <Button size="icon-xs" variant="outline" aria-label={gt("More approval options")} />
              )
            }
          >
            {presentation === "inline" ? (
              gt("More", { $context: "button that opens more approval options" })
            ) : (
              <EllipsisIcon />
            )}
          </MenuTrigger>
          <MenuPopup {...composerFloatingLayerProps} side="top" align="end" width="content">
            {moreChoices.map((choice) => {
              const item = (
                <MenuItem
                  key={choice.id}
                  disabled={disabled}
                  aria-description={choice.warning}
                  onClick={() => {
                    if (!disabled) onChoose(choice.id);
                  }}
                >
                  {choice.warning ? <TriangleAlertIcon className="size-3 text-warning" /> : null}
                  <span className="min-w-0 whitespace-normal wrap-break-word">{choice.label}</span>
                </MenuItem>
              );
              return choice.warning ? (
                <SharedTooltipTrigger key={choice.id} render={item} label={choice.warning} />
              ) : (
                item
              );
            })}
          </MenuPopup>
        </Menu>
      ) : null}
    </>
  );
}
