import type {
  OrchestrationV2CompactThreadShell,
  OrchestrationV2ShellHttpSnapshot,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ShellWireItem,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import type { Mutable } from "effect/Types";

// Changing a V1 default would silently change how deployed clients decode it.
// Keep new fields in the normal schema until both peers negotiate another version.
const defaults = {
  createdBy: "user",
  creationSource: "web",
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  forkedFrom: null,
  activeProviderThreadId: null,
  latestRunId: null,
  activeRunId: null,
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  latestUserMessageAt: null,
  hasActionableProposedPlan: false,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  deletedAt: null,
} as const satisfies Partial<OrchestrationV2ThreadShell>;
const defaultKeys = Object.keys(defaults) as Array<keyof typeof defaults>;

function compactThread(thread: OrchestrationV2ThreadShell): OrchestrationV2CompactThreadShell {
  const row: Mutable<OrchestrationV2CompactThreadShell> = { ...thread };
  for (const key of defaultKeys) {
    if (row[key] === defaults[key]) delete row[key];
  }
  if (row.providerInstanceId === row.modelSelection.instanceId) delete row.providerInstanceId;
  if (row.visibleItemCount === row.itemCount) delete row.visibleItemCount;
  const { lineage } = thread;
  if (
    lineage.rootThreadId === row.id &&
    lineage.parentThreadId === null &&
    lineage.relationshipToParent === null &&
    Object.keys(lineage).length === 3
  )
    delete row.lineage;
  return row;
}

function expandThread(row: OrchestrationV2CompactThreadShell): OrchestrationV2ThreadShell {
  return {
    ...defaults,
    ...row,
    providerInstanceId: row.providerInstanceId ?? row.modelSelection.instanceId,
    visibleItemCount: row.visibleItemCount ?? row.itemCount,
    lineage: row.lineage ?? {
      rootThreadId: row.id,
      parentThreadId: null,
      relationshipToParent: null,
    },
  };
}

type CompactSnapshot = Extract<
  OrchestrationV2ShellWireItem,
  { kind: "compact-snapshot-v1" }
>["snapshot"];

export function compactShellSnapshot(snapshot: OrchestrationV2ShellSnapshot): CompactSnapshot {
  return {
    ...snapshot,
    threads: snapshot.threads.map(compactThread),
    archivedThreads: snapshot.archivedThreads.map(compactThread),
  };
}

function expandSnapshot(snapshot: CompactSnapshot): OrchestrationV2ShellSnapshot {
  return {
    ...snapshot,
    threads: snapshot.threads.map(expandThread),
    archivedThreads: snapshot.archivedThreads.map(expandThread),
  };
}

export function expandShellHttpSnapshot(response: OrchestrationV2ShellHttpSnapshot) {
  return "compactShellV1" in response ? expandSnapshot(response.compactShellV1) : response;
}

export function compactShellItem(
  item: OrchestrationV2ShellStreamItem,
): OrchestrationV2ShellWireItem {
  switch (item.kind) {
    case "snapshot":
      return {
        ...item,
        kind: "compact-snapshot-v1",
        snapshot: compactShellSnapshot(item.snapshot),
      };
    case "thread.updated":
      return { ...item, kind: "compact-thread-v1", thread: compactThread(item.thread) };
    default:
      return item;
  }
}

export function expandShellItem(
  item: OrchestrationV2ShellWireItem,
): OrchestrationV2ShellStreamItem {
  switch (item.kind) {
    case "compact-snapshot-v1":
      return { ...item, kind: "snapshot", snapshot: expandSnapshot(item.snapshot) };
    case "compact-thread-v1":
      return { ...item, kind: "thread.updated", thread: expandThread(item.thread) };
    default:
      return item;
  }
}
