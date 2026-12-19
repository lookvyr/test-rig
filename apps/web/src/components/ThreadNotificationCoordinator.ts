import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type { AnyRouter } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import type { AtomRegistry } from "effect/unstable/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { isWindowsPlatform } from "../lib/utils";
import {
  readSidebarProjectScopeKeys,
  resolveSidebarProjectScope,
  subscribeSidebarProjectScope,
} from "../hooks/useSidebarProjectScope";
import { selectProjectGroupingSettings } from "../logicalProject";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { environmentProjects } from "../state/projects";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { environmentShell } from "../state/shell";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
  threadNotificationTag,
  unlockNotificationAudio,
} from "../threadNotifications";
import { toastManager } from "./ui/toast";
import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  type ThreadNotificationKind,
  type ThreadNotificationObservation,
} from "./ThreadNotificationCoordinator.logic";

type Request = {
  readonly kind: NonNullable<OrchestrationV2ThreadShell["pendingRuntimeRequest"]>["kind"];
  readonly id: string;
} | null;
type Status = "approval" | "input" | "plan" | "failed" | "limited" | "completed";
const TITLES: Record<Status, string> = {
  approval: "Approval needed",
  input: "Input needed",
  plan: "Plan ready",
  failed: "Thread failed",
  limited: "Usage limit reached",
  completed: "Thread completed",
};

interface ObservedThread extends ThreadNotificationObservation {
  readonly source: OrchestrationV2ThreadShell;
  readonly childRequest: Request;
  readonly status: Status | null;
  readonly visitedAt: number;
  readonly snoozed: boolean;
}

const isLive = (thread: OrchestrationV2ThreadShell) =>
  thread.activityRunStatus !== undefined
    ? thread.activityRunStatus !== null
    : ["preparing", "starting", "running", "waiting"].includes(thread.status);

const pendingAction = (thread: OrchestrationV2ThreadShell) =>
  thread.pendingBackgroundTasks?.find(
    (task) => "needsUserAction" in task && task.needsUserAction === true,
  );

// The question reactor wakes a delegated child's parent in a later commit. Give it a
// chance to answer before asking the user. Older clients omit run times.
function awaitingParent(parent: OrchestrationV2ThreadShell, askedAt: DateTime.Utc) {
  if (parent.status === "queued") return true;
  if (parent.latestRunRequestedAt === undefined) return false;
  const since = DateTime.toEpochMillis(askedAt);
  if (parent.latestRunRequestedAt && DateTime.toEpochMillis(parent.latestRunRequestedAt) >= since)
    return false;
  const stopped = parent.status === "interrupted" || parent.status === "cancelled";
  return !(
    stopped &&
    parent.latestRunCompletedAt &&
    DateTime.toEpochMillis(parent.latestRunCompletedAt) >= since
  );
}

/** Roll hidden children up to the nearest visible parent, including a fork or side chat. */
function childRequests(rows: ReadonlyArray<OrchestrationV2ThreadShell>) {
  const requests = new Map<ThreadId, NonNullable<Request>>();
  let byId: Map<ThreadId, OrchestrationV2ThreadShell> | undefined;
  for (const row of rows) {
    if (
      isListedThreadLineage(row.lineage) ||
      row.archivedAt ||
      row.deletedAt ||
      isProviderNativeSubagentThread(row)
    )
      continue;
    const pending = row.pendingRuntimeRequest;
    const action = pendingAction(row);
    const direct = row.lineage.sideChat === true;
    const request: Request =
      pending && pending.kind !== "auth_refresh" && (direct || isLive(row))
        ? pending
        : action
          ? { kind: "user_input", id: action.taskId }
          : null;
    if (!request) continue;
    byId ??= new Map(rows.map((thread) => [thread.id, thread]));
    const question = !direct && !action && pending?.kind === "user_input" ? pending : null;
    const seen = new Set<ThreadId>([row.id]);
    let id = row.lineage.parentThreadId;
    while (id !== null && !seen.has(id)) {
      const parent = byId.get(id);
      if (!parent || parent.archivedAt || parent.deletedAt) break;
      if (
        question &&
        (isLive(parent) ||
          (id === row.lineage.parentThreadId && awaitingParent(parent, question.createdAt)))
      )
        break;
      if (isListedThreadLineage(parent.lineage)) {
        const current = requests.get(id);
        // An approval always requires a person, so it comes before an unanswered question.
        if (!current || (current.kind === "user_input" && request.kind !== "user_input"))
          requests.set(id, request);
        break;
      }
      seen.add(id);
      id = parent.lineage.parentThreadId;
    }
  }
  return requests;
}

function readThread(
  environmentId: EnvironmentId,
  source: OrchestrationV2ThreadShell,
  childRequest: Request,
  prior: ObservedThread | undefined,
  now: number,
): ObservedThread {
  const thread = presentThreadShell(environmentId, source);
  const request = source.pendingRuntimeRequest ?? childRequest;
  const idle = source.activeRunId === null && source.latestRunId !== null;
  const finished = idle && (source.status === "completed" || source.status === "idle");
  // A monitor can send a wake for every line. Only report the final wake. A PR
  // watch retains its normal Test Rig Working status while it is active.
  const monitorWake =
    source.latestRunBackgroundWake === true &&
    thread.pendingBackgroundTasks.some(
      (task) => task.kind === "monitor" && !task.taskId.startsWith("pull-request-watch:"),
    );
  const waiting = backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks) || monitorWake;
  const action = pendingAction(source);
  const status: Status | null = request
    ? request.kind === "user_input" || request.kind === "auth_refresh"
      ? "input"
      : "approval"
    : source.status === "failed"
      ? source.lastErrorClass === "usage_limit"
        ? "limited"
        : "failed"
      : action
        ? "input"
        : finished && source.hasActionableProposedPlan && source.interactionMode === "plan"
          ? "plan"
          : finished && !waiting
            ? "completed"
            : null;
  const requestId = request?.id ?? (status === "input" ? action?.taskId : null) ?? null;
  const attention =
    status !== null && status !== "completed"
      ? `${status}:${requestId ?? source.latestRunId}`
      : null;
  const completion = Date.parse(thread.latestRun?.completedAt ?? "");
  // A legacy server can omit completion times. Remember the first one so a title edit
  // after completion cannot manufacture a second alert for the same run.
  const completedAt =
    status !== "completed"
      ? null
      : prior?.source.latestRunId === source.latestRunId && prior.completedAt !== null
        ? prior.completedAt
        : Number.isFinite(completion)
          ? completion
          : null;
  return {
    source,
    childRequest,
    status,
    requestId,
    attention,
    completedAt,
    visitedAt: thread.lastVisitedAt ? Date.parse(thread.lastVisitedAt) : -Infinity,
    settled: status === "completed",
    snoozed: isSnoozedForNotification(thread, completedAt, now),
    backgroundWake: source.latestRunBackgroundWake === true,
  };
}

interface Watch {
  readonly closeOutsideScope: () => void;
  readonly close: () => void;
}

type ToastId = ReturnType<typeof toastManager.add>;

/** Observe existing live snapshots only while this device has an alert preference enabled. */
export function startThreadNotifications(registry: AtomRegistry.AtomRegistry, router: AnyRouter) {
  const watches = new Map<EnvironmentId, Watch>();
  const pending = new Map<string, Notification>();
  const toasts = new Map<string, ToastId>();
  let sequence = 0;
  let scopedProjects: ReadonlySet<string> | null = null;
  const inScope = (environmentId: EnvironmentId, state: ObservedThread) =>
    scopedProjects === null ||
    scopedProjects.has(scopedProjectKey({ environmentId, projectId: state.source.projectId }));
  const focused = () => document.visibilityState === "visible" && document.hasFocus();
  const currentKey = () => {
    const { environmentId, threadId } = (router.state.matches.at(-1)?.params ?? {}) as {
      environmentId?: EnvironmentId;
      threadId?: ThreadId;
    };
    return environmentId && threadId ? threadKey({ environmentId, threadId }) : null;
  };

  const closeToast = (key: string) => {
    const id = toasts.get(key);
    if (id !== undefined) {
      toasts.delete(key);
      toastManager.close(id);
    }
  };
  const closeSystem = (key: string) => {
    const notification = pending.get(key);
    if (!notification) return;
    pending.delete(key);
    notification.close();
    setNotificationBadge(pending.size);
  };
  const clearPending = () => {
    if (!pending.size) return;
    for (const notification of pending.values()) notification.close();
    pending.clear();
    setNotificationBadge(0);
  };
  const close = (key: string) => {
    closeToast(key);
    closeSystem(key);
  };
  const closeViewed = () => {
    if (!focused()) return;
    clearPending();
    const key = currentKey();
    if (key) closeToast(key);
  };

  const present = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    state: ObservedThread,
    kind: ThreadNotificationKind,
  ) => {
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    if (state.status === null || !inScope(environmentId, state)) return;
    const title = TITLES[state.status];
    const params = { environmentId, threadId };
    const key = threadKey(params);
    const open = () => {
      close(key);
      window.focus();
      void window.desktopBridge?.revealWindow?.().catch(() => undefined);
      void router.navigate({ to: "/$environmentId/$threadId", params });
    };
    if (hasNotificationSound(notificationMode)) {
      void playNotificationSound(kind, () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    if (focused()) {
      if (!inAppNotificationsEnabled || currentKey() === key) return;
      closeToast(key);
      const id: ToastId = toastManager.add({
        type: kind === "completion" ? "success" : state.status === "failed" ? "error" : "warning",
        title,
        description: state.source.title,
        data: { hideCopyButton: true },
        actionProps: { children: "Open thread", onClick: open },
        onRemove: () => {
          if (toasts.get(key) === id) toasts.delete(key);
        },
      });
      toasts.set(key, id);
      return;
    }
    if (
      !hasDesktopNotifications(notificationMode) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    const windows = isWindowsPlatform(navigator.platform);
    const tag = threadNotificationTag(environmentId, threadId);
    try {
      closeSystem(key);
      const notification = new Notification(title, {
        body: state.source.title,
        tag: windows ? `${tag}-${++sequence}` : tag,
        silent: true,
        requireInteraction: kind === "completion" && windows,
      });
      pending.set(key, notification);
      setNotificationBadge(pending.size);
      notification.addEventListener("click", open);
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const watch = (environmentId: EnvironmentId): Watch => {
    let previous = new Map<ThreadId, ObservedThread>();
    let live: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
    const gate = createThreadNotificationGate<ThreadId>((id, kind) => {
      const state = previous.get(id);
      if (live && state) present(environmentId, id, state, kind);
    });
    const unsubscribe = registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        if (shell.status !== "live" || Option.isNone(shell.snapshot)) {
          live = null;
          gate.pause();
          return;
        }
        const rows = shell.snapshot.value.threads;
        if (rows === live) return;
        const resumed = live === null;
        live = rows;
        const children = childRequests(rows);
        const next = new Map<ThreadId, ObservedThread>();
        const changed: Array<[ObservedThread | undefined, ObservedThread]> = [];
        const now = Date.now();
        for (const row of rows) {
          if (!isListedThreadLineage(row.lineage) || row.deletedAt !== null) continue;
          const prior = previous.get(row.id);
          const childRequest = children.get(row.id) ?? null;
          if (
            !resumed &&
            prior?.source === row &&
            prior.childRequest?.id === childRequest?.id &&
            prior.childRequest?.kind === childRequest?.kind
          ) {
            next.set(row.id, prior);
            continue;
          }
          const state = readThread(environmentId, row, childRequest, prior, now);
          next.set(row.id, state);
          changed.push([prior, state]);
          if (
            row.archivedAt !== null ||
            !inScope(environmentId, state) ||
            (prior && state.visitedAt > prior.visitedAt)
          )
            close(threadKey({ environmentId, threadId: row.id }));
        }
        for (const id of previous.keys())
          if (!next.has(id)) close(threadKey({ environmentId, threadId: id }));
        previous = next;
        gate.retain(new Set(next.keys()));
        for (const [prior, state] of changed) {
          gate.observe(state.source.id, prior, state, {
            archived: state.source.archivedAt !== null,
            snoozed: state.snoozed,
            // Interrupted, rolled-back and cancelled runs never reach the completed state.
            quiet:
              !inScope(environmentId, state) ||
              state.source.latestRunStopRequested === true ||
              state.source.latestRunQuiet === true ||
              state.source.status === "interrupted" ||
              state.source.status === "cancelled" ||
              state.source.status === "rolled_back",
          });
        }
      },
      { immediate: true },
    );
    return {
      closeOutsideScope: () => {
        for (const [threadId, state] of previous) {
          if (!inScope(environmentId, state)) close(threadKey({ environmentId, threadId }));
        }
      },
      close: () => {
        unsubscribe();
        gate.clear();
        for (const id of previous.keys()) close(threadKey({ environmentId, threadId: id }));
        previous.clear();
      },
    };
  };

  let scopeKeys: readonly string[] = [];
  let stopProjectWatch: (() => void) | undefined;
  const syncProjects = () => {
    const groups = buildSidebarProjectSnapshots({
      projects: registry.get(environmentProjects.projectsAtom),
      settings: selectProjectGroupingSettings(getClientSettings()),
      primaryEnvironmentId: registry.get(primaryEnvironmentIdAtom),
      resolveEnvironmentLabel: () => null,
    });
    scopedProjects = resolveSidebarProjectScope(groups, scopeKeys).scopedProjectKeys;
    if (scopedProjects) for (const watch of watches.values()) watch.closeOutsideScope();
  };
  const syncScope = () => {
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    scopeKeys =
      notificationMode === "off" && !inAppNotificationsEnabled ? [] : readSidebarProjectScopeKeys();
    if (scopeKeys.length === 0) {
      stopProjectWatch?.();
      stopProjectWatch = undefined;
      scopedProjects = null;
      return;
    }
    if (!stopProjectWatch) {
      const stopProjects = registry.subscribe(environmentProjects.projectsAtom, syncProjects);
      const stopPrimary = registry.subscribe(primaryEnvironmentIdAtom, syncProjects);
      stopProjectWatch = () => {
        stopProjects();
        stopPrimary();
      };
    }
    syncProjects();
  };
  const syncWatches = () => {
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    const enabled = notificationMode !== "off" || inAppNotificationsEnabled;
    const ids = new Set(
      enabled ? enabledEnvironmentIds(registry.get(environmentCatalog.catalogValueAtom)) : [],
    );
    for (const [id, watch] of watches) {
      if (ids.has(id)) continue;
      watch.close();
      watches.delete(id);
    }
    for (const id of ids) if (!watches.has(id)) watches.set(id, watch(id));
  };
  const stopAudioListeners = () => {
    document.removeEventListener("pointerdown", unlockNotificationAudio);
    document.removeEventListener("keydown", unlockNotificationAudio);
  };
  const syncOptions = () => {
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    if (!hasDesktopNotifications(notificationMode)) clearPending();
    if (!inAppNotificationsEnabled) for (const key of toasts.keys()) closeToast(key);
    stopAudioListeners();
    if (hasNotificationSound(notificationMode)) {
      if (window.desktopBridge) unlockNotificationAudio();
      document.addEventListener("pointerdown", unlockNotificationAudio);
      document.addEventListener("keydown", unlockNotificationAudio);
    }
    syncScope();
    syncWatches();
  };
  const unsubscribeScope = subscribeSidebarProjectScope(syncScope);
  const unsubscribeSettings = subscribeClientSettings(syncOptions);
  const unsubscribeEnvironments = registry.subscribe(
    environmentCatalog.catalogValueAtom,
    syncWatches,
  );
  const unsubscribeRoute = router.subscribe("onResolved", closeViewed);
  const unsubscribeBadge = window.desktopBridge?.onNotificationBadgeClear?.(clearPending);
  window.addEventListener("focus", closeViewed);
  document.addEventListener("visibilitychange", closeViewed);
  syncOptions();
  return () => {
    unsubscribeSettings();
    unsubscribeScope();
    stopProjectWatch?.();
    unsubscribeEnvironments();
    unsubscribeRoute();
    unsubscribeBadge?.();
    clearPending();
    window.removeEventListener("focus", closeViewed);
    document.removeEventListener("visibilitychange", closeViewed);
    stopAudioListeners();
    for (const watch of watches.values()) watch.close();
    watches.clear();
  };
}
