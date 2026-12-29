import { assert, it } from "@effect/vitest";
import {
  type ModelSelection,
  NodeId,
  RunId,
  RunAttemptId,
  MessageId,
  EventId,
  TurnItemId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  makeSubagentChildThread,
  delegatedTaskProgress,
  delegatedTaskProgressForTask,
  subagentResultForRun,
  makeSubagentConversationArtifacts,
} from "./SubagentProjection.ts";

import { emptyProjection } from "./ProjectionStore.ts";

const parentThreadId = ThreadId.make("thread:subagent-snoozed-parent");
const childThreadId = ThreadId.make("thread:subagent-awake-child");
const parentProviderInstanceId = ProviderInstanceId.make("codex");
const childProviderInstanceId = ProviderInstanceId.make("claude");
const parentModelSelection = {
  instanceId: parentProviderInstanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;
const childModelSelection = {
  instanceId: childProviderInstanceId,
  model: "claude-opus-4-1",
} satisfies ModelSelection;
const parentCreatedAt = DateTime.makeUnsafe("2026-07-24T09:00:00.000Z");
const snoozedAt = DateTime.makeUnsafe("2026-07-24T09:05:00.000Z");
const snoozedUntil = DateTime.makeUnsafe("2026-07-25T09:00:00.000Z");
const childCreatedAt = DateTime.makeUnsafe("2026-07-24T09:10:00.000Z");

function makeParentThread(): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: parentThreadId,
    projectId: ProjectId.make("project:subagent-snooze"),
    title: "Snoozed parent",
    providerInstanceId: parentProviderInstanceId,
    modelSelection: parentModelSelection,
    runtimeMode: "full-access",
    interactionMode: "plan",
    branch: "feature/source",
    worktreePath: "/tmp/source-worktree",
    activeProviderThreadId: ProviderThreadId.make("provider-thread:subagent-snoozed-parent"),
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: parentThreadId,
    },
    forkedFrom: null,
    createdAt: parentCreatedAt,
    updatedAt: snoozedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    snoozedUntil,
    snoozedAt,
    deletedAt: null,
    historyOrigin: "v1_import",
    sideOfThreadId: ThreadId.make("main-conversation"),
  };
}

it("keeps a subagent child awake when its parent thread is snoozed", () => {
  const parentThread = makeParentThread();
  const childProviderThreadId = ProviderThreadId.make("provider-thread:subagent-awake-child");
  const parentNodeId = NodeId.make("node:subagent-parent");
  const childThread = makeSubagentChildThread({
    parentThread,
    childThreadId,
    parentNodeId,
    activeProviderThreadId: childProviderThreadId,
    providerInstanceId: childProviderInstanceId,
    modelSelection: childModelSelection,
    title: "Awake child",
    now: childCreatedAt,
    createdBy: "agent",
    creationSource: "provider",
  });

  assert.isNull(childThread.snoozedUntil);
  assert.isNull(childThread.snoozedAt);
  assert.equal(childThread.projectId, parentThread.projectId);
  assert.equal(childThread.runtimeMode, parentThread.runtimeMode);
  assert.equal(childThread.interactionMode, parentThread.interactionMode);
  assert.equal(childThread.branch, parentThread.branch);
  assert.equal(childThread.worktreePath, parentThread.worktreePath);
  assert.equal(childThread.providerInstanceId, childProviderInstanceId);
  assert.deepEqual(childThread.modelSelection, childModelSelection);
  assert.equal(childThread.activeProviderThreadId, childProviderThreadId);
  assert.isUndefined(childThread.historyOrigin);
  assert.isNull(childThread.sideOfThreadId);
  assert.deepEqual(childThread.lineage, {
    parentThreadId,
    relationshipToParent: "subagent",
    rootThreadId: parentThreadId,
  });
  assert.deepEqual(childThread.forkedFrom, {
    type: "node",
    nodeId: parentNodeId,
  });
});

it("attributes native subagent prompts to their parent thread", () => {
  for (const role of ["user", "assistant"] as const) {
    const artifacts = makeSubagentConversationArtifacts({
      messageId: MessageId.make(`native-${role}`),
      turnItemId: TurnItemId.make(`native-${role}`),
      threadId: childThreadId,
      senderThreadId: parentThreadId,
      rootNodeId: NodeId.make("child-root"),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      role,
      text: role === "user" ? "Review the changes" : "Review complete",
      ordinal: 100,
      now: childCreatedAt,
    });
    assert.equal(artifacts.message.threadId, childThreadId);
    assert.equal(artifacts.message.senderThreadId, role === "user" ? parentThreadId : undefined);
    if (artifacts.turnItem.type === "user_message") {
      assert.equal(artifacts.turnItem.senderThreadId, parentThreadId);
    }
  }
});

function taskFixture() {
  const projection = emptyProjection({
    type: "thread.created",
    id: EventId.make("task-fixture"),
    threadId: parentThreadId,
    occurredAt: parentCreatedAt,
    payload: makeParentThread(),
  });
  const run: OrchestrationV2Run = {
    id: RunId.make("initial"),
    threadId: parentThreadId,
    ordinal: 1,
    providerInstanceId: parentProviderInstanceId,
    modelSelection: parentModelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make("prompt"),
    rootNodeId: NodeId.make("root"),
    activeAttemptId: RunAttemptId.make("attempt"),
    status: "completed",
    requestedAt: parentCreatedAt,
    startedAt: parentCreatedAt,
    completedAt: childCreatedAt,
    checkpointId: null,
    contextHandoffId: null,
  };
  return { projection: { ...projection, runs: [run] }, run };
}

it("waits for nested work and retains the report across monitor acknowledgements", () => {
  const { projection, run } = taskFixture();
  assert.equal(
    delegatedTaskProgress({ ...projection, subagents: [{ status: "running" }] }).state,
    "waiting_for_children",
  );
  assert.equal(
    delegatedTaskProgress({ ...projection, subagents: [{ status: "completed" }] }).state,
    "result_available",
  );
  assert.equal(
    delegatedTaskProgress({ ...projection, subagents: [{ status: "idle" }] }).state,
    "result_available",
  );
  for (const state of ["pending", "claimed"] as const) {
    assert.equal(
      delegatedTaskProgress({
        ...projection,
        subagents: [{ status: "idle", completionDelivery: { state, observedByRunId: null } }],
      }).state,
      "result_available",
    );
    assert.equal(
      delegatedTaskProgress({
        ...projection,
        subagents: [{ status: "completed", completionDelivery: { state, observedByRunId: null } }],
      }).state,
      "waiting_for_children",
    );
  }
  for (const state of ["acknowledged", "delivered", "disposed"] as const) {
    assert.equal(
      delegatedTaskProgress({
        ...projection,
        subagents: [{ status: "completed", completionDelivery: { state, observedByRunId: null } }],
      }).state,
      "result_available",
    );
  }
  for (const [awaited, state] of [
    [true, "waiting_for_children"],
    [false, "result_available"],
  ] as const) {
    assert.equal(
      delegatedTaskProgress({
        ...projection,
        providerThreads: [
          {
            pendingBackgroundTasks: [
              { taskId: "background-audit", kind: "command", ...(awaited ? { awaited } : {}) },
              { taskId: "log-watcher", kind: "monitor" },
            ],
          },
        ],
      }).state,
      state,
    );
  }
  const pending = {
    ...run,
    id: RunId.make("followup"),
    ordinal: 2,
    status: "queued" as const,
    startedAt: null,
  };
  assert.equal(delegatedTaskProgress({ ...projection, runs: [run, pending] }).state, "working");
  // Stop or a restart holds queued wakes for the user; they are not work the task owes.
  const cancelled = { ...run, status: "cancelled" as const };
  const held = delegatedTaskProgress({
    ...projection,
    runs: [cancelled, { ...pending, queueHeld: true }],
  });
  assert.equal(held.state, "result_available");
  assert.equal(held.resultRun?.id, cancelled.id);
  const report = { ...pending, status: "completed" as const, startedAt: parentCreatedAt };
  const monitor = { ...report, id: RunId.make("monitor"), ordinal: 3 };
  const artifacts = makeSubagentConversationArtifacts({
    messageId: MessageId.make("monitor-message"),
    turnItemId: TurnItemId.make("monitor-item"),
    threadId: parentThreadId,
    rootNodeId: NodeId.make("root"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    role: "user",
    text: "Monitor update",
    ordinal: 3,
    now: childCreatedAt,
  });
  const progress = delegatedTaskProgress({
    ...projection,
    runs: [run, report, monitor],
    messages: [
      {
        ...artifacts.message,
        runId: monitor.id,
        notification: {
          source: { kind: "monitor" },
          outcome: "updated",
          summary: "Monitor update",
        },
      },
    ],
  });
  assert.equal(progress.state, "result_available");
  assert.equal(progress.resultRun?.id, report.id);
});

it("exposes the provider failure rather than a progress message from the failed run", () => {
  const { projection, run } = taskFixture();
  const failedRun = { ...run, status: "failed" as const };
  const artifacts = makeSubagentConversationArtifacts({
    messageId: MessageId.make("progress"),
    turnItemId: TurnItemId.make("error"),
    threadId: parentThreadId,
    rootNodeId: NodeId.make("root"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    role: "assistant",
    text: "Starting the audit.",
    ordinal: 1,
    now: childCreatedAt,
  });
  if (artifacts.turnItem.type !== "assistant_message") throw new Error("Expected assistant item");
  const failure = {
    class: "unknown" as const,
    message: "You've hit your usage limit. Try again Sep 14 at 7:20 PM.",
    code: null,
    retryable: false,
  };
  const result = subagentResultForRun(
    {
      ...projection,
      messages: [{ ...artifacts.message, runId: run.id }],
      turnItems: [{ ...artifacts.turnItem, type: "error", runId: run.id, failure }],
    },
    failedRun,
  );
  assert.equal(result.text, failure.message);
  assert.equal(result.turnItemId, artifacts.turnItem.id);
  assert.isNull(result.messageId);
});

it("scopes follow-up descendants while retaining native work across later provider runs", () => {
  const { projection, run } = taskFixture();
  const taskId = NodeId.make("followup");
  const scoped = { ...run, delegatedTaskId: taskId };
  const later = {
    ...run,
    id: RunId.make("unrelated"),
    ordinal: run.ordinal + 1,
    status: "running" as const,
  };
  const child = {
    runId: run.id,
    status: "running",
  } as OrchestrationV2ThreadProjection["subagents"][number];
  const provider = {
    lastRunOrdinal: run.ordinal,
    pendingBackgroundTasks: [{ kind: "command", taskId: "native", awaited: true }],
  } as unknown as OrchestrationV2ThreadProjection["providerThreads"][number];
  const input = { ...projection, runs: [scoped, later], subagents: [child], providerThreads: [] };
  assert.equal(delegatedTaskProgressForTask(input, taskId).state, "waiting_for_children");
  assert.equal(
    delegatedTaskProgressForTask({ ...input, subagents: [{ ...child, runId: later.id }] }, taskId)
      .state,
    "result_available",
  );
  assert.equal(
    delegatedTaskProgressForTask({ ...input, subagents: [], providerThreads: [provider] }, taskId)
      .state,
    "waiting_for_children",
  );
  assert.equal(
    delegatedTaskProgressForTask(
      {
        ...input,
        subagents: [],
        providerThreads: [{ ...provider, lastRunOrdinal: later.ordinal }],
      },
      taskId,
    ).state,
    "waiting_for_children",
  );
});

it("returns only the blocked action warning from the delegated run that stopped on it", () => {
  const { projection, run } = taskFixture();
  const notice = {
    id: TurnItemId.make("blocked-action"),
    type: "system_notice" as const,
    threadId: run.threadId,
    runId: run.id,
    nodeId: run.rootNodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed" as const,
    title: null,
    startedAt: parentCreatedAt,
    completedAt: childCreatedAt,
    updatedAt: childCreatedAt,
    level: "warning" as const,
    message: "Auto mode blocked the requested action.",
  };
  const records = {
    ...projection,
    turnItems: [
      {
        ...notice,
        id: TurnItemId.make("prior"),
        runId: RunId.make("prior"),
        message: "Old warning",
      },
      {
        ...notice,
        id: TurnItemId.make("info"),
        level: "info" as const,
        message: "More information",
      },
      notice,
    ],
  };
  assert.notInclude(subagentResultForRun(records, run).text, notice.message);
  const text = subagentResultForRun(records, { ...run, permissionDenied: true }).text;
  assert.include(text, notice.message);
  assert.notInclude(text, "Old warning");
  assert.notInclude(text, "More information");
});

it("keeps reports across silent completions but stops at another task or a failure", () => {
  const { projection, run } = taskFixture();
  const original = { ...run, delegatedTaskId: NodeId.make("review") };
  const followUp = { ...original, id: RunId.make("follow-up"), ordinal: 2 };
  const artifacts = makeSubagentConversationArtifacts({
    messageId: MessageId.make("report"),
    turnItemId: TurnItemId.make("item:report"),
    threadId: parentThreadId,
    rootNodeId: NodeId.make("root"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    role: "assistant",
    text: "Checkout fails after a retry.",
    ordinal: 2,
    now: childCreatedAt,
  });
  if (artifacts.turnItem.type !== "assistant_message") throw new Error("Expected assistant item");
  const item = { ...artifacts.turnItem, runId: original.id };
  const records = {
    ...projection,
    runs: [original, followUp],
    turnItems: [item],
    messages: [
      {
        ...artifacts.message,
        id: MessageId.make("earlier"),
        runId: original.id,
        text: "Starting.",
      },
      { ...artifacts.message, runId: original.id },
    ],
  };
  assert.equal(subagentResultForRun(records, followUp).text, item.text);
  assert.equal(
    subagentResultForRun(records, { ...followUp, delegatedTaskId: NodeId.make("second-task") })
      .text,
    "Child task completed without an assistant result.",
  );
  assert.equal(
    subagentResultForRun(
      { ...records, runs: [{ ...original, status: "failed" }, followUp] },
      followUp,
    ).messageId,
    null,
  );
  const result = subagentResultForRun(
    {
      ...records,
      turnItems: [
        item,
        {
          ...item,
          type: "error",
          ordinal: 3,
          failure: {
            class: "unknown",
            message: "Provider disconnected.",
            code: null,
            retryable: false,
          },
        },
      ],
    },
    { ...original, status: "failed" },
  );
  assert.include(result.text, "Provider disconnected.");
  assert.include(result.text, item.text);
});

it("holds a delegated result for a held user request and a running monitor update", () => {
  const { projection, run } = taskFixture();
  const queued = {
    ...run,
    id: RunId.make("held"),
    ordinal: 2,
    status: "queued" as const,
    queueHeld: true,
    startedAt: null,
  };
  const input = {
    ...projection,
    runs: [run, queued],
    messages: [{ runId: queued.id, createdBy: "user" as const }],
  };
  assert.isTrue(delegatedTaskProgress(input).onlyAwaitsUserRun);
  assert.equal(delegatedTaskProgress(input).state, "working");
  const monitor = { ...queued, status: "running" as const, startedAt: childCreatedAt };
  const notice = {
    runId: monitor.id,
    createdBy: "system" as const,
    notification: {
      source: { kind: "monitor" as const },
      outcome: "updated" as const,
      summary: "Build running",
    },
  };
  assert.equal(
    delegatedTaskProgress({ ...projection, runs: [run, monitor], messages: [notice] }).state,
    "working",
  );
  const ended = {
    ...projection,
    runs: [run, { ...monitor, status: "completed" as const }],
    messages: [notice],
  };
  assert.equal(delegatedTaskProgress(ended).resultRun?.id, run.id);
  assert.equal(delegatedTaskProgress(ended, { unsettled: true }).resultRun?.id, monitor.id);
});
