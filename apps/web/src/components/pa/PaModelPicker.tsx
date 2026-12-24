import {
  formatPaModelLabel,
  resolvePaModelSelection,
  resolvePaProviderGroups,
  togglePaProviderGroup,
  type PaModelCatalogEntry,
  type PaModelCatalogKey,
} from "@t3tools/client-runtime/pa/models";
import type {
  EnvironmentId,
  PaBotSummary,
  PaCapabilities,
  PaSelectBotModelInput,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Loader2Icon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { ComposerControl } from "../chat/ComposerControl";
import {
  EffortColumnFrame,
  EffortColumnRow,
  EffortTriggerSuffix,
  NoEffortRow,
} from "../chat/ComposerModelEffort";
import { EffortGlyph, resolveEffortGlyph } from "../chat/EffortGlyph";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { paApi, paErrorMessage, paModelCatalogs } from "./paApi";
import { PaNativeSelect } from "./PaNativeSelect";

type ModelChange = Pick<PaSelectBotModelInput, "provider" | "model" | "reasoningEffort">;

interface PickerAction {
  /** The Bot and session the action started in; another one hides it. */
  readonly scope: string;
  readonly saving: string | null;
  readonly error: string | null;
}

const MODEL_ROW =
  "flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm text-foreground outline-none hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09] disabled:cursor-not-allowed disabled:opacity-64 pointer-coarse:h-10";
const GROUP_LABEL =
  "flex h-7 w-full min-w-0 items-center gap-1.5 rounded-sm px-2 text-left text-xs font-medium text-muted-foreground outline-none pointer-coarse:h-9";

function changeKey(change: ModelChange): string {
  return change.reasoningEffort !== undefined
    ? `effort:${change.reasoningEffort}`
    : `model:${change.provider ?? ""}/${change.model ?? ""}`;
}

const NO_CATALOG: PaModelCatalogEntry = { catalog: null, loading: false, error: null };

function usePaModelCatalog(key: PaModelCatalogKey | null): PaModelCatalogEntry {
  return useSyncExternalStore(paModelCatalogs.subscribe, () =>
    key ? paModelCatalogs.read(key) : NO_CATALOG,
  );
}

function moveBetweenModelRows(event: KeyboardEvent<HTMLElement>, onLeaveTop: () => void) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-pa-model-row]:not(:disabled)"),
  );
  const index = rows.findIndex((row) => row === document.activeElement);
  if (index < 0) return;
  event.preventDefault();
  if (event.key === "ArrowUp" && index === 0) {
    onLeaveTop();
    return;
  }
  const next = rows[Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))];
  next?.focus();
  next?.scrollIntoView({ block: "nearest" });
}

interface PaModelPickerOptions {
  readonly environmentId: EnvironmentId | null;
  readonly bot: PaBotSummary;
  readonly sessionId: string | null;
  readonly sessionModel: string | null;
  readonly modelScope: PaCapabilities["models"]["scope"];
  /** Opening revalidates the catalog; an embedded picker is always open. */
  readonly open: boolean;
  readonly liveReasoningEffort?: string | null | undefined;
  readonly refreshVersion?: number | undefined;
  readonly onReasoningChanged?: ((effort: string) => void) | undefined;
  readonly onModelChanged: (
    model: string,
    sessionId: string | null,
    provider: string | null | undefined,
  ) => void;
}

/** The catalog, current pick and apply action every PA model picker shares. */
function usePaModelPicker({
  environmentId,
  bot,
  sessionId,
  sessionModel,
  modelScope,
  open,
  liveReasoningEffort,
  refreshVersion = 0,
  onReasoningChanged,
  onModelChanged,
}: PaModelPickerOptions) {
  const gt = useGT();
  const messages = useMessages();
  const effortDisplay = useClientSettings((settings) => settings.effortDisplay);
  const key = environmentId ? { environmentId, botId: bot.botId, sessionId } : null;
  const scope = JSON.stringify([environmentId, bot.botId, sessionId]);
  const entry = usePaModelCatalog(key);
  const catalog = entry.catalog;
  const [action, setAction] = useState<PickerAction>({ scope, saving: null, error: null });
  const visibleAction = action.scope === scope ? action : { scope, saving: null, error: null };
  const currentScope = useStableCallback(() => scope);
  const mountedRef = useRef(false);
  const inFlightRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a selection can finish after its picker unmounts
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [customProvider, setCustomProvider] = useState<string | null>(null);
  const [customModel, setCustomModel] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles the cached catalog with the roster and settings revision
  useEffect(() => {
    if (!environmentId) return;
    const target = { environmentId, botId: bot.botId, sessionId };
    const entry = paModelCatalogs.read(target);
    const cached = entry.catalog?.current;
    const drifted =
      modelScope !== "session" &&
      entry.catalog?.scope !== "session" &&
      entry.catalog !== null &&
      ((bot.model !== null && cached?.model !== bot.model) ||
        (bot.provider !== null && cached?.provider !== bot.provider));
    void paModelCatalogs.load(target, {
      revision: refreshVersion,
      force: drifted,
    });
  }, [environmentId, bot.botId, bot.model, bot.provider, modelScope, sessionId, refreshVersion]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening revalidates changes made on another device without hiding cached options
  useEffect(() => {
    if (!open || !environmentId) return;
    const target = { environmentId, botId: bot.botId, sessionId };
    if (!paModelCatalogs.read(target).loading) void paModelCatalogs.refresh(target, refreshVersion);
  }, [open, environmentId, bot.botId, sessionId, refreshVersion]);

  const selection = resolvePaModelSelection({
    catalog,
    bot,
    scope: modelScope,
    sessionModel,
    liveReasoningEffort,
    resolve: messages,
  });
  const reasoning = selection.reasoning;
  const label = selection.displayLabel ?? bot.agentRef;
  const glyph = reasoning ? resolveEffortGlyph(reasoning, reasoning.currentValue ?? null) : null;
  const word = glyph
    ? (glyph.special ?? (effortDisplay === "label" ? glyph.label : null))
    : selection.reasoningLabel;
  const canApply =
    key !== null &&
    catalog !== null &&
    (sessionId !== null || (modelScope !== "session" && catalog.scope !== "session"));

  const apply = async (change: ModelChange): Promise<boolean> => {
    if (inFlightRef.current || !canApply || !key) return false;
    inFlightRef.current = true;
    const started = scope;
    const target = key;
    const fallback =
      change.reasoningEffort !== undefined
        ? gt("Could not change reasoning effort")
        : gt("Could not switch model");
    setAction({ scope: started, saving: changeKey(change), error: null });
    // A pick is the confirmation: the picker never asks twice.
    const result = await paApi
      .selectBotModel(target.environmentId, {
        botId: target.botId,
        ...(target.sessionId ? { sessionId: target.sessionId } : {}),
        ...change,
        confirm: true,
      })
      .catch((cause: unknown) => {
        if (!mountedRef.current || currentScope() !== started) return null;
        setAction((prev) =>
          prev.scope === started
            ? { ...prev, saving: null, error: paErrorMessage(cause, fallback) }
            : prev,
        );
        return null;
      });
    inFlightRef.current = false;
    if (!result) return false;
    if (result.status === "applied") {
      paModelCatalogs.applyCurrent(target, result.current);
      if (change.reasoningEffort !== undefined) {
        onReasoningChanged?.(result.current.reasoningEffort ?? change.reasoningEffort);
      } else {
        if (result.current.provider !== catalog?.current?.provider) {
          void paModelCatalogs.refresh(target, refreshVersion);
        }
        onModelChanged(result.current.model, target.sessionId, result.current.provider);
      }
    }
    if (!mountedRef.current || currentScope() !== started) return result.status === "applied";
    if (result.status !== "applied") {
      setAction((prev) =>
        prev.scope === started
          ? { ...prev, saving: null, error: result.message || fallback }
          : prev,
      );
      return false;
    }
    setAction((prev) => (prev.scope === started ? { ...prev, saving: null } : prev));
    if (change.reasoningEffort === undefined) setCustomModel("");
    return true;
  };

  const loadError = entry.error ? paErrorMessage(entry.error, gt("Could not load models")) : null;

  return {
    key,
    entry,
    catalog,
    selection,
    reasoning,
    label,
    glyph,
    word,
    canApply,
    saving: visibleAction.saving,
    error: visibleAction.error ?? loadError,
    canRetryLoad: visibleAction.error === null && loadError !== null,
    refresh: () => {
      if (key) void paModelCatalogs.refresh(key, refreshVersion);
    },
    apply,
    overrides,
    toggleGroup: (providerId: string, expanded: boolean) =>
      setOverrides((prev) => togglePaProviderGroup(prev, providerId, expanded)),
    customProviderId: customProvider ?? selection.provider,
    setCustomProvider,
    customModel,
    setCustomModel,
  };
}

type PaModelPickerState = ReturnType<typeof usePaModelPicker>;

/** Search, provider groups and the custom model form, shared by the popover and Bot settings. */
function PaModelList({
  picker,
  query,
  onQueryChange,
  rootRef,
  searchInputRef,
  onFocusEffort,
  onPicked,
  className,
  listClassName,
}: {
  readonly picker: PaModelPickerState;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly rootRef: React.RefObject<HTMLElement | null>;
  readonly searchInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onFocusEffort: (() => void) | null;
  /** After a new model applied. */
  readonly onPicked?: (() => void) | undefined;
  readonly className?: string;
  readonly listClassName?: string;
}) {
  const gt = useGT();
  const { catalog, entry, selection, saving, canApply } = picker;
  const needle = query.trim();
  const groups = resolvePaProviderGroups(catalog?.providers ?? [], {
    query: needle,
    currentProvider: selection.provider,
    overrides: picker.overrides,
  });
  const focusSearch = () => searchInputRef.current?.focus();
  const pick = (provider: string, model: string) => {
    void picker.apply({ provider, model }).then((applied) => {
      if (applied) onPicked?.();
    });
  };
  const isSelected = (provider: string, model: string) =>
    model === selection.model && (selection.provider === null || provider === selection.provider);

  const renderGroup = ({ provider: group, collapsible, expanded }: (typeof groups)[number]) => {
    const badge =
      group.id === selection.provider ? (
        <T>Current</T>
      ) : group.badge === "custom" ? (
        <T>Custom</T>
      ) : group.badge === "detected" ? (
        <T>Auto-detect</T>
      ) : null;
    const header = (
      <>
        {collapsible ? (
          expanded ? (
            <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0" />
          ) : (
            <ChevronRightIcon aria-hidden="true" className="size-3 shrink-0" />
          )
        ) : null}
        <span className="min-w-0 flex-1 truncate">{group.label}</span>
        {badge ? <span className="shrink-0 text-muted-foreground/70">{badge}</span> : null}
        {collapsible && !expanded ? (
          <span className="shrink-0 tabular-nums text-muted-foreground/70">
            {group.models.length}
          </span>
        ) : null}
      </>
    );
    return (
      <div key={group.id} className="pb-1" data-pa-model-group={group.id}>
        {collapsible ? (
          <button
            type="button"
            aria-expanded={expanded}
            data-pa-model-group-toggle
            onClick={() => picker.toggleGroup(group.id, expanded)}
            className={cn(
              GROUP_LABEL,
              "cursor-pointer hover:bg-foreground/[0.06] hover:text-foreground focus-visible:bg-foreground/[0.09]",
            )}
          >
            {header}
          </button>
        ) : (
          <div className={GROUP_LABEL}>{header}</div>
        )}
        {expanded ? (
          <div role="radiogroup" aria-label={group.label}>
            {group.models.map((model) => {
              const rowKey = changeKey({ provider: group.id, model: model.id });
              const selected = isSelected(group.id, model.id);
              return (
                <button
                  key={rowKey}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-pa-model-row
                  disabled={!canApply || saving !== null}
                  onClick={() => {
                    if (selected) onFocusEffort?.();
                    else pick(group.id, model.id);
                  }}
                  className={MODEL_ROW}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {model.label ?? formatPaModelLabel(model.id)}
                  </span>
                  {saving === rowKey ? (
                    <Loader2Icon aria-hidden="true" className="size-3.5 shrink-0 animate-spin" />
                  ) : selected ? (
                    <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className={cn("flex min-h-0 min-w-0 flex-col", className)}>
      <div className="flex shrink-0 items-center gap-1 px-3 pt-2.5">
        <label className="relative min-w-0 flex-1 cursor-text border-b border-border/70 pb-1.5 transition-colors focus-within:border-ring">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1.5 left-0 size-4 text-muted-foreground/55"
          />
          <input
            ref={searchInputRef}
            type="search"
            aria-label={gt("Search models or providers")}
            placeholder={gt("Search models or providers")}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                rootRef.current
                  ?.querySelector<HTMLElement>("[data-pa-model-row]:not(:disabled)")
                  ?.focus();
                return;
              }
              if (
                onFocusEffort &&
                event.key === "ArrowRight" &&
                !event.altKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.shiftKey &&
                event.currentTarget.selectionStart === query.length
              ) {
                event.preventDefault();
                onFocusEffort();
                return;
              }
              if (event.key === "Enter" && needle) {
                event.preventDefault();
                const matches = groups.flatMap(({ provider }) =>
                  provider.models.map((model) => ({ provider: provider.id, model })),
                );
                const exact = matches.filter(({ model }) =>
                  [model.id, model.label ?? formatPaModelLabel(model.id)].some(
                    (name) => name.toLowerCase() === needle.toLowerCase(),
                  ),
                );
                const match =
                  exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : null;
                if (!match) return;
                if (isSelected(match.provider, match.model.id)) onFocusEffort?.();
                else pick(match.provider, match.model.id);
              }
            }}
            className="h-6.5 w-full min-w-0 bg-transparent ps-5 text-sm leading-6.5 outline-none placeholder:text-placeholder [&::-webkit-search-cancel-button]:appearance-none pointer-coarse:text-(length:--font-size-input-touch)"
          />
        </label>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Refresh models")}
          disabled={!picker.key || entry.loading}
          onClick={picker.refresh}
        >
          <RefreshCwIcon className="size-3.5" />
        </Button>
      </div>
      {picker.error ? (
        <div
          role="alert"
          className="mx-2 mt-2 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-xs break-words text-destructive"
        >
          <span className="min-w-0 flex-1">{picker.error}</span>
          {picker.canRetryLoad ? (
            <Button type="button" size="xs" variant="outline" onClick={picker.refresh}>
              <T>Retry</T>
            </Button>
          ) : null}
        </div>
      ) : null}
      <div
        data-model-picker-content
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pt-1.5 pb-1.5",
          listClassName,
        )}
        onKeyDown={(event) => {
          if (onFocusEffort && event.key === "ArrowRight" && !event.altKey && !event.metaKey) {
            event.preventDefault();
            onFocusEffort();
            return;
          }
          moveBetweenModelRows(event, focusSearch);
        }}
      >
        {!catalog && entry.loading ? (
          <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
            <Loader2Icon className="size-3.5 animate-spin" />
            <T>Loading models…</T>
          </div>
        ) : null}
        {catalog && groups.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground">
            {needle ? <T>No matching models</T> : <T>No models available</T>}
          </div>
        ) : null}
        {groups.map(renderGroup)}
      </div>
      {catalog?.allowCustom ? (
        <form
          className="flex shrink-0 flex-col gap-1.5 border-t border-border/70 px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            const model = picker.customModel.trim();
            if (!model || !picker.customProviderId) return;
            pick(picker.customProviderId, model);
          }}
        >
          <span className="text-xs text-muted-foreground">
            <T>Custom model</T>
          </span>
          <PaNativeSelect
            aria-label={gt("Provider")}
            value={picker.customProviderId ?? ""}
            onChange={(event) => picker.setCustomProvider(event.target.value || null)}
          >
            <option value="" disabled>
              {gt("Choose a provider")}
            </option>
            {catalog.providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.label}
              </option>
            ))}
          </PaNativeSelect>
          <div className="flex items-center gap-1.5">
            <input
              aria-label={gt("Custom model")}
              placeholder={gt("Enter a model name")}
              value={picker.customModel}
              onChange={(event) => picker.setCustomModel(event.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-xs outline-none focus-visible:border-ring pointer-coarse:text-(length:--font-size-input-touch)"
            />
            <Button
              type="submit"
              size="xs"
              disabled={
                !canApply ||
                !picker.customModel.trim() ||
                !picker.customProviderId ||
                saving !== null
              }
            >
              <T>Use</T>
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

/** The Bot's model and effort in one trigger, with the levels docked beside the model list. */
export function PaModelPicker({
  open,
  onOpenChange,
  query,
  onQueryChange,
  ...options
}: Omit<PaModelPickerOptions, "onModelChanged"> & {
  readonly onOpenChange: (open: boolean) => void;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly onModelChanged: (model: string, sessionId: string | null) => void;
}) {
  const gt = useGT();
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const searchInputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const picker = usePaModelPicker({ ...options, open });
  const { reasoning, label, glyph, word, saving, canApply } = picker;

  const focusSearch = () => searchInputRef.current?.focus();
  const focusEffort = () => {
    const column = popupRef.current?.querySelector("[data-model-picker-effort]");
    const row =
      column?.querySelector<HTMLElement>(
        '[data-effort-level][aria-checked="true"]:not(:disabled)',
      ) ?? column?.querySelector<HTMLElement>("[data-effort-row]:not(:disabled)");
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  };

  return (
    <Popover open={open} onOpenChange={(next) => onOpenChange(next)}>
      <PopoverTrigger
        render={
          <ComposerControl
            size="sm"
            aria-label={[
              gt("Switch model: {model}", { model: label }),
              picker.selection.reasoningLabel,
            ]
              .filter(Boolean)
              .join(", ")}
            className="group/model-trigger min-w-0 max-w-48 shrink justify-between whitespace-nowrap data-popup-open:bg-accent data-popup-open:text-foreground sm:max-w-64"
          />
        }
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span data-chat-provider-model-picker-label="true" className="min-w-0 flex-1 truncate">
            {label}
          </span>
          {reasoning ? <EffortTriggerSuffix word={word} glyph={glyph} size="sm" /> : null}
        </span>
      </PopoverTrigger>
      <PopoverPopup
        ref={popupRef}
        initialFocus={isCoarsePointer ? popupRef : searchInputRef}
        side="top"
        align="end"
        collisionAvoidance={{ side: "shift", align: "shift" }}
        padding="none"
        className="max-w-[calc(100vw-1.5rem)] before:hidden"
        touchBackdrop
      >
        <div className="flex max-h-(--available-height) flex-col">
          <div className="flex h-86.5 min-h-0 max-sm:h-auto max-sm:flex-col">
            <PaModelList
              picker={picker}
              query={query}
              onQueryChange={onQueryChange}
              rootRef={popupRef}
              searchInputRef={searchInputRef}
              onFocusEffort={focusEffort}
              // The column renders the new model's levels on commit.
              onPicked={() => window.requestAnimationFrame(focusEffort)}
              className="flex-1 sm:w-72 max-sm:h-72"
            />
            <div
              data-model-picker-effort
              className="flex min-h-0 w-48 flex-col border-l border-border/70 bg-muted/40 sm:shrink-0 max-sm:h-64 max-sm:w-full max-sm:border-t max-sm:border-l-0"
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" || event.altKey || event.ctrlKey || event.metaKey)
                  return;
                event.preventDefault();
                event.stopPropagation();
                focusSearch();
              }}
            >
              <EffortColumnFrame
                heading={
                  reasoning?.label ??
                  gt("Effort", { $context: "heading for reasoning effort levels" })
                }
                modelLabel={label}
              >
                {reasoning ? (
                  <div
                    role="radiogroup"
                    aria-label={reasoning.label}
                    className="flex flex-col gap-0.5"
                  >
                    {reasoning.options.map((option, index) => {
                      const selected = option.id === reasoning.currentValue;
                      const rowKey = changeKey({ reasoningEffort: option.id });
                      return (
                        <EffortColumnRow
                          key={option.id}
                          label={option.label}
                          selected={selected}
                          tabStop={reasoning.currentValue ? selected : index === 0}
                          disabled={!canApply || saving !== null}
                          busy={saving === rowKey}
                          onPick={() => {
                            if (!selected) void picker.apply({ reasoningEffort: option.id });
                          }}
                        />
                      );
                    })}
                  </div>
                ) : (
                  <NoEffortRow />
                )}
              </EffortColumnFrame>
            </div>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/**
 * The Model tab of Bot settings: the picker's list and effort levels inline, each pick applied
 * at once to the Bot's default, so the tab has nothing to save.
 */
export function PaModelSettingsPanel({
  environmentId,
  bot,
  modelScope,
  onSaved,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly bot: PaBotSummary;
  readonly modelScope: PaCapabilities["models"]["scope"];
  readonly onSaved: (patch: Partial<PaBotSummary>) => void;
}) {
  const gt = useGT();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const picker = usePaModelPicker({
    environmentId,
    bot,
    sessionId: null,
    sessionModel: null,
    modelScope,
    open: true,
    onModelChanged: (model, _sessionId, provider) =>
      onSaved({ model, ...(provider ? { provider } : {}) }),
    // Saving bumps the settings revision, so an open composer drops its stale session effort.
    onReasoningChanged: () => onSaved({}),
  });
  const { reasoning, saving, canApply, selection } = picker;

  return (
    <div ref={rootRef} className="space-y-4" data-pa-model-settings>
      <div className="space-y-1.5">
        <div className="text-xs font-medium text-muted-foreground">
          <T>Default model</T>
        </div>
        <div className="truncate text-sm font-medium">{picker.label}</div>
      </div>
      {reasoning ? (
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted-foreground">{reasoning.label}</div>
          <div
            role="radiogroup"
            aria-label={gt("Reasoning effort")}
            className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-1.5"
          >
            {reasoning.options.map((option) => {
              const selected = option.id === reasoning.currentValue;
              const rowKey = changeKey({ reasoningEffort: option.id });
              const glyph = resolveEffortGlyph(reasoning, option.id);
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={!canApply || saving !== null}
                  onClick={() => {
                    if (!selected) void picker.apply({ reasoningEffort: option.id });
                  }}
                  className={cn(
                    "flex min-w-0 items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs transition-colors disabled:opacity-64 pointer-coarse:py-2",
                    selected
                      ? "border-primary bg-primary/10 font-medium text-foreground"
                      : "border-border/60 text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                  )}
                >
                  {saving === rowKey ? (
                    <Loader2Icon aria-hidden="true" className="size-3 shrink-0 animate-spin" />
                  ) : glyph ? (
                    <EffortGlyph count={glyph.count} filled={glyph.filled} size="xs" />
                  ) : null}
                  <span className="truncate">{option.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : selection.model && picker.catalog ? (
        <p className="text-2xs text-muted-foreground">
          <T>This model does not support changing reasoning effort</T>
        </p>
      ) : null}
      <PaModelList
        picker={picker}
        query={query}
        onQueryChange={setQuery}
        rootRef={rootRef}
        searchInputRef={searchInputRef}
        onFocusEffort={null}
        className="rounded-xl border border-border/60"
        listClassName="max-h-[min(28rem,55dvh)]"
      />
    </div>
  );
}
