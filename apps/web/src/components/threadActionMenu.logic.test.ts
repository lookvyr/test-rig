import type { ThreadRunSummary } from "@t3tools/client-runtime/state/models";
import { ProviderInstanceId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  buildThreadActionMenuItems,
  bulkThreadActionTargets,
  canMarkLatestRunUnread,
  hasEnabledThreadAction,
  snoozeChildren,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  surface: "header",
  branch: null,
  hasPath: true,
  canOperate: true,
  canRename: true,
  canOpenProjectSettings: true,
  canArchive: true,
  canSettleNow: true,
  canToggleRead: true,
  isUnread: false,
  confirmsDelete: true,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
    github: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

const items = (state: Partial<ThreadActionMenuState> = {}) =>
  buildThreadActionMenuItems({ ...baseState, ...state });
const ids = (state: Partial<ThreadActionMenuState> = {}) => items(state).map((item) => item.id);

describe("thread menus", () => {
  it("keeps compact grouped rows and the full header consistent", () => {
    const row = items({ surface: "sidebar", branch: "feat/menu" });
    expect(row.map((item) => item.id)).toEqual([
      "pin",
      "snooze",
      "settle",
      "mark-unread",
      "rename",
      "regenerate-title",
      "new-thread-on-branch",
      "link-pr",
      "copy",
      "archive",
      "delete",
    ]);
    expect(row.filter((item) => item.separatorBefore).map((item) => item.id)).toEqual([
      "rename",
      "copy",
      "archive",
    ]);
    expect(row.every((item) => !item.icon)).toBe(true);
    expect(row.at(-1)).toMatchObject({ label: "Delete…", destructive: true });
    expect(items({ confirmsDelete: false }).at(-1)?.label).toBe("Delete");
    expect(ids({ branch: "main" })).toEqual(
      expect.arrayContaining([
        "find",
        "new-thread-on-branch",
        "auto-settle",
        "project-settings",
        "link-pr",
      ]),
    );
    expect(ids({ surface: "sidebar" })).not.toContain("auto-settle");
    expect(ids({ surface: "sidebar" })).not.toContain("find");
  });

  it("hides unsupported controls and GitHub actions independently", () => {
    expect(
      ids({
        supports: {
          settlement: false,
          autoSettleOptOut: false,
          snooze: false,
          pinning: false,
          titleRegeneration: false,
          github: false,
        },
      }),
    ).toEqual(["find", "mark-unread", "rename", "copy", "project-settings", "archive", "delete"]);
    const noGithub = ids({ branch: "main", supports: { ...baseState.supports, github: false } });
    expect(noGithub).not.toContain("link-pr");
    expect(noGithub).toContain("new-thread-on-branch");
  });

  it("offers the raw ID for every saved thread and excludes missing branch and path", () => {
    const copies = (state: Partial<ThreadActionMenuState>) =>
      items(state)
        .find((item) => item.id === "copy")
        ?.children?.map((item) => item.id);
    expect(copies({ branch: "main" })).toEqual(["copy-thread-id", "copy-branch", "copy-path"]);
    expect(copies({})).toEqual(["copy-thread-id", "copy-path"]);
    expect(copies({ hasPath: false })).toEqual(["copy-thread-id"]);
    expect(ids()).not.toContain("new-thread-on-branch");
  });

  it("shows the reverse action for pinned, settled, snoozed and unread threads", () => {
    expect(ids({ isPinned: true, isSettled: true, isSnoozed: true, isUnread: true })).toEqual(
      expect.arrayContaining(["unpin", "unsettle", "unsnooze", "mark-read"]),
    );
    expect(ids()).toEqual(expect.arrayContaining(["pin", "settle", "snooze", "mark-unread"]));
    expect(ids({ canToggleRead: false })).not.toContain("mark-unread");
  });

  it("disables inline rename for search results and keeps other actions", () => {
    const search = items({ surface: "sidebar", canRename: false });
    expect(hasEnabledThreadAction(search, "rename")).toBe(false);
    expect(hasEnabledThreadAction(search, "regenerate-title")).toBe(true);
    expect(hasEnabledThreadAction(search, "snooze:hour")).toBe(true);
  });

  it("rejects disabled leaves and descendants under disabled parents", () => {
    const busy = items({
      canSnoozeNow: false,
      canSettleNow: false,
      canArchive: false,
      isRegeneratingTitle: true,
    });
    for (const id of [
      "snooze:hour",
      "snooze:custom",
      "settle",
      "archive",
      "regenerate-title",
    ] as const) {
      expect(hasEnabledThreadAction(busy, id)).toBe(false);
    }
    expect(busy.find((item) => item.id === "regenerate-title")?.label).toBe("Regenerating…");
    const locked = items({ canOperate: false, branch: "main" });
    for (const id of [
      "snooze:hour",
      "pin",
      "regenerate-title",
      "rename",
      "auto-settle:disabled",
      "archive",
      "delete",
      "link-pr",
    ] as const) {
      expect(hasEnabledThreadAction(locked, id)).toBe(false);
    }
    for (const id of [
      "copy-thread-id",
      "copy-branch",
      "copy-path",
      "find",
      "mark-unread",
    ] as const) {
      expect(hasEnabledThreadAction(locked, id)).toBe(true);
    }
  });

  it("resolves only configured shortcut text for the current target", () => {
    expect(items().every((item) => item.detail === undefined)).toBe(true);
    const current = items({
      shortcutLabel: (command) => (command === "thread.pin" ? "Ctrl+9" : null),
      isPinned: true,
    });
    expect(current.filter((item) => item.detail)).toEqual([
      expect.objectContaining({ id: "unpin", detail: "Ctrl+9" }),
    ]);
  });

  it("shows the saved auto-settle preference and preserves custom snooze", () => {
    expect(
      items({ autoSettleEnabled: false }).find((item) => item.id === "auto-settle")?.children,
    ).toEqual([
      { id: "auto-settle:enabled", label: "Follow settings", checked: false },
      { id: "auto-settle:disabled", label: "Never", checked: true },
    ]);
    expect(snoozeChildren(baseState.snoozePresets).map((item) => item.label)).toEqual([
      "In 1 hour (3:00 PM)",
      "Custom…",
    ]);
  });
});

describe("completion eligibility", () => {
  const run: ThreadRunSummary = {
    runId: RunId.make("run"),
    status: "completed",
    requestedAt: null,
    startedAt: null,
    completedAt: "2026-08-07T15:00:00Z",
    assistantMessageId: null,
  };
  it("accepts completed and failed runs with timestamps", () => {
    expect(canMarkLatestRunUnread({ latestRun: run, runtime: null })).toBe(true);
    expect(
      canMarkLatestRunUnread({ latestRun: run, runtime: null, source: { latestRunQuiet: true } }),
    ).toBe(false);
    expect(canMarkLatestRunUnread({ latestRun: { ...run, status: "failed" }, runtime: null })).toBe(
      true,
    );
  });
  it("rejects missing, cancelled, interrupted, running, or stale completions", () => {
    expect(canMarkLatestRunUnread({ latestRun: null, runtime: null })).toBe(false);
    expect(
      canMarkLatestRunUnread({ latestRun: { ...run, completedAt: null }, runtime: null }),
    ).toBe(false);
    for (const status of [
      "running",
      "queued",
      "waiting",
      "cancelled",
      "interrupted",
      "rolled_back",
    ] as const) {
      expect(canMarkLatestRunUnread({ latestRun: { ...run, status }, runtime: null })).toBe(false);
    }
    expect(
      canMarkLatestRunUnread({
        latestRun: run,
        runtime: {
          status: "running",
          activeRunId: RunId.make("other"),
          updatedAt: "2026-08-07T15:01:00Z",
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: null,
          lastError: null,
        },
      }),
    ).toBe(false);
  });
});

it("counts eligible rows per bulk action and keeps snooze all-or-none", () => {
  const selection = new Map([
    ["one:shared", { ...baseState, isPinned: true }],
    ["two:shared", { ...baseState, isSettled: true, isUnread: true }],
    [
      "one:busy",
      {
        ...baseState,
        canSettleNow: false,
        canSnoozeNow: false,
        canToggleRead: false,
        isRegeneratingTitle: true,
      },
    ],
    ["one:empty", { ...baseState, canToggleRead: false }],
    ["three:viewer", { ...baseState, canOperate: false }],
  ]);
  expect(bulkThreadActionTargets(selection)).toEqual({
    settle: ["one:shared", "one:empty"],
    unpin: ["one:shared"],
    markUnread: ["one:shared", "three:viewer"],
    regenerate: ["one:shared", "two:shared", "one:empty"],
    titleSupportedCount: 4,
    remove: ["one:shared", "two:shared", "one:busy", "one:empty"],
    canSnoozeAll: false,
  });
  selection.delete("one:busy");
  selection.delete("three:viewer");
  expect(bulkThreadActionTargets(selection).canSnoozeAll).toBe(true);
});

it.each(["sidebar", "palette", "header"] as const)(
  "offers only available captain actions in the %s",
  (surface) => {
    const allowed = (
      state: Partial<ThreadActionMenuState>,
      id: "make-captain" | "end-captain" | "leave-captain",
    ) =>
      hasEnabledThreadAction(buildThreadActionMenuItems({ ...baseState, surface, ...state }), id);
    expect(allowed({}, "make-captain")).toBe(false);
    expect(allowed({ captain: false }, "make-captain")).toBe(true);
    expect(allowed({ captain: true }, "end-captain")).toBe(true);
    expect(allowed({ captain: true, captainBusy: true }, "end-captain")).toBe(false);
    expect(allowed({ canLeaveCaptain: true }, "leave-captain")).toBe(true);
    expect(allowed({ canLeaveCaptain: true, canOperate: false }, "leave-captain")).toBe(false);
  },
);
