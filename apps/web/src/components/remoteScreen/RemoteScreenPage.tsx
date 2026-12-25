import {
  applyRemoteScreenEvent,
  INITIAL_REMOTE_SCREEN_SESSION,
  REMOTE_SCREEN_SHORTCUTS,
  remoteScreenProblem,
  type RemoteScreenSession,
} from "@t3tools/client-runtime/remote-screen/session";
import {
  createRemoteScreenViewer,
  type RemoteScreenModifier,
  type RemoteScreenViewer,
} from "@t3tools/client-runtime/remote-screen/viewer";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { CommandIcon, KeyboardIcon, MaximizeIcon, MonitorIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { isElectron } from "~/env";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useEnvironment } from "~/state/environments";
import { readRemoteScreenAccess } from "~/state/remoteScreen";

import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuShortcut,
  MenuTrigger,
} from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { RemoteScreenNotice } from "./RemoteScreenNotice";

type TouchMode = "direct" | "trackpad";

const MODIFIER_KEYS: ReadonlyArray<{ readonly id: RemoteScreenModifier; readonly label: string }> =
  [
    { id: "control", label: "⌃" },
    { id: "alt", label: "⌥" },
    { id: "shift", label: "⇧" },
    { id: "meta", label: "⌘" },
  ];

export function RemoteScreenPage({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [attempt, setAttempt] = useState(0);
  const [touchMode, setTouchMode] = useState<TouchMode>("direct");
  return (
    <RemoteScreenView
      key={attempt}
      environmentId={environmentId}
      touchMode={touchMode}
      onTouchModeChange={setTouchMode}
      onReconnect={() => setAttempt((current) => current + 1)}
    />
  );
}

/** One session, from connecting until it ends for good. */
function RemoteScreenView({
  environmentId,
  touchMode,
  onTouchModeChange,
  onReconnect,
}: {
  readonly environmentId: EnvironmentId;
  readonly touchMode: TouchMode;
  readonly onTouchModeChange: (mode: TouchMode) => void;
  readonly onReconnect: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const environment = useEnvironment(environmentId);
  const coarse = useMediaQuery({ pointer: "coarse" });
  const [session, setSession] = useState<RemoteScreenSession>(INITIAL_REMOTE_SCREEN_SESSION);
  const [modifiers, setModifiers] = useState<ReadonlyArray<RemoteScreenModifier>>([]);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<RemoteScreenViewer | null>(null);

  const createViewer = useEffectEvent((container: HTMLElement) =>
    createRemoteScreenViewer({
      container,
      labels: { screen: gt("The Mac's screen"), keyboard: gt("Type on the Mac") },
      touchMode,
      getAccess: () => readRemoteScreenAccess(environmentId),
      onStatus: (status) => setSession((current) => ({ ...current, status })),
      onEvent: (event) => setSession((current) => applyRemoteScreenEvent(current, event)),
      onEnd: (end) => setSession((current) => ({ ...current, end })),
      onModifiers: setModifiers,
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the viewer's socket, canvas and listeners
  useEffect(() => {
    if (surfaceRef.current === null) return;
    const viewer = createViewer(surfaceRef.current);
    viewerRef.current = viewer;
    return () => {
      viewerRef.current = null;
      viewer.stop();
    };
  }, []);

  const problem = remoteScreenProblem(session);
  const usable = problem === null || problem === "accessibility";
  const focusScreen = () => viewerRef.current?.focusKeyboard();

  return (
    <SidebarInset className="flex h-(--app-viewport-height,100svh) min-h-0 min-w-0 flex-1 flex-col overflow-hidden overscroll-y-none md:h-(--app-viewport-height,100dvh)">
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/60"
      >
        <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <MonitorIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <h1 className="truncate">{environment?.label ?? gt("Remote screen")}</h1>
        </div>
        <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          {session.displays.length > 1 ? (
            <Menu>
              <MenuTrigger render={<Button size="sm" variant="ghost" disabled={!usable} />}>
                <T context="noun, which monitor to show">Display</T>
              </MenuTrigger>
              <MenuPopup align="end" finalFocus={() => (focusScreen(), false)}>
                <MenuRadioGroup
                  value={session.source?.id ?? null}
                  onValueChange={(id: number) =>
                    viewerRef.current?.setSource({ kind: "display", id })
                  }
                >
                  {session.displays.map((display) => (
                    <MenuRadioItem key={display.id} value={display.id}>
                      {display.name}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
          ) : null}
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={!usable}
                  aria-label={gt("Shortcuts")}
                  title={gt("Shortcuts")}
                />
              }
            >
              <CommandIcon />
            </MenuTrigger>
            <MenuPopup align="end" finalFocus={() => (focusScreen(), false)}>
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Press on the Mac</T>
                </MenuGroupLabel>
                {REMOTE_SCREEN_SHORTCUTS.map((shortcut) => (
                  <MenuItem
                    key={shortcut.id}
                    onClick={() => viewerRef.current?.pressKey(shortcut.press)}
                  >
                    <MenuItemLabel>{m(shortcut.label)}</MenuItemLabel>
                    <MenuShortcut>{shortcut.keys}</MenuShortcut>
                  </MenuItem>
                ))}
              </MenuGroup>
            </MenuPopup>
          </Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={!usable}
                  aria-label={gt("Show the whole screen")}
                  onClick={() => viewerRef.current?.fit()}
                />
              }
            >
              <MaximizeIcon />
            </TooltipTrigger>
            <TooltipPopup>
              <T>Show the whole screen</T>
            </TooltipPopup>
          </Tooltip>
        </div>
      </WorkspacePageHeader>

      <div className="relative min-h-0 flex-1 overflow-hidden bg-black">
        <div ref={surfaceRef} className="absolute inset-0" data-keybinding-capture />
        <RemoteScreenNotice
          environmentId={environmentId}
          problem={problem}
          app={session.permissions?.app ?? null}
          onReconnect={onReconnect}
        />
      </div>

      {coarse ? (
        <div className="shrink-0 border-t border-border/60 bg-background pb-safe">
          <div className="flex items-center justify-between gap-2 px-3 py-2">
            <ToggleGroup
              aria-label={gt("Touch mode")}
              value={[touchMode]}
              onValueChange={(value) => {
                const next = value[0] as TouchMode | undefined;
                if (next === undefined) return;
                onTouchModeChange(next);
                viewerRef.current?.setTouchMode(next);
              }}
            >
              <Toggle value="direct">
                <T context="touch mode: a tap clicks where the finger is">Tap</T>
              </Toggle>
              <Toggle value="trackpad">
                <T context="touch mode: the finger moves the pointer">Trackpad</T>
              </Toggle>
            </ToggleGroup>
            <div className="flex items-center gap-1">
              {MODIFIER_KEYS.map((modifier) => (
                <Toggle
                  key={modifier.id}
                  size="sm"
                  variant="ghost"
                  aria-label={modifier.label}
                  pressed={modifiers.includes(modifier.id)}
                  onPressedChange={() => {
                    viewerRef.current?.toggleModifier(modifier.id);
                    focusScreen();
                  }}
                >
                  {modifier.label}
                </Toggle>
              ))}
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={!usable}
                aria-label={gt("Show keyboard")}
                onClick={focusScreen}
              >
                <KeyboardIcon />
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </SidebarInset>
  );
}
