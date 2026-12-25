import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import { useEffect, useRef } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { resolveThreadQueueRowControls } from "../threads/threadQueueControlPresentation";
import { QueuedMessageRow, QueueSheetFrame } from "../threads/QueuedMessageRow";
import { paOperatePermissionAtom } from "./paApi";
import { paBotChatView } from "./paBotChat";
import type { PaBotParams } from "./paBotParams";
import { usePaBot } from "./paRosterStore";
import { usePaBotChat } from "./usePaBotChat";

/** Messages waiting behind the Bot's running turn, laid out like Code's queue sheet. */
export function PaQueueSheet({ route }: StaticScreenProps<PaBotParams>) {
  const { environmentId, botId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const { capabilities } = usePaBot(environmentId, botId);
  const canOperate = useAtomValue(paOperatePermissionAtom(EnvironmentId.make(environmentId)));
  const { chat, state } = usePaBotChat(environmentId, botId);
  const { liveTurn, running } = paBotChatView(state);
  const items = liveTurn.queuedItems;
  const canSteer = running && capabilities?.execution.steer === true;

  const hadItems = useRef(items.length > 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pops the navigator once the engine's queue empties after it had messages
  useEffect(() => {
    if (items.length > 0) hadItems.current = true;
    else if (hadItems.current) navigation.goBack();
  }, [navigation, items.length]);

  return (
    <QueueSheetFrame empty={items.length === 0} onClose={() => navigation.goBack()}>
      {liveTurn.error ? (
        <View className="py-3">
          <Notice
            message={liveTurn.error}
            icon="exclamationmark.circle"
            iconTone="danger"
            onDismiss={() => chat.dismissError()}
            dismissLabel={gt("Dismiss error")}
          />
        </View>
      ) : null}
      {items.map((item, index) => {
        const busy = !canOperate || state.queueBusyIds.has(item.id);
        const offersSend = canSteer && item.canSteer && item.status === "queued";
        const controls = resolveThreadQueueRowControls({
          busy: busy || item.status !== "queued",
          canPromoteToSteer: offersSend,
          canSendNow: false,
          text: item.text,
        });
        const title =
          controls.displayText || (item.attachmentCount ? gt("Attachments") : gt("Queued message"));
        const act = (action: "steer" | "cancel" | "resolveUnknown") => {
          void Haptics.selectionAsync();
          void chat.manageQueuedItem(item, action);
        };
        return (
          <QueuedMessageRow
            key={item.id}
            number={index + 1}
            title={title}
            offersSend={offersSend}
            canSend={controls.canSend}
            canRemove={controls.canDismiss}
            swipeEnabled={controls.canDismiss}
            onSend={() => act("steer")}
            onRemove={() => act("cancel")}
            footer={
              item.status === "unknown" ? (
                <View className="gap-2 pb-3">
                  <Text className="text-sm text-warning-foreground">
                    <T>The interrupted task has an unknown outcome. Later messages are waiting.</T>
                  </Text>
                  <Button
                    label={gt("Skip task and resume queue")}
                    disabled={busy}
                    onPress={() => act("resolveUnknown")}
                  />
                </View>
              ) : null
            }
          >
            {item.status === "steering" ? (
              <Text className="font-t3-medium text-2xs text-foreground-muted" numberOfLines={1}>
                <T>Moving into the current turn</T>
              </Text>
            ) : null}
            <Text className="text-sm text-foreground" numberOfLines={1}>
              {title}
            </Text>
          </QueuedMessageRow>
        );
      })}
    </QueueSheetFrame>
  );
}
