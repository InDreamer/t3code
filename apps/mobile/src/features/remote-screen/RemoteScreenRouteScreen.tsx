import {
  applyRemoteScreenEvent,
  INITIAL_REMOTE_SCREEN_SESSION,
  REMOTE_SCREEN_SHORTCUTS,
  remoteScreenProblem,
  type RemoteScreenSession,
} from "@t3tools/client-runtime/remote-screen/session";
import type { RemoteScreenModifier } from "@t3tools/client-runtime/remote-screen/viewer";
import { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  ComposerToolbarButton,
  ComposerToolbarRow,
  ComposerToolbarScroller,
} from "../../components/ComposerToolbar";
import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { SheetCloseButton } from "../../components/ui/SheetHeader";
import { useAppForeground } from "../../lib/appState";
import { environmentPresentations } from "../../state/presentation";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { allowLandscape } from "./landscape";
import { RemoteScreenNotice } from "./RemoteScreenNotice";
import { type RemoteScreenRef, RemoteScreenWebView } from "./RemoteScreenWebView";
import type { ScreenStreamMessage } from "./screen-stream-document";

type TouchMode = "direct" | "trackpad";

const MODIFIERS: ReadonlyArray<{ readonly id: RemoteScreenModifier; readonly label: string }> = [
  { id: "control", label: "⌃" },
  { id: "alt", label: "⌥" },
  { id: "shift", label: "⇧" },
  { id: "meta", label: "⌘" },
];
const KEYS = [
  { label: "esc", code: "Escape", key: "Escape" },
  { label: "⇥", code: "Tab", key: "Tab" },
  { label: "←", code: "ArrowLeft", key: "ArrowLeft" },
  { label: "↑", code: "ArrowUp", key: "ArrowUp" },
  { label: "↓", code: "ArrowDown", key: "ArrowDown" },
  { label: "→", code: "ArrowRight", key: "ArrowRight" },
] as const;

export function RemoteScreenRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: string }>) {
  const navigation = useNavigation();
  const [attempt, setAttempt] = useState(0);
  const [touchMode, setTouchMode] = useState<TouchMode>("direct");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the phone's allowed orientations are native state that outlives this screen
  useEffect(() => {
    allowLandscape(true);
    return () => allowLandscape(false);
  }, []);
  return (
    <RemoteScreenView
      key={attempt}
      environmentId={EnvironmentId.make(route.params.environmentId)}
      touchMode={touchMode}
      onTouchModeChange={setTouchMode}
      onReconnect={() => setAttempt((current) => current + 1)}
      onClose={() => navigation.goBack()}
    />
  );
}

/** One session, from connecting until it ends for good. */
function RemoteScreenView({
  environmentId,
  touchMode,
  onTouchModeChange,
  onReconnect,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly touchMode: TouchMode;
  readonly onTouchModeChange: (mode: TouchMode) => void;
  readonly onReconnect: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { themeVariables } = useAppearancePreferences();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const keyboardHeight = useKeyboardState((state) => state.height);
  const label = useAtomValue(environmentPresentations.presentationAtom(environmentId))?.entry.target
    .label;
  const [session, setSession] = useState<RemoteScreenSession>(INITIAL_REMOTE_SCREEN_SESSION);
  const [modifiers, setModifiers] = useState<ReadonlyArray<RemoteScreenModifier>>([]);
  const screenRef = useRef<RemoteScreenRef>(null);
  const command: RemoteScreenRef["command"] = (...args) => screenRef.current?.command(...args);

  const onMessage = (message: Exclude<ScreenStreamMessage, { type: "access" }>) => {
    switch (message.type) {
      case "status":
        return setSession((current) => ({ ...current, status: message.status }));
      case "event":
        return setSession((current) => applyRemoteScreenEvent(current, message.event));
      case "end":
        return setSession((current) => ({ ...current, end: message.reason }));
      case "modifiers":
        return setModifiers(message.modifiers);
      case "clipboard":
        return void Clipboard.setStringAsync(message.text).catch(() => undefined);
      case "held":
        return void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    }
  };

  const problem = remoteScreenProblem(session);
  const usable = problem === null || problem === "accessibility";
  // Sideways, height is scarce: everything shares one row.
  const sideways = window.width > window.height;
  const surface = themeVariables["--color-sheet-solid"];

  const keys = (
    <ComposerToolbarScroller
      contentPaddingRight={2}
      fadeOpaque={surface}
      fadeTransparent={`${surface}00`}
    >
      <ComposerToolbarButton
        accessibilityLabel={
          touchMode === "direct"
            ? gt("Touch mode: tap. Switch to trackpad.")
            : gt("Touch mode: trackpad. Switch to tap.")
        }
        label={
          touchMode === "direct"
            ? gt("Tap", { $context: "touch mode: a tap clicks where the finger is" })
            : gt("Trackpad", { $context: "touch mode: the finger moves the pointer" })
        }
        maxWidth={140}
        showChevron={false}
        onPress={() => {
          const next = touchMode === "direct" ? "trackpad" : "direct";
          onTouchModeChange(next);
          command("setTouchMode", next);
        }}
      />
      {MODIFIERS.map((modifier) => (
        <ComposerToolbarButton
          key={modifier.id}
          active={modifiers.includes(modifier.id)}
          disabled={!usable}
          label={modifier.label}
          minWidth={44}
          showChevron={false}
          onPress={() => command("toggleModifier", modifier.id)}
        />
      ))}
      {KEYS.map(({ label: keyLabel, ...key }) => (
        <ComposerToolbarButton
          key={key.code}
          disabled={!usable}
          label={keyLabel}
          minWidth={44}
          showChevron={false}
          onPress={() => command("pressKey", key)}
        />
      ))}
    </ComposerToolbarScroller>
  );
  const paste = () =>
    void Clipboard.getStringAsync().then(
      // iOS answers with nothing when the person says no.
      (text) =>
        text === "" ? Dialog.alert(gt("Could not read the clipboard")) : command("paste", text),
      () => Dialog.alert(gt("Could not read the clipboard")),
    );
  const shortcuts = (
    <Menu
      title={gt("Press on the Mac")}
      actions={[
        {
          id: "paste",
          title: gt("Paste from this device"),
          attributes: { disabled: !usable },
        },
        ...REMOTE_SCREEN_SHORTCUTS.map((shortcut) => ({
          id: shortcut.id,
          title: m(shortcut.label),
          subtitle: shortcut.keys,
          attributes: { disabled: !usable },
        })),
      ]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "paste") return paste();
        const shortcut = REMOTE_SCREEN_SHORTCUTS.find((entry) => entry.id === nativeEvent.event);
        if (shortcut) command("pressKey", shortcut.press);
      }}
    >
      <ComposerToolbarButton
        accessibilityLabel={gt("Shortcuts")}
        icon={{ ios: "bolt", android: "bolt" }}
        showChevron={false}
      />
    </Menu>
  );
  const keyboard = (
    <ComposerToolbarButton
      accessibilityLabel={keyboardVisible ? gt("Dismiss keyboard") : gt("Show keyboard")}
      icon={
        keyboardVisible
          ? { ios: "keyboard.chevron.compact.down", android: "keyboard_hide" }
          : { ios: "keyboard", android: "keyboard" }
      }
      disabled={!usable}
      showChevron={false}
      onPress={() => command(keyboardVisible ? "blurKeyboard" : "focusKeyboard")}
    />
  );
  const stateOf = (kind: "display" | "window", id: number) =>
    session.source?.kind === kind && session.source.id === id ? ("on" as const) : ("off" as const);
  const view = (
    <Menu
      actions={[
        { id: "fit", title: gt("Reset zoom"), attributes: { disabled: !usable } },
        ...(session.displays.length > 1 || session.source?.kind === "window"
          ? session.displays.map((display) => ({
              id: `display:${display.id}`,
              title:
                session.displays.length > 1 && display.name !== ""
                  ? display.name
                  : gt("Whole screen"),
              state: stateOf("display", display.id),
            }))
          : []),
        ...(session.windows.length > 0
          ? [
              {
                id: "windows",
                title: gt("One window"),
                subactions: session.windows.map((window) => ({
                  id: `window:${window.id}`,
                  title: window.title || window.app,
                  ...(window.title === "" ? {} : { subtitle: window.app }),
                  state: stateOf("window", window.id),
                })),
              },
            ]
          : []),
      ]}
      isAnchoredToRight
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "fit") return command("fit");
        const [kind, id] = nativeEvent.event.split(":");
        if (kind !== "display" && kind !== "window") return;
        command("setSource", { kind, id: Number(id) });
      }}
    >
      <ComposerToolbarButton
        accessibilityLabel={gt("View options")}
        icon="ellipsis"
        showChevron={false}
      />
    </Menu>
  );

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: surface,
        paddingTop: insets.top,
        paddingLeft: insets.left,
        paddingRight: insets.right,
        // Resized in one step: following the keyboard's animation would lay out the picture anew
        // for every frame of it. KeyboardAvoidingView also keeps the upright height sideways.
        paddingBottom: keyboardVisible ? keyboardHeight : sideways ? 0 : insets.bottom,
      }}
    >
      <ComposerToolbarRow paddingBottom={6} paddingHorizontal={8} paddingTop={6}>
        <SheetCloseButton accessibilityLabel={gt("Close remote screen")} onClose={onClose} />
        {sideways ? (
          <>
            {keys}
            {shortcuts}
            {keyboard}
          </>
        ) : (
          <AppText className="flex-1 text-center text-base font-t3-bold" numberOfLines={1}>
            {label ?? gt("Remote screen")}
          </AppText>
        )}
        {view}
      </ComposerToolbarRow>
      <View className="relative flex-1 overflow-hidden bg-black">
        {/* A viewer left running in the background would keep the Mac capturing. */}
        {focused && foreground ? (
          <RemoteScreenWebView
            ref={screenRef}
            environmentId={environmentId}
            touchMode={touchMode}
            onMessage={onMessage}
          />
        ) : null}
        <RemoteScreenNotice
          environmentId={environmentId}
          problem={problem}
          app={session.permissions?.app ?? null}
          onReconnect={onReconnect}
        />
      </View>
      {sideways ? null : (
        <ComposerToolbarRow paddingBottom={6} paddingHorizontal={8} paddingTop={6}>
          {keys}
          {shortcuts}
          {keyboard}
        </ComposerToolbarRow>
      )}
    </View>
  );
}
