import type {
  RunId,
  OrchestrationV2AppThread,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RestartCancelledBackgroundWork,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  OrchestrationV2RunAttempt,
  OrchestrationV2Subagent,
  ThreadPullRequestLink,
} from "@t3tools/contracts";

import { isDeliveredProviderTurn, latestProviderTurnForAttempt } from "@t3tools/contracts";
import { runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";

type Attempt = Pick<OrchestrationV2RunAttempt, "id" | "runId">;
type Work = OrchestrationV2RestartCancelledBackgroundWork;

const MAX_LABEL_LENGTH = 160;

function compactLabel(value: unknown, maxLength = MAX_LABEL_LENGTH): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replaceAll(/\s+/g, " ").trim();
  if (text.length === 0) return undefined;
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function labelWithId(name: unknown, fallback: string, suffix: string): string {
  const budget = MAX_LABEL_LENGTH - suffix.length;
  if (budget < 2) return compactLabel(`${fallback}${suffix}`) ?? fallback;
  return `${compactLabel(name, budget) ?? compactLabel(fallback, budget)}${suffix}`;
}

/** Describes a background-capable turn item that restart recovery cancels. */
export function cancelledTurnItemWork(
  item: OrchestrationV2TurnItem,
  resumeId?: string,
): Work | undefined {
  const owner = item.runId === null ? {} : { runId: item.runId };
  switch (item.type) {
    case "subagent": {
      const nativeId =
        item.origin === "provider_native" ? (resumeId ?? item.nativeItemRef?.nativeId) : undefined;
      return {
        kind: "subagent",
        label: labelWithId(
          compactLabel(item.title) === undefined ? item.prompt : item.title,
          "subagent",
          nativeId == null ? "" : ` (id ${nativeId})`,
        ),
        id: item.id,
        ...owner,
      };
    }
    case "command_execution":
      return {
        kind: "shell",
        label: compactLabel(item.input) ?? compactLabel(item.title) ?? "background command",
        id: item.id,
        ...owner,
      };
    case "dynamic_tool": {
      const monitor =
        item.input !== null &&
        typeof item.input === "object" &&
        Reflect.get(item.input, "persistent") === true;
      return {
        kind: monitor ? "monitor" : "task",
        label: compactLabel(item.title) ?? compactLabel(item.toolName) ?? "background tool",
        id: item.id,
        ...owner,
      };
    }
    default:
      return undefined;
  }
}

/**
 * The provider thread waiting on an item's work. A native subagent can run on
 * its own child provider thread (Codex), but the turn that started it awaits it.
 */
export function awaitingProviderThreadId(
  item: OrchestrationV2TurnItem,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "providerThreadId">>,
): OrchestrationV2Run["providerThreadId"] | undefined {
  const runProviderThreadId = runs.find((run) => run.id === item.runId)?.providerThreadId;
  return item.type === "subagent" && item.origin === "provider_native"
    ? (runProviderThreadId ?? item.providerThreadId)
    : (item.providerThreadId ?? runProviderThreadId);
}

function restartWorkKind(task: OrchestrationV2PendingBackgroundTask): Work["kind"] {
  switch (task.kind) {
    case "command":
      return "shell";
    case "subagent":
      return "subagent";
    case "monitor":
      return "monitor";
    case "background_task":
      return "task";
    default:
      task satisfies never;
      return "task";
  }
}

/** Describes a provider-reported background task (the provider-thread roster). */
export function cancelledRosterTaskWork(task: OrchestrationV2PendingBackgroundTask): Work {
  const owner = task.runId === undefined ? {} : { runId: task.runId };
  if (task.parentTaskId !== undefined) {
    return {
      kind: "subagent",
      label: labelWithId(task.description, "background task", ` (subagent ${task.parentTaskId})`),
      id: task.parentTaskId,
      ...owner,
    };
  }
  const kind = restartWorkKind(task);
  const description = compactLabel(task.description);
  return {
    kind,
    label:
      compactLabel(
        description === undefined ? task.taskId : `${description} (id ${task.taskId})`,
      ) ?? "background task",
    id: task.taskId,
    ...(task.awaited === true ? { awaited: true as const } : {}),
    ...owner,
  };
}

const MAX_NOTE_ENTRIES = 10;

/**
 * Provider-facing text for work the model still expects to hear back from.
 * Bounded (entries and label length) so it cannot crowd out the turn's context.
 */
export function restartCancelledBackgroundWorkNote(work: ReadonlyArray<Work>): string {
  const omitted = work.length - MAX_NOTE_ENTRIES;
  return [
    "Note: the T3 server restarted, and this background work was cancelled before it finished. It will not report back on its own, so resume or restart what you still need and wait for its result:",
    ...work.slice(0, MAX_NOTE_ENTRIES).map((entry) => `- ${entry.kind}: ${entry.label}`),
    ...(omitted > 0 ? [`- and ${omitted} more`] : []),
  ].join("\n");
}

/** The run's delegated tasks may include ones a Stop interrupted. */
function cohortWasStopped(run: Pick<OrchestrationV2Run, "delegatedCompletion">): boolean {
  return (
    run.delegatedCompletion?.disposition === "stopped" ||
    run.delegatedCompletion?.reopenedAfterStop === true
  );
}

/** Runs on this provider thread whose Stop may have interrupted delegated tasks; a rewind erases them. */
export function stoppedRunIdsOnProviderThread(
  runs: ReadonlyArray<OrchestrationV2Run>,
  providerThreadId: OrchestrationV2Run["providerThreadId"],
): ReadonlyArray<OrchestrationV2Run["id"]> {
  return runs
    .filter(
      (run) =>
        run.providerThreadId === providerThreadId &&
        run.status !== "rolled_back" &&
        cohortWasStopped(run),
    )
    .map((run) => run.id);
}

function lastCompletedTurnRequestMs(input: {
  readonly providerThreadId: OrchestrationV2Run["providerThreadId"];
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly providerTurns: ReadonlyArray<Pick<ProviderTurnState, "runAttemptId" | "status">>;
  readonly attempts: ReadonlyArray<Attempt>;
  readonly compactionMessageIds: ReadonlySet<string>;
}): number {
  const completedAttemptIds = new Set(
    input.providerTurns
      .filter((turn) => turn.status === "completed")
      .map((turn) => turn.runAttemptId),
  );
  const completedRunIds = new Set<OrchestrationV2Run["id"]>();
  for (const attempt of input.attempts) {
    if (completedAttemptIds.has(attempt.id)) completedRunIds.add(attempt.runId);
  }
  let lastToldRequest = Number.NEGATIVE_INFINITY;
  for (const run of input.runs) {
    if (
      run.providerThreadId === input.providerThreadId &&
      run.status !== "rolled_back" &&
      !input.compactionMessageIds.has(run.userMessageId) &&
      completedRunIds.has(run.id)
    ) {
      lastToldRequest = Math.max(lastToldRequest, DateTime.toEpochMillis(run.requestedAt));
    }
  }
  return lastToldRequest;
}

/**
 * Delegated tasks a Stop on this provider thread interrupted, until a turn requested after they
 * ended completes. A run's turn start reads tasks after its request, but can record startedAt
 * later. A fresh context starts a new provider thread, so it never inherits the note.
 */
export function pendingStoppedDelegatedTasks(input: {
  readonly providerThreadId: OrchestrationV2Run["providerThreadId"];
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly providerTurns: ReadonlyArray<Pick<ProviderTurnState, "runAttemptId" | "status">>;
  readonly attempts: ReadonlyArray<Attempt>;
  readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
  readonly compactionMessageIds: ReadonlySet<string>;
}): ReadonlyArray<OrchestrationV2Subagent> {
  const stoppedRunIds = new Set(stoppedRunIdsOnProviderThread(input.runs, input.providerThreadId));
  if (stoppedRunIds.size === 0) return [];
  const lastToldRequest = lastCompletedTurnRequestMs(input);
  return input.subagents.filter(
    (task) =>
      task.origin === "app_owned" &&
      task.runId !== null &&
      stoppedRunIds.has(task.runId) &&
      task.status === "interrupted" &&
      task.cancelledRunId === undefined &&
      task.completionDelivery?.state === "disposed" &&
      task.completedAt !== null &&
      lastToldRequest <= DateTime.toEpochMillis(task.completedAt),
  );
}

export function stoppedDelegatedTasksNote(tasks: ReadonlyArray<OrchestrationV2Subagent>): string {
  const omitted = tasks.length - MAX_NOTE_ENTRIES;
  return [
    "Stop interrupted these delegated tasks. They will not report back on their own. Check them with task_status and restart only the work still requested.",
    ...tasks
      .slice(0, MAX_NOTE_ENTRIES)
      .map(
        (task) =>
          `- ${labelWithId(
            compactLabel(task.title) === undefined ? task.prompt : task.title,
            "delegated task",
            ` (task ${task.id})`,
          )}`,
      ),
    ...(omitted > 0 ? [`- and ${omitted} more`] : []),
  ].join("\n");
}

/**
 * Pull request watches a Stop on this provider thread ended, until a turn requested after Stop
 * completes. A fresh context starts a new provider thread, so it never inherits the note.
 */
export function pendingStoppedPullRequestWatches(input: {
  readonly providerThreadId: OrchestrationV2Run["providerThreadId"];
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly providerTurns: ReadonlyArray<Pick<ProviderTurnState, "runAttemptId" | "status">>;
  readonly attempts: ReadonlyArray<Attempt>;
  readonly pullRequests: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly compactionMessageIds: ReadonlySet<string>;
}): ReadonlyArray<ThreadPullRequestLink> {
  const candidates = (input.pullRequests ?? []).filter(
    (link) =>
      link.watch === undefined &&
      link.source !== "stack-dismissed" &&
      link.snapshot?.state !== "merged" &&
      link.snapshot?.state !== "closed" &&
      link.endedWatch?.stoppedAt !== undefined,
  );
  if (candidates.length === 0) return [];
  let earliestRequest = Number.POSITIVE_INFINITY;
  for (const run of input.runs) {
    if (run.providerThreadId === input.providerThreadId && run.status !== "rolled_back") {
      earliestRequest = Math.min(earliestRequest, DateTime.toEpochMillis(run.requestedAt));
    }
  }
  if (!Number.isFinite(earliestRequest)) return [];
  const lastToldRequest = lastCompletedTurnRequestMs(input);
  return candidates.filter((link) => {
    const stoppedAtIso = link.endedWatch?.stoppedAt;
    if (stoppedAtIso === undefined) return false;
    const stoppedAt = Date.parse(stoppedAtIso);
    return (
      Number.isFinite(stoppedAt) && earliestRequest <= stoppedAt && lastToldRequest <= stoppedAt
    );
  });
}

export function stoppedPullRequestWatchesNote(links: ReadonlyArray<ThreadPullRequestLink>): string {
  const omitted = links.length - MAX_NOTE_ENTRIES;
  return [
    "Stop ended these pull request watches. Call watch_pull_request again if the user still wants updates.",
    ...links.slice(0, MAX_NOTE_ENTRIES).map((link) => `- #${link.number} (${link.url})`),
    ...(omitted > 0 ? [`- and ${omitted} more`] : []),
  ].join("\n");
}

/**
 * Whether the run before this one on its provider thread failed and Test Rig interrupted its turn.
 * Claude records that interrupt as the user rejecting the running tool, so the next turn corrects it.
 */
export function previousTurnInterruptedOnFailure(input: {
  readonly run: Pick<OrchestrationV2Run, "id" | "providerThreadId">;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly providerTurns: ReadonlyArray<
    Pick<OrchestrationV2ProviderTurn, "runAttemptId" | "ordinal" | "status">
  >;
}): boolean {
  const previous = latestStartedRun(
    input.runs.filter((candidate) => candidate.id !== input.run.id),
    input.run.providerThreadId,
  );
  return (
    previous?.status === "failed" &&
    latestProviderTurnForAttempt(input.providerTurns, previous.activeAttemptId)?.status ===
      "interrupted"
  );
}

export const SERVER_FAILURE_INTERRUPT_NOTE =
  "A server error interrupted your previous turn. A tool cut short by that interruption may appear as a user rejection. Respect any separate denial or request to stop.";

type ProviderTurnState = Pick<
  OrchestrationV2ProviderTurn,
  "runAttemptId" | "providerThreadId" | "status"
>;

/**
 * A run whose turn had settled before the restart cancelled its background
 * work. Continuing it prompts the provider with the note. A run cut mid-turn
 * instead resumes that turn, which Codex does natively without a prompt.
 */
export function isRestartNoteSource(
  source: Pick<OrchestrationV2Run, "status" | "activeAttemptId" | "restartCancelledBackgroundWork">,
  providerTurns: ReadonlyArray<Pick<ProviderTurnState, "runAttemptId" | "status">>,
): boolean {
  return (
    // A failed or interrupted turn is never continued. Recovery cancels a
    // waiting run it cannot checkpoint, so a cancelled one still qualifies.
    (source.status === "completed" ||
      source.status === "waiting" ||
      source.status === "cancelled") &&
    (source.restartCancelledBackgroundWork?.length ?? 0) > 0 &&
    !providerTurns.some(
      (turn) => turn.runAttemptId === source.activeAttemptId && turn.status === "cancelled",
    )
  );
}

/** A restart continuation whose prompt is the note rather than a resume. */
export function isRestartNoteContinuation(
  run: Pick<OrchestrationV2Run, "restartContinuationOfRunId">,
  runs: ReadonlyArray<OrchestrationV2Run>,
  providerTurns: ReadonlyArray<Pick<ProviderTurnState, "runAttemptId" | "status">>,
): boolean {
  const source =
    run.restartContinuationOfRunId === undefined
      ? undefined
      : runs.find((candidate) => candidate.id === run.restartContinuationOfRunId);
  return source !== undefined && isRestartNoteSource(source, providerTurns);
}

/**
 * Work cancelled by a restart that the run's provider thread has not been told
 * about yet. The note belongs to the provider thread that lost the work: turns
 * on another provider (after a switch) neither owe it nor deliver it. A later
 * run on the same provider thread delivers it once its attempt reaches the
 * provider, so the pending set is derived rather than cleared. Compactions and
 * resumed turns carry no note, and a rolled-back run left native history, so
 * none of them counts as delivery. A note continuation's own prompt is the note.
 */
export function pendingRestartCancelledBackgroundWork(input: {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly providerTurns: ReadonlyArray<ProviderTurnState>;
  readonly compactionMessageIds: ReadonlySet<string>;
  readonly run: Pick<
    OrchestrationV2Run,
    | "id"
    | "ordinal"
    | "userMessageId"
    | "providerThreadId"
    | "restartContinuationOfRunId"
    | "activeAttemptId"
  >;
  /** Every attempt id of `run`; a steer replaces the attempt but not the run. */
  readonly runAttemptIds: ReadonlyArray<OrchestrationV2Run["activeAttemptId"] & string>;
}): ReadonlyArray<Work> {
  const isCompaction = (run: typeof input.run) => input.compactionMessageIds.has(run.userMessageId);
  // The current run prepends the note unless it is a compaction or a
  // continuation (whose own prompt is the note, or which resumes natively).
  if (
    input.run.providerThreadId === null ||
    input.run.restartContinuationOfRunId !== undefined ||
    isCompaction(input.run)
  )
    return [];
  const providerThreadId = input.run.providerThreadId;
  const deliveredAttemptIds = new Set(
    input.providerTurns
      .filter((turn) => turn.providerThreadId === providerThreadId)
      .map((turn) => turn.runAttemptId),
  );
  const sameThread = input.runs.filter((run) => run.providerThreadId === providerThreadId);
  const prompted = sameThread.filter(
    (candidate) =>
      candidate.id !== input.run.id &&
      candidate.activeAttemptId !== null &&
      candidate.status !== "rolled_back" &&
      deliveredAttemptIds.has(candidate.activeAttemptId) &&
      !isCompaction(candidate) &&
      (candidate.restartContinuationOfRunId === undefined ||
        isRestartNoteContinuation(candidate, input.runs, input.providerTurns)),
  );
  // A steer restarts this run on a new attempt: an earlier attempt that already
  // reached the provider delivered the note, so the replacement must not repeat it.
  const alreadyDelivered = input.runAttemptIds.some(
    (attemptId) => attemptId !== input.run.activeAttemptId && deliveredAttemptIds.has(attemptId),
  );
  if (alreadyDelivered) return [];
  return sameThread
    .filter(
      (source) =>
        source.ordinal < input.run.ordinal &&
        (source.restartCancelledBackgroundWork?.length ?? 0) > 0 &&
        !prompted.some((later) => later.ordinal > source.ordinal),
    )
    .reduce<ReadonlyArray<Work>>(
      (work, source) =>
        mergeRestartCancelledBackgroundWork(work, source.restartCancelledBackgroundWork ?? []),
      [],
    );
}

export function mergeRestartCancelledBackgroundWork(
  current: ReadonlyArray<Work>,
  added: ReadonlyArray<Work>,
): ReadonlyArray<Work> {
  // Rows recorded before ids existed fall back to kind + label.
  const identity = (entry: Work) => entry.id ?? `${entry.kind}\u0000${entry.label}`;
  const seen = new Set(current.map(identity));
  const merged = [...current];
  for (const entry of added) {
    const key = identity(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  return merged;
}

/** The last turn that actually ran on this provider thread. */
export function latestStartedRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  providerThreadId: OrchestrationV2Run["providerThreadId"],
): OrchestrationV2Run | undefined {
  return runs.reduce<OrchestrationV2Run | undefined>(
    (latest, run) =>
      run.providerThreadId === providerThreadId &&
      run.status !== "queued" &&
      run.status !== "rolled_back" &&
      !neverStarted(run) &&
      (latest === undefined || runRanAfter(run, latest))
        ? run
        : latest,
    undefined,
  );
}

/** Runs cut before reaching the provider own no work, except prepared continuations. */
export function neverStarted(
  run: Pick<OrchestrationV2Run, "startedAt" | "restartContinuationOfRunId">,
): boolean {
  return run.startedAt === null && run.restartContinuationOfRunId === undefined;
}

/** A restart-cut wake supersedes nothing; an explicitly interrupted run still does. */
export function cancelledBeforeStart(
  run: Pick<OrchestrationV2Run, "status" | "startedAt" | "restartContinuationOfRunId">,
): boolean {
  return run.status === "cancelled" && neverStarted(run);
}

/**
 * Matches the Working-section hold: a shell or monitor wakes its settled parent only when the
 * agent said it waits on it. Most are dev servers and their watchdogs, so their note waits for
 * the next user message.
 */
export function isAwaitedWork(work: Work): boolean {
  return work.awaited === true || (work.kind !== "shell" && work.kind !== "monitor");
}

/** The runs whose awaited work a continuation of `source` redoes, or none when `source` has its own. */
export function otherLostWorkOwners(
  source: Pick<OrchestrationV2Run, "id" | "restartCancelledBackgroundWork">,
): ReadonlyArray<RunId> {
  const owners = (source.restartCancelledBackgroundWork ?? [])
    .filter(isAwaitedWork)
    .map((work) => work.runId ?? source.id);
  return owners.includes(source.id) ? [] : owners;
}

/** Follow a run across restarts, including multiple interruptions during recovery. */
export function latestRestartContinuation(
  runs: ReadonlyArray<OrchestrationV2Run>,
  run: OrchestrationV2Run,
): OrchestrationV2Run {
  let current = run;
  for (let hops = 0; hops < runs.length; hops++) {
    const next = runs.find((candidate) => candidate.restartContinuationOfRunId === current.id);
    if (next === undefined) break;
    current = next;
  }
  return current;
}

/** The run that answers for `run`: stopping a continuation that only redid other runs' work does not stop it. */
export function answeringRestartContinuation(
  runs: ReadonlyArray<OrchestrationV2Run>,
  run: OrchestrationV2Run,
): OrchestrationV2Run {
  const latest = latestRestartContinuation(runs, run);
  if (latest.status !== "interrupted" && latest.status !== "cancelled") return latest;
  let current = run;
  while (current.id !== latest.id) {
    if (current.status === "completed" && otherLostWorkOwners(current).length > 0) return current;
    const next = runs.find((candidate) => candidate.restartContinuationOfRunId === current.id);
    if (next === undefined) break;
    current = next;
  }
  return latest;
}

export function restartContinuationBlockReason(
  projection: {
    readonly thread: Pick<
      OrchestrationV2AppThread,
      "archivedAt" | "deletedAt" | "settledOverride" | "snoozedUntil" | "captain"
    >;
    readonly runtimeRequests: ReadonlyArray<
      Pick<
        OrchestrationV2RuntimeRequest,
        "kind" | "responseCapability" | "status" | "providerTurnId"
      >
    >;
    readonly providerTurns: ReadonlyArray<
      Pick<
        OrchestrationV2ProviderTurn,
        "id" | "runAttemptId" | "ordinal" | "status" | "promptDropped"
      >
    >;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  },
  source: Pick<OrchestrationV2Run, "id" | "activeAttemptId" | "completedAt">,
  now: DateTime.Utc,
  settled: boolean,
) {
  const { thread } = projection;
  if (thread.archivedAt !== null) return "archived";
  if (thread.deletedAt !== null) return "deleted";
  if (thread.settledOverride === "settled" && thread.captain == null) return "settled";
  if (thread.snoozedUntil != null && DateTime.isGreaterThan(thread.snoozedUntil, now))
    return "snoozed";
  const turn = latestProviderTurnForAttempt(projection.providerTurns, source.activeAttemptId);
  if (
    !settled &&
    turn !== undefined &&
    isDeliveredProviderTurn(turn) &&
    (turn.status === "completed" || turn.status === "failed" || turn.status === "interrupted")
  )
    return "provider-turn-ended";
  const waitingRequest = projection.runtimeRequests.some(
    (request) =>
      request.kind !== "dynamic_tool_call" &&
      request.kind !== "auth_refresh" &&
      request.responseCapability.type !== "message" &&
      (request.status === "pending" ||
        ((request.status === "expired" || request.status === "cancelled") &&
          request.responseCapability.type === "not_resumable" &&
          turn !== undefined &&
          turn.id === request.providerTurnId)),
  );
  if (waitingRequest) return "runtime-request";
  const waitingSecret = projection.turnItems.some(
    (item) =>
      item.type === "secret_request" &&
      item.runId === source.id &&
      (item.secretStatus === "pending" ||
        (item.secretStatus === "cancelled" &&
          item.completedAt !== null &&
          source.completedAt !== null &&
          DateTime.Equivalence(item.completedAt, source.completedAt))),
  );
  if (waitingSecret) return "secret-request";
}
