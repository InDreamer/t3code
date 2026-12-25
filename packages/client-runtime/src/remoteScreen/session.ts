import type {
  RemoteScreenEvent,
  RemoteScreenPermissions,
  RemoteScreenSource,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";

import type { RemoteScreenEnd } from "./stream.ts";
import type { RemoteScreenKey } from "./viewer.ts";

export type { RemoteScreenEnd };

/** What a viewer's surroundings show about the session, apart from the picture itself. */
export interface RemoteScreenSession {
  readonly status: "connecting" | "live";
  readonly end: RemoteScreenEnd | null;
  readonly permissions: RemoteScreenPermissions | null;
  readonly displays: Extract<RemoteScreenEvent, { type: "sources" }>["displays"];
  readonly windows: Extract<RemoteScreenEvent, { type: "sources" }>["windows"];
  readonly source: RemoteScreenSource | null;
  readonly locked: boolean;
}

export const INITIAL_REMOTE_SCREEN_SESSION: RemoteScreenSession = {
  status: "connecting",
  end: null,
  permissions: null,
  displays: [],
  windows: [],
  source: null,
  locked: false,
};

export function applyRemoteScreenEvent(
  session: RemoteScreenSession,
  event: RemoteScreenEvent,
): RemoteScreenSession {
  switch (event.type) {
    case "permission": {
      const { type: _, ...permissions } = event;
      return { ...session, permissions, locked: permissions.locked };
    }
    case "locked":
      return { ...session, locked: event.locked };
    case "sources":
      return { ...session, displays: event.displays, windows: event.windows };
    case "source":
      return { ...session, source: { kind: event.kind, id: event.id } };
    case "clipboard":
    case "pulse":
      return session;
  }
}

/** The one thing standing between the viewer and a screen it can use, most basic first. */
export type RemoteScreenProblem =
  | RemoteScreenEnd
  | "screenRecording"
  | "locked"
  | "connecting"
  /** The picture shows, but the Mac ignores input. */
  | "accessibility";

export function remoteScreenProblem(session: RemoteScreenSession): RemoteScreenProblem | null {
  if (session.end !== null) return session.end;
  if (session.permissions?.screenRecording === false) return "screenRecording";
  if (session.locked) return "locked";
  if (session.status === "connecting") return "connecting";
  if (session.permissions?.accessibility === false) return "accessibility";
  return null;
}

/** Keys and shortcuts that a phone lacks, or that this device's own system would take. */
export const REMOTE_SCREEN_SHORTCUTS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  /** How the keys are drawn; the same in every language. */
  readonly keys: string;
  readonly press: RemoteScreenKey;
}> = [
  { id: "escape", label: msg("Escape"), keys: "esc", press: { code: "Escape", key: "Escape" } },
  { id: "tab", label: msg("Tab"), keys: "⇥", press: { code: "Tab", key: "Tab" } },
  {
    id: "switch-app",
    label: msg("Switch app"),
    keys: "⌘⇥",
    press: { code: "Tab", key: "Tab", modifiers: ["meta"] },
  },
  {
    id: "spotlight",
    label: msg("Spotlight"),
    keys: "⌘Space",
    press: { code: "Space", key: " ", modifiers: ["meta"] },
  },
  {
    id: "mission-control",
    label: msg("Mission Control"),
    keys: "⌃↑",
    press: { code: "ArrowUp", key: "ArrowUp", modifiers: ["control"] },
  },
  {
    id: "new-tab",
    label: msg("New tab"),
    keys: "⌘T",
    press: { code: "KeyT", key: "t", modifiers: ["meta"] },
  },
  {
    id: "close-window",
    label: msg("Close window"),
    keys: "⌘W",
    press: { code: "KeyW", key: "w", modifiers: ["meta"] },
  },
  {
    id: "quit-app",
    label: msg("Quit app"),
    keys: "⌘Q",
    press: { code: "KeyQ", key: "q", modifiers: ["meta"] },
  },
];
