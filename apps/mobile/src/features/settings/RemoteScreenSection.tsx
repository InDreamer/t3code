import {
  AuthAccessWriteScope,
  type EnvironmentId,
  isManagedSettingPath,
  type RemoteScreenPermission,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { useEnvironmentQuery } from "../../state/query";
import { remoteScreenEnvironment, useRemoteScreenState } from "../../state/remote-screen";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsWriter } from "./useSettingsWriter";

/** Opens a Mac's screen, turns the feature on, and has macOS ask for what it still withholds. */
export function RemoteScreenSection({
  environmentId,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const state = useRemoteScreenState(environmentId);
  const policy = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.managedPolicy;
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const writeSettings = useSettingsWriter();
  const status = useEnvironmentQuery(
    state === "available" && connected
      ? remoteScreenEnvironment.status({ environmentId, input: {} })
      : null,
  );
  const requestPermission = useAtomCommand(remoteScreenEnvironment.requestPermission);
  if (state === null) return null;
  const managed = policy !== undefined && isManagedSettingPath(policy, "enableRemoteScreen");
  const ask = async (permission: RemoteScreenPermission) => {
    await requestPermission({ environmentId, input: { permission } });
    status.refresh();
  };
  return (
    <SettingsSection title={gt("Remote screen")}>
      {state === "not-permitted" ? (
        <Text className="p-4 text-sm text-foreground-muted">
          {gt(
            "This device was paired without permission to view and control the screen. Pair it again to add it.",
          )}
        </Text>
      ) : (
        <>
          <ListToggleRow
            icon="desktopcomputer"
            label={gt("Allow remote screen")}
            description={
              managed
                ? gt("Managed by {organization}.", { organization: policy.organization })
                : gt(
                    "Lets your paired devices see this Mac's screen and use its mouse and keyboard.",
                  )
            }
            disabled={!connected || !canWriteAccess || managed}
            value={state === "available"}
            onValueChange={(enableRemoteScreen) =>
              void writeSettings([], [{ environmentId, patch: { enableRemoteScreen } }])
            }
          />
          {state === "available" ? (
            <ListActionRow
              icon="arrow.up.right"
              label={gt("Open the screen")}
              disabled={!connected}
              onPress={() => navigation.navigate("EnvironmentScreen", { environmentId })}
            />
          ) : null}
          {status.data?.screenRecording === false ? (
            <ListActionRow
              icon="exclamationmark.shield"
              label={gt("Allow screen recording")}
              description={gt("macOS asks on the Mac itself.")}
              onPress={() => void ask("screenRecording")}
            />
          ) : null}
          {status.data?.accessibility === false ? (
            <ListActionRow
              icon="exclamationmark.shield"
              label={gt("Allow mouse and keyboard")}
              description={gt("macOS asks on the Mac itself.")}
              onPress={() => void ask("accessibility")}
            />
          ) : null}
          {status.error ? (
            <View className="p-4">
              <Text selectable className="text-sm text-danger-foreground">
                {status.error}
              </Text>
            </View>
          ) : null}
        </>
      )}
    </SettingsSection>
  );
}
