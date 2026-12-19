import {
  EnvironmentId,
  type ProjectId,
  ScheduledTaskId,
  scheduledTaskThreadMode,
  reportedScheduledRunStatus,
  type ScheduledTaskSendMode,
  type ScheduledTaskThreadMode,
  type ScheduledTaskUpsertInput,
  type ThreadId,
  type ScheduledTask,
  type ScheduledTaskSchedule,
  type ModelSelection,
  type RuntimeMode,
  type ProviderInteractionMode,
  type ServerSettings,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "@t3tools/contracts";

import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@t3tools/shared/projectSettings";
import type { ProviderInstanceEntry } from "../../providerInstances";

export function validateScheduledTasksSearch(raw: Record<string, unknown>) {
  return {
    ...(typeof raw.environmentId === "string" && raw.environmentId.trim()
      ? { environmentId: EnvironmentId.make(raw.environmentId) }
      : {}),
    ...(typeof raw.taskId === "string" && raw.taskId.trim()
      ? { taskId: ScheduledTaskId.make(raw.taskId) }
      : {}),
  };
}

type ScheduleMode = "fixed" | "once" | "interval";
export type WorkspaceMode = "root" | "worktree" | "existing_worktree";

export interface DraftState {
  readonly editingId: string | null;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly scheduleMode: ScheduleMode;
  readonly intervalMinutes: string;
  readonly timeOfDay: string;
  /** Local date and time as a `datetime-local` input value, such as 2026-11-02T15:00. */
  readonly runAt: string;
  /** The stored ISO run time, sent back unchanged when the field was not edited. */
  readonly savedRunAt: string;
  readonly weekdays: ReadonlySet<number>;
  readonly projectId: string;
  readonly threadId: string;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly sendMode: ScheduledTaskSendMode;
  readonly gateEnabled: boolean;
  readonly gateScript: string;
  readonly workspaceMode: WorkspaceMode;
  readonly baseRef: string;
  readonly branch: string;
  readonly startFromOrigin: boolean;
  readonly existingWorktreePath: string;
  readonly modelKey: string;
  readonly runtimeMode: RuntimeMode;
  /** Preserve the interaction mode on agent-created tasks. */
  readonly interactionMode: ProviderInteractionMode;
  /**
   * The task's original model selection. The picker only edits
   * `instanceId:model`; keeping the source object preserves provider options
   * (reasoning, temperature, …) when the model itself is left unchanged.
   */
  readonly baseModelSelection: ModelSelection | null;
}

/** Formats a date as a `datetime-local` input value in the browser's time zone. */
export function toDateTimeLocalValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The draft's schedule, or null when its one-time run is not a real local date and time. */
export function scheduleFromDraft(draft: DraftState): ScheduledTaskSchedule | null {
  if (draft.scheduleMode === "once") {
    if (draft.savedRunAt && toDateTimeLocalValue(new Date(draft.savedRunAt)) === draft.runAt)
      return { type: "once", runAt: draft.savedRunAt };
    const runAt = new Date(draft.runAt);
    // An invalid or empty value, or a time skipped by a daylight saving change,
    // reads back as a different value.
    if (Number.isNaN(runAt.getTime()) || toDateTimeLocalValue(runAt) !== draft.runAt) return null;
    return { type: "once", runAt: runAt.toISOString() };
  }
  if (draft.scheduleMode === "interval") {
    const everyMs = Math.round(Number(draft.intervalMinutes) * 60_000);
    return { type: "interval", everyMs };
  }
  const selectedEveryDay = draft.weekdays.size === 0 || draft.weekdays.size === 7;
  return {
    type: "fixed_time",
    timeOfDay: draft.timeOfDay,
    ...(selectedEveryDay ? {} : { weekdays: [...draft.weekdays].toSorted() }),
  };
}

export function taskToDraft(task: ScheduledTask): DraftState {
  const schedule = task.schedule;
  const weekdays =
    schedule.type === "fixed_time" && schedule.weekdays && schedule.weekdays.length > 0
      ? new Set(schedule.weekdays)
      : new Set([0, 1, 2, 3, 4, 5, 6]);
  return {
    editingId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    scheduleMode: schedule.type === "fixed_time" ? "fixed" : schedule.type,
    intervalMinutes:
      schedule.type === "interval" ? String(Math.max(1, schedule.everyMs / 60_000)) : "15",
    timeOfDay: schedule.type === "fixed_time" ? schedule.timeOfDay.padStart(5, "0") : "09:00",
    runAt: schedule.type === "once" ? toDateTimeLocalValue(new Date(schedule.runAt)) : "",
    savedRunAt: schedule.type === "once" ? schedule.runAt : "",
    weekdays,
    projectId: task.projectId,
    threadId: task.threadId ?? "",
    threadMode: scheduledTaskThreadMode(task),
    sendMode: task.sendMode ?? "queue",
    gateEnabled: task.gateScript !== undefined,
    gateScript: task.gateScript ?? "",
    workspaceMode: task.workspaceStrategy.type,
    branch: task.workspaceStrategy.branch ?? "",
    baseRef: task.workspaceStrategy.type === "worktree" ? task.workspaceStrategy.baseRef : "main",
    startFromOrigin:
      task.workspaceStrategy.type === "worktree"
        ? (task.workspaceStrategy.startFromOrigin ?? false)
        : true,
    existingWorktreePath:
      task.workspaceStrategy.type === "existing_worktree"
        ? task.workspaceStrategy.worktreePath
        : "",
    modelKey: `${task.modelSelection.instanceId}:${task.modelSelection.model}`,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
    baseModelSelection: task.modelSelection,
  };
}

export function deliveryFromDraft(
  draft: DraftState,
  saved: ScheduledTask | null,
  offersThreadModes: boolean,
  offersGateScripts: boolean,
): Pick<
  ScheduledTaskUpsertInput,
  "threadId" | "threadMode" | "unbindThread" | "freshSession" | "sendMode" | "gateScript"
> {
  const threadId =
    draft.threadMode !== "new_thread" && draft.threadId ? (draft.threadId as ThreadId) : null;
  const gateScript = draft.gateEnabled ? draft.gateScript.trim() : null;
  return {
    threadId,
    ...(offersThreadModes
      ? {
          threadMode: draft.threadMode,
          sendMode: draft.sendMode,
          ...(saved?.threadId != null && threadId === null ? { unbindThread: true } : {}),
        }
      : threadId !== null
        ? { freshSession: draft.threadMode === "fresh_session" }
        : {}),
    ...(offersGateScripts && gateScript !== (saved?.gateScript ?? null) ? { gateScript } : {}),
  };
}

export function scheduledTaskRunLabel(task: ScheduledTask): string | null {
  switch (reportedScheduledRunStatus(task)) {
    case "never":
      return null;
    case "failed":
      return "Failed";
    case "queued":
      return "Queued";
    case "running":
      return task.lastRunStatus === "running" ? "Dispatching" : "Running";
    case "succeeded":
      return task.lastRunInProgress === undefined ? "Sent" : "Completed";
  }
}

/** Use configured defaults before the catalog's advertised default model. */
export function scheduledTaskDefaultModel(
  settings: ServerSettings,
  project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | null,
  entries: readonly ProviderInstanceEntry[],
): ModelSelection | null {
  const available = entries.filter(
    (entry) =>
      entry.enabled &&
      entry.installed &&
      entry.isAvailable &&
      entry.snapshot.auth.status !== "unauthenticated",
  );
  const configured = resolveProjectSettings(settings, project?.id ?? null, project).settings
    .defaultModelSelection;
  // Folded projects keep their old model on the project record; it stays the last configured choice.
  const legacy = project?.defaultModelSelection ?? null;
  for (const selection of [configured, settings.defaultModelSelection, legacy]) {
    if (
      selection &&
      available.some(
        (entry) =>
          entry.instanceId === selection.instanceId &&
          entry.models.find((model) => model.slug === selection.model)?.isLegacy !== true,
      )
    )
      return selection;
  }
  const models = available.flatMap((entry) =>
    entry.models
      .filter((model) => !model.isLegacy)
      .map((model) => ({ instanceId: entry.instanceId, model })),
  );
  const fallback = models.find(({ model }) => model.isDefault) ?? models[0];
  return fallback ? { instanceId: fallback.instanceId, model: fallback.model.slug } : null;
}

/** Preserve branch names that are set by agent tools but not edited in this form. */
export function workspaceFromDraft(
  draft: DraftState,
): OrchestrationV2ThreadLaunchWorkspaceStrategy {
  const branch = draft.branch ? { branch: draft.branch } : {};
  switch (draft.workspaceMode) {
    case "root":
      return { type: "root", ...branch };
    case "existing_worktree":
      return {
        type: "existing_worktree",
        worktreePath: draft.existingWorktreePath.trim(),
        ...branch,
      };
    case "worktree":
      return {
        type: "worktree",
        baseRef: draft.baseRef.trim() || "main",
        startFromOrigin: draft.startFromOrigin,
        ...branch,
      };
  }
}

/** Saved tasks and explicitly chosen permissions keep their launch intent. */
export function scheduledTaskRuntimeMode(
  settings: ServerSettings,
  project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | null,
  draft: Pick<DraftState, "editingId" | "runtimeMode">,
  explicitlyChosen: boolean,
): RuntimeMode {
  return draft.editingId !== null || explicitlyChosen
    ? draft.runtimeMode
    : resolveProjectSettings(settings, project?.id ?? null, project).settings.defaultRuntimeMode;
}
