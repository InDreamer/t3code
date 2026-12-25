import { msg } from "gt-i18n";

import {
  resolveComposerDispatchMode,
  type ActiveTurnComposerAction,
} from "../state/composerDispatch.ts";

/** A draft past the wire limit, or past the engine's once its citations expand into quotes. */
export const PA_MESSAGE_TOO_LONG = msg("Message is too long to send");

/** What sending the composer's draft does with it. */
export type PaComposerSendMode = "send" | "queue" | "steer" | "blocked";

/** Code's follow-up rules, within what the engine takes while a turn runs. */
export function resolvePaComposerSendMode(input: {
  readonly running: boolean;
  readonly draft: string;
  readonly isClientCommand: boolean;
  readonly hasOpenRequests: boolean;
  readonly canQueue: boolean;
  readonly canSteer: boolean;
  readonly followUpBehavior: ActiveTurnComposerAction;
  readonly alternateModifier?: boolean;
  readonly hasAttachments?: boolean;
  readonly attachmentsBlocked?: boolean;
}): PaComposerSendMode {
  if (input.attachmentsBlocked || (!input.draft.trim() && !input.hasAttachments)) return "blocked";
  if (!input.running || (input.isClientCommand && !input.hasAttachments)) return "send";
  // A turn waiting on the user's answer takes nothing new.
  if (input.hasOpenRequests) return "blocked";
  // The engine runs or refuses a command itself; only plain text joins or follows the turn.
  if (!input.hasAttachments && input.draft.trimStart().startsWith("/")) {
    return input.canQueue ? "send" : "blocked";
  }
  // Engines steer with text alone.
  const canSteer = input.canSteer && !input.hasAttachments;
  if (!input.canQueue) return canSteer ? "steer" : "blocked";
  return resolveComposerDispatchMode({
    running: true,
    alternateModifier: input.alternateModifier === true,
    activeTurnDefault: input.followUpBehavior,
    canSteer,
  }) === "steer"
    ? "steer"
    : "queue";
}
