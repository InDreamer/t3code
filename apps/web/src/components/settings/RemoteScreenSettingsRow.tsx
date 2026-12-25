import {
  AuthAccessWriteScope,
  AuthScreenOperateScope,
  type EnvironmentId,
  isManagedSettingPath,
  type RemoteScreenPermission,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";

import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironmentQuery } from "~/state/query";
import type { EnvironmentPresentation } from "~/state/environments";
import { remoteScreenEnvironment } from "~/state/remoteScreen";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function RemoteScreenSettingsRow({
  environmentId,
  serverConfig,
}: {
  readonly environmentId: EnvironmentId;
  readonly serverConfig: NonNullable<EnvironmentPresentation["serverConfig"]>;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canUseScreen = useEnvironmentScope(environmentId, AuthScreenOperateScope);
  const m = useMessages();
  const policy = serverConfig.managedPolicy;
  const supported = serverConfig.environment.capabilities.remoteScreen === true;
  const enabled = serverConfig.settings.enableRemoteScreen;
  const usable = supported && enabled && canUseScreen;
  // What macOS itself still has to allow, so it can be settled while someone is at the Mac.
  const status = useEnvironmentQuery(
    usable ? remoteScreenEnvironment.status({ environmentId, input: {} }) : null,
    m,
  );
  const requestPermission = useAtomCommand(remoteScreenEnvironment.requestPermission);
  const ask = async (permission: RemoteScreenPermission) => {
    await requestPermission({ environmentId, input: { permission } });
    status.refresh();
  };
  const missing = (
    [
      ["screenRecording", gt("Screen recording")],
      ["accessibility", gt("Accessibility (mouse and keyboard)")],
    ] as const
  ).filter(([permission]) => status.data?.[permission] === false);

  if (!supported) return null;
  return (
    <SettingsRow
      title={searchableSetting("remote-screen").title}
      description={gt(
        "Lets your paired devices see this Mac's screen and use its mouse and keyboard. Guest links, linked environments, and agents never can.",
      )}
      managed={
        policy !== undefined && isManagedSettingPath(policy, "enableRemoteScreen")
          ? gt("Managed by {organization}.", { organization: policy.organization })
          : undefined
      }
      control={
        <>
          {usable ? (
            <Button
              size="xs"
              variant="outline"
              render={<Link to="/screen/$environmentId" params={{ environmentId }} />}
            >
              <T context="verb, opens the remote screen">Open</T>
            </Button>
          ) : null}
          <Switch
            checked={enabled}
            disabled={!canWriteAccess || !canUseScreen}
            aria-label={gt("Allow remote screen")}
            onCheckedChange={(next) => void updateSettings({ enableRemoteScreen: next })}
          />
        </>
      }
    >
      {usable && status.error !== null ? (
        <p className="py-3 text-xs text-destructive-foreground">{status.error}</p>
      ) : missing.length > 0 ? (
        <div className="flex flex-col gap-2 py-3 text-xs">
          <p className="text-muted-foreground">
            <T>
              macOS still has to allow <Var>{status.data?.app ?? "T3 Code"}</Var> on the Mac itself:
            </T>
          </p>
          <ul className="flex flex-col gap-1.5">
            {missing.map(([permission, label]) => (
              <li key={permission} className="flex items-center justify-between gap-3">
                <span>{label}</span>
                <Button size="xs" variant="outline" onClick={() => void ask(permission)}>
                  <T>Ask on the Mac</T>
                </Button>
              </li>
            ))}
          </ul>
          <div>
            <Button size="xs" variant="ghost" onClick={status.refresh}>
              <T>Check again</T>
            </Button>
          </div>
        </div>
      ) : null}
    </SettingsRow>
  );
}
