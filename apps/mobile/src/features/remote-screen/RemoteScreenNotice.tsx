import type { RemoteScreenProblem } from "@t3tools/client-runtime/remote-screen/session";
import type { EnvironmentId, RemoteScreenPermission } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { openSettings } from "../settings/settings-navigation";
import { remoteScreenEnvironment } from "../../state/remote-screen";
import { useAtomCommand } from "../../state/use-atom-command";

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
  const navigation = useNavigation();
  const requestPermission = useAtomCommand(remoteScreenEnvironment.requestPermission);
  const [asked, setAsked] = useState<RemoteScreenPermission | null>(null);
  const name = app ?? "T3 Code";
  const ask = (permission: RemoteScreenPermission) => {
    setAsked(permission);
    void requestPermission({ environmentId, input: { permission } });
  };

  switch (problem) {
    case null:
      return null;
    case "connecting":
      return (
        <View
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          className="absolute inset-x-0 top-3 items-center"
        >
          <View className="flex-row items-center gap-2 rounded-full bg-black/70 px-3 py-2">
            <AppActivityIndicator color="white" />
            <AppText className="text-sm text-white">{gt("Connecting…")}</AppText>
          </View>
        </View>
      );
    case "accessibility":
      return (
        <View className="absolute inset-x-3 top-3 flex-row items-center gap-3 rounded-xl border border-secondary-border bg-secondary p-3">
          <View className="flex-1">
            <AppText className="text-sm font-t3-bold text-secondary-foreground">
              {gt("View only")}
            </AppText>
            <AppText className="text-xs text-foreground-muted">
              {asked === "accessibility"
                ? gt("On the Mac, turn on {app} in System Settings > Accessibility.", { app: name })
                : gt("macOS has not let {app} use the mouse and keyboard.", { app: name })}
            </AppText>
          </View>
          <Button
            tone="secondary"
            label={gt("Ask on the Mac")}
            onPress={() => ask("accessibility")}
          />
        </View>
      );
    case "screenRecording":
      return (
        <Panel
          title={gt("Screen recording is not allowed")}
          detail={
            asked === "screenRecording"
              ? gt(
                  "On the Mac, turn on {app} in System Settings > Screen & System Audio Recording, then reconnect.",
                  { app: name },
                )
              : gt("macOS has not let {app} see the screen. Someone at the Mac has to allow it.", {
                  app: name,
                })
          }
          action={
            asked === "screenRecording" ? (
              <Button tone="primary" label={gt("Reconnect")} onPress={onReconnect} />
            ) : (
              <Button
                tone="primary"
                label={gt("Ask on the Mac")}
                onPress={() => ask("screenRecording")}
              />
            )
          }
        />
      );
    case "locked":
      return (
        <Panel
          title={gt("The Mac is locked")}
          detail={gt("Unlock it at the Mac. The screen comes back here by itself.")}
        />
      );
    case "disabled":
      return (
        <Panel
          title={gt("Remote screen is off")}
          detail={gt("Turn it on in this environment's settings to see its screen here.")}
          action={
            <Button
              tone="primary"
              label={gt("Open settings")}
              onPress={() =>
                openSettings(navigation, "SettingsEnvironmentDetail", { environmentId })
              }
            />
          }
        />
      );
    case "unavailable":
      return (
        <Panel
          title={gt("This environment has no screen to show")}
          detail={gt(
            "Remote screen needs the T3 Code desktop app on a Mac with macOS 14 or later.",
          )}
        />
      );
    case "replaced":
      return (
        <Panel
          title={gt("Opened on another device")}
          detail={gt("Only one device can use the screen at a time.")}
          action={<Button tone="primary" label={gt("Use it here")} onPress={onReconnect} />}
        />
      );
    case "stopped":
      return (
        <Panel
          title={gt("Sharing was stopped on the Mac")}
          detail={gt("Someone at the Mac stopped the screen recording.")}
          action={<Button tone="primary" label={gt("Reconnect")} onPress={onReconnect} />}
        />
      );
  }
}

function Panel(props: {
  readonly title: string;
  readonly detail: string;
  readonly action?: ReactNode;
}) {
  return (
    <View className="absolute inset-0 items-center justify-center bg-sheet">
      <EmptyState variant="plain" {...props} />
    </View>
  );
}
