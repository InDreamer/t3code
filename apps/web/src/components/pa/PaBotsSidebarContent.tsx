import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  filterPaBots,
  groupPaBots,
  paBotPreview,
  paBotStatusLabels,
  paOfflineInstances,
  resolveActivePaBot,
} from "@t3tools/client-runtime/pa/roster";
import { T, useGT, useMessages, Var } from "gt-react";
import { PinIcon, PlusIcon, Settings2Icon } from "lucide-react";
import { useRef, useState } from "react";

import {
  useConnectedEnvironmentIds,
  useEnvironment,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SidebarContent, SidebarGroup, useSidebar } from "../ui/sidebar";
import { RelativeTimeLabel } from "../sidebar/RelativeTimeLabel";
import { SidebarHeaderIconButton, SidebarSearchField } from "../sidebar/SidebarThreadHeader";
import { BotAvatar } from "./BotAvatar";
import { paCreateBotPermissionAtom } from "./paApi";
import {
  rememberLastPaBotId,
  setPaCreateDialogOpen,
  setPaSettingsBotId,
  usePaBotsStore,
} from "./paBotsStore";

const SKELETON_KEYS = ["sk-1", "sk-2", "sk-3"] as const;

export function PaBotsSidebarContent() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const connected =
    environmentId !== null &&
    (environment === null || connectedEnvironmentIds.includes(environmentId));
  const mayCreate = useAtomValue(paCreateBotPermissionAtom(environmentId));
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false }) as { readonly bot?: unknown };
  const routeBotId = typeof rawSearch.bot === "string" && rawSearch.bot ? rawSearch.bot : null;
  const { isMobile, openMobile, open, setOpenMobile } = useSidebar();
  const {
    instances,
    bots: rosterBots,
    loading,
    error,
    lastBotId,
  } = usePaBotsStore(isMobile ? openMobile : open);
  // A cached roster cannot vouch for live status while the environment is disconnected.
  const bots = connected
    ? rosterBots
    : rosterBots.map((bot) => ({ ...bot, online: false, running: false, awaiting: false }));
  const [query, setQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const m = useMessages();

  const { pinned, others } = groupPaBots(filterPaBots(bots, query));
  const listedBots = [...pinned, ...others];
  const activeBotId = resolveActivePaBot(bots, routeBotId, lastBotId)?.botId ?? null;

  const selectBot = (botId: string) => {
    rememberLastPaBotId(botId);
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({
      to: "/bots",
      search: { bot: botId },
    });
  };

  const openSettings = (botId: string) => {
    if (isMobile) {
      setOpenMobile(false);
    }
    setPaSettingsBotId(botId);
  };

  const openCreate = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
    setPaCreateDialogOpen(true);
  };

  const offlineInstances = paOfflineInstances(instances);

  return (
    <SidebarContent
      className="min-h-full"
      fixedHeader={
        <SidebarGroup className="z-[1]">
          <div className="flex items-center gap-1">
            <SidebarSearchField
              ref={searchInputRef}
              value={query}
              onValueChange={setQuery}
              aria-label={gt("Search bots")}
              clearLabel={gt("Clear bot search")}
              onClear={query ? () => setQuery("") : null}
            />
            <SidebarHeaderIconButton
              label={gt("Create bot")}
              disabled={!mayCreate}
              onClick={openCreate}
            >
              <PlusIcon />
            </SidebarHeaderIconButton>
          </div>
        </SidebarGroup>
      }
    >
      <SidebarGroup className="flex-1">
        <div className="flex flex-col gap-2">
          {error ? (
            <div className="rounded-lg border border-destructive/35 bg-destructive/10 px-2.5 py-2 text-2xs text-destructive">
              {error}
            </div>
          ) : null}

          {!loading && offlineInstances.length > 0 ? (
            <div className="space-y-1.5">
              {offlineInstances.map((instance) => (
                <div
                  key={instance.instanceId}
                  className="rounded-lg border border-warning/35 bg-warning-surface px-2.5 py-2 text-2xs text-warning-foreground"
                >
                  <T>
                    <Var>{instance.label}</Var> disconnected.
                    <Var>{instance.error || gt("Check service status")}</Var>
                  </T>
                </div>
              ))}
            </div>
          ) : null}

          {loading ? (
            <div className="space-y-0.5">
              {SKELETON_KEYS.map((key) => (
                <div key={key} className="flex items-center gap-2.5 px-2.5 py-1.5">
                  <div className="size-8 rounded-full bg-muted" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3 w-20 rounded bg-muted" />
                    <div className="h-2.5 w-32 rounded bg-muted" />
                  </div>
                </div>
              ))}
            </div>
          ) : listedBots.length === 0 ? (
            <div className="px-2 py-6 text-center text-xs text-muted-foreground/60">
              {query.trim() ? <T>No matching bots</T> : <T>No bots yet</T>}
            </div>
          ) : (
            <ul className="space-y-0.5">
              {listedBots.map((bot) => {
                const active = activeBotId === bot.botId;
                return (
                  <li
                    key={bot.botId}
                    className={cn(
                      "group/sidebar-row relative rounded-md text-sidebar-foreground",
                      active
                        ? "bg-sidebar-row-active light:ring-1 light:ring-inset light:ring-sidebar-border/70"
                        : "hover:bg-sidebar-row-hover",
                    )}
                  >
                    <button
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => selectBot(bot.botId)}
                      className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="sr-only">{paBotStatusLabels(bot, m).join(", ")}</span>
                      <BotAvatar
                        color={bot.avatarColor}
                        shape={bot.avatarShape}
                        avatarStyle={bot.avatarStyle}
                        size="sm"
                        online={bot.online}
                        running={bot.running}
                        visible={isMobile ? openMobile : open}
                        awaiting={bot.awaiting ?? false}
                        unread={bot.unread}
                        starred={bot.isDefault}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex h-6 items-center gap-1.5">
                          <span className="min-w-0 truncate text-sm font-medium">{bot.name}</span>
                          {bot.pinned ? (
                            <PinIcon
                              aria-hidden
                              className="size-3 shrink-0 text-muted-foreground/65"
                            />
                          ) : null}
                          <span className="ms-auto shrink-0 text-xs text-secondary-label tabular-nums pointer-coarse:me-7 group-any-hover/sidebar-row:invisible group-has-[:focus-visible]/sidebar-row:invisible">
                            <RelativeTimeLabel
                              timestamp={
                                bot.lastActivityAt === null
                                  ? null
                                  : new Date(bot.lastActivityAt).toISOString()
                              }
                            />
                          </span>
                        </span>
                        <span className="block truncate text-xs text-secondary-label">
                          {paBotPreview(bot)}
                        </span>
                      </span>
                    </button>
                    <span className="absolute top-1.5 right-1.5 opacity-0 pointer-coarse:opacity-100 group-any-hover/sidebar-row:opacity-100 has-focus-visible:opacity-100">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt("Configure {name}", { name: bot.name })}
                        onClick={() => openSettings(bot.botId)}
                      >
                        <Settings2Icon />
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </SidebarGroup>
    </SidebarContent>
  );
}
