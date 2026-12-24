import { useAtomValue } from "@effect/atom-react";
import { paOfflineInstances, resolveActivePaBot } from "@t3tools/client-runtime/pa/roster";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { Loader2Icon, PlusIcon } from "lucide-react";
import { useEffect } from "react";

import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "../../state/environments";
import { isElectron } from "~/env";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { BotAvatarTrio } from "./BotAvatar";
import { BotChatPane } from "./BotChatPane";
import { BotSettingsSheet } from "./BotSettingsSheet";
import { CreateBotDialog } from "./CreateBotDialog";
import { paCreateBotPermissionAtom } from "./paApi";
import { PaBotsMark } from "./PaBotsMark";
import {
  applyPaBotWrite,
  notePaBotActivity,
  rememberLastPaBotId,
  setPaCreateDialogOpen,
  setPaSettingsBotId,
  usePaBotsStore,
} from "./paBotsStore";
import { bumpWebPaBotSettings } from "./usePaBotChat";

export interface BotsSearch {
  readonly bot?: string;
  readonly session?: string;
}

export function BotsPage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const mayCreate = useAtomValue(paCreateBotPermissionAtom(environmentId));
  const search = useSearch({ from: "/_chat/bots" });
  const navigate = useNavigate();
  const { instances, bots, loading, error, lastBotId, createOpen, settingsBotId } =
    usePaBotsStore();

  const activeBot = resolveActivePaBot(bots, search.bot, lastBotId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers the active PA Bot in the module store so switching Code -> Bots restores it
  useEffect(() => {
    if (activeBot) {
      rememberLastPaBotId(activeBot.botId);
    }
  }, [activeBot]);

  const selectBot = (botId: string, sessionId?: string) => {
    rememberLastPaBotId(botId);
    void navigate({
      to: "/bots",
      search: {
        bot: botId,
        ...(sessionId ? { session: sessionId } : {}),
      },
    });
  };

  const offlineInstances = paOfflineInstances(instances);
  const capabilitiesFor = (instanceId: string | undefined) =>
    instances.find((i) => i.instanceId === instanceId)?.capabilities ?? null;
  const settingsBot = settingsBotId ? (bots.find((b) => b.botId === settingsBotId) ?? null) : null;

  return (
    <SidebarInset className="flex h-(--app-viewport-height,100svh) min-h-0 min-w-0 flex-1 flex-col overflow-hidden overscroll-y-none md:h-(--app-viewport-height,100dvh)">
      {activeBot ? (
        <BotChatPane
          key={activeBot.botId}
          bot={activeBot}
          capabilities={capabilitiesFor(activeBot.instanceId)}
          selectedSessionId={search.bot === activeBot.botId ? (search.session ?? null) : null}
          obscured={createOpen || settingsBot !== null}
          onSelectSession={(sessionId) => selectBot(activeBot.botId, sessionId)}
          onOpenSettings={() => setPaSettingsBotId(activeBot.botId)}
          onActivity={(patch) => notePaBotActivity(activeBot.botId, patch)}
        />
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          <WorkspacePageHeader
            electron={isElectron}
            className="justify-between border-b border-border/60"
          >
            <div className="flex min-w-0 items-center gap-2">
              <PaBotsMark className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate text-sm font-semibold">
                <T>Bots</T>
              </span>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!mayCreate}
              onClick={() => setPaCreateDialogOpen(true)}
            >
              <PlusIcon className="size-3.5" />
              <T>Create bot</T>
            </Button>
          </WorkspacePageHeader>

          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground">
            {loading ? (
              <div className="flex items-center gap-2 text-sm">
                <Loader2Icon className="size-4 animate-spin" />
                <T>Loading bots…</T>
              </div>
            ) : (
              <>
                {error ? (
                  <div className="max-w-sm rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                    {error}
                  </div>
                ) : null}
                {offlineInstances.length > 0 ? (
                  <div className="max-w-sm space-y-2">
                    {offlineInstances.map((instance) => (
                      <div
                        key={instance.instanceId}
                        className="rounded-xl border border-warning/40 bg-warning-surface p-3 text-xs text-warning-foreground"
                      >
                        <T>
                          <Var>{instance.label}</Var> is offline.
                          <Var>{instance.error || gt("Check engine status")}</Var>
                        </T>
                      </div>
                    ))}
                  </div>
                ) : null}
                <BotAvatarTrio />
                <div className="space-y-1">
                  <div className="text-base font-medium text-foreground">
                    <T>No bots available</T>
                  </div>
                  <p className="max-w-sm text-xs">
                    <T>Create a personal agent bot or check the engine connection.</T>
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={!mayCreate}
                  onClick={() => setPaCreateDialogOpen(true)}
                >
                  <PlusIcon className="size-4" />
                  <T>Create bot</T>
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      <CreateBotDialog
        open={createOpen}
        onOpenChange={setPaCreateDialogOpen}
        instances={instances}
        onCreated={(created) => {
          void applyPaBotWrite(created);
          selectBot(created.botId);
        }}
      />

      <BotSettingsSheet
        bot={settingsBot}
        capabilities={capabilitiesFor(settingsBot?.instanceId)}
        open={settingsBot !== null}
        onOpenChange={(open) => {
          if (!open) setPaSettingsBotId(null);
        }}
        onSaved={(patch) => {
          if (!settingsBot || readPrimaryEnvironmentId() !== environmentId) return;
          bumpWebPaBotSettings(settingsBot.botId);
          void applyPaBotWrite(settingsBot, patch ?? {});
        }}
      />
    </SidebarInset>
  );
}
