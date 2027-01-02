import {
  CommandId,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2Subagent,
  type RuntimeRequestId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { delegatedTaskRuns, isQuietFollowup, parentJoinedFollowup } from "./SubagentProjection.ts";
import { reportLabel } from "./Notification.ts";

import { forkParked } from "../serverActivation.ts";
import * as EventSink from "./EventSink.ts";
import { originalTaskId } from "./captain.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Wakes the parent of an app-owned delegated task when the task asks a question. The question
 * blocks the task until someone answers it, and the user rarely watches child threads, so the
 * parent agent is told to answer it or to ask the user. Only questions are routed: approvals
 * cannot be answered through the pending request tools.
 */
export class DelegatedTaskQuestionReactor extends Context.Service<
  DelegatedTaskQuestionReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly recover: Effect.Effect<void>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/DelegatedTaskQuestionReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const sink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const wakeParent = Effect.fnUntraced(function* (
    task: OrchestrationV2Subagent,
    request: OrchestrationV2RuntimeRequest,
    parent: Pick<OrchestrationV2AppThread, "captain">,
  ) {
    if (task.childThreadId === null) return;
    const userOnly =
      request.userOnly === true ||
      (yield* projections.getThreadRecords(task.childThreadId, ["turnItems"], {
        turnItemRequestIds: [request.id],
        turnItemTypes: ["user_input_request"],
      })).turnItems.some(
        (item) =>
          item.type === "user_input_request" &&
          item.questions.some((question) => question.isSecret),
      );
    const key = `${task.threadId}:${request.id}`;
    const label = reportLabel(task.title?.trim() || task.prompt);
    const situation =
      request.responseCapability.type === "message"
        ? `Delegated task ${task.id} asked a question and is still working.`
        : `Delegated task ${task.id} is blocked on a question and cannot continue until it is answered.`;
    yield* engine.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:delegated-task-question:${key}`),
      threadId: task.threadId,
      messageId: MessageId.make(`message:delegated-task-question:${key}`),
      text: userOnly
        ? `${situation} The user must answer this question in the child thread ${task.childThreadId}. Do not request a secret in chat.`
        : parent.captain != null
          ? `${situation} Read it with \`t3_pending_request\` using \`action: "read"\`, \`threadId\` ${task.childThreadId}, and \`requestId\` ${request.id}. If the answer follows from the task or the user's instructions, answer it with \`action: "respond"\`. Otherwise leave it open and end your turn: the user sees it in this chat and answers it directly, so do not repeat it with \`message_user\`. If it is no longer pending, it was already answered or dismissed.`
          : `${situation} Read it with t3_pending_request using action read, threadId ${task.childThreadId} and requestId ${request.id}. Answer it with t3_pending_request using action respond when the answer follows from the task or the user's instructions; otherwise ask the user, then answer it. If it is no longer pending, it was answered or dismissed.`,
      notification: {
        source: { kind: "delegated_task", taskIds: [task.id], childThreadId: task.childThreadId },
        outcome: "updated",
        summary: `Delegated task${label === undefined ? "" : ` "${label}"`} has a question`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  });

  const askingRun = Effect.fnUntraced(function* (
    childId: ThreadId,
    request: OrchestrationV2RuntimeRequest,
    eventRunId?: RunId,
  ) {
    const runId =
      eventRunId ??
      (yield* projections.getThreadRecords(childId, ["nodes"], {
        nodeIds: [request.nodeId],
      })).nodes[0]?.runId;
    return (yield* projections.getThreadRecords(
      childId,
      ["runs"],
      runId == null ? { latestRunLimit: 1 } : { runIds: [runId] },
    )).runs[0];
  });

  const cancelQueuedWakes = Effect.fnUntraced(function* (
    parentThreadId: ThreadId,
    requestIds: ReadonlyArray<RuntimeRequestId>,
  ) {
    const parent = yield* projections.getThreadRecords(parentThreadId, ["runs"], {
      runStatuses: ["queued"],
    });
    for (const requestId of requestIds) {
      const key = `${parentThreadId}:${requestId}`;
      const messageId = MessageId.make(`message:delegated-task-question:${key}`);
      const queued = parent.runs.find(
        (run) => run.status === "queued" && run.userMessageId === messageId,
      );
      if (queued === undefined) continue;
      yield* engine
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`server:delegated-task-question-cancel:${key}`),
          threadId: parentThreadId,
          runId: queued.id,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("cancelling a delegated task question wake failed", {
              threadId: parentThreadId,
              requestId,
              cause,
            }),
          ),
        );
    }
  });

  const handleQuestion = Effect.fnUntraced(function* (
    threadId: ThreadId,
    payload: OrchestrationV2RuntimeRequest,
    runId?: RunId,
  ) {
    const child = yield* projections.getThread(threadId);
    const parentThreadId = child.lineage.parentThreadId;
    if (
      child.deletedAt !== null ||
      parentThreadId === null ||
      child.lineage.relationshipToParent !== "subagent"
    )
      return;
    const request = yield* projections.getRuntimeRequest(threadId, payload.id);
    if (payload.status !== "pending" || request?.status !== "pending") {
      yield* cancelQueuedWakes(parentThreadId, [payload.id]);
      return;
    }
    const run = yield* askingRun(child.id, request, runId);
    const taskId = run?.delegatedTaskId ?? originalTaskId(child);
    if (taskId === undefined) return;
    const parent = yield* projections.getThreadRecords(parentThreadId, ["subagents", "runs"], {
      subagentIds: [taskId],
      runStatuses: ["preparing", "starting", "running"],
    });
    const task = parent.subagents.find((candidate) => candidate.origin === "app_owned");
    if (
      task === undefined ||
      task.childThreadId !== child.id ||
      task.result !== null ||
      task.completionDelivery?.state === "disposed" ||
      parent.thread.archivedAt !== null ||
      parent.thread.deletedAt !== null
    ) {
      return;
    }
    if (isQuietFollowup(task, child)) {
      const controls = yield* projections.getDelegatedChildControls(child.id, {
        taskIds: [task.id],
        windowSize: Orchestrator.DELEGATED_CHILD_RUN_WINDOW,
      });
      const { messages } = yield* projections.getThreadRecords(child.id, ["messages"], {
        messageRoles: ["user"],
        messageRunIds: delegatedTaskRuns(controls, task.id).map(({ id }) => id),
      });
      if (!parentJoinedFollowup(messages, parentThreadId)) return;
    }
    // A blocking delegate_task wait delivers the question itself.
    if (
      task.completionWake === "settled_only" &&
      request.responseCapability.type === "live" &&
      parent.runs.some((run) => run.id === task.runId)
    ) {
      return;
    }
    yield* wakeParent(task, request, parent.thread);
  });

  // Only pending child requests need catch-up. A repeated notification has
  // the same command id as the live event, even across a second restart.
  const recover = projections.getRecoveryThreadIds("delegated-questions").pipe(
    Effect.flatMap((ids) =>
      Effect.forEach(
        ids,
        (threadId) =>
          Effect.gen(function* () {
            const { runtimeRequests } = yield* projections.getThreadRecords(
              threadId,
              ["runtimeRequests"],
              {
                runtimeRequestStatuses: ["pending"],
              },
            );
            for (const request of runtimeRequests) {
              if (request.kind === "user_input") yield* handleQuestion(threadId, request);
            }
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("recovering delegated questions failed", { threadId, cause }),
            ),
          ),
        { discard: true, concurrency: 4 },
      ),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("finding pending delegated questions failed", { cause }),
    ),
  );

  // Runs for every domain event; most events return before any work is needed.
  const handle: DelegatedTaskQuestionReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type === "run.updated") {
        if (!["completed", "failed", "waiting"].includes(event.payload.status)) return;
        const parent = yield* projections.getThreadRecords(event.threadId, ["subagents"], {
          subagentRunIds: [event.payload.id],
          subagentStatuses: ["idle", "pending", "running", "waiting"],
        });
        if (parent.thread.archivedAt !== null || parent.thread.deletedAt !== null) return;
        for (const task of parent.subagents) {
          if (
            task.origin !== "app_owned" ||
            task.completionWake !== "settled_only" ||
            task.completionDelivery?.state === "disposed" ||
            task.childThreadId === null
          ) {
            continue;
          }
          // A question can arrive after the parent read, so check each child separately.
          const child = yield* projections.getThreadRecords(
            task.childThreadId,
            ["runtimeRequests"],
            {
              runtimeRequestStatuses: ["pending"],
            },
          );
          for (const request of child.runtimeRequests) {
            if (request.kind !== "user_input" || request.responseCapability.type !== "live") {
              continue;
            }
            const run = yield* askingRun(task.childThreadId, request);
            const taskId = run?.delegatedTaskId ?? originalTaskId(child.thread);
            if (taskId !== task.id) continue;
            yield* wakeParent(task, request, parent.thread).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("catching up a delegated task question failed", {
                  taskId: task.id,
                  requestId: request.id,
                  cause,
                }),
              ),
            );
          }
        }
        return;
      }
      if (event.type === "subagent.updated") {
        const task = event.payload;
        if (
          task.origin !== "app_owned" ||
          task.childThreadId === null ||
          !["completed", "failed", "cancelled", "interrupted"].includes(task.status)
        ) {
          return;
        }
        // A settled task can no longer use an answer to its still-pending questions.
        const { runtimeRequests } = yield* projections.getThreadRecords(
          task.childThreadId,
          ["runtimeRequests"],
          { runtimeRequestStatuses: ["pending"] },
        );
        const questions = runtimeRequests.filter((request) => request.kind === "user_input");
        if (questions.length === 0) return;
        const { nodes } = yield* projections.getThreadRecords(task.childThreadId, ["nodes"], {
          nodeIds: questions.map((request) => request.nodeId),
        });
        const child = yield* projections.getThreadRecords(task.childThreadId, ["runs"], {
          runIds: nodes.flatMap((node) => node.runId ?? []),
        });
        const taskRunIds = new Set(
          child.runs
            .filter(
              (run) =>
                run.delegatedTaskId === task.id ||
                (run.delegatedTaskId === undefined && originalTaskId(child.thread) === task.id),
            )
            .map((run) => run.id),
        );
        const taskNodeIds = new Set(
          nodes
            .filter((node) => node.runId !== null && taskRunIds.has(node.runId))
            .map((node) => node.id),
        );
        yield* cancelQueuedWakes(
          task.threadId,
          questions
            .filter((request) => taskNodeIds.has(request.nodeId))
            .map((request) => request.id),
        );
        return;
      }
      if (event.type !== "runtime-request.updated" || event.payload.kind !== "user_input") {
        return;
      }
      yield* handleQuestion(event.threadId, event.payload, event.runId);
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("waking the parent of a delegated task question failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const start: DelegatedTaskQuestionReactor["Service"]["start"] = () =>
    forkParked(
      Effect.gen(function* () {
        // Capture the cursor before scanning so an event during recovery is replayed.
        const afterSequence = yield* sink.latestSequence();
        yield* recover;
        yield* Stream.runForEach(sink.stream({ afterSequence }), ({ event }) => handle(event));
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("delegated task question event stream failed", { cause }),
        ),
      ),
    );

  return { start, handle, recover } satisfies DelegatedTaskQuestionReactor["Service"];
});

export const layer = Layer.effect(DelegatedTaskQuestionReactor, make);
