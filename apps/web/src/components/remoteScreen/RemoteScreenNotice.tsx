import type { RemoteScreenProblem } from "@t3tools/client-runtime/remote-screen/session";
import type { EnvironmentId, RemoteScreenPermission } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { remoteScreenEnvironment } from "~/state/remoteScreen";
import { useAtomCommand } from "~/state/use-atom-command";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

/** Says why the screen cannot be used, over the last picture, with the one thing that helps. */
export function RemoteScreenNotice({
  environmentId,
  problem,
  app,
  onReconnect,
}: {
  readonly environmentId: EnvironmentId;
  readonly problem: RemoteScreenProblem | null;
  /** The app macOS lists for both permissions. */
  readonly app: string | null;
  readonly onReconnect: () => void;
}) {
  const gt = useGT();
  const requestPermission = useAtomCommand(remoteScreenEnvironment.requestPermission);
  const [asked, setAsked] = useState<RemoteScreenPermission | null>(null);
  const name = app ?? "T3 Code";
  const ask = (permission: RemoteScreenPermission) => {
    setAsked(permission);
    void requestPermission({ environmentId, input: { permission } });
  };

  const reconnect = (
    <Button size="sm" onClick={onReconnect}>
      <T>Reconnect</T>
    </Button>
  );

  switch (problem) {
    case null:
      return null;
    case "connecting":
      return (
        <div
          role="status"
          className="pointer-events-none absolute inset-x-0 top-3 mx-auto flex w-fit items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-sm text-white"
        >
          <Spinner aria-hidden size="sm" />
          <T>Connecting…</T>
        </div>
      );
    case "accessibility":
      return (
        <div className="absolute inset-x-0 top-3 mx-auto w-fit max-w-[calc(100%-1.5rem)]">
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>
              <T>View only</T>
            </AlertTitle>
            <AlertDescription>
              {asked === "accessibility"
                ? gt("On the Mac, turn on {app} in System Settings > Accessibility.", { app: name })
                : gt("macOS has not let {app} use the mouse and keyboard.", { app: name })}
            </AlertDescription>
            <AlertAction>
              <Button size="xs" variant="outline" onClick={() => ask("accessibility")}>
                <T>Ask on the Mac</T>
              </Button>
            </AlertAction>
          </Alert>
        </div>
      );
    case "screenRecording":
      return (
        <Panel
          title={gt("Screen recording is not allowed")}
          description={
            asked === "screenRecording"
              ? gt(
                  "On the Mac, turn on {app} in System Settings > Screen & System Audio Recording, then reconnect.",
                  { app: name },
                )
              : gt("macOS has not let {app} see the screen. Someone at the Mac has to allow it.", {
                  app: name,
                })
          }
        >
          {asked === "screenRecording" ? null : (
            <Button size="sm" onClick={() => ask("screenRecording")}>
              <T>Ask on the Mac</T>
            </Button>
          )}
          <Button
            size="sm"
            variant={asked === "screenRecording" ? "default" : "outline"}
            onClick={onReconnect}
          >
            <T>Reconnect</T>
          </Button>
        </Panel>
      );
    case "locked":
      return (
        <Panel
          title={gt("The Mac is locked")}
          description={gt("Unlock it at the Mac. The screen comes back here by itself.")}
        />
      );
    case "disabled":
      return (
        <Panel
          title={gt("Remote screen is off")}
          description={gt("Turn it on in this environment's settings to see its screen here.")}
        >
          <Button size="sm" render={<Link to="/settings/access" hash="connections-environment" />}>
            <T>Open settings</T>
          </Button>
          <Button size="sm" variant="outline" onClick={onReconnect}>
            <T>Reconnect</T>
          </Button>
        </Panel>
      );
    case "unavailable":
      return (
        <Panel
          title={gt("This environment has no screen to show")}
          description={gt(
            "Remote screen needs the T3 Code desktop app on a Mac with macOS 14 or later.",
          )}
        />
      );
    case "replaced":
      return (
        <Panel
          title={gt("Opened on another device")}
          description={gt("Only one device can use the screen at a time.")}
        >
          <Button size="sm" onClick={onReconnect}>
            <T>Use it here</T>
          </Button>
        </Panel>
      );
    case "stopped":
      return (
        <Panel
          title={gt("Sharing was stopped on the Mac")}
          description={gt("Someone at the Mac stopped the screen recording.")}
        >
          {reconnect}
        </Panel>
      );
  }
}

function Panel({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-background/90 p-6">
      <div role="status" className="flex max-w-sm flex-col items-center gap-2 text-center">
        <h2 className="text-base font-medium">{title}</h2>
        <p className="text-sm text-muted-foreground text-balance">{description}</p>
        {children ? (
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2">{children}</div>
        ) : null}
      </div>
    </div>
  );
}
