import { Atom } from "effect/reactivity";
import {
  EnvironmentId,
  type PaBotSummary,
  type PaCapabilities,
  type PaModelCatalog,
  type PaSchedule,
} from "@t3tools/contracts";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";

import { act, render } from "../../../test/render";
import { BotSettingsSheet } from "./BotSettingsSheet";
import { usePaBotsStore, applyPaBotWrite, loadPaBots } from "./paBotsStore";
import { paApi, paModelCatalogs } from "./paApi";

vi.mock(import("./paApi"), async (original) => {
  const allowed = Atom.make(true);
  return {
    ...(await original()),
    paUpdateMetaPermissionAtom: () => allowed,
    paMutateSchedulePermissionAtom: () => allowed,
    paSelectModelPermissionAtom: () => allowed,
    paPatchConfigPermissionAtom: () => allowed,
  };
});

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("settings-test"),
}));

const bot: PaBotSummary = {
  botId: "engine:main",
  instanceId: "engine",
  driver: "hermes",
  engineLabel: "Engine",
  agentRef: "main",
  name: "Main",
  description: "",
  avatarColor: "#64748B",
  avatarShape: "squircle",
  avatarStyle: "plush",
  pinned: false,
  isDefault: true,
  model: null,
  provider: null,
  online: false,
  running: false,
  unread: false,
  lastMessagePreview: null,
  lastActivityAt: null,
  primarySessionId: null,
};

const capabilities: PaCapabilities = {
  sessions: { create: false, rename: false },
  execution: { interrupt: false, clarify: false, approvals: false },
  config: { supported: false },
  models: { supported: false, scope: "none", allowCustom: false },
  schedules: { supported: true },
  commands: { supported: false },
  lifecycle: { create: false, delete: false },
};

function sheet(
  onOpenChange: (open: boolean) => void,
  selected: PaBotSummary = bot,
  caps: PaCapabilities = capabilities,
  onSaved: (patch?: Partial<PaBotSummary>) => void = () => {},
) {
  return (
    <GTProvider locale="en" translations={{}}>
      <BotSettingsSheet
        open
        bot={selected}
        capabilities={caps}
        onSaved={onSaved}
        onOpenChange={onOpenChange}
      />
    </GTProvider>
  );
}

it("keeps an offline Bot's legacy swatch and closes only after a successful retry", async () => {
  using spies = new DisposableStack();
  spies.use(vi.spyOn(paApi, "listSchedules")).mockResolvedValue([]);
  const save = spies
    .use(vi.spyOn(paApi, "updateBotMeta"))
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValue(undefined);
  const close = vi.fn();
  await using _screen = await render(sheet(close));
  const swatch = page.getByRole("button", { name: "Current color" });
  await expect.element(swatch).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Teal" }).click();
  await swatch.click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Renamed");
  const submit = page.getByRole("button", { name: "Save & Close" });
  await submit.click();
  await expect.element(page.getByText("Unavailable")).toBeVisible();
  expect(close).not.toHaveBeenCalled();
  await submit.click();
  await expect.poll(() => close.mock.calls).toEqual([[false]]);
  expect(save).toHaveBeenCalledTimes(2);
});

it("saves only the avatar style and shape that changed", async () => {
  using spies = new DisposableStack();
  spies.use(vi.spyOn(paApi, "listSchedules")).mockResolvedValue([]);
  const save = spies.use(vi.spyOn(paApi, "updateBotMeta")).mockResolvedValue(undefined);
  const close = vi.fn();
  await using _screen = await render(sheet(close));
  await expect
    .element(page.getByRole("button", { name: "Plush" }))
    .toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Flat" }).click();
  await page.getByRole("button", { name: "Ghost" }).click();
  await page.getByRole("button", { name: "Save & Close" }).click();
  await expect.poll(() => close.mock.calls).toEqual([[false]]);
  expect(save.mock.calls).toEqual([
    [{ botId: "engine:main", avatarShape: "ghost", avatarStyle: "flat" }],
  ]);
});

it("keeps the create form first and corrects the page after a deletion or addition", async () => {
  using spies = new DisposableStack();
  const jobs: PaSchedule[] = Array.from({ length: 6 }, (_, i) => ({
    id: String(i),
    name: "Job " + i,
    prompt: "",
    schedule: "every 1h",
    enabled: true,
  }));
  spies.use(vi.spyOn(paApi, "listSchedules")).mockResolvedValue(jobs);
  spies
    .use(vi.spyOn(paApi, "mutateSchedule"))
    .mockResolvedValueOnce(jobs.slice(0, 5))
    .mockResolvedValueOnce([{ ...jobs[0]!, id: "new", name: "New job" }, ...jobs.slice(0, 5)]);
  const close = vi.fn();
  await using _screen = await render(sheet(close));
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
  const create = page.getByRole("button", { name: "Add scheduled task" });
  await expect.element(page.getByText("Job 0", { exact: true })).toBeVisible();
  expect(
    create.element().compareDocumentPosition(page.getByText("Job 0", { exact: true }).element()) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect.element(page.getByText("2 of 2")).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.element(page.getByText("Job 0", { exact: true })).toBeVisible();
  await page.getByPlaceholder("Instructions for the bot when the task runs…").fill("Brief me");
  await create.click();
  await expect.element(page.getByText("New job", { exact: true })).toBeVisible();
  await expect.element(page.getByText("1 of 2")).toBeVisible();
  expect(close).not.toHaveBeenCalled();
});

it("keeps the settings draft through an offline read and ignores pre-write poll successes and failures", async () => {
  using spies = new DisposableStack();
  spies.use(vi.spyOn(paApi, "listSchedules")).mockResolvedValue([]);
  const list = spies.use(vi.spyOn(paApi, "listBots"));
  type Roster = Awaited<ReturnType<typeof paApi.listBots>>;
  const beforeCreate = Promise.withResolvers<Roster>();
  const beforeSave = Promise.withResolvers<Roster>();
  const afterSave = Promise.withResolvers<Roster>();
  list
    .mockReturnValueOnce(beforeCreate.promise)
    .mockReturnValueOnce(beforeSave.promise)
    .mockReturnValueOnce(afterSave.promise);
  const close = vi.fn();
  function Settings() {
    const { bots, error } = usePaBotsStore(false);
    const selected = bots.find((item) => item.botId === bot.botId);
    return (
      <>
        {error}
        <span>{selected?.name}</span>
        {selected && sheet(close, selected)}
      </>
    );
  }
  await using screen = await render(<Settings />);
  const stale = loadPaBots(true);
  let created!: Promise<void>;
  await act(() => {
    created = applyPaBotWrite(bot);
  });
  expect(list).toHaveBeenCalledTimes(2);
  const field = page.getByRole("textbox", { name: "Name", exact: true });
  await field.fill("Unsaved");
  let saved!: Promise<void>;
  await act(() => {
    saved = applyPaBotWrite(bot, { name: "Accepted" });
  });
  expect(list).toHaveBeenCalledTimes(3);
  await act(async () => {
    beforeCreate.resolve({ bots: [], instances: [] });
    beforeSave.reject(new Error("obsolete"));
    await Promise.all([created, stale]);
  });
  await expect.element(screen.getByText("Accepted", { exact: true })).toBeVisible();
  await expect.element(field).toHaveValue("Unsaved");
  expect(screen.container.textContent).not.toContain("obsolete");
  await act(async () => {
    afterSave.resolve({
      bots: [],
      instances: [
        {
          instanceId: bot.instanceId,
          driver: bot.driver,
          label: bot.engineLabel,
          version: null,
          online: false,
          botCount: 0,
          error: "offline",
          capabilities: {
            sessions: { create: false, rename: false },
            execution: { interrupt: false, clarify: false, approvals: false },
            config: { supported: false },
            models: { supported: false, scope: "none", allowCustom: false },
            commands: { supported: false },
            schedules: { supported: true },
            lifecycle: { create: false, delete: false },
          },
        },
      ],
    });
    await saved;
  });
  await expect.element(field).toHaveValue("Unsaved");
  list.mockResolvedValueOnce({ bots: [], instances: [] });
  await act(async () => {
    await loadPaBots(true);
  });
  await expect.element(field).not.toBeInTheDocument();
});

it("applies a Model tab pick at once from folded provider groups, with nothing to save", async () => {
  using spies = new DisposableStack();
  spies.defer(() => paModelCatalogs.clear());
  spies.use(vi.spyOn(paApi, "listSchedules")).mockResolvedValue([]);
  const catalog: PaModelCatalog = {
    scope: "agent",
    allowCustom: false,
    current: { provider: "p1", model: "old", reasoningEffort: "low" },
    providers: [
      {
        id: "p1",
        label: "First",
        isCurrent: true,
        tier: "primary",
        models: [
          {
            id: "old",
            reasoningLevels: [
              { id: "low", label: "Low" },
              { id: "high", label: "High" },
            ],
          },
        ],
      },
      { id: "p2", label: "Second", isCurrent: false, tier: "detected", models: [{ id: "fast" }] },
    ],
  };
  spies.use(vi.spyOn(paApi, "getBotModels")).mockResolvedValue(catalog);
  const write = spies
    .use(vi.spyOn(paApi, "selectBotModel"))
    .mockResolvedValueOnce({
      status: "applied",
      current: { provider: "p1", model: "old", reasoningEffort: "high" },
    })
    .mockResolvedValueOnce({ status: "applied", current: { provider: "p2", model: "fast" } });
  const saved = vi.fn();
  await using _screen = await render(
    sheet(
      vi.fn(),
      bot,
      { ...capabilities, models: { supported: true, scope: "agent", allowCustom: false } },
      saved,
    ),
  );
  await page.getByRole("button", { name: "Model", exact: true }).click();
  await expect.element(page.getByRole("radio", { name: "old", exact: true })).toBeVisible();
  expect(page.getByRole("button", { name: "Save & Close" }).elements()).toHaveLength(0);
  expect(page.getByRole("combobox").elements()).toHaveLength(0);

  await page.getByRole("radio", { name: "High" }).click();
  expect(write).toHaveBeenLastCalledWith(EnvironmentId.make("settings-test"), {
    botId: bot.botId,
    reasoningEffort: "high",
    confirm: true,
  });

  await expect.poll(() => saved.mock.calls.at(-1)).toEqual([{}]);
  const second = page.getByRole("button", { name: /^Second/ });
  await expect.element(second).toHaveAttribute("aria-expanded", "false");
  expect(page.getByRole("radio", { name: "fast", exact: true }).elements()).toHaveLength(0);
  await second.click();
  await page.getByRole("radio", { name: "fast", exact: true }).click();
  expect(write).toHaveBeenLastCalledWith(EnvironmentId.make("settings-test"), {
    botId: bot.botId,
    provider: "p2",
    model: "fast",
    confirm: true,
  });
  await expect.poll(() => saved.mock.calls.at(-1)).toEqual([{ model: "fast", provider: "p2" }]);

  // A search opens every matching group and folds none.
  await page.getByRole("searchbox", { name: "Search models or providers" }).fill("o");
  expect(page.getByRole("button", { name: /^First/ }).elements()).toHaveLength(0);
});

it("labels each skill with its category and opens its full description from the text alone", async () => {
  using spies = new DisposableStack();
  spies.use(vi.spyOn(paApi, "listSchedules")).mockResolvedValue([]);
  const description = "Reads pull requests and writes a review. ".repeat(8).trim();
  spies.use(vi.spyOn(paApi, "getBotConfig")).mockResolvedValue({
    sections: [
      {
        kind: "toggleList",
        id: "skills",
        label: "Skills",
        items: [
          { id: "review", label: "review", group: "github", description, enabled: false },
          { id: "plain", label: "plain", group: "misc", enabled: true },
        ],
      },
    ],
  });
  await using _screen = await render(
    sheet(vi.fn(), bot, { ...capabilities, config: { supported: true } }),
  );
  await page.getByRole("button", { name: "Capabilities" }).click();
  await expect.element(page.getByText("github", { exact: true })).toBeVisible();
  await expect.element(page.getByText("misc", { exact: true })).toBeVisible();
  const text = page.getByRole("button", { name: /^review/ });
  const clamp = page.getByText(description);
  await expect.element(clamp).toHaveClass(/line-clamp-2/);
  await text.click();
  await expect.element(text).toHaveAttribute("aria-expanded", "true");
  await expect.element(clamp).not.toHaveClass(/line-clamp-2/);
  const toggle = page.getByRole("switch", { name: "review" });
  await expect.element(toggle).not.toBeChecked();
  await toggle.click();
  await expect.element(toggle).toBeChecked();
  await expect.element(text).toHaveAttribute("aria-expanded", "true");
});
