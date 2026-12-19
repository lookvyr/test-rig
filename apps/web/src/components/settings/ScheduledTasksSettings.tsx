import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { useAtomValue } from "@effect/atom-react";
import {
  Clock3Icon,
  ChevronDownIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ScheduledTask,
  ScheduledTaskId,
  ScheduledTaskSchedule,
  ScheduledTaskRunNowResult,
  ScheduledTaskThreadMode,
  ScheduledTaskUpsertInput,
  ThreadId,
} from "@t3tools/contracts";
import {
  AuthTerminalOperateScope,
  DEFAULT_RUNTIME_MODE,
  isListedThreadLineage,
  reportedScheduledRunStatus,
  scheduledTaskThreadMode,
  scheduledTaskEffectiveSendMode,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { runtimeModeOptionsFor } from "../chat/runtimeModeConfig";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { formatRelativeTime } from "../../timestampFormat";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import {
  useEnvironment,
  useEnvironments,
  usePrimaryEnvironment,
  type EnvironmentPresentation,
} from "../../state/environments";
import { projectEnvironment } from "../../state/projects";
import {
  useProjects,
  useQuietThreadShell,
  useThreadShellsForProjectRefs,
} from "../../state/entities";
import { useThreadSearch } from "../../state/queries";
import { useEnvironmentScope } from "../../state/session";
import { Link } from "@tanstack/react-router";
import { scopeThreadRef, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorktreeBaseBranchPicker } from "../WorktreeBaseBranchPicker";
import {
  deliveryFromDraft,
  scheduledTaskRunLabel,
  scheduledTaskDefaultModel,
  scheduledTaskRuntimeMode,
  scheduleFromDraft,
  taskToDraft,
  toDateTimeLocalValue,
  workspaceFromDraft,
  type DraftState,
  type WorkspaceMode,
} from "./scheduledTasksSettings.logic";
import { Label } from "../ui/label";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
} from "../ui/combobox";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "../ui/menu";
import { ToggleGroup, Toggle } from "../ui/toggle-group";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyMedia } from "../ui/empty";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  useRelativeTimeTick,
} from "./settingsLayout";

/** JS day-of-week (0 = Sunday) rendered Monday-first, matching how people read a week. */
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_SHORT = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;

const WORKSPACE_MODE_LABELS: Record<WorkspaceMode, string> = {
  worktree: "Create a new worktree",
  root: "Use the project checkout",
  existing_worktree: "Use a specific checkout",
};

const THREAD_MODE_LABELS: Record<ScheduledTaskThreadMode, string> = {
  new_thread: "New thread each run",
  continue: "Continue one thread",
  fresh_session: "Fresh sessions in one thread",
};

const PERMISSION_LABELS = {
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

const EMPTY_DRAFT: DraftState = {
  editingId: null,
  title: "",
  prompt: "",
  enabled: true,
  scheduleMode: "fixed",
  intervalMinutes: "15",
  timeOfDay: "09:00",
  runAt: "",
  savedRunAt: "",
  weekdays: new Set([1, 2, 3, 4, 5]),
  projectId: "",
  threadId: "",
  threadMode: "new_thread",
  sendMode: "queue",
  gateEnabled: false,
  gateScript: "",
  workspaceMode: "worktree",
  baseRef: "main",
  branch: "",
  startFromOrigin: true,
  existingWorktreePath: "",
  modelKey: "",
  runtimeMode: DEFAULT_RUNTIME_MODE,
  interactionMode: "default",
  baseModelSelection: null,
};

/** Labelled field: a caption sitting above its control. */
function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="flex items-baseline justify-between" htmlFor={htmlFor}>
        <span>{label}</span>
        {hint ? (
          <span className="font-normal text-2xs text-muted-foreground/80">{hint}</span>
        ) : null}
      </Label>
      {children}
    </div>
  );
}

function splitModelKey(value: string): ModelSelection | null {
  const index = value.indexOf(":");
  if (index <= 0 || index === value.length - 1) return null;
  return {
    instanceId: ProviderInstanceId.make(value.slice(0, index)),
    model: value.slice(index + 1),
  };
}

const ONCE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function scheduleLabel(schedule: ScheduledTaskSchedule): string {
  if (schedule.type === "once") return `Once, ${ONCE_FORMATTER.format(new Date(schedule.runAt))}`;
  if (schedule.type === "interval") {
    const minutes = schedule.everyMs / 60_000;
    return Number.isInteger(minutes)
      ? `Every ${minutes} min`
      : `Every ${Math.round(schedule.everyMs / 1000)} sec`;
  }
  const weekdays = schedule.weekdays ?? [];
  const days =
    weekdays.length === 0
      ? "Daily"
      : weekdays.length === 5 && weekdays.every((day) => day >= 1 && day <= 5)
        ? "Weekdays"
        : weekdays.map((day) => WEEKDAY_LABELS[day]).join(", ");
  return `${days} at ${schedule.timeOfDay}`;
}

/**
 * Human label for a run timestamp. `formatRelativeTime` only handles the
 * past, and `nextRunAt` is a future instant — render "in 5m" style labels
 * for upcoming runs instead of a misleading "just now".
 */
export function relativeLabel(value: string | null): string {
  if (!value) return "Not scheduled";
  const diffMs = new Date(value).getTime() - Date.now();
  if (diffMs <= 0) {
    const relative = formatRelativeTime(value);
    if (!relative) return "Not scheduled";
    return relative.suffix ? `${relative.value} ${relative.suffix}` : relative.value;
  }
  const minutes = Math.ceil(diffMs / 60_000);
  if (minutes < 2) return "in under a minute";
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  return `in ${Math.round(hours / 24)}d`;
}

function statusVariant(status: ReturnType<typeof reportedScheduledRunStatus>) {
  if (status === "failed") return "error";
  if (status === "succeeded") return "success";
  if (status === "running" || status === "queued") return "info";
  return "outline";
}

export function ScheduledTasksSettings(target: {
  readonly environmentId?: EnvironmentId;
  readonly taskId?: ScheduledTaskId | undefined;
}) {
  const { environments } = useEnvironments();
  const environment = usePrimaryEnvironment();
  const connectedEnvironments = environments.filter(
    (entry) => entry.connection.phase === "connected",
  );
  const [editor, setEditor] = useState<{
    environmentId: EnvironmentId;
    task: ScheduledTask | null;
  } | null>(null);
  const openForEdit = useCallback(
    (environmentId: EnvironmentId, task: ScheduledTask) => {
      setEditor({ environmentId, task });
    },
    [setEditor],
  );
  const defaultEnvironment =
    connectedEnvironments.find((entry) => entry.environmentId === environment?.environmentId) ??
    connectedEnvironments[0];
  return (
    <SettingsPageContainer>
      <SettingsSection
        id="scheduled-tasks"
        title="Scheduled tasks"
        headerAction={
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={!defaultEnvironment}
            onClick={() =>
              defaultEnvironment &&
              setEditor({ environmentId: defaultEnvironment.environmentId, task: null })
            }
          >
            <PlusIcon className="size-3" />
            New task
          </Button>
        }
      >
        <p className="px-4 text-sm text-muted-foreground">
          Tasks run while the server is running and the machine is awake. Status follows the latest
          run. A one-time task disappears after it succeeds at or after its scheduled time. Its
          thread stays available.
        </p>
        {environments.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Clock3Icon />
              </EmptyMedia>
              <EmptyTitle>No environments available</EmptyTitle>
              <EmptyDescription>Connect an environment to manage scheduled tasks.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="space-y-8">
            {environments.map((entry) => (
              <ScheduledTaskEnvironmentSection
                key={`${entry.environmentId}:${target.taskId ?? ""}`}
                environment={entry}
                taskId={
                  (target.environmentId ?? defaultEnvironment?.environmentId) ===
                  entry.environmentId
                    ? target.taskId
                    : undefined
                }
                onEdit={openForEdit}
              />
            ))}
          </div>
        )}
      </SettingsSection>
      {editor ? (
        <ScheduledTaskEditorDialog
          key={`${editor.environmentId}:${editor.task?.id ?? "new"}`}
          initialEnvironmentId={editor.environmentId}
          task={editor.task}
          onClose={() => setEditor(null)}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

function ScheduledTaskEnvironmentSection({
  environment,
  taskId,
  onEdit,
}: {
  readonly environment: EnvironmentPresentation;
  readonly taskId?: ScheduledTaskId | undefined;
  readonly onEdit: (environmentId: EnvironmentId, task: ScheduledTask) => void;
}) {
  const connected =
    environment.connection.phase === "connected" && environment.serverConfig !== null;
  const tasksQuery = useEnvironmentQuery(
    connected
      ? serverEnvironment.scheduledTasksLive({
          environmentId: environment.environmentId,
          input: {},
        })
      : null,
  );
  const tasks = tasksQuery.data?.tasks;
  const linkedTask = tasks?.find((task) => task.id === taskId);
  const openedLink = useRef(false);
  useEffect(() => {
    if (!openedLink.current && linkedTask) {
      openedLink.current = true;
      onEdit(environment.environmentId, linkedTask);
    }
  }, [environment.environmentId, linkedTask, onEdit]);
  useRelativeTimeTick(60_000);
  return (
    <SettingsSection title={environment.label}>
      {tasksQuery.data ? (
        <p className="px-4 text-xs text-muted-foreground">
          Times use the server timezone: {tasksQuery.data.timeZone}.
        </p>
      ) : null}
      {!connected ? (
        <SettingsRow
          title="Environment disconnected"
          description={`Reconnect ${environment.label} to view its scheduled tasks.`}
        />
      ) : tasksQuery.error ? (
        <SettingsRow title="Could not load scheduled tasks" description={tasksQuery.error} />
      ) : !tasks ? (
        <SettingsRow title="Loading scheduled tasks…" description="" role="status" />
      ) : (
        <>
          {taskId && !linkedTask ? (
            <SettingsRow
              title="Task unavailable"
              description="This task no longer exists."
              role="status"
            />
          ) : null}
          {tasks.length === 0 ? (
            <SettingsRow
              title="No scheduled tasks"
              description="Create a task to run a prompt on a schedule, with or without a project."
            />
          ) : (
            tasks.map((task) => (
              <ScheduledTaskRow
                key={task.id}
                environmentId={environment.environmentId}
                task={task}
                onEdit={() => onEdit(environment.environmentId, task)}
              />
            ))
          )}
        </>
      )}
    </SettingsSection>
  );
}

function ScheduledTaskRow({
  environmentId,
  task,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly onEdit: () => void;
}) {
  const projects = useProjects();
  const project = projects.find(
    (entry) => entry.environmentId === environmentId && entry.id === task.projectId,
  );
  const [busy, setBusy] = useState(false);
  const runLabel = scheduledTaskRunLabel(task);
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "scheduled task enabled",
  });
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run now",
  });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled task delete",
  });
  const act = async (action: "toggle" | "run" | "delete") => {
    if (busy) return;
    setBusy(true);
    const result =
      action === "toggle"
        ? await toggle({ environmentId, input: { id: task.id, enabled: !task.enabled } })
        : action === "run"
          ? await run({ environmentId, input: { id: task.id } })
          : await remove({ environmentId, input: { id: task.id } });
    setBusy(false);
    if (action === "run" && result._tag === "Success" && "task" in result.value) {
      const { task: dispatched, threadId }: ScheduledTaskRunNowResult = result.value;
      if (dispatched.lastRunStatus === "failed") {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not run scheduled task",
            description: dispatched.lastRunError ?? "The prompt could not be sent.",
          }),
        );
      } else if (threadId) {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: dispatched.lastRunQueued ? "Scheduled prompt queued" : "Scheduled prompt sent",
            description: (
              <ScheduledTaskThreadLink environmentId={environmentId} threadId={threadId} />
            ),
          }),
        );
      }
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not update scheduled task",
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };
  return (
    <SettingsRow
      title={task.title}
      description={<span className="line-clamp-2">{task.prompt}</span>}
      status={
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {project?.title ?? "Unavailable project"} · {scheduleLabel(task.schedule)} ·{" "}
            {task.enabled
              ? task.nextRunAt
                ? `Next run ${relativeLabel(task.nextRunAt)}`
                : "Not scheduled"
              : "Paused"}
          </span>
          {runLabel ? (
            <Badge variant={statusVariant(reportedScheduledRunStatus(task))}>{runLabel}</Badge>
          ) : null}
          {task.threadId !== null ? (
            <ScheduledTaskThreadLink environmentId={environmentId} threadId={task.threadId} />
          ) : null}
          {scheduledTaskThreadMode(task) === "fresh_session" ? (
            <Badge variant="outline">Fresh sessions</Badge>
          ) : task.threadId === null && scheduledTaskThreadMode(task) === "continue" ? (
            <Badge variant="outline">Dedicated thread</Badge>
          ) : null}
          {scheduledTaskEffectiveSendMode(task) === "auto" ? (
            <Badge variant="outline">Auto-steer</Badge>
          ) : null}
          {task.gateScript ? <Badge variant="outline">Shell check</Badge> : null}
          {task.lastRunError ? <span className="text-destructive">{task.lastRunError}</span> : null}
        </div>
      }
      control={
        <div className="flex items-center gap-2">
          <Switch
            checked={task.enabled}
            disabled={busy}
            aria-label={`Enable ${task.title}`}
            onCheckedChange={() => void act("toggle")}
          />
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={`Actions for ${task.title}`}
                />
              }
            >
              <MoreHorizontalIcon className="size-4" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={onEdit}>
                <PencilIcon />
                Edit
              </MenuItem>
              <MenuItem disabled={task.lastRunStatus === "running"} onClick={() => void act("run")}>
                <PlayIcon />
                Run now
              </MenuItem>
              <MenuSeparator />
              <MenuItem onClick={() => void act("delete")}>
                <Trash2Icon />
                Delete
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      }
    />
  );
}

function ScheduledTaskEditorDialog({
  initialEnvironmentId,
  task,
  onClose,
}: {
  readonly initialEnvironmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly onClose: () => void;
}) {
  const { environments } = useEnvironments();
  const connectedEnvironments = environments.filter(
    (entry) => entry.connection.phase === "connected",
  );
  const [environmentId, setEnvironmentId] = useState(initialEnvironmentId);
  const environment = useEnvironment(environmentId);
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const tasksQuery = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
  );
  const allProjects = useProjects();
  const projects = useMemo(
    () => allProjects.filter((project) => project.environmentId === environmentId),
    [allProjects, environmentId],
  );
  const settings = useEnvironmentSettings(environmentId);
  const capabilities = environment?.serverConfig?.environment.capabilities;
  const offersThreadModes = capabilities?.scheduledTaskThreadModes === true;
  const canEditGate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const offersGateScripts = capabilities?.scheduledTaskGateScripts === true && canEditGate;
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const ensureScratch = useAtomCommand(projectEnvironment.ensureScratch, { reportFailure: false });
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled task upsert",
  });
  const instanceEntries = useMemo(
    () =>
      sortProviderInstanceEntries(
        applyProviderInstanceSettings(deriveProviderInstanceEntries(providers), settings),
      ),
    [providers, settings],
  );
  const [draft, setDraft] = useState<DraftState>(() =>
    task
      ? taskToDraft(task)
      : {
          ...EMPTY_DRAFT,
          runtimeMode: settings.defaultRuntimeMode,
          projectId:
            projects[0]?.id ??
            (environment?.serverConfig?.scratchWorkspaceRoot ? "no-project" : ""),
          workspaceMode:
            !projects[0] ||
            isScratchProject(projects[0], environment?.serverConfig?.scratchWorkspaceRoot)
              ? "root"
              : "worktree",
        },
  );
  const [runtimeModeExplicit, setRuntimeModeExplicit] = useState(false);
  const [saving, setSaving] = useState(false);
  const submissionPending = useRef(false);
  const editingTaskMissing =
    draft.editingId !== null &&
    tasksQuery.data !== null &&
    !tasksQuery.data.tasks.some((entry) => entry.id === draft.editingId);
  const selectedProjectId = draft.projectId;
  const scratchWorkspaceRoot = environment?.serverConfig?.scratchWorkspaceRoot;
  const selectedProject = projects.find((project) =>
    selectedProjectId === "no-project"
      ? isScratchProject(project, scratchWorkspaceRoot)
      : project.id === selectedProjectId,
  );
  const runtimeMode = scheduledTaskRuntimeMode(
    settings,
    selectedProject ?? null,
    draft,
    runtimeModeExplicit,
  );
  const noProject =
    (selectedProjectId === "no-project" && scratchWorkspaceRoot !== undefined) ||
    Boolean(selectedProject && isScratchProject(selectedProject, scratchWorkspaceRoot));

  // The real model picker is keyed by a `${instanceId}:${model}` string, which
  // is exactly how the draft stores its selection.
  const firstInstance = instanceEntries[0];
  const activeSelection = draft.modelKey
    ? splitModelKey(draft.modelKey)
    : scheduledTaskDefaultModel(settings, selectedProject ?? null, instanceEntries);
  const activeInstanceId =
    activeSelection?.instanceId ?? firstInstance?.instanceId ?? ("" as ProviderInstanceId);
  const activeModel = activeSelection?.model ?? "";
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    activeInstanceId,
    activeModel,
  );

  const reportFailure = (title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: error instanceof Error ? error.message : String(error),
      }),
    );
  };

  const submit = async () => {
    if (
      submissionPending.current ||
      saving ||
      editingTaskMissing ||
      !connected ||
      tasksQuery.data === null
    )
      return;
    if (offersGateScripts && draft.gateEnabled && !draft.gateScript.trim()) {
      reportFailure("Shell check is empty", "Enter a command or turn off the shell check.");
      return;
    }
    const selection = activeSelection;
    if (
      !draft.title.trim() ||
      !draft.prompt.trim() ||
      (!noProject && !selectedProject) ||
      selection === null
    ) {
      reportFailure(
        "Scheduled task is incomplete",
        "Add a title, prompt, and model, and select an available project or No project.",
      );
      return;
    }
    const schedule = scheduleFromDraft(draft);
    if (schedule === null) {
      reportFailure("Invalid run time", "Pick a date and time that exists in your time zone.");
      return;
    }
    if (
      schedule.type === "interval" &&
      (!Number.isSafeInteger(schedule.everyMs) || schedule.everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS)
    ) {
      reportFailure("Invalid interval", "Enter an interval of at least one minute.");
      return;
    }
    if (schedule.type === "fixed_time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.timeOfDay)) {
      reportFailure("Invalid time", "Choose a time for the task to run.");
      return;
    }
    if (
      !draft.threadId &&
      draft.workspaceMode === "existing_worktree" &&
      !draft.existingWorktreePath.trim()
    ) {
      reportFailure("Checkout path is required", "Enter the path of the checkout to run in.");
      return;
    }
    // Keep the original selection object (with provider options) when the
    // picker still points at the same instance+model.
    const modelSelection =
      draft.baseModelSelection !== null &&
      draft.baseModelSelection.instanceId === selection.instanceId &&
      draft.baseModelSelection.model === selection.model
        ? draft.baseModelSelection
        : selection;
    // Lock before either RPC so first-use scratch creation cannot duplicate a submission.
    submissionPending.current = true;
    setSaving(true);
    let projectId = selectedProject?.id;
    if (!projectId && noProject) {
      const result = await ensureScratch({ environmentId, input: {} });
      if (result._tag === "Failure") {
        submissionPending.current = false;
        setSaving(false);
        if (!isAtomCommandInterrupted(result)) {
          reportFailure("Could not prepare No project", squashAtomCommandFailure(result));
        }
        return;
      }
      projectId = result.value.projectId;
    }
    const input: ScheduledTaskUpsertInput = {
      ...(draft.editingId ? { id: draft.editingId as ScheduledTaskId, requireExisting: true } : {}),
      title: draft.title.trim(),
      prompt: draft.prompt.trim(),
      enabled: draft.enabled,
      schedule,
      projectId: projectId as ProjectId,
      ...deliveryFromDraft(draft, task, offersThreadModes, offersGateScripts),
      workspaceStrategy: workspaceFromDraft(draft),
      modelSelection,
      runtimeMode,
      interactionMode: draft.interactionMode,
      creationSource: "web",
    };
    const result = await upsertTask({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") {
      submissionPending.current = false;
      if (!isAtomCommandInterrupted(result)) {
        reportFailure("Could not save scheduled task", squashAtomCommandFailure(result));
      }
      return;
    }
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{draft.editingId ? "Edit task" : "New task"}</DialogTitle>
          <DialogDescription>
            Run a prompt automatically — on an interval, at a fixed time, or once at a set date.
            {tasksQuery.data
              ? ` Repeating times use ${tasksQuery.data.timeZone} (server timezone); Once uses yours.`
              : ""}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <fieldset disabled={saving} className="space-y-5">
            {!connected ? (
              <p className="text-sm text-destructive">Reconnect this environment before saving.</p>
            ) : null}
            <Field label="Runs on" htmlFor="scheduled-task-environment">
              <Select
                value={environmentId}
                disabled={task !== null || saving}
                onValueChange={(id) => {
                  const next = connectedEnvironments.find((entry) => entry.environmentId === id);
                  if (!next) return;
                  setEnvironmentId(next.environmentId);
                  setDraft((current) => ({
                    ...current,
                    projectId: next.serverConfig?.scratchWorkspaceRoot
                      ? "no-project"
                      : (allProjects.find((project) => project.environmentId === next.environmentId)
                          ?.id ?? ""),
                    workspaceMode: "root",
                    threadId: "",
                    threadMode: "new_thread",
                    sendMode: "queue",
                    gateEnabled: false,
                    gateScript: "",
                    modelKey: "",
                    baseModelSelection: null,
                    runtimeMode: runtimeModeExplicit
                      ? current.runtimeMode
                      : (next.serverConfig?.settings.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE),
                    baseRef: "main",
                    branch: "",
                    startFromOrigin: true,
                    existingWorktreePath: "",
                  }));
                }}
              >
                <SelectTrigger id="scheduled-task-environment" size="sm">
                  <SelectValue>
                    <span className="flex items-center gap-2">
                      {environment?.label ?? "Unavailable environment"}
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {connectedEnvironments.map((entry) => (
                    <SelectItem key={entry.environmentId} value={entry.environmentId}>
                      {entry.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </Field>
            {tasksQuery.error ? (
              <p className="text-sm text-destructive" role="status">
                {tasksQuery.error}
              </p>
            ) : null}
            {editingTaskMissing ? (
              <p className="text-xs text-destructive" role="status">
                This scheduled task no longer exists.
              </p>
            ) : null}
            <Field label="Name" htmlFor="scheduled-task-title">
              <Input
                id="scheduled-task-title"
                placeholder="e.g. Check for Sentry issues"
                value={draft.title}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, title: event.target.value }))
                }
              />
            </Field>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Project" htmlFor="scheduled-task-project">
                <Select
                  disabled={!!draft.threadId}
                  value={noProject ? "no-project" : selectedProjectId}
                  onValueChange={(projectId) =>
                    setDraft((current) => ({
                      ...current,
                      projectId: projectId ?? "",
                      workspaceMode: projectId === "no-project" ? "root" : current.workspaceMode,
                      branch: "",
                      existingWorktreePath: "",
                    }))
                  }
                >
                  <SelectTrigger size="sm" id="scheduled-task-project">
                    <SelectValue placeholder="Select a project">
                      {noProject ? "No project" : selectedProject?.title}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {scratchWorkspaceRoot ? (
                      <SelectItem value="no-project">No project</SelectItem>
                    ) : null}
                    {projects
                      .filter((project) => !isScratchProject(project, scratchWorkspaceRoot))
                      .map((project) => (
                        <SelectItem key={project.id} value={project.id}>
                          {project.title}
                        </SelectItem>
                      ))}
                  </SelectPopup>
                </Select>
              </Field>

              {noProject && draft.workspaceMode === "root" ? (
                <Field label="Workspace">
                  <p className="text-sm text-muted-foreground">
                    {draft.threadId
                      ? "Use thread workspace"
                      : draft.threadMode === "new_thread"
                        ? "A separate folder for each run."
                        : "Create a folder on the first run."}
                  </p>
                </Field>
              ) : (
                <Field label="Workspace" htmlFor="scheduled-task-workspace">
                  <Select
                    disabled={!!draft.threadId}
                    value={draft.workspaceMode}
                    onValueChange={(value) =>
                      setDraft((current) => ({
                        ...current,
                        workspaceMode: value as WorkspaceMode,
                        branch: "",
                      }))
                    }
                  >
                    <SelectTrigger size="sm" id="scheduled-task-workspace">
                      <SelectValue>
                        {draft.threadId
                          ? "Use thread workspace"
                          : WORKSPACE_MODE_LABELS[draft.workspaceMode]}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {!noProject ? (
                        <SelectItem value="worktree">Create a new worktree</SelectItem>
                      ) : null}
                      <SelectItem value="root">
                        {noProject ? "A separate folder for each run" : "Use the project checkout"}
                      </SelectItem>
                      <SelectItem value="existing_worktree">Use a specific checkout</SelectItem>
                    </SelectPopup>
                  </Select>
                </Field>
              )}
            </div>

            {offersThreadModes ? (
              <div className="space-y-3">
                <Field label="Destination" htmlFor="scheduled-task-destination">
                  <Select
                    value={draft.threadMode}
                    onValueChange={(mode) => {
                      if (mode !== "new_thread" && mode !== "continue" && mode !== "fresh_session")
                        return;
                      setDraft((current) => ({
                        ...current,
                        threadMode: mode,
                        ...(mode === "new_thread" ? { threadId: "" } : {}),
                      }));
                    }}
                  >
                    <SelectTrigger size="sm" id="scheduled-task-destination">
                      <SelectValue>{THREAD_MODE_LABELS[draft.threadMode]}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {Object.entries(THREAD_MODE_LABELS).map(([mode, label]) => (
                        <SelectItem key={mode} value={mode}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  {draft.threadMode !== "new_thread" ? (
                    <DestinationThreadPicker
                      environmentId={environmentId}
                      projectId={selectedProject?.id}
                      threadId={draft.threadId ? (draft.threadId as ThreadId) : null}
                      onSelect={(threadId) => setDraft((current) => ({ ...current, threadId }))}
                    />
                  ) : null}
                  <p className="text-xs text-muted-foreground">
                    {draft.threadMode === "new_thread"
                      ? "Each run opens a separate conversation."
                      : draft.threadMode === "continue"
                        ? "Runs share conversation history and use the thread’s current model and permissions."
                        : "Runs share the thread and workspace. Each run starts without earlier conversation context."}
                  </p>
                </Field>
                {draft.threadMode === "continue" ? (
                  <Field label="When the thread is busy" htmlFor="scheduled-task-send-mode">
                    <Select
                      value={draft.sendMode}
                      onValueChange={(sendMode) => {
                        if (sendMode === "auto" || sendMode === "queue")
                          setDraft((current) => ({ ...current, sendMode }));
                      }}
                    >
                      <SelectTrigger id="scheduled-task-send-mode" size="sm">
                        <SelectValue>
                          {draft.sendMode === "auto"
                            ? "Steer when safe"
                            : "Queue for the next turn"}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="queue">Queue for the next turn</SelectItem>
                        <SelectItem value="auto">Steer when safe</SelectItem>
                      </SelectPopup>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      {draft.sendMode === "auto"
                        ? "Send during the current turn if the provider can accept it without interrupting tools. Otherwise, queue it."
                        : "Wait for the current turn to finish. Repeated check-ins won’t build up in the queue."}
                    </p>
                  </Field>
                ) : null}
              </div>
            ) : null}

            {!draft.threadId && draft.workspaceMode === "worktree" ? (
              <Field label="Base branch" htmlFor="scheduled-task-base-ref">
                <WorktreeBaseBranchPicker
                  key={`${environmentId}:${selectedProjectId}`}
                  id="scheduled-task-base-ref"
                  environmentId={environmentId}
                  cwd={selectedProject?.workspaceRoot ?? null}
                  value={draft.baseRef}
                  onValueChange={(baseRef) => setDraft((current) => ({ ...current, baseRef }))}
                  startFromOrigin={draft.startFromOrigin}
                  onStartFromOriginChange={(startFromOrigin) =>
                    setDraft((current) => ({ ...current, startFromOrigin }))
                  }
                  disabled={saving || !connected}
                />
              </Field>
            ) : null}
            {!draft.threadId && draft.workspaceMode === "existing_worktree" ? (
              <Field label="Checkout path" htmlFor="scheduled-task-checkout">
                <Input
                  id="scheduled-task-checkout"
                  value={draft.existingWorktreePath}
                  placeholder="/path/to/checkout"
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      existingWorktreePath: event.target.value,
                      branch: "",
                    }))
                  }
                />
              </Field>
            ) : null}

            <Field label="Prompt" htmlFor="scheduled-task-prompt">
              <Textarea
                id="scheduled-task-prompt"
                className="max-h-64 overflow-y-auto"
                placeholder="What should the agent do each time this runs?"
                value={draft.prompt}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, prompt: event.target.value }))
                }
              />
            </Field>

            {draft.threadId && offersThreadModes ? null : (
              <Field label="Model">
                <ProviderModelPicker
                  disabled={saving || !connected}
                  activeInstanceId={activeInstanceId}
                  model={activeModel}
                  lockedProvider={null}
                  instanceEntries={instanceEntries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  triggerClassName="w-full justify-between"
                  onInstanceModelChange={(instanceId, model) =>
                    setDraft((current) => ({ ...current, modelKey: `${instanceId}:${model}` }))
                  }
                />
              </Field>
            )}

            <Field label="Permissions" htmlFor="scheduled-task-permissions">
              <Select
                value={runtimeMode}
                disabled={!!draft.threadId}
                onValueChange={(value) => {
                  const next = runtimeModeOptionsFor(runtimeMode).find((mode) => mode === value);
                  if (next) {
                    setRuntimeModeExplicit(true);
                    setDraft((current) => ({ ...current, runtimeMode: next }));
                  }
                }}
              >
                <SelectTrigger id="scheduled-task-permissions" size="sm">
                  <SelectValue>
                    {draft.threadId ? "Use thread permissions" : PERMISSION_LABELS[runtimeMode]}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {runtimeModeOptionsFor(runtimeMode).map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {PERMISSION_LABELS[mode]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <p className="text-xs text-muted-foreground">
                {draft.threadId
                  ? "This task sends to its existing thread and uses that thread’s workspace and permissions."
                  : "Auto uses provider review. Full access skips it. Both modes still ask before built-in tools write to GitHub or change MCP servers."}
              </p>
            </Field>

            <div className="space-y-3">
              {task?.schedule.type === "interval" &&
              task.schedule.everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS ? (
                <p className="text-sm text-muted-foreground" role="status">
                  This task uses a legacy interval below one minute. Saving updates it to at least
                  one minute.
                </p>
              ) : null}
              <div className="flex items-center justify-between gap-2">
                <Label>Schedule</Label>
                <ToggleGroup
                  aria-label="Schedule type"
                  value={[draft.scheduleMode]}
                  onValueChange={(values) => {
                    const mode = values[0];
                    if (mode === "fixed" || mode === "once" || mode === "interval")
                      setDraft((current) => {
                        if (mode !== "once" || current.runAt)
                          return { ...current, scheduleMode: mode };
                        // Suggest the next whole hour on the local clock.
                        const suggested = new Date();
                        suggested.setHours(suggested.getHours() + 1, 0, 0, 0);
                        return {
                          ...current,
                          scheduleMode: mode,
                          runAt: toDateTimeLocalValue(suggested),
                        };
                      });
                  }}
                >
                  <Toggle value="fixed">At a time</Toggle>
                  <Toggle value="once">Once</Toggle>
                  <Toggle value="interval">Every interval</Toggle>
                </ToggleGroup>
              </div>

              {draft.scheduleMode === "fixed" ? (
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2">
                    <Label htmlFor="scheduled-task-time">Run at</Label>
                    <Input
                      type="time"
                      id="scheduled-task-time"
                      nativeInput
                      className="w-32"
                      value={draft.timeOfDay}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, timeOfDay: event.target.value }))
                      }
                    />
                    <span className="text-xs text-muted-foreground">on</span>
                  </div>
                  <ToggleGroup
                    multiple
                    variant="outline"
                    size="sm"
                    aria-label="Days to run"
                    value={[...draft.weekdays].map(String)}
                    onValueChange={(values) => {
                      if (values.length === 0) return;
                      setDraft((current) => ({
                        ...current,
                        weekdays: new Set(values.map(Number)),
                      }));
                    }}
                  >
                    {WEEKDAY_ORDER.map((day) => (
                      <Toggle key={day} value={String(day)} aria-label={WEEKDAY_LABELS[day]}>
                        {WEEKDAY_SHORT[day]}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </div>
              ) : draft.scheduleMode === "once" ? (
                <div className="flex items-center gap-2">
                  <Label htmlFor="scheduled-task-run-at">Run on</Label>
                  <Input
                    type="datetime-local"
                    id="scheduled-task-run-at"
                    nativeInput
                    className="w-56"
                    value={draft.runAt}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, runAt: event.target.value }))
                    }
                  />
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <Label htmlFor="scheduled-task-interval">Run every</Label>
                  <Input
                    type="number"
                    id="scheduled-task-interval"
                    nativeInput
                    min={1}
                    step="any"
                    className="w-24"
                    value={draft.intervalMinutes}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, intervalMinutes: event.target.value }))
                    }
                  />
                  <span className="text-xs text-muted-foreground">minutes</span>
                </div>
              )}
            </div>

            {offersGateScripts ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-4">
                  <Label htmlFor="scheduled-task-enable-gate">Run a shell check first</Label>
                  <Switch
                    id="scheduled-task-enable-gate"
                    checked={draft.gateEnabled}
                    onCheckedChange={(gateEnabled) =>
                      setDraft((current) => ({ ...current, gateEnabled }))
                    }
                  />
                </div>
                {draft.gateEnabled ? (
                  <Field label="Shell command" htmlFor="scheduled-task-gate">
                    <Textarea
                      id="scheduled-task-gate"
                      className="max-h-40 overflow-y-auto font-mono text-sm"
                      placeholder="Enter a trusted local command"
                      value={draft.gateScript}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, gateScript: event.target.value }))
                      }
                    />
                    <p className="text-xs text-muted-foreground">
                      This command runs unattended on {environment?.label ?? "the server"} in the
                      {draft.threadId
                        ? " thread workspace"
                        : draft.workspaceMode === "existing_worktree"
                          ? " selected checkout"
                          : " project folder"}
                      . Only use commands you trust. The agent runs if the command exits with code 0
                      within 60 seconds. Run now skips this check.
                    </p>
                  </Field>
                ) : null}
              </div>
            ) : null}

            {!offersThreadModes && draft.threadId ? (
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <Label htmlFor="scheduled-task-fresh-session">Fresh session each run</Label>
                  <p
                    id="scheduled-task-fresh-session-description"
                    className="text-sm text-muted-foreground"
                  >
                    Runs start without the thread&apos;s earlier context. Your own messages keep
                    their conversation.
                  </p>
                </div>
                <Switch
                  id="scheduled-task-fresh-session"
                  aria-describedby="scheduled-task-fresh-session-description"
                  checked={draft.threadMode === "fresh_session"}
                  onCheckedChange={(freshSession) =>
                    setDraft((current) => ({
                      ...current,
                      threadMode: freshSession ? "fresh_session" : "continue",
                    }))
                  }
                />
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <Label htmlFor="scheduled-task-enabled">Enabled</Label>
                <p
                  id="scheduled-task-enabled-description"
                  className="text-sm text-muted-foreground"
                >
                  Disabled tasks stay saved and only run when you choose Run now.
                </p>
              </div>
              <Switch
                id="scheduled-task-enabled"
                aria-describedby="scheduled-task-enabled-description"
                checked={draft.enabled}
                onCheckedChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
              />
            </div>
          </fieldset>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" disabled={saving} />}>
            Cancel
          </DialogClose>
          <Button
            size="sm"
            disabled={saving || editingTaskMissing || !connected || !tasksQuery.data}
            onClick={() => void submit()}
          >
            {draft.editingId ? "Save task" : "Create task"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const FIRST_RUN = "__dedicated_thread__";

function DestinationThreadPicker({
  environmentId,
  projectId,
  threadId,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | undefined;
  readonly threadId: ThreadId | null;
  readonly onSelect: (threadId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = useQuietThreadShell(threadId ? scopeThreadRef(environmentId, threadId) : null);
  const refs = useMemo(
    () => (open && projectId ? [scopeProjectRef(environmentId, projectId)] : []),
    [environmentId, projectId, open],
  );
  const shells = useThreadShellsForProjectRefs(refs);
  const search = useThreadSearch(open && projectId ? [environmentId] : [], query, {
    titlesOnly: true,
    ...(projectId ? { projectIdsByEnvironment: { [environmentId]: [projectId] } } : {}),
  });
  const rows = useMemo(() => {
    const term = query.trim().toLowerCase();
    const matches = shells
      .filter(
        (thread) =>
          thread.environmentId === environmentId &&
          thread.projectId === projectId &&
          thread.archivedAt === null &&
          thread.deletedAt === null &&
          isListedThreadLineage(thread.lineage) &&
          (!term ||
            thread.title.toLowerCase().includes(term) ||
            thread.id.toLowerCase().includes(term)),
      )
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 60)
      .map((thread) => ({ id: String(thread.id), title: thread.title || thread.id }));
    if (!term) matches.unshift({ id: FIRST_RUN, title: "Create a thread on first run" });
    return matches;
  }, [shells, environmentId, projectId, query]);
  const items = rows.map((row) => row.id);
  return (
    <Combobox
      items={items}
      filteredItems={items}
      filter={null}
      autoHighlight
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      value={threadId ?? FIRST_RUN}
      onValueChange={(next) => {
        if (next !== null) onSelect(next === FIRST_RUN ? "" : next);
        setOpen(false);
        setQuery("");
      }}
    >
      <ComboboxTrigger
        id="scheduled-task-destination-thread"
        aria-label="Destination thread"
        render={<Button variant="outline" size="sm" />}
        className="w-full justify-between"
      >
        <span className="truncate">
          {threadId === null ? "Create a thread on first run" : selected?.title || threadId}
        </span>
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </ComboboxTrigger>
      <ComboboxPopup align="start" className="w-80">
        <ComboboxInput
          aria-label="Search threads"
          placeholder="Search this project…"
          showTrigger={false}
          size="sm"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>{search.isPending ? "Searching…" : "No threads found."}</ComboboxEmpty>
        <ComboboxList className="max-h-72">
          {rows.map((row, index) => (
            <ComboboxItem key={row.id} index={index} value={row.id}>
              <span className="truncate">{row.title}</span>
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

function ScheduledTaskThreadLink({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const ref = scopeThreadRef(environmentId, threadId);
  const title = useQuietThreadShell(ref)?.title.trim();
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(ref)}
      className="max-w-64 truncate underline underline-offset-2 hover:text-foreground"
    >
      {title || "Open thread"}
    </Link>
  );
}
