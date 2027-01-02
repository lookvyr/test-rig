import type { ContextMenuItem, KeybindingCommand } from "@t3tools/contracts";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";

export type ThreadActionMenuId =
  | "group"
  | "group:new"
  | `group:move:${string}`
  | "group:remove"
  | "find"
  | "project-settings"
  | "new-thread-on-branch"
  | "pin"
  | "unpin"
  | "settle"
  | "unsettle"
  | "auto-settle"
  | "auto-settle:enabled"
  | "auto-settle:disabled"
  | "snooze"
  | `snooze:${string}`
  | "unsnooze"
  | "leave-captain"
  | "make-captain"
  | "end-captain"
  | "captains"
  | `captain:${string}`
  | "rename"
  | "regenerate-title"
  | "mark-unread"
  | "mark-read"
  | "link-pr"
  | "copy"
  | "copy-thread-id"
  | "copy-path"
  | "copy-branch"
  | "archive"
  | "delete";

export const THREAD_ACTION_SHORTCUTS: Partial<Record<ThreadActionMenuId, KeybindingCommand>> = {
  find: "thread.find",
  pin: "thread.pin",
  unpin: "thread.pin",
  settle: "thread.settle",
  unsettle: "thread.settle",
  "regenerate-title": "thread.regenerateTitle",
  "mark-read": "thread.toggleRead",
  "mark-unread": "thread.toggleRead",
};

export interface ThreadActionState {
  readonly canOperate: boolean;
  readonly isPinned: boolean;
  readonly isSettled: boolean;
  readonly canSettleNow: boolean;
  readonly isSnoozed: boolean;
  readonly canSnoozeNow: boolean;
  readonly isRegeneratingTitle: boolean;
  readonly canToggleRead: boolean;
  readonly isUnread: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly autoSettleOptOut: boolean;
    readonly snooze: boolean;
    readonly pinning: boolean;
    readonly titleRegeneration: boolean;
    readonly github: boolean;
  };
}

export interface ThreadActionMenuState extends ThreadActionState {
  readonly surface: "sidebar" | "header" | "palette";
  readonly branch: string | null;
  readonly hasPath: boolean;
  readonly canRename: boolean;
  readonly canOpenProjectSettings: boolean;
  readonly autoSettleEnabled: boolean;
  readonly canArchive: boolean;
  readonly confirmsDelete: boolean;
  readonly captain?: boolean | undefined;
  readonly captainBusy?: boolean;
  readonly captainMove?: ContextMenuItem<ThreadActionMenuId> | null;
  readonly canLeaveCaptain?: boolean;
  readonly membership?: ContextMenuItem<ThreadActionMenuId> | undefined;
  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  /** Only the open thread may advertise commands that act on the current route. */
  readonly shortcutLabel?: (command: KeybindingCommand) => string | null;
}

type ThreadMenuItem = ContextMenuItem<ThreadActionMenuId>;

/** The local read marker is a watermark relative to the last visible completion. */
export function canMarkLatestRunUnread(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "runtime"> & {
    source?: Pick<EnvironmentThreadShell["source"], "latestRunQuiet">;
  },
): boolean {
  const run = thread.latestRun;
  return (
    thread.source?.latestRunQuiet !== true &&
    (run?.status === "completed" || run?.status === "failed") &&
    run.completedAt != null &&
    Number.isFinite(Date.parse(run.completedAt)) &&
    !threadRuntimeIsActive(thread.runtime)
  );
}

export function snoozeChildren(presets: ReadonlyArray<SnoozePreset>): ThreadMenuItem[] {
  return [
    ...presets.map((preset) => ({
      id: `snooze:${preset.id}` as const,
      label: preset.whenLabel ? `${preset.label} (${preset.whenLabel})` : preset.label,
    })),
    { id: "snooze:custom", label: "Custom…", separatorBefore: true },
  ];
}

/** Use identical permissions, checked states and shortcuts for every single-thread surface. */
export function buildThreadActionMenuItems(state: ThreadActionMenuState): ThreadMenuItem[] {
  const compact = state.surface === "sidebar";
  const groups: ThreadMenuItem[][] = [];
  const navigation: ThreadMenuItem[] = [];
  const status: ThreadMenuItem[] = [];
  const edit: ThreadMenuItem[] = [];
  const copy: ThreadMenuItem[] = [];
  const removal: ThreadMenuItem[] = [];
  groups.push(navigation, status, edit, copy, removal);
  const locked = !state.canOperate;

  if (!compact) navigation.push({ id: "find", label: "Find in thread", icon: "search" });
  if (state.supports.pinning) {
    status.push(
      state.isPinned
        ? {
            id: "unpin",
            label: compact ? "Unpin" : "Unpin thread",
            icon: "pin-off",
            disabled: locked,
          }
        : { id: "pin", label: compact ? "Pin" : "Pin thread", icon: "pin", disabled: locked },
    );
  }
  if (state.supports.snooze) {
    status.push(
      state.isSnoozed
        ? {
            id: "unsnooze",
            label: compact ? "Wake" : "Wake thread",
            icon: "clock",
            disabled: locked,
          }
        : {
            id: "snooze",
            label: "Snooze",
            icon: "clock",
            disabled: locked || !state.canSnoozeNow,
            children: snoozeChildren(state.snoozePresets),
          },
    );
  }
  if (state.supports.settlement) {
    status.push(
      state.isSettled
        ? {
            id: "unsettle",
            label: compact ? "Un-settle" : "Un-settle thread",
            icon: "circle-check",
            disabled: locked,
          }
        : {
            id: "settle",
            label: compact ? "Settle" : "Settle thread",
            icon: "circle-check",
            disabled: locked || !state.canSettleNow,
          },
    );
  }
  if (state.membership) status.push(state.membership);
  if (state.captainMove && !locked) status.push(state.captainMove);
  if (state.canLeaveCaptain)
    status.push({
      id: "leave-captain",
      label: "Remove from captain",
      icon: "ship-wheel",
      disabled: locked,
    });
  if (state.captain !== undefined) {
    status.push({
      id: state.captain ? "end-captain" : "make-captain",
      label: state.captain ? "Stop being captain" : "Make captain",
      icon: "ship-wheel",
      disabled: locked || !!state.captainBusy,
    });
  }
  if (state.canToggleRead) {
    status.push(
      state.isUnread
        ? { id: "mark-read", label: "Mark read", icon: "mail-open" }
        : { id: "mark-unread", label: "Mark unread", icon: "mail-open" },
    );
  }
  edit.push({
    id: "rename",
    label: compact ? "Rename…" : "Rename thread",
    icon: "pencil",
    disabled: locked || !state.canRename,
  });
  if (state.supports.titleRegeneration) {
    edit.push({
      id: "regenerate-title",
      label: state.isRegeneratingTitle ? "Regenerating…" : "Regenerate title",
      icon: "refresh-cw",
      disabled: locked || state.isRegeneratingTitle,
    });
  }
  if (!compact && state.supports.autoSettleOptOut) {
    edit.push({
      id: "auto-settle",
      label: "Auto-settle behavior",
      icon: "timer",
      disabled: locked,
      children: [
        { id: "auto-settle:enabled", label: "Follow settings", checked: state.autoSettleEnabled },
        { id: "auto-settle:disabled", label: "Never", checked: !state.autoSettleEnabled },
      ],
    });
  }
  if (state.branch) {
    (compact ? edit : navigation).push({
      id: "new-thread-on-branch",
      label: compact ? "New on branch" : `New thread on ${state.branch}`,
      icon: "message-square-plus",
      disabled: locked || !state.hasPath,
    });
  }
  if (state.supports.github)
    edit.push({ id: "link-pr", label: "Link PR", icon: "git-branch", disabled: locked });
  const children: ThreadMenuItem[] = [{ id: "copy-thread-id", label: "Thread ID", icon: "hash" }];
  if (state.branch) children.push({ id: "copy-branch", label: "Branch", icon: "git-branch" });
  if (state.hasPath) children.push({ id: "copy-path", label: "Path", icon: "folder" });
  copy.push({ id: "copy", label: "Copy", icon: "copy", children });
  if (!compact && state.canOpenProjectSettings) {
    copy.push({
      id: "project-settings",
      label: "Project settings",
      icon: "settings",
      disabled: locked,
    });
  }
  removal.push(
    {
      id: "archive",
      label: compact ? "Archive" : "Archive thread",
      icon: "archive",
      disabled: locked || !state.canArchive,
    },
    {
      id: "delete",
      label: state.confirmsDelete ? "Delete…" : "Delete",
      icon: "trash",
      destructive: true,
      disabled: locked,
    },
  );

  const result: ThreadMenuItem[] = [];
  for (const group of groups) {
    if (result.length > 0 && group[0]) group[0].separatorBefore = true;
    for (const item of group) {
      if (compact) delete item.icon;
      const command = THREAD_ACTION_SHORTCUTS[item.id];
      const detail = command && state.shortcutLabel?.(command);
      if (detail) item.detail = detail;
      result.push(item);
    }
  }
  return result;
}

/** Never dispatch a leaf under a disabled parent, even from a stale palette submenu. */
export function hasEnabledThreadAction(
  items: readonly ThreadMenuItem[],
  id: ThreadActionMenuId,
): boolean {
  return items.some(
    (item) =>
      !item.disabled &&
      !item.header &&
      (item.children ? hasEnabledThreadAction(item.children, id) : item.id === id),
  );
}

/** A selection is a snapshot of scoped keys. Revalidate only those offered at open. */
export function bulkThreadActionTargets(rows: ReadonlyMap<string, ThreadActionState>) {
  const settle: string[] = [];
  const unpin: string[] = [];
  const markUnread: string[] = [];
  const regenerate: string[] = [];
  const remove: string[] = [];
  let titleSupportedCount = 0;
  let canSnoozeAll = rows.size > 0;
  for (const [key, row] of rows) {
    if (row.canToggleRead && !row.isUnread) markUnread.push(key);
    if (!row.canOperate || !row.supports.snooze || !row.canSnoozeNow) canSnoozeAll = false;
    if (!row.canOperate) continue;
    remove.push(key);
    if (row.supports.settlement && !row.isSettled && row.canSettleNow) settle.push(key);
    if (row.supports.pinning && row.isPinned) unpin.push(key);
    if (row.supports.titleRegeneration) {
      titleSupportedCount++;
      if (!row.isRegeneratingTitle) regenerate.push(key);
    }
  }
  return { settle, unpin, markUnread, regenerate, titleSupportedCount, remove, canSnoozeAll };
}
