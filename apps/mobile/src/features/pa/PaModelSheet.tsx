import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  formatPaModelLabel,
  paProviderIconKey,
  resolvePaModelSelection,
  resolvePaProviderGroups,
  togglePaProviderGroup,
  type PaProviderGroup,
} from "@t3tools/client-runtime/pa/models";
import { EnvironmentId, type PaSelectBotModelInput } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react-native";
import { createContext, use, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar, type AppBarSearch } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { READABLE_WIDTH_STYLE } from "../../components/ui/listMetrics";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useSearchToolbarInset } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { createV5StackNavigator } from "../../native/createV5StackNavigator";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useSheetStackOptions } from "../layout/nested-stacks";
import { ChoiceRow } from "../threads/ThreadSettingsRows";
import { DisclosureRow, ProviderHeader } from "../threads/ThreadSettingsSections";
import { paClient, paErrorMessage, paSelectModelPermissionAtom } from "./paApi";
import type { PaBotParams } from "./paBotParams";
import { patchPaBot, usePaBot } from "./paRosterStore";
import { usePaBotChat } from "./usePaBotChat";
import { paModelCatalogs, usePaModelCatalog } from "./usePaModelCatalog";

type ModelSelection = Pick<PaSelectBotModelInput, "provider" | "model" | "reasoningEffort">;

type PaModelParams = PaBotParams & {
  readonly query?: string;
};

type PaModelStackParams = {
  PaModelList: undefined;
  PaModelEffort: undefined;
};

const PaModelStack = createV5StackNavigator<PaModelStackParams>();
const PaModelPickerContext = createContext<PaModelPickerState | null>(null);

function usePaModelPickerContext() {
  const picker = use(PaModelPickerContext);
  if (!picker) throw new Error("usePaModelPickerContext must be used inside PaModelSheet.");
  return picker;
}

/** Switches the Bot's (or the session's) model and reasoning effort, laid out like Code's picker. */
export function PaModelSheet({ route }: StaticScreenProps<PaModelParams>) {
  const { environmentId, botId } = route.params;
  const { chat, state } = usePaBotChat(environmentId, botId);
  return (
    <PaModelPicker
      key={JSON.stringify([environmentId, botId, state.activeSessionId ?? route.params.sessionId])}
      params={route.params}
      chat={chat}
      state={state}
    />
  );
}

function PaModelPicker({
  params,
  chat,
  state,
}: { readonly params: PaModelParams } & ReturnType<typeof usePaBotChat>) {
  const gt = useGT();
  const picker = usePaModelPicker({
    environmentId: params.environmentId,
    botId: params.botId,
    sessionId: state.activeSessionId ?? params.sessionId ?? null,
    initialQuery: params.query,
    chat,
    state,
  });
  const screenOptions = useSheetStackOptions();
  return (
    <PaModelPickerContext value={picker}>
      <PaModelStack.Navigator initialRouteName="PaModelList" screenOptions={screenOptions}>
        <PaModelStack.Screen
          name="PaModelList"
          component={PaModelListScreen}
          options={{ headerBackVisible: false, title: gt("Model") }}
        />
        <PaModelStack.Screen
          name="PaModelEffort"
          component={PaModelEffortScreen}
          options={{ title: picker.descriptor?.label ?? gt("Reasoning effort") }}
        />
      </PaModelStack.Navigator>
    </PaModelPickerContext>
  );
}

type PaModelPickerState = ReturnType<typeof usePaModelPicker>;

/** The catalog, current pick and apply action the model sheet and Bot settings share. */
function usePaModelPicker({
  environmentId,
  botId,
  sessionId,
  initialQuery,
  chat,
  state,
}: {
  readonly environmentId: string;
  readonly botId: string;
  /** The session whose model this edits; null edits the Bot default. */
  readonly sessionId: string | null;
  readonly initialQuery?: string | undefined;
} & ReturnType<typeof usePaBotChat>) {
  const gt = useGT();
  const messages = useMessages();
  const { bot, capabilities } = usePaBot(environmentId, botId);
  const canSelect = useAtomValue(paSelectModelPermissionAtom(EnvironmentId.make(environmentId)));
  const catalogKey = { environmentId, botId, sessionId };
  const entry = usePaModelCatalog(catalogKey);
  const catalog = entry.catalog;
  const [customProvider, setCustomProvider] = useState<string | null>(null);
  const [query, setQuery] = useState(initialQuery ?? "");
  const [actionError, setActionError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [custom, setCustom] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revalidates the composer's cached catalog when the sheet opens without duplicating an in-flight read
  useEffect(() => {
    const target = { environmentId, botId, sessionId };
    void paModelCatalogs.load(target, {
      revision: state.settingsVersion,
      force: !paModelCatalogs.read(target).loading,
    });
  }, [environmentId, botId, sessionId, state.settingsVersion]);
  const retry = () => {
    setActionError(null);
    void paModelCatalogs.refresh(catalogKey, state.settingsVersion);
  };

  const reasoning = sessionId ? state.sessionReasoning[sessionId] : undefined;
  const selection = resolvePaModelSelection({
    catalog,
    bot,
    scope: capabilities?.models.scope,
    sessionModel: state.sessions.find((s) => s.sessionId === sessionId)?.model,
    liveReasoningEffort:
      reasoning?.settingsVersion === state.settingsVersion ? reasoning.effort : null,
    resolve: messages,
  });
  const customProviderId = customProvider ?? selection.provider;
  const loadError = entry.error ? paErrorMessage(entry.error, gt("Could not load models")) : null;

  const canApply =
    canSelect && catalog !== null && (catalog.scope !== "session" || sessionId !== null);
  // The sheet is keyed by session; a late result must not touch the next session's sheet.
  const isStale = () =>
    sessionId !== null && chat.getState().activeSessionId !== state.activeSessionId;
  const apply = async (input: ModelSelection) => {
    if (inFlightRef.current || !canApply || !catalog) return;
    inFlightRef.current = true;
    const target = { environmentId, botId, sessionId };
    const key = input.reasoningEffort ?? `${input.provider ?? ""}/${input.model ?? ""}`;
    setSaving(key);
    setActionError(null);
    // A pick is the confirmation: the picker never asks twice.
    const result = await paClient(environmentId)
      .selectBotModel({
        botId,
        ...(sessionId ? { sessionId } : {}),
        ...input,
        confirm: true,
      })
      .catch((cause: unknown) => {
        if (!isStale()) {
          setActionError(
            paErrorMessage(
              cause,
              input.reasoningEffort
                ? gt("Could not change reasoning effort")
                : gt("Could not switch model"),
            ),
          );
        }
        return null;
      });
    inFlightRef.current = false;
    if (result?.status === "applied") {
      paModelCatalogs.applyCurrent(target, result.current);
      if (input.reasoningEffort) {
        if (catalog.scope !== "session") chat.bumpSettings();
        chat.setReasoning(sessionId, result.current.reasoningEffort ?? input.reasoningEffort);
      } else {
        if (catalog.scope === "session" && sessionId) {
          chat.patchSession(sessionId, { model: result.current.model });
        } else {
          patchPaBot(environmentId, botId, {
            model: result.current.model,
            provider: result.current.provider,
          });
        }
        chat.bumpSettings();
      }
    }
    if (isStale()) return;
    setSaving(null);
    if (!result) return;
    if (result.status !== "applied") {
      setActionError(result.message || gt("Could not switch model"));
      return;
    }
    if (!input.reasoningEffort) setCustom("");
  };

  const groups = resolvePaProviderGroups(catalog?.providers ?? [], {
    query,
    currentProvider: selection.provider,
    overrides,
  });

  return {
    catalog,
    loading: entry.loading,
    selection,
    descriptor: selection.reasoning,
    error: actionError ?? loadError,
    retry,
    canSelect,
    canApply,
    saving,
    apply,
    query,
    setQuery,
    groups,
    toggleProvider: (id: string, expanded: boolean) =>
      setOverrides((prev) => togglePaProviderGroup(prev, id, expanded)),
    custom,
    setCustom,
    customProviderId,
    setCustomProvider,
  };
}

function PaModelListScreen({
  navigation,
}: NativeStackScreenProps<PaModelStackParams, "PaModelList">) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  // The sheet's own route: closing acts on the outer stack.
  const outer = useNavigation();
  const picker = usePaModelPickerContext();
  const search: AppBarSearch = {
    value: picker.query,
    onChangeText: picker.setQuery,
    placeholder: gt("Search models or providers"),
    clearAccessibilityLabel: gt("Clear search"),
    mode: "inline",
    compactToolbar: true,
  };
  const searchToolbarInset = useSearchToolbarInset(search);
  const close = () => outer.goBack();

  return (
    <>
      <AppBar
        title={gt("Model")}
        onClose={close}
        closeAccessibilityLabel={gt("Close model picker")}
        search={search}
        confirm={{
          label: gt("Done", { $context: "button that closes the sheet" }),
          onPress: close,
        }}
        hideBottomBorder
      />
      <ScreenContent>
        <NativeScrollView
          className="flex-1 bg-sheet"
          style={READABLE_WIDTH_STYLE}
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingTop: 4,
            paddingBottom: insets.bottom + searchToolbarInset + 12,
          }}
        >
          <PaModelPickerBody
            picker={picker}
            onOpenEffort={() => navigation.navigate("PaModelEffort")}
          />
        </NativeScrollView>
      </ScreenContent>
    </>
  );
}

/**
 * Provider groups, effort and the custom model form. `onOpenEffort` shows the effort levels on
 * their own screen; without it they list inline, as in Bot settings.
 */
function PaModelPickerBody({
  picker,
  onOpenEffort,
}: {
  readonly picker: PaModelPickerState;
  readonly onOpenEffort?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { catalog, descriptor, saving, canApply } = picker;
  const needle = picker.query.trim();
  const currentProvider = picker.selection.provider;
  const currentModel = picker.selection.model;
  // Hermes saves a model only with its provider.
  const canUseCustom = picker.custom.trim().length > 0 && picker.customProviderId !== null;

  const renderProvider = ({ provider, collapsible, expanded }: PaProviderGroup) => {
    const iconKey = paProviderIconKey(provider.id);
    return (
      <View key={provider.id} className="pb-2">
        <ProviderHeader
          driver={iconKey ?? undefined}
          iconUrl={undefined}
          nested={iconKey === null}
          label={provider.label}
          collapsible={collapsible}
          collapsed={!expanded}
          modelCount={provider.models.length}
          onToggle={() => picker.toggleProvider(provider.id, expanded)}
        />
        {expanded
          ? provider.models.map((model, index) => {
              const selected =
                model.id === currentModel &&
                (currentProvider === null || provider.id === currentProvider);
              const title = model.label ?? formatPaModelLabel(model.id);
              return (
                <PaModelRow
                  key={model.id}
                  title={title}
                  subtitle={title === model.id ? undefined : model.id}
                  selected={selected}
                  saving={saving === `${provider.id}/${model.id}`}
                  disabled={!canApply || saving !== null}
                  isFirst={index === 0}
                  isLast={index === provider.models.length - 1}
                  onPress={() => {
                    if (!selected) void picker.apply({ provider: provider.id, model: model.id });
                  }}
                />
              );
            })
          : null}
      </View>
    );
  };

  const levels = descriptor?.options ?? [];
  return (
    <>
      {picker.error ? (
        <View className="mx-4 mb-3 flex-row items-center gap-2 rounded-2xl bg-grouped-card py-2 pl-4 pr-2">
          <Text selectable className="min-w-0 flex-1 text-sm text-danger">
            {picker.error}
          </Text>
          <Button size="compact" tone="text" label={gt("Retry")} onPress={picker.retry} />
        </View>
      ) : null}
      {!catalog && picker.loading ? <AppActivityIndicator className="my-8" /> : null}
      {catalog && picker.groups.length === 0 ? (
        <View className="items-center px-8 py-14">
          <Text className="text-center text-sm text-foreground-muted">
            {needle ? <T>No matching models</T> : <T>No models available</T>}
          </Text>
        </View>
      ) : null}
      {picker.groups.map(renderProvider)}
      {descriptor ? (
        <>
          <Text className="px-5 pb-2 pt-5 text-sm font-t3-medium text-foreground-muted">
            {onOpenEffort ? <T>Options</T> : descriptor.label}
          </Text>
          <View className="mx-4 overflow-hidden rounded-2xl bg-grouped-card">
            {onOpenEffort ? (
              <DisclosureRow
                isLast
                label={descriptor.label}
                value={
                  descriptor.options.find((option) => option.id === descriptor.currentValue)
                    ?.label ??
                  picker.selection.reasoningLabel ??
                  undefined
                }
                onPress={onOpenEffort}
              />
            ) : (
              levels.map((level, index) => {
                const selected = level.id === descriptor.currentValue;
                return (
                  <ChoiceRow
                    key={level.id}
                    label={level.label}
                    isLast={index === levels.length - 1}
                    selected={selected}
                    disabled={!canApply || saving !== null}
                    onPress={() => {
                      if (!selected) void picker.apply({ reasoningEffort: level.id });
                    }}
                  />
                );
              })
            )}
          </View>
        </>
      ) : null}
      {picker.canSelect && catalog?.allowCustom ? (
        <>
          <Text className="px-5 pb-2 pt-7 text-sm font-t3-medium text-foreground-muted">
            <T>Custom model</T>
          </Text>
          <View className="mx-4 overflow-hidden rounded-2xl bg-grouped-card">
            {catalog.providers.length > 0 ? (
              <Menu
                title={gt("Provider")}
                actions={catalog.providers.map((p) => ({
                  id: p.id,
                  title: p.label,
                  state: p.id === picker.customProviderId ? ("on" as const) : ("off" as const),
                }))}
                onPressAction={({ nativeEvent }) => picker.setCustomProvider(nativeEvent.event)}
              >
                <Pressable
                  accessibilityRole="button"
                  className="min-h-[44px] flex-row items-center gap-2 border-b border-border-subtle px-4 py-2 active:bg-subtle"
                >
                  <Text className="text-sm font-t3-medium text-foreground">{gt("Provider")}</Text>
                  <View className="flex-1" />
                  <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                    {catalog.providers.find((p) => p.id === picker.customProviderId)?.label ??
                      gt("Choose")}
                  </Text>
                  <SymbolView
                    name="chevron.down"
                    size={12}
                    tintColorClassName="accent-icon-subtle"
                    type="monochrome"
                  />
                </Pressable>
              </Menu>
            ) : null}
            <View className="min-h-[44px] flex-row items-center gap-2 py-1.5 pl-4 pr-2">
              <TextInput
                accessibilityLabel={gt("Custom model")}
                placeholder={gt("Enter a model name")}
                placeholderTextColorClassName="accent-foreground-muted"
                value={picker.custom}
                onChangeText={picker.setCustom}
                autoCapitalize="none"
                autoCorrect={false}
                className="min-w-0 flex-1 py-1.5 font-mono text-sm text-foreground"
              />
              <Button
                size="compact"
                label={gt("Use")}
                disabled={!canApply || !canUseCustom || saving !== null}
                onPress={() => {
                  if (picker.customProviderId)
                    void picker.apply({
                      provider: picker.customProviderId,
                      model: picker.custom.trim(),
                    });
                }}
              />
            </View>
          </View>
        </>
      ) : null}
    </>
  );
}

function PaModelEffortScreen({
  navigation,
}: NativeStackScreenProps<PaModelStackParams, "PaModelEffort">) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const picker = usePaModelPickerContext();
  const descriptor = picker.descriptor;
  const levels = descriptor?.options ?? [];
  return (
    <>
      <AppBar
        title={descriptor?.label ?? gt("Reasoning effort")}
        onBack={() => navigation.goBack()}
        hideBottomBorder
      />
      <ScreenContent>
        <NativeScrollView
          className="flex-1 bg-sheet"
          style={READABLE_WIDTH_STYLE}
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingBottom: insets.bottom + 12,
            paddingHorizontal: 16,
            paddingTop: 16,
          }}
        >
          <View className="overflow-hidden rounded-2xl bg-grouped-card">
            {levels.map((level, index) => {
              const selected = level.id === descriptor?.currentValue;
              return (
                <ChoiceRow
                  key={level.id}
                  label={level.label}
                  isLast={index === levels.length - 1}
                  selected={selected}
                  disabled={!picker.canApply || picker.saving !== null}
                  onPress={() => {
                    // Like Code's submenus, the pick returns to the list, which shows its outcome.
                    navigation.goBack();
                    if (!selected) void picker.apply({ reasoningEffort: level.id });
                  }}
                />
              );
            })}
          </View>
        </NativeScrollView>
      </ScreenContent>
    </>
  );
}

function PaModelRow(props: {
  readonly title: string;
  readonly subtitle: string | undefined;
  readonly selected: boolean;
  readonly saving: boolean;
  readonly disabled: boolean;
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={[props.title, props.subtitle].filter(Boolean).join(", ")}
      accessibilityRole="radio"
      accessibilityState={{ checked: props.selected, disabled: props.disabled, busy: props.saving }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "mx-4 min-h-[44px] flex-row items-center gap-2 bg-grouped-card px-4 active:opacity-70 android:min-h-[48px]",
        props.isFirst && "rounded-t-2xl",
        props.isLast ? "rounded-b-2xl" : "border-b border-border-subtle",
      )}
    >
      <View className="min-w-0 flex-1 py-2">
        <Text className="text-base font-t3-medium text-foreground" numberOfLines={1}>
          {props.title}
        </Text>
        {props.subtitle ? (
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {props.subtitle}
          </Text>
        ) : null}
      </View>
      {props.saving ? (
        <AppActivityIndicator colorClassName="accent-icon" />
      ) : props.selected ? (
        <SymbolView
          name="checkmark"
          size={16}
          tintColorClassName="accent-icon"
          type="monochrome"
          weight="semibold"
        />
      ) : null}
    </Pressable>
  );
}

/** Bot settings edit the Bot default, never the session open behind the sheet. */
export function PaModelSettingsTab({
  environmentId,
  botId,
}: {
  readonly environmentId: string;
  readonly botId: string;
}) {
  const gt = useGT();
  const { chat, state } = usePaBotChat(environmentId, botId);
  const picker = usePaModelPicker({ environmentId, botId, sessionId: null, chat, state });
  return (
    <View className="-mx-4 gap-2">
      <View className="mx-4 flex-row items-center gap-2 rounded-xl border border-input-border bg-input px-3">
        <SymbolView name="magnifyingglass" size={14} tintColorClassName="accent-icon-subtle" />
        <TextInput
          accessibilityLabel={gt("Search models or providers")}
          placeholder={gt("Search models or providers")}
          placeholderTextColorClassName="accent-foreground-muted"
          value={picker.query}
          onChangeText={picker.setQuery}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          className="min-w-0 flex-1 py-2.5 text-sm text-foreground"
        />
      </View>
      <PaModelPickerBody picker={picker} />
    </View>
  );
}
