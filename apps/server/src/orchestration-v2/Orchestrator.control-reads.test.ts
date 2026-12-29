import { CanRememberProjectApproval } from "./CommandPolicy.ts";
import * as DelegatedTaskQuestionReactor from "./DelegatedTaskQuestionReactor.ts";
import * as EventSink from "./EventSink.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Result from "effect/Result";
import { assert, it, vi } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import {
  CommandId,
  MessageId,
  EventId,
  NodeId,
  type OrchestrationV2DomainEvent,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { V2SqlitePersistenceMemory as SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type { ProviderAdapterV2Shape } from "./ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { makeOrchestratorV2ReplayLayerWithRegistry } from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for metadata controls"),
} as ProviderAdapterV2Shape;
const database = SqlitePersistenceMemory;
const testLayer = Layer.mergeAll(
  database,
  ProjectionStore.layer.pipe(Layer.provide(database)),
  EffectOutbox.layer.pipe(Layer.provide(database)),
  makeOrchestratorV2ReplayLayerWithRegistry(
    { name: "control-reads" },
    ProviderAdapterRegistry.makeLayer([adapter]),
    { databaseLayer: database, runEffectWorker: false },
  ),
);

it.effect(
  "persists thread tools, detaches on change, rejects stale updates and blocks a busy thread",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("thread:thread-tools");
      const sessionId = ProviderSessionId.make("session:thread-tools");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-thread-tools"),
        threadId,
        projectId: ProjectId.make("project:approval"),
        title: "Thread tools",
        toolOverrides: { mcpServers: { docs: false, build: true } },
        modelSelection,
        runtimeMode: "auto",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* projections.apply({
        id: EventId.make("session:thread-tools"),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: modelSelection.model,
          capabilities: CodexProviderCapabilitiesV2,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      const initial = { mcpServers: { build: true, docs: false } };
      const selection = { skills: { "00000000-0000-4000-8000-000000000000": true } };
      const update = (
        id: string,
        toolOverrides: import("@t3tools/contracts").ThreadToolOverrides,
        expectedToolOverrides?: import("@t3tools/contracts").ThreadToolOverrides,
      ) =>
        orchestrator.dispatch({
          type: "thread.tool-overrides.set",
          commandId: CommandId.make(id),
          threadId,
          toolOverrides,
          ...(expectedToolOverrides ? { expectedToolOverrides } : {}),
        });
      assert.deepEqual((yield* projections.getThreadShell(threadId))?.toolOverrides, initial);
      yield* update("reorder-keys", initial);
      assert.deepEqual(yield* outbox.listByCommandId(CommandId.make("reorder-keys")), []);
      yield* update("set-tools", selection, initial);
      const [detach] = yield* outbox.listByCommandId(CommandId.make("set-tools"));
      assert.deepEqual(detach?.request, {
        type: "provider-session.detach",
        providerSessionId: sessionId,
        detail: "Thread tools changed.",
        revokeMcpCredential: true,
      });
      assert.deepEqual((yield* projections.getThreadShell(threadId))?.toolOverrides, selection);
      assert.deepEqual(
        (yield* projections.getThreadProjection(threadId)).thread.toolOverrides,
        selection,
      );
      const stale = yield* update("stale", {}, initial).pipe(Effect.flip);
      assert.match(String(stale.cause), /tools changed/);
      yield* update("reset-tools", {}, selection);
      assert.isUndefined((yield* projections.getThreadShell(threadId))?.toolOverrides);
      assert.isUndefined((yield* projections.getThread(threadId)).toolOverrides);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("busy-tools"),
        threadId,
        messageId: MessageId.make("busy-tools"),
        text: "Review",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const busy = yield* update("busy-update", initial).pipe(Effect.flip);
      assert.match(String(busy.cause), /unfinished work/);
      assert.isUndefined((yield* projections.getThread(threadId)).toolOverrides);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("only the authenticated user dispatch can remember a project tool approval", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const threadId = ThreadId.make("thread:project-approval");
    const sessionId = ProviderSessionId.make("session:project-approval");
    const requestId = RuntimeRequestId.make("project-approval");
    const nodeId = NodeId.make("node:project-approval");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-project-approval"),
      threadId,
      projectId: ProjectId.make("project:approval"),
      title: "Project approval",
      modelSelection,
      runtimeMode: "auto",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("session:project-approval"),
      type: "provider-session.attached",
      threadId,
      occurredAt: now,
      payload: {
        id: sessionId,
        driver: adapter.driver,
        providerInstanceId: instanceId,
        status: "ready",
        cwd: "/repo",
        model: modelSelection.model,
        capabilities: CodexProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      },
    });
    yield* projections.apply({
      id: EventId.make("approval:item"),
      type: "turn-item.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make("item:approval"),
        threadId,
        runId: null,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "waiting",
        title: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "approval_request",
        requestId,
        requestKind: "mcp-elicitation",
        options: [
          { decision: "acceptAlways", label: "Always allow in this project", scope: "project" },
        ],
      },
    });
    yield* projections.apply({
      id: EventId.make("approval:request"),
      type: "runtime-request.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: requestId,
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "mcp-elicitation",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: sessionId },
        createdAt: now,
        resolvedAt: null,
      },
    });
    const command = {
      type: "runtime-request.respond",
      commandId: CommandId.make("unauthorized:approve"),
      threadId,
      requestId,
      decision: "acceptAlways",
    } as const;
    const denied = yield* orchestrator.dispatch(command).pipe(Effect.flip);
    assert.match(String(denied.cause), /Only a user/);
    assert.deepEqual(yield* outbox.listByCommandId(command.commandId), []);
    const userCommandId = CommandId.make("user:approve");
    yield* orchestrator
      .dispatch({ ...command, commandId: userCommandId })
      .pipe(Effect.provideService(CanRememberProjectApproval, true));
    assert.lengthOf(yield* outbox.listByCommandId(userCommandId), 1);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "records approval feedback and targets only its runtime request without dispatching a parent turn",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("thread:approval-feedback");
      const sessionId = ProviderSessionId.make("session:approval-feedback");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-approval-feedback"),
        threadId,
        projectId: ProjectId.make("project:approval-feedback"),
        title: "Parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* projections.apply({
        id: EventId.make("session:approval-feedback"),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: modelSelection.model,
          capabilities: CodexProviderCapabilitiesV2,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      for (const name of ["child", "other"]) {
        yield* projections.apply({
          id: EventId.make(`request:${name}`),
          type: "runtime-request.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: RuntimeRequestId.make(name),
            nodeId: NodeId.make(`node:${name}`),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "command",
            status: "pending",
            responseCapability: {
              type: "live",
              providerSessionId: sessionId,
              supportsFeedback: name === "child",
            },
            createdAt: now,
            resolvedAt: null,
          },
        });
      }
      const commandId = CommandId.make("respond:approval-feedback");
      const feedback = "Run it in a safer manner.";
      for (const [index, invalid] of [
        { requestId: RuntimeRequestId.make("other"), decision: "decline" as const, feedback },
        { requestId: RuntimeRequestId.make("child"), decision: "accept" as const, feedback },
        { requestId: RuntimeRequestId.make("child"), decision: "decline" as const, feedback: "  " },
      ].entries()) {
        const rejectedId = CommandId.make(`invalid-feedback:${index}`);
        const rejected = yield* orchestrator
          .dispatch({
            type: "runtime-request.respond",
            commandId: rejectedId,
            threadId,
            ...invalid,
          })
          .pipe(Effect.result);
        assert.isTrue(Result.isFailure(rejected));
        assert.deepEqual(yield* outbox.listByCommandId(rejectedId), []);
      }
      yield* orchestrator.dispatch({
        type: "runtime-request.respond",
        commandId,
        threadId,
        requestId: RuntimeRequestId.make("child"),
        decision: "decline",
        feedback,
      });
      const projection = yield* projections.getThreadProjection(threadId);
      assert.equal(
        projection.runtimeRequests.find((request) => request.id === "child")?.feedback,
        feedback,
      );
      assert.equal(
        projection.runtimeRequests.find((request) => request.id === "other")?.status,
        "pending",
      );
      assert.equal(projection.messages.at(-1)?.text, feedback);
      const feedbackMessageId = MessageId.make("approval-feedback:child");
      assert.ok(
        projection.visibleTurnItems.some(
          ({ item }) =>
            item.type === "user_message" &&
            item.messageId === feedbackMessageId &&
            item.text === feedback,
        ),
      );
      const history = yield* projections.getTimelinePage(threadId, { limit: 20, view: "messages" });
      assert.ok(
        history.items.some(
          ({ item }) =>
            item.type === "user_message" &&
            item.messageId === feedbackMessageId &&
            item.text === feedback,
        ),
      );
      assert.equal(projection.runs.length, 0);
      assert.deepEqual(
        (yield* outbox.listByCommandId(commandId)).map((effect) => effect.request),
        [
          {
            type: "runtime-request.respond",
            providerSessionId: sessionId,
            requestId: RuntimeRequestId.make("child"),
            decision: "decline",
            feedback,
          },
        ],
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["active", "archived", "deleted"] as const)(
  "cannot recreate a %s thread with another command id",
  (state) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make(`thread:create-once:${state}`);
      const create = {
        type: "thread.create" as const,
        commandId: CommandId.make(`create-once:${state}`),
        threadId,
        projectId: ProjectId.make("project:create-once"),
        title: "Original conversation",
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        createdBy: "user" as const,
        creationSource: "web" as const,
      };
      yield* orchestrator.dispatch(create);
      if (state !== "active") {
        yield* orchestrator.dispatch({
          type: state === "archived" ? "thread.archive" : "thread.delete",
          commandId: CommandId.make(`close-create-once:${state}`),
          threadId,
        });
      }
      const before = yield* projections.getThread(threadId);
      const duplicate = yield* Effect.result(
        orchestrator.dispatch({
          ...create,
          commandId: CommandId.make(`duplicate-create:${state}`),
          title: "Unexpected replacement",
        }),
      );
      assert.equal(duplicate._tag, "Failure");
      assert.deepEqual(yield* projections.getThread(threadId), before);
      yield* orchestrator.dispatch(create);
      assert.deepEqual(yield* projections.getThread(threadId), before);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "dispatches metadata, queue resume and request controls without hydrating unrelated history",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:control-dispatch");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-control"),
        threadId,
        projectId: ProjectId.make("project:control-dispatch"),
        title: "Before",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      for (const enabled of [false, true]) {
        yield* orchestrator.dispatch({
          type: "thread.auto-settle.set",
          commandId: CommandId.make(`auto-settle-${enabled}`),
          threadId,
          enabled,
        });
        const updated = yield* projections.getThreadProjection(threadId);
        assert.equal(updated.thread.autoSettleDisabledAt == null, enabled);
        const shell = yield* projections.getThreadShell(threadId);
        assert.ok(shell);
        assert.equal(shell.autoSettleDisabledAt == null, enabled);
      }
      yield* sql`INSERT INTO orchestration_v2_projection_messages
      (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
      VALUES ('obsolete', ${threadId}, NULL, NULL, 'assistant', 0, ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      assert.equal((yield* Effect.exit(projections.getThreadProjection(threadId)))._tag, "Failure");
      yield* orchestrator.dispatch({
        type: "queue.resume",
        commandId: CommandId.make("resume-empty-queue"),
        threadId,
      });
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("rename-control"),
        threadId,
        title: "After",
      });
      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make("mode-control"),
        threadId,
        runtimeMode: "approval-required",
      });
      yield* orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("model-control"),
        threadId,
        modelSelection: { ...modelSelection, model: "gpt-6" },
      });
      const sessionId = ProviderSessionId.make("session:control-dispatch");
      yield* projections.apply({
        id: EventId.make("attach-control"),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: "gpt-6",
          capabilities: CodexProviderCapabilitiesV2,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      for (const mode of ["live", "message"] as const) {
        const requestId = RuntimeRequestId.make(`request:${mode}`);
        yield* projections.apply({
          id: EventId.make(`request:${mode}`),
          type: "runtime-request.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: requestId,
            nodeId: NodeId.make(`node:${mode}`),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input",
            status: "pending",
            responseCapability:
              mode === "live"
                ? { type: "live", providerSessionId: sessionId }
                : { type: "message" },
            createdAt: now,
            resolvedAt: null,
          },
        });
        const nodeId = NodeId.make(`node:${mode}`);
        yield* projections.apply({
          id: EventId.make(`node:${mode}`),
          type: "node.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: nodeId,
            threadId,
            runId: null,
            parentNodeId: null,
            rootNodeId: nodeId,
            kind: "user_input_request",
            status: "waiting",
            countsForRun: false,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: requestId,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        });
        yield* projections.apply({
          id: EventId.make(`item:${mode}`),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`item:${mode}`),
            threadId,
            runId: null,
            nodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: mode === "live" ? 1 : 2,
            status: "waiting",
            title: null,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            type: "user_input_request",
            requestId,
            questions: [
              {
                id: "color",
                header: "Question",
                question: "Color?",
                options: [],
                isSecret: mode === "message",
              },
            ],
          },
        });
        if (mode === "message") {
          const denied = yield* orchestrator
            .dispatch({
              type: "runtime-request.respond",
              commandId: CommandId.make("secret-agent-answer"),
              threadId,
              requestId,
              createdBy: "agent",
              creationSource: "mcp",
              answers: { color: "green" },
            })
            .pipe(Effect.flip);
          assert.match(String(denied.cause), /Only the user/);
          assert.equal(
            (yield* projections.getRuntimeRequest(threadId, requestId))?.status,
            "pending",
          );
        }
        yield* orchestrator.dispatch(
          mode === "live"
            ? {
                type: "runtime-request.respond",
                commandId: CommandId.make(`respond:${mode}`),
                threadId,
                requestId,
                createdBy: "agent",
                creationSource: "mcp",
                answers: { color: "green" },
                answeredBy: { threadId: ThreadId.make("answering-thread") },
              }
            : {
                type: "thread.user-input.dismiss",
                commandId: CommandId.make(`respond:${mode}`),
                threadId,
                requestId,
              },
        );
        assert.equal(
          (yield* projections.getRuntimeRequest(threadId, requestId))?.status,
          "resolved",
        );
        const response = yield* projections.getRuntimeResponseContext(threadId, requestId);
        assert.equal(response.node?.status, mode === "live" ? "completed" : "cancelled");
        assert.equal(response.item?.status, mode === "live" ? "completed" : "cancelled");
        if (mode === "live") {
          assert.equal(
            response.item?.type === "user_input_request" && response.item.answeredBy?.threadId,
            ThreadId.make("answering-thread"),
          );
        }
      }
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("workspace-control"),
        threadId,
        worktreePath: "/new-repo",
      });
      const thread = yield* projections.getThread(threadId);
      assert.equal(thread.title, "After");
      assert.equal(thread.modelSelection.model, "gpt-6");
      assert.equal(thread.runtimeMode, "approval-required");
      assert.deepEqual(
        (yield* projections.getThreadProviderContext(threadId)).providerSessions,
        [],
      );
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
          type, status, ordinal, updated_at, payload_json)
        VALUES ('obsolete-output', ${threadId}, NULL, NULL, NULL, NULL,
          'command_execution', 'completed', 900, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_plans
        (plan_id, thread_id, run_id, node_id, kind, status, payload_json)
        VALUES ('obsolete-plan', ${threadId}, NULL, 'old-node', 'proposed', 'completed', '{"obsolete":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_context_handoffs
        (context_handoff_id, thread_id, target_run_id, to_provider_thread_id, strategy, status, updated_at, payload_json)
        VALUES ('obsolete-handoff', ${threadId}, 'old-run', 'old-provider-thread', 'full_thread_summary', 'ready', ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("dispatch-with-old-history"),
        threadId,
        messageId: MessageId.make("fresh-input"),
        text: "Continue",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      const fresh = yield* projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["user_message"],
      });
      assert.isAbove(fresh.turnItems.at(-1)!.ordinal, 900);
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("archive-with-old-history"),
        threadId,
      });
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("delete-with-old-history"),
        threadId,
      });
      assert.isNotNull((yield* projections.getThread(threadId)).deletedAt);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("implements a proposed plan that the command projection leaves out", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:implement-plan");
    const planId = PlanId.make("plan:implement-plan");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-implement-plan"),
      threadId,
      projectId: ProjectId.make("project:implement-plan"),
      title: "Plan",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "plan",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("plan:implement-plan"),
      type: "plan.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: planId,
        threadId,
        runId: null,
        nodeId: NodeId.make("node:implement-plan"),
        kind: "proposed_plan",
        status: "active",
        markdown: "# Plan\n\n1. Do the thing.",
      },
    });

    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("implement-plan"),
      threadId,
      messageId: MessageId.make("implement-plan-input"),
      text: "Implement the plan.",
      attachments: [],
      sourcePlanRef: { threadId, planId },
      dispatchMode: { type: "defer_start" },
      createdBy: "user",
      creationSource: "web",
    });

    assert.equal((yield* projections.getPlan(threadId, planId))?.status, "completed");
  }).pipe(Effect.provide(testLayer)),
);

// Stop's settle follow-up runs after the provider interrupt returns, possibly
// long after the Stop (retries) or again (an effect replayed after a crash).
// A later run's background work is not that Stop's to end.
it.effect("settles only the stopped run's background work, once", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:settle-binding");
    const providerThreadId = ProviderThreadId.make("provider-thread:settle-binding");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-settle-binding"),
      threadId,
      projectId: ProjectId.make("project:settle-binding"),
      title: "Settle binding",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("settle-binding:provider-thread"),
      type: "provider-thread.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: providerThreadId,
        driver: adapter.driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 2,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    });
    const commandItem = (ordinal: number) => TurnItemId.make(`turn-item:settle-binding:${ordinal}`);
    for (const ordinal of [1, 2]) {
      const runId = RunId.make(`run:settle-binding:${ordinal}`);
      const attemptId = RunAttemptId.make(`attempt:settle-binding:${ordinal}`);
      const nodeId = NodeId.make(`node:settle-binding:${ordinal}`);
      const providerTurnId = ProviderTurnId.make(`provider-turn:settle-binding:${ordinal}`);
      yield* projections.apply({
        id: EventId.make(`settle-binding:run:${ordinal}`),
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: MessageId.make(`message:settle-binding:${ordinal}`),
          rootNodeId: nodeId,
          activeAttemptId: attemptId,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:attempt:${ordinal}`),
        type: "run-attempt.created",
        threadId,
        occurredAt: now,
        payload: {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId: instanceId,
          providerThreadId,
          providerTurnId,
          reason: "initial",
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:turn:${ordinal}`),
        type: "provider-turn.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: providerTurnId,
          providerThreadId,
          nodeId,
          runAttemptId: attemptId,
          nativeTurnRef: null,
          ordinal,
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:item:${ordinal}`),
        type: "turn-item.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: commandItem(ordinal),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: ordinal * 10,
          status: "running",
          title: `Background command ${ordinal}`,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "command_execution",
          input: `sleep ${ordinal}`,
        },
      });
    }
    const itemStatuses = Effect.map(projections.getThreadProjection(threadId), (projection) =>
      projection.turnItems
        .flatMap((item) => (item.type === "command_execution" ? [`${item.id}:${item.status}`] : []))
        .toSorted(),
    );
    // The settle that followed a Stop of run 1's turn, dispatched only after
    // run 2 had settled with work of its own.
    const settle = {
      type: "thread.background-work.settle",
      commandId: CommandId.make("stop-run-1:background-work-settled"),
      threadId,
      providerThreadId,
      providerTurnId: ProviderTurnId.make("provider-turn:settle-binding:1"),
    } as const;
    yield* orchestrator.dispatch(settle);
    assert.deepEqual(yield* itemStatuses, [
      `${commandItem(1)}:interrupted`,
      `${commandItem(2)}:running`,
    ]);

    // A settle that found nothing to end replays as a no-op, even after work
    // it would match appears: its receipt is recorded with no events.
    const emptySettle = {
      ...settle,
      commandId: CommandId.make("stop-run-1-again:background-work-settled"),
    };
    const first = yield* orchestrator.dispatch(emptySettle);
    assert.lengthOf(first.storedEvents, 0);
    yield* projections.apply({
      id: EventId.make("settle-binding:item:late"),
      type: "turn-item.updated",
      threadId,
      runId: RunId.make("run:settle-binding:1"),
      occurredAt: now,
      payload: {
        id: commandItem(3),
        threadId,
        runId: RunId.make("run:settle-binding:1"),
        nodeId: NodeId.make("node:settle-binding:1"),
        providerThreadId,
        providerTurnId: ProviderTurnId.make("provider-turn:settle-binding:1"),
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 30,
        status: "running",
        title: "Late background command",
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "command_execution",
        input: "sleep 3",
      },
    });
    const replayed = yield* orchestrator.dispatch(emptySettle);
    assert.lengthOf(replayed.storedEvents, 0);
    assert.deepEqual(yield* itemStatuses, [
      `${commandItem(1)}:interrupted`,
      `${commandItem(2)}:running`,
      `${commandItem(3)}:running`,
    ]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each([false, true])(
  "drops a stale question wake (missed terminal event: %s)",
  (missedEvent) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const reactor = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
      const eventSink = yield* EventSink.EventSinkV2;
      const parentThreadId = ThreadId.make("thread:stale-question-parent");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-stale-question-parent"),
        threadId: parentThreadId,
        projectId: ProjectId.make("project:stale-question"),
        title: "Parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("start-stale-question-parent"),
        threadId: parentThreadId,
        messageId: MessageId.make("message:stale-question-parent"),
        text: "Delegate the proof",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const parentRun = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;
      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("delegate-stale-question-task"),
        parentThreadId,
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId!,
        task: "Capture the proof",
        completionWake: "settled_only",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const task = (yield* projections.getThreadProjection(parentThreadId)).subagents[0]!;
      const childRun = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"]))
        .runs[0]!;
      const now = yield* DateTime.now;
      const question = {
        id: EventId.make("event:stale-question"),
        type: "runtime-request.updated",
        threadId: task.childThreadId!,
        runId: childRun.id,
        occurredAt: now,
        payload: {
          id: RuntimeRequestId.make("request:stale-question"),
          nodeId: childRun.rootNodeId!,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "message" },
          createdAt: now,
          resolvedAt: null,
        },
      } satisfies OrchestrationV2DomainEvent;
      yield* eventSink.write({ events: [question] });
      yield* reactor.handle(question);
      const wake = (yield* projections.getThreadRecords(parentThreadId, [
        "messages",
      ])).messages.find((message) => message.notification !== undefined)!;
      const wakeRun = () =>
        projections
          .getThreadRecords(parentThreadId, ["runs"])
          .pipe(Effect.map(({ runs }) => runs.find((run) => run.userMessageId === wake.id)));
      assert.equal((yield* wakeRun())?.status, "queued");

      // The child finishes without ever resolving its message-capability question.
      const childCompleted = {
        id: EventId.make("event:stale-question-child-completed"),
        type: "run.updated",
        threadId: task.childThreadId!,
        runId: childRun.id,
        occurredAt: now,
        payload: { ...childRun, status: "completed", completedAt: now },
      } satisfies OrchestrationV2DomainEvent;
      const taskCompleted = {
        id: EventId.make("event:stale-question-task-completed"),
        type: "subagent.updated",
        threadId: parentThreadId,
        occurredAt: now,
        payload: { ...task, status: "completed", result: "Proof captured.", completedAt: now },
      } satisfies OrchestrationV2DomainEvent;
      yield* eventSink.write({
        commandId: CommandId.make("command:runtime-reconcile:stale-question"),
        events: [childCompleted, taskCompleted],
      });
      yield* reactor.handle(childCompleted);
      if (missedEvent) {
        // An acknowledged result drops the task from the parent's command projection.
        yield* orchestrator.dispatch({
          type: "delegated_task.completion-delivery.acknowledge",
          commandId: CommandId.make("ack-stale-question-task"),
          parentThreadId,
          taskId: task.id,
          observedByRunId: parentRun.id,
        });
        // Persisted terminal state can predate the reactor subscription after restart.
        yield* projections.apply({
          id: EventId.make("event:stale-question-parent-finished"),
          type: "run.updated",
          threadId: parentThreadId,
          occurredAt: now,
          payload: { ...parentRun, status: "completed", completedAt: now },
        });
        yield* orchestrator.dispatch({
          type: "queue.resume",
          commandId: CommandId.make("resume-stale-question"),
          threadId: parentThreadId,
        });
      } else {
        yield* reactor.handle(taskCompleted);
      }
      assert.equal((yield* wakeRun())?.status, "cancelled");
      if (missedEvent) {
        const before = (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.length;
        const delayedQuestion = {
          ...question,
          id: EventId.make("event:delayed-question"),
          payload: { ...question.payload, id: RuntimeRequestId.make("request:delayed-question") },
        };
        yield* eventSink.write({ events: [delayedQuestion] });
        yield* reactor.handle(delayedQuestion);
        // A stale delivery is accepted without starting work, not rejected.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("stale-question-redelivery"),
          threadId: parentThreadId,
          messageId: MessageId.make("message:stale-question-redelivery"),
          text: "Answer the delegated question",
          notification: {
            source: {
              kind: "delegated_task",
              taskIds: [task.id],
              childThreadId: task.childThreadId!,
            },
            outcome: "updated",
            summary: "Delegated task has a question",
          },
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        });
        assert.equal(
          (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.length,
          before,
        );
        return;
      }

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("stale-question-followup"),
        threadId: task.childThreadId!,
        messageId: MessageId.make("message:stale-question-followup"),
        text: "Capture another proof",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const followup = (yield* projections.getThreadRecords(task.childThreadId!, [
        "runs",
      ])).runs.find((run) => run.userMessageId === "message:stale-question-followup")!;
      const followupQuestion = {
        ...question,
        id: EventId.make("event:stale-question-followup"),
        runId: followup.id,
        payload: {
          ...question.payload,
          id: RuntimeRequestId.make("request:stale-question-followup"),
          nodeId: followup.rootNodeId!,
        },
      };
      yield* eventSink.write({ events: [followupQuestion] });
      yield* reactor.handle(followupQuestion);
      const followupWake = (yield* projections.getThreadRecords(parentThreadId, [
        "runs",
      ])).runs.find(
        (run) =>
          run.userMessageId ===
          `message:delegated-task-question:${parentThreadId}:${followupQuestion.payload.id}`,
      )!;
      assert.equal(followupWake.status, "queued");
      yield* reactor.handle(taskCompleted);
      assert.equal(
        (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
          (run) => run.id === followupWake.id,
        )?.status,
        "queued",
      );
      yield* projections.apply({
        id: EventId.make("event:followup-question-parent-finished"),
        type: "run.updated",
        threadId: parentThreadId,
        occurredAt: now,
        payload: { ...parentRun, status: "completed", completedAt: now },
      });
      yield* orchestrator.dispatch({
        type: "queue.resume",
        commandId: CommandId.make("resume-followup-question"),
        threadId: parentThreadId,
      });
      assert.equal(
        (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
          (run) => run.id === followupWake.id,
        )?.status,
        "starting",
      );
    }).pipe(Effect.provide(DelegatedTaskQuestionReactor.layer.pipe(Layer.provideMerge(testLayer)))),
);

const seedQuestionTask = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const reactor = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
  const parentThreadId = ThreadId.make("thread:question-parent");
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create-question-parent"),
    threadId: parentThreadId,
    projectId: ProjectId.make("project:question"),
    title: "Parent",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("start-question-parent"),
    threadId: parentThreadId,
    messageId: MessageId.make("message:question-parent"),
    text: "Delegate the research",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const parentRun = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;
  yield* orchestrator.dispatch({
    type: "delegated_task.request",
    commandId: CommandId.make("delegate-question-task"),
    parentThreadId,
    parentRunId: parentRun.id,
    parentNodeId: parentRun.rootNodeId!,
    task: "Research the sources",
    completionWake: "settled_only",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "agent",
    creationSource: "mcp",
  });
  const task = (yield* projections.getThreadProjection(parentThreadId)).subagents[0]!;
  const childRun = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"])).runs[0]!;
  const now = yield* DateTime.now;
  const requestEvent = (
    eventId: string,
    requestId: string,
    responseCapability: "live" | "message" = "message",
    kind: "user_input" | "command" = "user_input",
    run = childRun,
  ) =>
    ({
      id: EventId.make(eventId),
      type: "runtime-request.updated",
      threadId: task.childThreadId!,
      runId: run.id,
      occurredAt: now,
      payload: {
        id: RuntimeRequestId.make(requestId),
        nodeId: run.rootNodeId!,
        providerTurnId: null,
        nativeRequestRef: null,
        kind,
        status: "pending",
        responseCapability:
          responseCapability === "live"
            ? { type: "live", providerSessionId: ProviderSessionId.make("session:question") }
            : { type: "message" },
        createdAt: now,
        resolvedAt: null,
      },
    }) satisfies OrchestrationV2DomainEvent;
  return {
    orchestrator,
    projections,
    reactor,
    parentThreadId,
    parentRun,
    task,
    childRun,
    now,
    requestEvent,
  };
});

const delegatedQuestionLayer = DelegatedTaskQuestionReactor.layer.pipe(
  Layer.provideMerge(testLayer),
);

const seedRecoveredQuestions = Effect.gen(function* () {
  const context = yield* seedQuestionTask;
  const { projections, childRun, requestEvent, now } = context;
  const threadId = childRun.threadId;
  const root = (yield* projections.getThreadRecords(threadId, ["nodes"])).nodes.find(
    (node) => node.id === childRun.rootNodeId,
  )!;
  // The process ended between storing the questions and telling the parent.
  const requests = yield* Effect.forEach(["one", "two"], (name) =>
    Effect.gen(function* () {
      const event = requestEvent("event:" + name, "question:" + name);
      const nodeId = NodeId.make("node:" + name);
      const request = { ...event.payload, nodeId };
      yield* projections.apply({
        id: EventId.make("node:" + name),
        type: "node.updated",
        threadId,
        occurredAt: now,
        payload: {
          ...root,
          id: nodeId,
          parentNodeId: root.id,
          kind: "user_input_request",
          status: "waiting",
          runtimeRequestId: request.id,
          countsForRun: false,
        },
      });
      yield* projections.apply({ ...event, payload: request });
      yield* projections.apply({
        id: EventId.make("item:" + name),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          type: "user_input_request",
          id: TurnItemId.make(name),
          threadId,
          runId: childRun.id,
          nodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: name === "one" ? 1 : 2,
          title: null,
          status: "waiting",
          startedAt: now,
          updatedAt: now,
          completedAt: null,
          requestId: request.id,
          questions: [{ id: name, header: name, question: "Where?", options: [] }],
          responseMode: "message",
        },
      });
      return request.id;
    }),
  );
  yield* projections.apply({
    id: EventId.make("cancelled-child"),
    type: "run.updated",
    threadId,
    runId: childRun.id,
    occurredAt: now,
    payload: { ...childRun, status: "cancelled", completedAt: now },
  });
  yield* context.orchestrator.recoverDelegatedTasks;
  return { ...context, threadId, requests };
});

it.effect("recovers missed child question notifications once, even if the live event follows", () =>
  Effect.gen(function* () {
    const { projections, parentThreadId, reactor, requestEvent } = yield* seedRecoveredQuestions;
    const wakes = () =>
      projections
        .getThreadProjection(parentThreadId)
        .pipe(
          Effect.map((p) => p.messages.filter((message) => message.notification !== undefined)),
        );
    assert.isEmpty(yield* wakes());
    yield* reactor.recover;
    assert.lengthOf(yield* wakes(), 2);
    yield* reactor.recover;
    yield* reactor.handle(requestEvent("event:late", "question:one"));
    assert.lengthOf(yield* wakes(), 2);
  }).pipe(Effect.provide(delegatedQuestionLayer)),
);

it.effect.each(["dismiss", "cancel"] as const)(
  "settles a recovered child after the last question is closed by %s",
  (method) =>
    Effect.gen(function* () {
      const { orchestrator, projections, parentThreadId, threadId, requests } =
        yield* seedRecoveredQuestions;
      const task = () =>
        projections.getThreadProjection(parentThreadId).pipe(Effect.map((p) => p.subagents[0]!));
      const close = (requestId: RuntimeRequestId) =>
        orchestrator.dispatch({
          commandId: CommandId.make("close:" + requestId),
          threadId,
          requestId,
          ...(method === "dismiss"
            ? { type: "thread.user-input.dismiss" as const }
            : { type: "runtime-request.respond" as const, decision: "cancel" as const }),
        });
      assert.isNull((yield* task()).result);
      yield* close(requests[0]!);
      assert.isNull((yield* task()).result);
      yield* close(requests[1]!);
      assert.equal((yield* task()).status, "cancelled");
      assert.isNotNull((yield* task()).result);
    }).pipe(Effect.provide(delegatedQuestionLayer)),
);

it.effect("wakes the parent once when its delegated task asks a question", () =>
  Effect.gen(function* () {
    const {
      orchestrator,
      projections,
      reactor,
      parentThreadId,
      parentRun,
      task,
      now,
      requestEvent,
    } = yield* seedQuestionTask;
    const question = requestEvent("event:question", "request:question", "live");
    const asyncQuestion = requestEvent("event:async-question", "request:async-question");
    const answered = requestEvent("event:answered", "request:answered", "live");
    const approval = requestEvent("event:approval", "request:approval", "message", "command");
    const eventSink = yield* EventSink.EventSinkV2;
    yield* eventSink.write({
      events: [question, asyncQuestion, answered, approval],
    });

    yield* reactor.handle(question);
    assert.isFalse(
      (yield* projections.getThreadProjection(parentThreadId)).messages.some(
        (message) => message.notification !== undefined,
      ),
    );
    yield* reactor.handle(asyncQuestion);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      1,
    );
    yield* reactor.handle(asyncQuestion);
    yield* reactor.handle(answered);
    yield* eventSink.write({
      events: [
        {
          ...answered,
          id: EventId.make("event:answered-resolved"),
          payload: { ...answered.payload, status: "resolved", resolvedAt: now },
        },
      ],
    });
    yield* reactor.handle(answered);
    yield* reactor.handle(approval);

    const wakes = (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
      (message) => message.notification !== undefined,
    );
    assert.include(wakes[0]?.text, "asked a question and is still working");
    assert.deepEqual(
      wakes.map((message) => message.notification),
      [
        {
          source: {
            kind: "delegated_task",
            taskIds: [task.id],
            childThreadId: task.childThreadId!,
          },
          outcome: "updated",
          summary: 'Delegated task "Research the sources" has a question',
        },
      ],
    );

    const wakeRun = (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
      (run) => run.userMessageId === wakes[0]!.id,
    )!;
    assert.equal(wakeRun.status, "queued");
    const resolved = {
      ...asyncQuestion,
      id: EventId.make("event:question-resolved"),
      payload: { ...asyncQuestion.payload, status: "resolved" as const, resolvedAt: now },
    };
    yield* eventSink.write({ events: [resolved] });
    yield* reactor.handle(resolved);
    assert.equal(
      (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
        (run) => run.id === wakeRun.id,
      )?.status,
      "cancelled",
    );
    const parentCompleted = {
      id: EventId.make("event:question-parent-completed"),
      type: "run.updated",
      threadId: parentThreadId,
      runId: parentRun.id,
      occurredAt: now,
      payload: { ...parentRun, status: "completed", completedAt: now },
    } satisfies OrchestrationV2DomainEvent;
    for (const status of [
      "preparing",
      "starting",
      "running",
      "queued",
      "cancelled",
      "rolled_back",
      "interrupted",
    ] as const) {
      yield* reactor.handle({ ...parentCompleted, payload: { ...parentRun, status } });
    }
    assert.equal(
      (yield* projections.getThreadRecords(parentThreadId, ["messages"])).messages.length,
      2,
    );
    yield* eventSink.write({ events: [parentCompleted] });
    for (const state of ["disposed", "pending"] as const) {
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`event:question-task-${state}`),
            type: "subagent.updated",
            threadId: parentThreadId,
            occurredAt: now,
            payload: { ...task, completionDelivery: { state, observedByRunId: null } },
          },
        ],
      });
      yield* reactor.handle(parentCompleted);
      if (state === "disposed") {
        assert.equal(
          (yield* projections.getThreadRecords(parentThreadId, ["messages"])).messages.length,
          2,
        );
      }
    }
    yield* reactor.handle(parentCompleted);
    const caughtUp = (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
      (message) => message.notification !== undefined,
    );
    assert.equal(caughtUp.length, 2);
    assert.equal(
      caughtUp.filter((message) => message.text.includes(`requestId ${question.payload.id}.`))
        .length,
      1,
    );
    assert.include(caughtUp[1]?.text, "is blocked on a question");
    assert.isFalse(
      caughtUp.some((message) => message.text.includes(`requestId ${answered.payload.id}.`)),
    );
    yield* reactor.handle(question);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      2,
    );
    const terminalQuestion = requestEvent(
      "event:terminal-question",
      "request:terminal-question",
      "live",
    );
    yield* eventSink.write({ events: [terminalQuestion] });
    yield* reactor.handle(terminalQuestion);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      3,
    );
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("event:question-parent-running-again"),
          type: "run.updated",
          threadId: parentThreadId,
          runId: parentRun.id,
          occurredAt: now,
          payload: { ...parentRun, status: "running", completedAt: null },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "delegated_task.wake-policy",
      commandId: CommandId.make("terminal-question-wait-ended"),
      parentThreadId,
      taskId: task.id,
      completionWake: "always",
    });
    const upgradedQuestion = requestEvent(
      "event:upgraded-question",
      "request:upgraded-question",
      "live",
    );
    yield* eventSink.write({ events: [upgradedQuestion] });
    yield* reactor.handle(upgradedQuestion);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      4,
    );
    const waitDelivered = requestEvent("event:wait-delivered", "request:wait-delivered", "live");
    const waitDeliveredParentCompleted = {
      ...parentCompleted,
      id: EventId.make("event:wait-delivered-parent-completed"),
    };
    yield* eventSink.write({ events: [waitDelivered, waitDeliveredParentCompleted] });
    yield* reactor.handle(waitDeliveredParentCompleted);
    assert.isFalse(
      (yield* projections.getThreadProjection(parentThreadId)).messages.some((message) =>
        message.text.includes(`requestId ${waitDelivered.payload.id}.`),
      ),
    );
    // A reactor read can finish before Stop, with dispatch waiting on the parent lock.
    const staleQuestion = {
      type: "message.dispatch" as const,
      commandId: CommandId.make("stale-question-after-stop"),
      threadId: parentThreadId,
      messageId: MessageId.make("message:stale-question-after-stop"),
      text: "A child needs an answer",
      notification: {
        source: {
          kind: "delegated_task" as const,
          taskIds: [task.id],
          childThreadId: task.childThreadId!,
        },
        outcome: "updated" as const,
        summary: "Child question",
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" as const },
      createdBy: "agent" as const,
      creationSource: "server" as const,
    };
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-before-question-dispatch"),
      threadId: parentThreadId,
    });
    const stopped = yield* projections.getThreadProjection(parentThreadId);
    yield* orchestrator.dispatch(staleQuestion);
    const afterStale = yield* projections.getThreadProjection(parentThreadId);
    assert.deepEqual(afterStale.runs, stopped.runs);
    assert.deepEqual(afterStale.messages, stopped.messages);
  }).pipe(Effect.provide(DelegatedTaskQuestionReactor.layer.pipe(Layer.provideMerge(testLayer)))),
);

it.effect("a user message dispatched first stays run 1 when its lineage read is slow", () => {
  const threadId = ThreadId.make("thread:dispatch-order");
  // Simulate a slow lineage lookup before the first dispatch takes its thread lock.
  const lineageReadEntered = Deferred.makeUnsafe<void>();
  const lineageReadRelease = Deferred.makeUnsafe<void>();
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-dispatch-order"),
      threadId,
      projectId: ProjectId.make("project:dispatch-order"),
      title: "Dispatch order",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const message = (id: string, createdBy: "user" | "agent") =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        threadId,
        messageId: MessageId.make(id),
        text: id,
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy,
        creationSource: createdBy === "user" ? "web" : "server",
      });

    const store = yield* ProjectionStore.ProjectionStoreV2;
    const getThread = store.getThread;
    let gateArmed = true;
    const lineage = vi.spyOn(store, "getThread").mockImplementation((id) => {
      if (!gateArmed || id !== threadId) return getThread(id);
      gateArmed = false;
      return Deferred.succeed(lineageReadEntered, undefined).pipe(
        Effect.andThen(Deferred.await(lineageReadRelease)),
        Effect.andThen(getThread(id)),
      );
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lineage.mockRestore();
      }),
    );
    const user = yield* message("message:user-first", "user").pipe(Effect.forkChild);
    yield* Deferred.await(lineageReadEntered);
    // The second command would take the free thread lock while the first is still looking up its owner.
    const agent = yield* message("message:agent-second", "agent").pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Deferred.succeed(lineageReadRelease, undefined);
    yield* Fiber.join(agent);
    yield* Fiber.join(user);

    const { runs } = yield* orchestrator.getThreadProjection(threadId);
    assert.deepEqual(
      runs.toSorted((left, right) => left.ordinal - right.ordinal).map((run) => run.userMessageId),
      [MessageId.make("message:user-first"), MessageId.make("message:agent-second")],
    );
  }).pipe(Effect.provide(testLayer));
});
