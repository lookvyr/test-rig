import { isListedThreadLineage } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ContextMenuItem, EnvironmentId, ThreadGroup } from "@t3tools/contracts";
import { needsThreadAttention } from "./Sidebar.logic";
import type { ThreadActionMenuId, ThreadActionState } from "./threadActionMenu.logic";

type Thread = EnvironmentThreadShell;

export interface GroupHeader {
  readonly heading: ThreadGroup;
  readonly count: number;
  readonly attention: number;
  readonly collapsed: boolean;
}

export type ShelfItem = Thread | GroupHeader;

export function groupable(thread: Thread, environmentId: EnvironmentId | null): boolean {
  return (
    thread.environmentId === environmentId &&
    thread.archivedAt === null &&
    !thread.sideOfThreadId &&
    isListedThreadLineage(thread.lineage)
  );
}

export function groupRoster(threads: readonly Thread[], environmentId: EnvironmentId | null) {
  const roster = new Map<string, Thread[]>();
  if (environmentId === null) return roster;
  for (const thread of threads) {
    if (!thread.group || !groupable(thread, environmentId)) continue;
    const list = roster.get(thread.group.id);
    if (list) list.push(thread);
    else roster.set(thread.group.id, [thread]);
  }
  return roster;
}

// Group within lifecycle sections. Keep each block at its leading member and
// urgent rows reachable even when the rest of the block is collapsed.
export function groupShelf(
  threads: readonly Thread[],
  environmentId: EnvironmentId | null,
  collapsed: ReadonlySet<string>,
): readonly ShelfItem[] {
  if (environmentId === null) return threads;
  const roster = groupRoster(threads, environmentId);
  if (!roster.size) return threads;
  const result: ShelfItem[] = [];
  for (const thread of threads) {
    if (thread.group == null || !groupable(thread, environmentId)) {
      result.push(thread);
      continue;
    }
    const group = thread.group;
    const members = roster.get(group.id);
    if (!members) continue;
    roster.delete(group.id);
    const urgent = members.filter(needsThreadAttention);
    const folded = collapsed.has(group.id);
    result.push({
      heading: group,
      count: members.length,
      attention: urgent.length,
      collapsed: folded,
    });
    result.push(...(folded ? urgent : members));
  }
  return result;
}

export function membershipMenu(
  threads: readonly Thread[],
  groups: ReadonlyMap<string, readonly Thread[]>,
): ContextMenuItem<ThreadActionMenuId> {
  const anyGrouped = threads.some((thread) => thread.group != null);
  const choices: ContextMenuItem<ThreadActionMenuId>[] = [
    { id: "group:new", label: "New group…", icon: "plus" },
  ];
  for (const group of [...groups.values()]
    .flatMap((members) => members[0]?.group ?? [])
    .toSorted((a, b) => a.name.localeCompare(b.name))) {
    const current = threads.every((member) => member.group?.id === group.id);
    choices.push({
      id: `group:move:${group.id}`,
      label: group.name,
      checked: current,
      disabled: current,
    });
  }
  if (anyGrouped)
    choices.push({
      id: "group:remove",
      label: threads.length === 1 ? "Remove from group" : "Remove from groups",
      separatorBefore: true,
    });
  const label = anyGrouped ? "Move to group" : "Add to group";
  return {
    id: "group",
    label: threads.length === 1 ? label : `${label} (${threads.length})`,
    icon: "folder",
    children: choices,
  };
}

export interface MembershipControls {
  readonly menu: (threads: readonly Thread[]) => ContextMenuItem<ThreadActionMenuId> | undefined;
  readonly run: (threads: readonly Thread[], id: string) => Promise<boolean>;
}

export type GroupAction = "pin" | "unpin" | "settle" | "unsettle" | "wake" | "snooze";
export function eligibleForGroupAction(action: GroupAction, state: ThreadActionState) {
  if (!state.canOperate) return false;
  switch (action) {
    case "pin":
      return state.supports.pinning && !state.isPinned && !state.isSettled && !state.isSnoozed;
    case "unpin":
      return state.supports.pinning && state.isPinned;
    case "settle":
      return (
        state.supports.settlement && state.canSettleNow && !state.isSettled && !state.isSnoozed
      );
    case "unsettle":
      return state.supports.settlement && state.isSettled;
    case "wake":
      return state.supports.snooze && state.isSnoozed;
    case "snooze":
      return state.supports.snooze && state.canSnoozeNow && !state.isSnoozed && !state.isSettled;
  }
}
