import {
  CommandId,
  EventId,
  NodeId,
  RuntimeRequestId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { EventSinkV2 } from "../../../orchestration-v2/EventSink.ts";
import { OrchestratorV2 } from "../../../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { isTerminalRunStatus } from "../../../orchestration-v2/ThreadManagementService.ts";
import { assertUnattendedCaller, unavailable } from "../../threadAccess.ts";
import { denied } from "./access.ts";

const encodeApproval = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

/**
 * A local MCP operation runs inside the provider's tool call. Use the existing
 * approval card and persisted answer, without forwarding a second approval to
 * the provider. An MCP argument is never evidence that the user accepted.
 */
export const requestGitHubApproval = Effect.fn("GitHubTools.requestApproval")(function* (
  caller: OrchestrationV2ThreadShell,
  action: string,
  summary: Readonly<Record<string, unknown>>,
) {
  yield* assertUnattendedCaller(caller, "GitHub changes");
  const threadId = caller.id;
  const projections = yield* ProjectionStoreV2;
  const sink = yield* EventSinkV2;
  const engine = yield* OrchestratorV2;
  const { run, providerThread, providerTurn } = yield* projections
    .getRunningTurnContext(threadId)
    .pipe(Effect.mapError(unavailable));
  if (
    !run ||
    run.id !== caller.activeRunId ||
    run.providerInstanceId !== caller.providerInstanceId ||
    !run.activeAttemptId ||
    !run.rootNodeId ||
    !providerThread?.providerSessionId ||
    providerThread.id !== run.providerThreadId ||
    !providerTurn ||
    providerTurn.runAttemptId !== run.activeAttemptId
  ) {
    return yield* denied("GitHub approval requires a current provider turn.");
  }
  const nonce = yield* (yield* Crypto.Crypto).randomUUIDv4.pipe(Effect.orDie);
  const requestId = RuntimeRequestId.make(`github-approval:${nonce}`);
  const nodeId = NodeId.make(`node:${requestId}`);
  const createdAt = yield* DateTime.now;
  const common = {
    threadId,
    runId: run.id,
    nodeId,
    occurredAt: createdAt,
    providerInstanceId: run.providerInstanceId,
  };
  const provider = {
    providerThreadId: providerThread.id,
    providerTurnId: providerTurn.id,
    nativeItemRef: null,
  };
  const ordinal = yield* projections
    .getNextTurnItemOrdinal(threadId)
    .pipe(Effect.mapError(unavailable));
  const events: OrchestrationV2DomainEvent[] = [
    {
      ...common,
      id: EventId.make(`event:node:${requestId}`),
      type: "node.updated",
      payload: {
        id: nodeId,
        threadId,
        runId: run.id,
        parentNodeId: run.rootNodeId,
        rootNodeId: run.rootNodeId,
        kind: "approval_request",
        status: "waiting",
        countsForRun: false,
        ...provider,
        runtimeRequestId: requestId,
        checkpointScopeId: null,
        startedAt: createdAt,
        completedAt: null,
      },
    },
    {
      ...common,
      id: EventId.make(`event:request:${requestId}`),
      type: "runtime-request.updated",
      payload: {
        id: requestId,
        nodeId,
        providerTurnId: providerTurn.id,
        nativeRequestRef: null,
        kind: "mcp-elicitation",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: providerThread.providerSessionId },
        createdAt,
        resolvedAt: null,
      },
    },
    {
      ...common,
      id: EventId.make(`event:item:${requestId}`),
      type: "turn-item.updated",
      payload: {
        id: TurnItemId.make(`turn-item:${requestId}`),
        threadId,
        runId: run.id,
        nodeId,
        ...provider,
        parentItemId: null,
        ordinal,
        status: "waiting",
        title: null,
        startedAt: createdAt,
        completedAt: null,
        updatedAt: createdAt,
        type: "approval_request",
        requestId,
        requestKind: "mcp-elicitation",
        appName: "Test Rig · GitHub",
        prompt: `${action}\n\n${encodeApproval(summary)}`,
        options: [
          { decision: "accept", label: "Allow once" },
          { decision: "decline", label: "Decline" },
        ],
      },
    },
  ];
  const save = sink
    .writeIfRunCurrent({
      threadId,
      runId: run.id,
      activeAttemptId: run.activeAttemptId,
      expectedStatus: run.status,
      events,
    })
    .pipe(Effect.mapError(unavailable));
  const accepted = yield* Effect.acquireUseRelease(
    save,
    (record) =>
      Effect.gen(function* () {
        const afterSequence = record.storedEvents.at(-1)?.sequence;
        if (!record.committed || afterSequence === undefined) return false;
        // Replay from the atomic write so even an immediate click is observed.
        const result = yield* sink.stream({ threadId, afterSequence }).pipe(
          Stream.map(({ event }) => event),
          Stream.filter(
            (event) =>
              (event.type === "runtime-request.updated" &&
                event.payload.id === requestId &&
                event.payload.status !== "pending") ||
              (event.type === "run.updated" &&
                event.payload.id === run.id &&
                (event.payload.activeAttemptId !== run.activeAttemptId ||
                  isTerminalRunStatus(event.payload.status))),
          ),
          Stream.runHead,
          Effect.timeout("5 minutes"),
          Effect.mapError(() => denied("The GitHub approval expired. No action was taken.")),
        );
        return (
          Option.isSome(result) &&
          result.value.type === "runtime-request.updated" &&
          result.value.payload.status === "resolved" &&
          result.value.payload.decision === "accept"
        );
      }),
    (record, exit) =>
      record.committed && exit._tag === "Failure"
        ? engine
            .dispatch({
              type: "runtime-request.respond",
              commandId: CommandId.make(`cancel:${requestId}`),
              threadId,
              requestId,
              decision: "cancel",
            })
            .pipe(Effect.ignore)
        : Effect.void,
  );
  if (!accepted) return yield* denied("GitHub approval was declined or the requesting turn ended.");
});
