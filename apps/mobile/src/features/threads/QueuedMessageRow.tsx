import { T, useGT, useMessages } from "gt-react-native";
import { useRef, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { REMOVE_QUEUED_MESSAGE_ACCESSIBILITY_LABEL } from "./threadQueueControlPresentation";

const REMOVE_ACTION_WIDTH = 76;

/** The queue sheet both chats open from their floating queue control. */
export function QueueSheetFrame(props: {
  readonly empty: boolean;
  readonly onClose: () => void;
  readonly modals?: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader
          title={gt("Queued", { $context: "title of the queued messages sheet" })}
          onClose={props.onClose}
        />
        <ScreenContent>
          <ScrollView
            nestedScrollEnabled
            className="flex-1"
            // UIKit must inset content beneath the floating translucent iOS header.
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="px-5 pb-6"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
          >
            {props.empty ? (
              <Text className="pt-6 text-center text-sm text-foreground-muted">
                <T>No messages waiting in this queue.</T>
              </Text>
            ) : null}
            {props.children}
          </ScrollView>
        </ScreenContent>
      </View>
      {props.modals}
    </GestureHandlerRootView>
  );
}

/** One queued message: swipe or long-press to remove it, and send it without waiting. */
export function QueuedMessageRow(props: {
  readonly number: number;
  readonly title: string;
  readonly offersSend: boolean;
  readonly canSend: boolean;
  readonly canRemove: boolean;
  readonly swipeEnabled: boolean;
  /** Absent where a queued message cannot be edited. */
  readonly edit?: {
    readonly enabled: boolean;
    readonly hint: string | undefined;
    readonly onPress: () => void;
  };
  readonly onSend: () => void;
  readonly onRemove: () => void;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { edit, number } = props;
  const body = "min-h-14 flex-row items-center gap-2.5 py-2.5";
  const content = (
    <>
      {props.leading}
      <View className="min-w-0 flex-1 gap-0.5">{props.children}</View>
      {props.trailing}
    </>
  );
  return (
    <View className="flex-row items-center border-b border-border bg-sheet">
      <QueueRowSwipeable enabled={props.swipeEnabled} onRemove={props.onRemove}>
        <View className="flex-row items-center">
          <Menu
            accessibilityLabel={gt("Actions for queued message {number}", { number })}
            shouldOpenOnLongPress
            style={{ flex: 1 }}
            actions={[
              ...(props.offersSend
                ? [
                    {
                      id: "send",
                      title: gt("Send now"),
                      attributes: { disabled: !props.canSend },
                      image: "arrow.up",
                    },
                  ]
                : []),
              ...(edit
                ? [
                    {
                      id: "edit",
                      title: gt("Edit", { $context: "verb, menu action" }),
                      attributes: { disabled: !edit.enabled },
                      image: "pencil",
                    },
                  ]
                : []),
              {
                id: "remove",
                title: gt("Remove", { $context: "verb, menu action" }),
                attributes: { disabled: !props.canRemove, destructive: true },
              },
            ]}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "send") props.onSend();
              else if (nativeEvent.event === "edit") edit?.onPress();
              else if (nativeEvent.event === "remove") props.onRemove();
            }}
          >
            {edit ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={props.title}
                accessibilityHint={edit.hint}
                disabled={!edit.enabled}
                onPress={edit.onPress}
                className={`${body} active:opacity-70`}
              >
                {content}
              </Pressable>
            ) : (
              <Pressable accessibilityLabel={props.title} className={body}>
                {content}
              </Pressable>
            )}
          </Menu>
          {props.offersSend ? (
            // Outside the edit row and full row height, so a near miss never opens the editor.
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Send now, queued message {number}", { number })}
              disabled={!props.canSend}
              onPress={props.onSend}
              className="shrink-0 justify-center self-stretch pl-4 active:opacity-70 disabled:opacity-40"
            >
              <View className="min-h-9 flex-row items-center gap-1.5 rounded-full bg-primary px-4">
                <SymbolView
                  name="arrow.up"
                  size={13}
                  tintColorClassName="accent-primary-foreground"
                />
                <Text className="font-t3-medium text-sm text-primary-foreground">
                  <T>Send now</T>
                </Text>
              </View>
            </Pressable>
          ) : null}
        </View>
        {props.footer}
      </QueueRowSwipeable>
    </View>
  );
}

function QueueRowSwipeable(props: {
  readonly enabled: boolean;
  readonly onRemove: () => void;
  readonly children: React.ReactNode;
}) {
  const swipeableRef = useRef<SwipeableMethods | null>(null);
  const background = useUniwindTheme()["--color-sheet"];
  const gt = useGT();
  const m = useMessages();
  return (
    <ReanimatedSwipeable
      ref={swipeableRef}
      enabled={props.enabled}
      friction={2}
      rightThreshold={40}
      overshootRight={false}
      // Require a clearly sideways swipe to avoid competing with sheet scroll.
      failOffsetY={[-12, 12]}
      containerStyle={{ backgroundColor: background, flex: 1 }}
      childrenContainerStyle={{ backgroundColor: background }}
      onSwipeableOpen={(direction) => {
        if (direction !== "right") return;
        swipeableRef.current?.close();
        props.onRemove();
      }}
      renderRightActions={() => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={m(REMOVE_QUEUED_MESSAGE_ACCESSIBILITY_LABEL)}
          disabled={!props.enabled}
          onPress={() => {
            swipeableRef.current?.close();
            props.onRemove();
          }}
          className="items-center justify-center bg-danger active:opacity-70 disabled:opacity-40"
          style={{ width: REMOVE_ACTION_WIDTH }}
        >
          <SymbolView name="trash" size={16} tintColorClassName="accent-danger-foreground" />
          <Text className="pt-1 text-2xs font-t3-medium text-danger-foreground">
            {gt("Remove", { $context: "verb, menu action" })}
          </Text>
        </Pressable>
      )}
    >
      {props.children}
    </ReanimatedSwipeable>
  );
}
