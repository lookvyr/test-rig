import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as ProjectService from "../project/ProjectService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import { OrchestratorProjectionError } from "../orchestration-v2/Orchestrator.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ORCHESTRATOR_MCP_RUNNING_TASK_NEXT,
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RuntimeRequestId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ServerCommand,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Deferred from "effect/Deferred";

import type { ProviderAdapterV2Shape } from "../orchestration-v2/ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { DispatchModeLimit } from "../orchestration-v2/DispatchModeLimit.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/Services/ProviderRegistry.ts";
import { buildUnavailableProviderSnapshot } from "../provider/unavailableProviderSnapshot.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";

const layerOrchestratorService = OrchestratorMcpService.layer.pipe(
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
  Layer.provide(TaskFolders.layerTest),
);

const cancellationShell = (
  id: ThreadId,
  runtimeMode: OrchestrationV2ThreadShell["runtimeMode"] = "auto",
) =>
  ({
    id,
    archivedAt: null,
    deletedAt: null,
    activeRunId: RunId.make(`run:${id}`),
    runtimeMode,
    interactionMode: "default",
    providerInstanceId: ProviderInstanceId.make("codex"),
  }) as OrchestrationV2ThreadShell;
const cancellationTree = {
  getThreadShell: (id: ThreadId) => Effect.succeed(cancellationShell(id)),
  listAppOwnedChildThreadIds: () => Effect.succeed([]),
};

describe("OrchestratorMcpService", () => {
  it("held child runs do not count as pending work", () => {
    const run = {
      id: RunId.make("run:child"),
      ordinal: 2,
      status: "queued",
      queueHeld: true,
    } as OrchestrationV2ThreadProjection["runs"][number];
    assert.isFalse(OrchestratorMcpService.hasPendingChildRuns({ runs: [run] }, undefined));
    assert.isTrue(
      OrchestratorMcpService.hasPendingChildRuns(
        { runs: [{ ...run, queueHeld: false }] },
        undefined,
      ),
    );
    assert.isTrue(
      OrchestratorMcpService.hasPendingChildRuns(
        { runs: [{ ...run, queueHeld: undefined }] },
        undefined,
      ),
    );
  });
  it.effect("reports a restart-cut child as working until its continuation settles", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-restart-parent");
      const childThreadId = ThreadId.make("thread:mcp-restart-child");
      const taskId = NodeId.make("node:mcp-restart-task");
      const dispatched = yield* Ref.make(0);
      let awaitsRestart = true;
      let readFails = true;
      const parentProjection = {
        thread: { id: parentThreadId },
        runs: [],
        contextTransfers: [],
        subagents: [
          {
            id: taskId,
            threadId: parentThreadId,
            origin: "app_owned",
            childThreadId,
            driver: "codex",
            model: "gpt-5.6-terra",
            status: "running",
            result: null,
            completionDelivery: { state: "pending" },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      const childProjection = {
        thread: { id: childThreadId },
        runs: [{ id: RunId.make("run:mcp-restart-child"), ordinal: 1, status: "cancelled" }],
        contextTransfers: [],
        messages: [],
        subagents: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
        turnItems: [],
      } as unknown as OrchestrationV2ThreadProjection;
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: (threadId) =>
            Effect.succeed(threadId === parentThreadId ? parentProjection : childProjection),
          findAppOwnedTaskThreadId: (id) =>
            Effect.succeed(id === NodeId.make("node:other") ? ThreadId.make("thread:other") : null),
          delegatedTaskResultPending: () =>
            readFails
              ? Effect.fail(new OrchestratorProjectionError({ threadId: childThreadId }))
              : Effect.succeed(awaitsRestart),
          dispatch: () => Ref.update(dispatched, (count) => count + 1).pipe(Effect.as({} as never)),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-restart"),
        threadId: parentThreadId,
        providerSessionId: "provider-session:mcp-restart",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const foreign = yield* service
          .taskStatus(scope, NodeId.make("node:other"))
          .pipe(Effect.flip);
        assert.equal(foreign.code, "task_not_found");
        assert.include(foreign.message, "belongs to thread thread:other");
        const missing = yield* service
          .taskStatus(scope, NodeId.make("node:missing"))
          .pipe(Effect.flip);
        assert.include(missing.message, taskId);
        const failed = yield* service.taskStatus(scope, taskId).pipe(Effect.flip);
        assert.equal(failed.code, "orchestration_error");
        assert.equal(yield* Ref.get(dispatched), 0);
        readFails = false;
        const held = yield* service.taskStatus(scope, taskId);
        assert.equal(held.status, "running");
        assert.equal(held.workState, "working");
        assert.isNull(held.summary);
        // Acknowledging the cut run would suppress the real result's wake.
        assert.equal(yield* Ref.get(dispatched), 0);
        awaitsRestart = false;
        const settled = yield* service.taskStatus(scope, taskId);
        assert.equal(settled.status, "cancelled");
        assert.equal(yield* Ref.get(dispatched), 1);
      }).pipe(
        Effect.provide(
          layerOrchestratorService
            .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
            .pipe(Layer.provide(dependencies)),
        ),
      );
    }),
  );

  it.effect("retries terminal acknowledgement with a fresh command id", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-ack-parent");
      const childThreadId = ThreadId.make("thread:mcp-ack-child");
      const childRunId = RunId.make("run:mcp-ack-child");
      const taskId = NodeId.make("node:mcp-ack-task");
      const acknowledgementCommandIds = yield* Ref.make<ReadonlyArray<string>>([]);
      const acknowledgementAttempts = yield* Ref.make(0);
      const parentProjection = {
        thread: { id: parentThreadId },
        runs: [],
        contextTransfers: [],
        subagents: [
          {
            id: taskId,
            threadId: parentThreadId,
            origin: "app_owned",
            childThreadId,
            driver: "codex",
            model: "gpt-5.6-terra",
            result: "terminal result",
            completionDelivery: { state: "pending" },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      const childProjection = {
        thread: { id: childThreadId },
        runs: [{ id: childRunId, ordinal: 1, status: "completed" }],
        contextTransfers: [],
        messages: [],
        subagents: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
      } as unknown as OrchestrationV2ThreadProjection;
      let hasNestedWork = true;
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: (threadId) =>
            Effect.succeed(
              threadId === parentThreadId
                ? hasNestedWork
                  ? {
                      ...parentProjection,
                      subagents: parentProjection.subagents.map((task) => ({
                        ...task,
                        result: null,
                        status: "running" as const,
                      })),
                    }
                  : parentProjection
                : hasNestedWork
                  ? {
                      ...childProjection,
                      subagents: [
                        { ...parentProjection.subagents[0]!, status: "running" as const },
                      ],
                    }
                  : childProjection,
            ),
          dispatch: (command) =>
            Ref.update(acknowledgementCommandIds, (commandIds) => [
              ...commandIds,
              String(command.commandId),
            ]).pipe(
              Effect.andThen(Ref.updateAndGet(acknowledgementAttempts, (count) => count + 1)),
              Effect.flatMap((attempt) =>
                attempt === 1
                  ? Effect.fail(new Error("simulated acknowledgement failure") as never)
                  : Effect.succeed({} as never),
              ),
            ),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-ack"),
        threadId: parentThreadId,
        providerSessionId: "provider-session:mcp-ack",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const pending = yield* service.taskStatus(scope, taskId);
        assert.equal(pending.status, "running");
        assert.equal(pending.workState, "waiting_for_children");
        assert.isNull(pending.summary);
        assert.equal(yield* Ref.get(acknowledgementAttempts), 0);
        hasNestedWork = false;
        const error = yield* service.taskStatus(scope, taskId).pipe(Effect.flip);
        assert.equal(error.code, "orchestration_error");

        const result = yield* service.taskStatus(scope, taskId);
        assert.equal(result.status, "completed");
        assert.equal(result.summary, "terminal result");
        const commandIds = yield* Ref.get(acknowledgementCommandIds);
        assert.equal(commandIds.length, 2);
        assert.notEqual(commandIds[0], commandIds[1]);
      }).pipe(
        Effect.provide(
          layerOrchestratorService
            .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
            .pipe(Layer.provide(dependencies)),
        ),
      );
    }),
  );

  it.effect("does not dispose delivery for an unowned legacy task with no active child run", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-cancel-parent");
      const childThreadId = ThreadId.make("thread:mcp-cancel-child");
      const taskId = NodeId.make("node:mcp-cancel-task");
      const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const parentProjection = {
        thread: cancellationShell(parentThreadId),
        runs: [],
        contextTransfers: [],
        subagents: [
          {
            id: taskId,
            threadId: parentThreadId,
            origin: "app_owned",
            childThreadId,
            driver: "codex",
            model: "gpt-5.6-terra",
            result: null,
            completionDelivery: { state: "pending" },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      const childProjection = {
        thread: { id: childThreadId },
        runs: [],
        contextTransfers: [],
        messages: [],
        subagents: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
      } as unknown as OrchestrationV2ThreadProjection;
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          ...cancellationTree,
          getThreadRecords: (threadId) =>
            Effect.succeed(threadId === parentThreadId ? parentProjection : childProjection),
          dispatch: (command) =>
            Ref.update(dispatched, (commands) => [...commands, command]).pipe(
              Effect.as({} as never),
            ),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-cancel"),
        threadId: parentThreadId,
        providerSessionId: "provider-session:mcp-cancel",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const error = yield* service
          .cancelTask(scope, { taskId, clientRequestId: "cancel-unstarted-task" })
          .pipe(Effect.flip);
        assert.equal(error.code, "task_not_cancellable");
        assert.deepEqual(yield* Ref.get(dispatched), []);
      }).pipe(
        Effect.provide(
          layerOrchestratorService
            .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
            .pipe(Layer.provide(dependencies)),
        ),
      );
    }),
  );

  it.effect.each(["orphan", "held"] as const)(
    "routes %s cancellation to an owned task stop",
    (kind) =>
      Effect.gen(function* () {
        const parentThreadId = ThreadId.make("thread:mcp-cancel-parent");
        const childThreadId = ThreadId.make("thread:mcp-cancel-child");
        const taskId = NodeId.make("node:mcp-cancel-task");
        const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const parentProjection = {
          thread: cancellationShell(parentThreadId),
          runs: [],
          contextTransfers: [],
          subagents: [
            {
              id: taskId,
              runId: RunId.make("run:parent"),
              status: "running",
              threadId: parentThreadId,
              origin: "app_owned",
              childThreadId,
              driver: "codex",
              model: "gpt-5.6-terra",
              result: null,
              completionDelivery: { state: "pending" },
            },
          ],
        } as unknown as OrchestrationV2ThreadProjection;
        const childProjection = {
          thread: { id: childThreadId },
          runs:
            kind === "held"
              ? [
                  {
                    id: RunId.make("run:child"),
                    delegatedTaskId: taskId,
                    status: "queued",
                    ordinal: 1,
                    queueHeld: true,
                  },
                ]
              : [],
          contextTransfers: [],
          messages: [],
          subagents: [],
          providerThreads: [],
          providerTurns: [],
          runtimeRequests: [],
        } as unknown as OrchestrationV2ThreadProjection;
        const dependencies = Layer.mergeAll(
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            ...cancellationTree,
            getThreadRecords: (threadId) =>
              Effect.succeed(threadId === parentThreadId ? parentProjection : childProjection),
            stopDelegatedTasks: () => Effect.void,
            dispatch: (command) =>
              Ref.update(dispatched, (commands) => [...commands, command]).pipe(
                Effect.as({ storedEvents: [] } as never),
              ),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
            list: () => Effect.succeed([]),
          }),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        );
        const scope: McpInvocationScope = {
          environmentId: EnvironmentId.make("environment:mcp-cancel"),
          threadId: parentThreadId,
          providerSessionId: "provider-session:mcp-cancel",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        };

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const result = yield* service.cancelTask(scope, {
            taskId,
            clientRequestId: "cancel-owned-task",
          });
          assert.equal(result.status, kind === "held" ? "cancel_requested" : "cancelled");
          const commands = yield* Ref.get(dispatched);
          assert.lengthOf(commands, 1);
          assert.deepInclude(commands[0], {
            type: "thread.stop",
            threadId: childThreadId,
            expectedParentThreadId: parentThreadId,
            stopDelegatedTasks: false,
            cancelTask: { parentThreadId, taskId },
          });
        }).pipe(
          Effect.provide(
            layerOrchestratorService
              .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
              .pipe(Layer.provide(dependencies)),
          ),
        );
      }),
  );

  it.effect("does not dispose delivery when the child stop fails", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-cancel-failed-parent");
      const childThreadId = ThreadId.make("thread:mcp-cancel-failed-child");
      const childRunId = RunId.make("run:mcp-cancel-failed-child");
      const taskId = NodeId.make("node:mcp-cancel-failed-task");
      const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const parentProjection = {
        thread: cancellationShell(parentThreadId),
        runs: [],
        contextTransfers: [],
        subagents: [
          {
            id: taskId,
            threadId: parentThreadId,
            origin: "app_owned",
            childThreadId,
            driver: "codex",
            model: "gpt-5.6-terra",
            result: null,
            completionDelivery: { state: "pending" },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      const childProjection = {
        thread: { id: childThreadId },
        runs: [{ id: childRunId, status: "running" }],
        contextTransfers: [],
        messages: [],
        subagents: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
      } as unknown as OrchestrationV2ThreadProjection;
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          ...cancellationTree,
          getThreadRecords: (threadId) =>
            Effect.succeed(threadId === parentThreadId ? parentProjection : childProjection),
          dispatch: (command) =>
            Ref.update(dispatched, (commands) => [...commands, command]).pipe(
              Effect.andThen(Effect.fail(new Error("simulated stop failure") as never)),
            ),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-cancel-failed"),
        threadId: parentThreadId,
        providerSessionId: "provider-session:mcp-cancel-failed",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const error = yield* service
          .cancelTask(scope, { taskId, clientRequestId: "cancel-failed-task" })
          .pipe(Effect.flip);
        assert.equal(error.code, "task_not_cancellable");
        assert.deepEqual(
          (yield* Ref.get(dispatched)).map((command) => (command as { type: string }).type),
          ["thread.stop"],
        );
      }).pipe(
        Effect.provide(
          layerOrchestratorService
            .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
            .pipe(Layer.provide(dependencies)),
        ),
      );
    }),
  );

  it.effect.each([
    ["Auto can cancel Full access descendants", "auto", "full-access", "full-access", true],
    [
      "an elevated child blocks the whole stop",
      "approval-required",
      "auto",
      "approval-required",
      false,
    ],
    [
      "an elevated grandchild blocks the whole stop",
      "approval-required",
      "approval-required",
      "full-access",
      false,
    ],
  ] as const)(
    "cancelling later work on a terminal task: %s",
    ([, parentMode, childMode, descendantMode, allowed]) =>
      Effect.gen(function* () {
        const parentThreadId = ThreadId.make("thread:cancel-terminal-parent");
        const childThreadId = ThreadId.make("thread:cancel-terminal-child");
        const grandchildThreadId = ThreadId.make("thread:cancel-terminal-grandchild");
        const taskId = NodeId.make("node:cancel-terminal-task");
        const dispatched = yield* Ref.make<ReadonlyArray<OrchestrationV2ServerCommand>>([]);
        const cascaded = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
        const parent = {
          thread: cancellationShell(parentThreadId, parentMode),
          runs: [],
          contextTransfers: [],
          subagents: [
            {
              id: taskId,
              threadId: parentThreadId,
              origin: "app_owned",
              childThreadId,
              driver: "codex",
              model: "test-model",
              status: "completed",
              result: "Published result",
              completionDelivery: { state: "disposed" },
            },
          ],
        } as unknown as OrchestrationV2ThreadProjection;
        const child = {
          thread: { id: childThreadId },
          runs: [{ id: RunId.make("run:later-work"), ordinal: 2, status: "running" }],
          contextTransfers: [],
          messages: [],
          turnItems: [],
          subagents: [],
          providerThreads: [],
          providerTurns: [],
          runtimeRequests: [],
        } as unknown as OrchestrationV2ThreadProjection;
        const dependencies = Layer.mergeAll(
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed(
                cancellationShell(
                  id,
                  id === parentThreadId
                    ? parentMode
                    : id === childThreadId
                      ? childMode
                      : descendantMode,
                ),
              ),
            listAppOwnedChildThreadIds: (id) =>
              Effect.succeed(id === childThreadId ? [grandchildThreadId] : []),
            getThreadRecords: (threadId) =>
              Effect.succeed(threadId === parentThreadId ? parent : child),
            dispatch: (command) =>
              Ref.update(dispatched, (commands) => [...commands, command]).pipe(
                Effect.as({} as never),
              ),
            stopDelegatedTasks: ({ threadId }) =>
              Ref.update(cascaded, (threads) => [...threads, threadId]),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
            list: () => Effect.succeed([]),
          }),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
        );
        const scope: McpInvocationScope = {
          environmentId: EnvironmentId.make("environment:cancel-terminal"),
          threadId: parentThreadId,
          providerSessionId: "provider-session:cancel-terminal",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        };
        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const cancel = service.cancelTask(scope, {
            taskId,
            clientRequestId: "cancel-terminal",
          });
          if (!allowed) {
            assert.equal((yield* cancel.pipe(Effect.flip)).code, "runtime_mode_escalation_denied");
            assert.deepEqual(yield* Ref.get(dispatched), []);
            assert.deepEqual(yield* Ref.get(cascaded), []);
            return;
          }
          const result = yield* cancel;
          assert.equal(result.status, "completed");
          const commands = yield* Ref.get(dispatched);
          assert.lengthOf(commands, 1);
          assert.deepInclude(commands[0], {
            type: "thread.stop",
            reason: "Stopped by an agent",
            stopDelegatedTasks: false,
          });
          assert.deepEqual(yield* Ref.get(cascaded), [childThreadId]);
          const status = yield* service.taskStatus(scope, taskId);
          assert.equal(status.summary, "Published result");
        }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(dependencies))));
      }),
  );

  it.effect("returns cancel requested when post-stop disposal fails", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-cancel-dispose-failed-parent");
      const childThreadId = ThreadId.make("thread:mcp-cancel-dispose-failed-child");
      const childRunId = RunId.make("run:mcp-cancel-dispose-failed-child");
      const taskId = NodeId.make("node:mcp-cancel-dispose-failed-task");
      const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const parentProjection = {
        thread: cancellationShell(parentThreadId),
        runs: [],
        contextTransfers: [],
        subagents: [
          {
            id: taskId,
            threadId: parentThreadId,
            origin: "app_owned",
            childThreadId,
            driver: "codex",
            model: "gpt-5.6-terra",
            result: null,
            completionDelivery: { state: "pending" },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      const childProjection = {
        thread: { id: childThreadId },
        runs: [{ id: childRunId, status: "running" }],
        contextTransfers: [],
        messages: [],
        subagents: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
      } as unknown as OrchestrationV2ThreadProjection;
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          ...cancellationTree,
          getThreadRecords: (threadId) =>
            Effect.succeed(threadId === parentThreadId ? parentProjection : childProjection),
          dispatch: (command) =>
            Ref.update(dispatched, (commands) => [...commands, command]).pipe(
              Effect.andThen(
                command.type === "delegated_task.completion-delivery.dispose"
                  ? Effect.fail(new Error("simulated disposal failure") as never)
                  : Effect.succeed({} as never),
              ),
            ),
          stopDelegatedTasks: () => Effect.void,
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-cancel-dispose-failed"),
        threadId: parentThreadId,
        providerSessionId: "provider-session:mcp-cancel-dispose-failed",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const result = yield* service.cancelTask(scope, {
          taskId,
          clientRequestId: "cancel-dispose-failed-task",
          reason: "A newer task replaces it",
        });
        assert.equal(result.status, "cancel_requested");
        assert.deepInclude((yield* Ref.get(dispatched))[0], {
          reason: "Stopped by an agent: A newer task replaces it",
        });
        assert.deepEqual(
          (yield* Ref.get(dispatched)).map((command) => (command as { type: string }).type),
          ["thread.stop", "delegated_task.completion-delivery.dispose"],
        );
      }).pipe(
        Effect.provide(
          layerOrchestratorService
            .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
            .pipe(Layer.provide(dependencies)),
        ),
      );
    }),
  );
});

describe("OrchestratorMcpService provider resolution", () => {
  const parentThreadId = ThreadId.make("thread:mcp-providers-parent");
  const childThreadId = ThreadId.make("thread:mcp-providers-child");
  const parentRunId = RunId.make("run:mcp-providers-parent");
  const parentNodeId = NodeId.make("node:mcp-providers-root");
  const taskId = NodeId.make("node:mcp-providers-task");
  const projectId = ProjectId.make("project:mcp-providers");
  const codexInstanceId = ProviderInstanceId.make("codex");
  const antigravityInstanceId = ProviderInstanceId.make("antigravity");

  const scope: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:mcp-providers"),
    threadId: parentThreadId,
    providerSessionId: "provider-session:mcp-providers",
    providerInstanceId: codexInstanceId,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };

  const providerSnapshot = (input: {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
    readonly model?: string;
    readonly enabled?: boolean;
  }): ServerProvider => ({
    instanceId: input.instanceId,
    driver: input.driver,
    enabled: input.enabled ?? true,
    installed: true,
    version: "test",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-09-13T00:00:00.000Z",
    models:
      input.model === undefined
        ? []
        : [{ slug: input.model, name: input.model, isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  });

  const adapterRegistryLayer = (instanceIds: ReadonlyArray<ProviderInstanceId>) =>
    Layer.succeed(
      ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
        list: () => Effect.succeed(instanceIds),
        get: (instanceId) =>
          instanceIds.includes(instanceId)
            ? Effect.succeed({ instanceId } as unknown as ProviderAdapterV2Shape)
            : Effect.fail(
                new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
              ),
      }),
    );

  const parentProjection = (
    subagents: ReadonlyArray<unknown>,
    modelSelection: {
      readonly instanceId: ProviderInstanceId;
      readonly model: string;
      readonly options?: ReadonlyArray<{ readonly id: string; readonly value: unknown }>;
    } = { instanceId: codexInstanceId, model: "gpt-5.4" },
  ): OrchestrationV2ThreadProjection =>
    ({
      thread: {
        id: parentThreadId,
        projectId,
        title: "MCP parent",
        createdBy: "user",
        creationSource: "web",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      runs: [
        {
          id: parentRunId,
          ordinal: 1,
          status: "running",
          rootNodeId: parentNodeId,
          providerInstanceId: codexInstanceId,
          modelSelection,
        },
      ],
      contextTransfers: [],
      subagents,
    }) as unknown as OrchestrationV2ThreadProjection;

  const childProjection = {
    thread: { id: childThreadId },
    runs: [],
    contextTransfers: [],
    messages: [],
    subagents: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;

  it.effect("inherits the parent tool selection and enforces each batched prompt’s own mode", () =>
    Effect.gen(function* () {
      const toolOverrides = {
        mcpServers: { build: false },
        skills: { "00000000-0000-4000-8000-000000000000": true },
      };
      const parent = parentProjection([]);
      const selections: Array<unknown> = [];
      const messageModes: Array<string | undefined> = [];
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: (threadId) =>
            Effect.succeed(
              threadId === parentThreadId
                ? { ...parent, thread: { ...parent.thread, toolOverrides } }
                : { ...childProjection, thread: { ...parent.thread, id: threadId } },
            ),
          dispatch: (command) =>
            Effect.gen(function* () {
              if (command.type === "message.dispatch")
                messageModes.push((yield* DispatchModeLimit)?.interactionMode);
              if (command.type === "thread.create") selections.push(command.toolOverrides);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([
            providerSnapshot({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              model: "gpt-5.4",
            }),
          ]),
        }),
        adapterRegistryLayer([codexInstanceId]),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );
      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const rejected = yield* service
          .createThreads(scope, {
            clientRequestId: "mixed-batch",
            threads: [
              { prompt: "First" },
              { prompt: "Second", target: { projectId: ProjectId.make("other") } },
            ],
          })
          .pipe(Effect.flip);
        assert.equal(rejected.code, "invalid_request");
        assert.deepEqual(selections, []);
        yield* service.createThreads(scope, {
          clientRequestId: "batch",
          threads: [
            { title: "One", prompt: "Plan this", interactionMode: "plan" },
            { title: "Two", prompt: "Do this" },
          ],
        });
        assert.deepEqual(selections, [toolOverrides, toolOverrides]);
        // A replay can target an already-created thread whose modes changed.
        assert.deepEqual(messageModes, ["plan", "default"]);
      }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(dependencies))));
    }),
  );

  it.effect(
    "refreshes explicitly, filters local models, and picks one visible favorite per batch",
    () =>
      Effect.gen(function* () {
        const instanceId = ProviderInstanceId.make("claude-work");
        const driver = ProviderDriverKind.make("claudeAgent");
        const disabled = ProviderInstanceId.make("claude-disabled");
        const adapterless = ProviderInstanceId.make("claude-unregistered");
        const probes: ProviderInstanceId[] = [];
        let reads = 0;
        const preferences = {
          favorites: [
            { provider: instanceId, model: "hidden" },
            { provider: instanceId, model: "starred" },
          ],
          providerModelPreferences: {
            [instanceId]: { hiddenModels: ["hidden"], modelOrder: ["first", "starred"] },
          },
        };
        const dependencies = Layer.mergeAll(
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadRecords: () => Effect.succeed(parentProjection([])),
            dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] } as never),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getModelPreferences: Effect.sync(() => {
              reads++;
              return preferences;
            }),
            getProviders: Effect.sync(() => [
              {
                ...providerSnapshot({ instanceId, driver }),
                models: ["hidden", "starred", "first", ...(probes.length ? ["new"] : [])].map(
                  (slug) => ({ slug, name: slug, isCustom: false, capabilities: null }),
                ),
              },
              providerSnapshot({ instanceId: disabled, driver, enabled: false }),
              providerSnapshot({ instanceId: adapterless, driver }),
            ]),
            refreshInstance: (id) =>
              Effect.sync(() => {
                probes.push(id);
                return [];
              }),
          }),
          adapterRegistryLayer([instanceId, disabled]),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
        );
        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const expected = [{ id: "first" }, { id: "starred", favorite: true as const }];
          const cached = yield* service.capabilities(scope);
          assert.deepEqual(cached.providers[0]?.models, expected);
          assert.deepEqual(probes, []);
          const fresh = yield* service.capabilities(scope, { refresh: true });
          assert.deepEqual(probes, [instanceId]);
          assert.deepEqual(fresh.providers[0]?.models, [...expected, { id: "new" }]);
          const hardRequested = { providerInstanceId: instanceId, model: "hidden" };
          const target = { providerInstanceId: instanceId };
          const created = yield* service.createThreads(scope, {
            clientRequestId: "model-choice",
            threads: [
              { title: "one", target },
              { title: "two", target },
              { title: "explicit", target: hardRequested },
            ],
          });
          assert.deepEqual(
            created.threads.map((thread) => thread.model),
            ["starred", "starred", "hidden"],
          );
          assert.equal(reads, 3);
          assert.deepEqual(probes, [instanceId]);
        }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(dependencies))));
      }),
  );

  it.effect(
    "advertises orchestration capability from registered adapters rather than a driver allowlist",
    () =>
      Effect.gen(function* () {
        const disabledAntigravityInstanceId = ProviderInstanceId.make("antigravity-alt");
        const forkOnlyInstanceId = ProviderInstanceId.make("forkOnly");
        const forkShadow = yield* buildUnavailableProviderSnapshot({
          driverKind: "forkOnly",
          instanceId: forkOnlyInstanceId,
          reason: "Driver 'forkOnly' is not registered in this build.",
          checkedAt: "2026-09-13T00:00:00.000Z",
        });
        let providers: ReadonlyArray<ServerProvider> = [
          providerSnapshot({
            instanceId: codexInstanceId,
            driver: ProviderDriverKind.make("codex"),
            model: "gpt-5.4",
          }),
          providerSnapshot({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: ProviderDriverKind.make("claudeAgent"),
            model: "claude-sonnet-4-6",
          }),
          providerSnapshot({
            instanceId: ProviderInstanceId.make("pi"),
            driver: ProviderDriverKind.make("pi"),
            model: "pi-model",
          }),
          providerSnapshot({
            instanceId: ProviderInstanceId.make("acpRegistry"),
            driver: ProviderDriverKind.make("acpRegistry"),
            model: "acp-model",
          }),
          // Antigravity has a live orchestration adapter through the provider
          // instance registry even though no adapter driver entry exists in
          // the static built-in list.
          providerSnapshot({
            instanceId: antigravityInstanceId,
            driver: ProviderDriverKind.make("antigravity"),
            model: "ant-model",
          }),
          // A second Antigravity instance whose adapter resolves but whose
          // provider state still blocks delegation.
          providerSnapshot({
            instanceId: disabledAntigravityInstanceId,
            driver: ProviderDriverKind.make("antigravity"),
            model: "ant-model",
            enabled: false,
          }),
          forkShadow,
        ];
        const dependencies = Layer.mergeAll(
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadRecords: () => Effect.succeed(parentProjection([])),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getModelPreferences: Effect.succeed({ favorites: [], providerModelPreferences: {} }),
            getProviders: Effect.sync(() => providers),
            refreshInstance: () => Effect.sync(() => providers),
          }),
          adapterRegistryLayer([
            codexInstanceId,
            ProviderInstanceId.make("claudeAgent"),
            ProviderInstanceId.make("pi"),
            ProviderInstanceId.make("acpRegistry"),
            antigravityInstanceId,
            disabledAntigravityInstanceId,
          ]),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        );

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const capabilities = yield* service.capabilities(scope);
          const byId = new Map(
            capabilities.providers.map((provider) => [provider.providerInstanceId, provider]),
          );
          for (const provider of providers) {
            assert.deepEqual(
              byId.get(provider.instanceId)?.models.map((model) => model.id),
              provider.models.map((model) => model.slug),
            );
          }

          providers = providers.map((provider) => ({
            ...provider,
            models: [
              ...provider.models,
              {
                slug: `${provider.driver}/custom-model-after-refresh`,
                name: "Custom model",
                isCustom: true,
                capabilities: null,
              },
            ],
          }));
          const refreshed = yield* service.capabilities(scope);
          for (const provider of providers) {
            assert.deepEqual(
              refreshed.providers
                .find((entry) => entry.providerInstanceId === provider.instanceId)
                ?.models.map((model) => model.id),
              provider.models.map((model) => model.slug),
            );
          }

          for (const instanceId of [
            codexInstanceId,
            ProviderInstanceId.make("claudeAgent"),
            ProviderInstanceId.make("pi"),
            ProviderInstanceId.make("acpRegistry"),
            antigravityInstanceId,
          ]) {
            const entry = byId.get(instanceId);
            assert.isDefined(entry);
            assert.isTrue(
              entry!.canRunChildTask,
              `expected ${instanceId} to advertise canRunChildTask`,
            );
            assert.isTrue(entry!.canRunCrossProviderChildTask);
            assert.deepEqual(entry!.constraints, []);
          }

          const disabled = byId.get(disabledAntigravityInstanceId);
          assert.isDefined(disabled);
          assert.isFalse(disabled!.canRunChildTask);
          assert.deepEqual(disabled!.constraints, ["Provider instance is disabled."]);

          const fork = byId.get(forkOnlyInstanceId);
          assert.isDefined(fork);
          assert.isFalse(fork!.canRunChildTask);
          assert.isTrue(
            fork!.constraints.includes("No V2 provider adapter is registered."),
            `expected missing-adapter constraint, got ${fork!.constraints.join(" | ")}`,
          );
          assert.isTrue(
            fork!.constraints.includes("Driver 'forkOnly' is not registered in this build."),
          );

          // Provider snapshots include legacy manual modes for existing sessions.
          // Only advertise modes a new worker could actually use.
          const codex = providers.find((entry) => entry.instanceId === codexInstanceId)!;
          providers = [
            { ...codex, supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto"] },
          ];
          const limited = (yield* service.capabilities(scope)).providers[0]!;
          assert.deepEqual(limited.runtimeModes, ["auto"]);
          assert.isTrue(limited.canRunChildTask);

          providers = [{ ...codex, supportedRuntimeModes: ["approval-required"] }];
          const unavailable = (yield* service.capabilities(scope)).providers[0]!;
          assert.deepEqual(unavailable.runtimeModes, []);
          assert.isFalse(unavailable.canRunChildTask);
          assert.isFalse(unavailable.canRunCrossProviderChildTask);
          assert.include(unavailable.constraints[0]!, "Auto or Full access");
          const blocked = yield* service
            .delegateTask(scope, {
              task: "Check the diff.",
              target: { providerInstanceId: codexInstanceId },
              mode: "async",
            })
            .pipe(Effect.flip);
          assert.equal(blocked.code, "provider_unavailable");
          assert.include(blocked.message, "Auto or Full access");
        }).pipe(
          Effect.provide(
            layerOrchestratorService
              .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
              .pipe(Layer.provide(dependencies)),
          ),
        );
      }),
  );

  it.effect(
    "delegates to an Antigravity instance whose adapter resolves through the registry",
    () =>
      Effect.gen(function* () {
        let delegated = false;
        const task = {
          id: taskId,
          threadId: parentThreadId,
          runId: parentRunId,
          parentNodeId,
          origin: "app_owned",
          createdBy: "agent",
          driver: ProviderDriverKind.make("antigravity"),
          providerInstanceId: antigravityInstanceId,
          providerThreadId: null,
          childThreadId,
          nativeTaskRef: null,
          prompt: "Summarize the diff.",
          title: null,
          model: "ant-model",
          status: "running",
          result: null,
          startedAt: null,
          completedAt: null,
        };
        const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const dependencies = Layer.mergeAll(
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getCommandResult: () => Effect.succeed(Option.none()),
            getThreadRecords: (threadId) =>
              Effect.succeed(
                threadId === parentThreadId
                  ? parentProjection(delegated ? [task] : [])
                  : childProjection,
              ),
            dispatch: (command) =>
              Ref.update(dispatched, (commands) => [...commands, command]).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    delegated = true;
                  }),
                ),
                Effect.as({
                  sequence: 1,
                  storedEvents: [
                    {
                      sequence: 1,
                      commandId: null,
                      event: { type: "subagent.updated", payload: task },
                    },
                  ],
                } as never),
              ),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getModelPreferences: Effect.succeed({ favorites: [], providerModelPreferences: {} }),
            getProviders: Effect.succeed([
              providerSnapshot({
                instanceId: codexInstanceId,
                driver: ProviderDriverKind.make("codex"),
                model: "gpt-5.4",
              }),
              providerSnapshot({
                instanceId: antigravityInstanceId,
                driver: ProviderDriverKind.make("antigravity"),
                model: "ant-model",
              }),
            ]),
          }),
          adapterRegistryLayer([codexInstanceId, antigravityInstanceId]),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        );

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const result = yield* service.delegateTask(scope, {
            task: "Summarize the diff.",
            role: "review",
            target: { providerInstanceId: antigravityInstanceId, model: "ant-model" },
            mode: "async",
            clientRequestId: "delegate-antigravity-1",
          });
          assert.equal(result.status, "running");
          assert.equal(result.providerInstanceId, antigravityInstanceId);
          const commands = yield* Ref.get(dispatched);
          assert.equal(commands.length, 1);
          const request = commands[0] as {
            type: string;
            task: string;
            modelSelection: { instanceId: string; model: string };
          };
          assert.equal(request.type, "delegated_task.request");
          assert.equal(
            request.task,
            "Act as the review sub-agent for this task.\n\nSummarize the diff.",
          );
          assert.equal(request.modelSelection.instanceId, antigravityInstanceId);
          assert.equal(request.modelSelection.model, "ant-model");
        }).pipe(
          Effect.provide(
            layerOrchestratorService
              .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
              .pipe(Layer.provide(dependencies)),
          ),
        );
      }),
  );

  it.effect("resolves a driverKind target to a capable Antigravity instance", () =>
    Effect.gen(function* () {
      const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const task = {
        id: taskId,
        threadId: parentThreadId,
        runId: parentRunId,
        parentNodeId,
        origin: "app_owned",
        createdBy: "agent",
        driver: ProviderDriverKind.make("antigravity"),
        providerInstanceId: antigravityInstanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Summarize the diff.",
        title: null,
        model: "ant-model",
        status: "running",
        result: null,
        startedAt: null,
        completedAt: null,
      };
      let delegated = false;
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getCommandResult: () => Effect.succeed(Option.none()),
          getThreadRecords: (threadId) =>
            Effect.succeed(
              threadId === parentThreadId
                ? parentProjection(delegated ? [task] : [])
                : childProjection,
            ),
          dispatch: (command) =>
            Ref.update(dispatched, (commands) => [...commands, command]).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  delegated = true;
                }),
              ),
              Effect.as({
                sequence: 1,
                storedEvents: [
                  {
                    sequence: 1,
                    commandId: null,
                    event: { type: "subagent.updated", payload: task },
                  },
                ],
              } as never),
            ),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getModelPreferences: Effect.succeed({ favorites: [], providerModelPreferences: {} }),
          getProviders: Effect.succeed([
            providerSnapshot({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              model: "gpt-5.4",
            }),
            providerSnapshot({
              instanceId: antigravityInstanceId,
              driver: ProviderDriverKind.make("antigravity"),
              model: "ant-model",
            }),
          ]),
        }),
        adapterRegistryLayer([codexInstanceId, antigravityInstanceId]),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const result = yield* service.delegateTask(scope, {
          task: "Summarize the diff.",
          target: { driverKind: ProviderDriverKind.make("antigravity") },
          mode: "async",
          clientRequestId: "delegate-antigravity-driver-1",
        });
        assert.equal(result.status, "running");
        const commands = yield* Ref.get(dispatched);
        assert.equal(commands.length, 1);
        const request = commands[0] as {
          modelSelection: { instanceId: string; model: string };
        };
        assert.equal(request.modelSelection.instanceId, antigravityInstanceId);
        assert.equal(request.modelSelection.model, "ant-model");
      }).pipe(
        Effect.provide(
          layerOrchestratorService
            .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
            .pipe(Layer.provide(dependencies)),
        ),
      );
    }),
  );

  it.effect("rejects delegation to a provider without a registered adapter", () =>
    Effect.gen(function* () {
      const forkOnlyInstanceId = ProviderInstanceId.make("forkOnly");
      const forkShadow = yield* buildUnavailableProviderSnapshot({
        driverKind: "forkOnly",
        instanceId: forkOnlyInstanceId,
        reason: "Driver 'forkOnly' is not registered in this build.",
        checkedAt: "2026-09-13T00:00:00.000Z",
      });
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getCommandResult: () => Effect.succeed(Option.none()),
          getThreadRecords: () => Effect.succeed(parentProjection([])),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getModelPreferences: Effect.succeed({ favorites: [], providerModelPreferences: {} }),
          getProviders: Effect.succeed([
            providerSnapshot({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              model: "gpt-5.4",
            }),
            forkShadow,
          ]),
        }),
        adapterRegistryLayer([codexInstanceId]),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const byInstance = yield* service
          .delegateTask(scope, {
            task: "Summarize the diff.",
            target: { providerInstanceId: forkOnlyInstanceId },
            mode: "async",
            clientRequestId: "delegate-fork-1",
          })
          .pipe(Effect.flip);
        assert.equal(byInstance.code, "provider_unavailable");
        assert.isTrue(byInstance.message.includes("No V2 provider adapter is registered."));

        const byDriver = yield* service
          .delegateTask(scope, {
            task: "Summarize the diff.",
            target: { driverKind: ProviderDriverKind.make("forkOnly") },
            mode: "async",
            clientRequestId: "delegate-fork-2",
          })
          .pipe(Effect.flip);
        assert.equal(byDriver.code, "provider_unavailable");
        assert.isTrue(
          byDriver.message.includes("No V2 provider adapter is registered for driver forkOnly."),
        );
      }).pipe(
        Effect.provide(
          layerOrchestratorService
            .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
            .pipe(Layer.provide(dependencies)),
        ),
      );
    }),
  );

  it.effect.each(["explicit", "inherited"] as const)(
    "re-probes an unavailable %s target once before refusing it",
    (mode) =>
      Effect.gen(function* () {
        const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
        const claudeDriver = ProviderDriverKind.make("claudeAgent");
        const task = {
          id: taskId,
          threadId: parentThreadId,
          runId: parentRunId,
          parentNodeId,
          origin: "app_owned",
          createdBy: "agent",
          driver: claudeDriver,
          providerInstanceId: claudeInstanceId,
          providerThreadId: null,
          childThreadId,
          nativeTaskRef: null,
          prompt: "Review the diff.",
          title: null,
          model: "claude-opus-5-5",
          status: "running",
          result: null,
          startedAt: null,
          completedAt: null,
        };
        const healthy = providerSnapshot({
          instanceId: claudeInstanceId,
          driver: claudeDriver,
          model: "claude-opus-5-5",
        });
        const missingCli: ServerProvider = {
          ...healthy,
          installed: false,
          status: "error",
          message: "Claude Agent CLI (`claude`) was not found on PATH.",
        };
        const codex = providerSnapshot({
          instanceId: codexInstanceId,
          driver: ProviderDriverKind.make("codex"),
          model: "gpt-5.4",
        });
        // The cache still says the CLI is missing; a probe reports `cliInstalled`.
        let cliInstalled = false;
        const probes = yield* Ref.make(0);
        const dispatched = yield* Ref.make(0);
        const dependencies = Layer.mergeAll(
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getCommandResult: () => Effect.succeed(Option.none()),
            getThreadRecords: (threadId) =>
              Effect.succeed(
                threadId === parentThreadId
                  ? parentProjection(
                      [task],
                      mode === "inherited"
                        ? { instanceId: claudeInstanceId, model: "claude-opus-5-5" }
                        : undefined,
                    )
                  : childProjection,
              ),
            dispatch: () =>
              Ref.update(dispatched, (count) => count + 1).pipe(
                Effect.as({
                  sequence: 1,
                  storedEvents: [
                    {
                      sequence: 1,
                      commandId: null,
                      event: { type: "subagent.updated", payload: task },
                    },
                  ],
                } as never),
              ),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getModelPreferences: Effect.succeed({ favorites: [], providerModelPreferences: {} }),
            getProviders: Effect.succeed([codex, missingCli]),
            refreshInstance: () =>
              Ref.update(probes, (count) => count + 1).pipe(
                Effect.as([codex, cliInstalled ? healthy : missingCli]),
              ),
          }),
          adapterRegistryLayer([codexInstanceId, claudeInstanceId]),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        );

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const delegate = (clientRequestId: string) =>
            service.delegateTask(scope, {
              task: "Review the diff.",
              ...(mode === "explicit"
                ? { target: { providerInstanceId: claudeInstanceId, model: "claude-opus-5-5" } }
                : {}),
              mode: "async",
              clientRequestId,
            });

          const error = yield* delegate("delegate-recheck-1").pipe(Effect.flip);
          assert.equal(error.code, "provider_unavailable");
          assert.equal(yield* Ref.get(probes), 1);
          assert.equal(yield* Ref.get(dispatched), 0);

          cliInstalled = true;
          const result = yield* delegate("delegate-recheck-2");
          assert.equal(result.providerInstanceId, claudeInstanceId);
          assert.equal(yield* Ref.get(probes), 2);
          assert.equal(yield* Ref.get(dispatched), 1);
        }).pipe(
          Effect.provide(
            layerOrchestratorService
              .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
              .pipe(Layer.provide(dependencies)),
          ),
        );
      }),
  );

  it.effect(
    "inherits an available parent instance for driver-only targets and otherwise selects a healthy peer",
    () =>
      Effect.gen(function* () {
        const codexAltInstanceId = ProviderInstanceId.make("codex-alt");
        const driver = ProviderDriverKind.make("codex");
        const claudeDriver = ProviderDriverKind.make("claudeAgent");
        const parentModelSelection = {
          instanceId: codexInstanceId,
          model: "gpt-5.4",
          options: [
            { id: "reasoningEffort", value: "high" },
            { id: "serviceTier", value: "priority" },
            { id: "fastMode", value: true },
          ],
        } as const;
        const task = {
          id: taskId,
          threadId: parentThreadId,
          runId: parentRunId,
          parentNodeId,
          origin: "app_owned",
          createdBy: "agent",
          driver,
          providerInstanceId: codexInstanceId,
          providerThreadId: null,
          childThreadId,
          nativeTaskRef: null,
          prompt: "Summarize the diff.",
          title: null,
          model: "gpt-5.4",
          status: "running",
          result: null,
          startedAt: null,
          completedAt: null,
        };
        const cases = [
          {
            name: "healthy-inherited",
            inheritedEnabled: true,
            peerEnabled: true,
            explicit: false,
            selectedInstanceId: codexInstanceId,
            candidateDriver: driver,
          },
          {
            name: "unavailable-inherited-falls-back-to-healthy-peer",
            inheritedEnabled: false,
            peerEnabled: true,
            explicit: false,
            selectedInstanceId: codexAltInstanceId,
            candidateDriver: driver,
          },
          {
            name: "no-available-peer",
            inheritedEnabled: false,
            peerEnabled: false,
            explicit: false,
            selectedInstanceId: null,
            candidateDriver: driver,
          },
          {
            name: "cross-driver-no-available-candidate",
            inheritedEnabled: false,
            peerEnabled: false,
            explicit: false,
            selectedInstanceId: null,
            candidateDriver: claudeDriver,
          },
          {
            name: "explicit-unavailable",
            inheritedEnabled: false,
            peerEnabled: true,
            explicit: true,
            selectedInstanceId: null,
            candidateDriver: driver,
          },
          {
            name: "explicit-healthy",
            inheritedEnabled: true,
            peerEnabled: true,
            explicit: true,
            selectedInstanceId: codexAltInstanceId,
            candidateDriver: driver,
          },
        ] as const;

        for (const testCase of cases) {
          const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
          let delegated = false;
          const dependencies = Layer.mergeAll(
            Layer.mock(ProjectService.ProjectService)({}),
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getCommandResult: () => Effect.succeed(Option.none()),
              getThreadRecords: (threadId) =>
                Effect.succeed(
                  threadId === parentThreadId
                    ? parentProjection(delegated ? [task] : [], parentModelSelection)
                    : childProjection,
                ),
              dispatch: (command) =>
                Ref.update(dispatched, (commands) => [...commands, command]).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      delegated = true;
                    }),
                  ),
                  Effect.as({
                    sequence: 1,
                    storedEvents: [
                      {
                        sequence: 1,
                        commandId: null,
                        event: { type: "subagent.updated", payload: task },
                      },
                    ],
                  } as never),
                ),
            }),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getModelPreferences: Effect.succeed({ favorites: [], providerModelPreferences: {} }),
              getProviders: Effect.succeed([
                providerSnapshot({
                  instanceId: codexInstanceId,
                  driver,
                  model: "gpt-5.4",
                  enabled: testCase.inheritedEnabled,
                }),
                providerSnapshot({
                  instanceId: codexAltInstanceId,
                  driver: testCase.candidateDriver,
                  model: "codex-alt-model",
                  enabled: testCase.peerEnabled,
                }),
              ]),
            }),
            adapterRegistryLayer([codexInstanceId, codexAltInstanceId]),
            Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          );

          yield* Effect.gen(function* () {
            const service = yield* OrchestratorMcpService.OrchestratorMcpService;
            const target = testCase.explicit
              ? ({
                  providerInstanceId:
                    testCase.selectedInstanceId === null
                      ? codexInstanceId
                      : testCase.selectedInstanceId,
                } as const)
              : ({ driverKind: testCase.candidateDriver } as const);
            if (testCase.selectedInstanceId === null) {
              const error = yield* service
                .delegateTask(scope, {
                  task: "Summarize the diff.",
                  target,
                  mode: "async",
                  clientRequestId: `delegate-select-${testCase.name}`,
                })
                .pipe(Effect.flip);
              assert.equal(error.code, "provider_unavailable", testCase.name);
              if (testCase.name === "cross-driver-no-available-candidate") {
                assert.isTrue(error.message.includes("driver claudeAgent"), testCase.name);
                const threadError = yield* service
                  .createThreads(scope, {
                    threads: [{ prompt: "Summarize the diff.", target }],
                    clientRequestId: `delegate-threads-${testCase.name}`,
                  })
                  .pipe(Effect.flip);
                assert.equal(
                  threadError.code,
                  "provider_unavailable",
                  `${testCase.name}-createThreads`,
                );
                assert.isTrue(
                  threadError.message.includes("driver claudeAgent"),
                  `${testCase.name}-createThreads`,
                );
              }
              assert.deepEqual(yield* Ref.get(dispatched), [], testCase.name);
              return;
            }
            const result = yield* service.delegateTask(scope, {
              task: "Summarize the diff.",
              target,
              mode: "async",
              clientRequestId: `delegate-select-${testCase.name}`,
            });
            assert.equal(result.status, "running", testCase.name);
            const commands = yield* Ref.get(dispatched);
            assert.equal(commands.length, 1, testCase.name);
            const request = commands[0] as {
              type: string;
              modelSelection: {
                instanceId: string;
                model: string;
                options?: ReadonlyArray<{ id: string; value: unknown }>;
              };
            };
            assert.equal(request.type, "delegated_task.request", testCase.name);
            assert.equal(
              request.modelSelection.instanceId,
              testCase.selectedInstanceId,
              testCase.name,
            );
            if (testCase.name === "healthy-inherited") {
              assert.deepEqual(
                request.modelSelection,
                {
                  ...parentModelSelection,
                  options: [{ id: "reasoningEffort", value: "high" }],
                },
                testCase.name,
              );
              for (const options of [
                [{ id: "serviceTier", value: "priority" }],
                [{ id: "fastMode", value: true }],
                [{ id: "reasoningEffort", value: "low" }],
                [],
              ]) {
                yield* service.delegateTask(scope, {
                  task: "Explicit options",
                  target: { model: parentModelSelection.model, options },
                  mode: "async",
                });
                const explicitRequest = (yield* Ref.get(dispatched)).at(-1) as typeof request;
                assert.deepEqual(explicitRequest.modelSelection.options, options);
              }
            } else {
              assert.equal(request.modelSelection.model, "codex-alt-model", testCase.name);
            }
          }).pipe(
            Effect.provide(
              layerOrchestratorService
                .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
                .pipe(Layer.provide(dependencies)),
            ),
          );
        }
      }),
  );
  it.effect.each([
    {
      name: "a manual-mode parent",
      parentRuntime: "approval-required",
      parentInteraction: "default",
      requestedRuntime: "inherit",
      requestedInteraction: "inherit",
      enabled: true,
      code: "capability_denied",
    },
    {
      name: "leaving the parent's plan mode",
      parentRuntime: "full-access",
      parentInteraction: "plan",
      requestedRuntime: "inherit",
      requestedInteraction: "default",
      enabled: true,
      code: "interaction_mode_escalation_denied",
    },
    {
      name: "an explicitly disabled target",
      parentRuntime: "full-access",
      parentInteraction: "default",
      requestedRuntime: "inherit",
      requestedInteraction: "inherit",
      enabled: false,
      code: "provider_unavailable",
    },
  ] as const)("rejects $name before creating child work", (scenario) =>
    Effect.gen(function* () {
      const parent = parentProjection([]);
      const dispatched = yield* Ref.make<ReadonlyArray<string>>([]);
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getCommandResult: () => Effect.succeed(Option.none()),
          getThreadRecords: () =>
            Effect.succeed({
              ...parent,
              thread: {
                ...parent.thread,
                runtimeMode: scenario.parentRuntime,
                interactionMode: scenario.parentInteraction,
              },
            }),
          dispatch: (command) =>
            Ref.update(dispatched, (types) => [...types, command.type]).pipe(
              Effect.andThen(Effect.die("rejected delegation must not dispatch")),
            ),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getModelPreferences: Effect.succeed({ favorites: [], providerModelPreferences: {} }),
          getProviders: Effect.succeed([
            providerSnapshot({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              model: "gpt-5.4",
              enabled: scenario.enabled,
            }),
          ]),
        }),
        adapterRegistryLayer([codexInstanceId]),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );
      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const error = yield* service
          .delegateTask(scope, {
            task: "Review without changing the parent's permission boundary.",
            target: { providerInstanceId: codexInstanceId },
            runtimeMode: scenario.requestedRuntime,
            interactionMode: scenario.requestedInteraction,
            clientRequestId: `boundary-${scenario.name}`,
          })
          .pipe(Effect.flip);
        assert.equal(error.code, scenario.code);
        assert.deepEqual(yield* Ref.get(dispatched), []);
      }).pipe(
        Effect.provide(
          layerOrchestratorService
            .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
            .pipe(Layer.provide(dependencies)),
        ),
      );
    }),
  );

  it.effect.each([
    "timeout",
    "interrupted",
    "completed",
    "deleted",
    "live-question",
    "async-question",
    "approval",
  ] as const)("delegated wait handles %s without polling", (outcome) =>
    Effect.gen(function* () {
      const task = {
        id: taskId,
        threadId: parentThreadId,
        runId: parentRunId,
        parentNodeId,
        origin: "app_owned",
        createdBy: "agent",
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: codexInstanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Keep working after the parent stops waiting.",
        title: null,
        model: "gpt-5.4",
        status: "running",
        result: null as string | null,
        startedAt: null,
        completedAt: null,
      };
      const subscribed = yield* Deferred.make<void>();
      const updated = yield* Deferred.make<OrchestrationV2StoredEvent>();
      let childReads = 0;
      const commands = yield* Ref.make<ReadonlyArray<OrchestrationV2ServerCommand>>([]);
      let requests: OrchestrationV2ThreadProjection["runtimeRequests"] = [];
      const runningChild = {
        ...childProjection,
        nodes: [
          {
            id: parentNodeId,
            runId: RunId.make("run:timeout-child"),
          },
        ] as unknown as OrchestrationV2ThreadProjection["nodes"],
        runs: [
          {
            ...parentProjection([]).runs[0]!,
            id: RunId.make("run:timeout-child"),
            threadId: childThreadId,
          },
        ],
      } satisfies OrchestrationV2ThreadProjection;
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getCommandResult: () => Effect.succeed(Option.none()),
          getThreadEventSequence: () => Effect.succeed(0),
          streamStoredEventsFrom: (input) =>
            (input?.threadId === parentThreadId && input.eventType === "subagent.updated") ||
            (input?.threadId === childThreadId &&
              ["thread.deleted", "runtime-request.updated"].includes(input.eventType ?? ""))
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromEffect(Deferred.await(updated))),
                  Stream.filter((event) => event.event.type === input.eventType),
                )
              : Stream.never,
          getThreadRecords: (id) =>
            Effect.sync(() => {
              if (id === childThreadId) childReads += 1;
              return id === parentThreadId
                ? parentProjection([task])
                : { ...runningChild, runtimeRequests: requests };
            }),
          dispatch: (command) =>
            Ref.update(commands, (all) => [...all, command]).pipe(
              Effect.as({
                sequence: 1,
                storedEvents: [
                  {
                    sequence: 1,
                    commandId: null,
                    event: { type: "subagent.updated", payload: task },
                  },
                ],
              } as never),
            ),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getModelPreferences: Effect.succeed({ favorites: [], providerModelPreferences: {} }),
          getProviders: Effect.succeed([
            providerSnapshot({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              model: "gpt-5.4",
            }),
          ]),
        }),
        adapterRegistryLayer([codexInstanceId]),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );
      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const waiting = yield* Effect.forkChild(
          service.delegateTask(scope, {
            task: task.prompt,
            mode: "wait",
            timeoutMs: 1000,
            clientRequestId: "wait-timeout",
          }),
        );
        yield* Deferred.await(subscribed);
        const beforeWait = childReads;
        yield* TestClock.adjust("500 millis");
        assert.equal(childReads, beforeWait);
        if (outcome === "interrupted") {
          yield* Fiber.interrupt(waiting);
          const written = yield* Ref.get(commands);
          assert.deepEqual(
            written.map((command) => command.type),
            ["delegated_task.request", "delegated_task.wake-policy"],
          );
          const wake = written.at(-1);
          assert.equal(
            wake?.type === "delegated_task.wake-policy" ? wake.completionWake : null,
            "always",
          );
          assert.equal(childReads, beforeWait);
          return;
        }
        if (outcome === "deleted") {
          yield* Deferred.succeed(updated, {
            sequence: 2,
            event: { type: "thread.deleted", threadId: childThreadId },
          } as unknown as OrchestrationV2StoredEvent);
          const error = yield* Fiber.join(waiting).pipe(Effect.flip);
          assert.equal(error.code, "thread_not_found");
          return;
        }
        if (outcome === "completed") {
          task.status = "completed";
          task.result = "Task completed";
          yield* Deferred.succeed(updated, {
            sequence: 2,
            event: { type: "subagent.updated", threadId: parentThreadId, payload: task },
          } as unknown as OrchestrationV2StoredEvent);
          const result = yield* Fiber.join(waiting);
          assert.isFalse(result.waitTimedOut);
          assert.equal(result.status, "completed");
          assert.equal(result.summary, "Task completed");
          // Stored results need just one control read, never a transcript read.
          assert.equal(childReads, beforeWait + 1);
          return;
        }
        if (["live-question", "async-question", "approval"].includes(outcome)) {
          requests = [
            {
              id: RuntimeRequestId.make("request:wait-question"),
              nodeId: parentNodeId,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: outcome === "approval" ? "command" : "user_input",
              status: "pending",
              responseCapability:
                outcome === "async-question"
                  ? { type: "message" }
                  : {
                      type: "live",
                      providerSessionId: ProviderSessionId.make("session:wait-question"),
                    },
              createdAt: yield* DateTime.now,
              resolvedAt: null,
            },
          ];
          yield* Deferred.succeed(updated, {
            sequence: 2,
            event: { type: "runtime-request.updated", threadId: childThreadId },
          } as unknown as OrchestrationV2StoredEvent);
        }
        // A live question or approval ends the wait at once; anything else waits out the budget.
        const endsWait = outcome === "live-question" || outcome === "approval";
        if (!endsWait) yield* TestClock.adjust("500 millis");
        const result = yield* Fiber.join(waiting);
        assert.equal(result.waitTimedOut, !endsWait);
        assert.equal(result.hasPendingQuestion, outcome === "live-question");
        assert.equal(
          result.pendingApproval?.kind ?? null,
          outcome === "approval" ? "command" : null,
        );
        assert.equal(result.next ?? null, endsWait ? null : ORCHESTRATOR_MCP_RUNNING_TASK_NEXT);
        assert.equal(result.status, "running");
        assert.equal(result.childThreadId, childThreadId);
        const later = yield* service.taskStatus(scope, result.taskId);
        assert.isFalse(later.waitTimedOut);
        assert.equal(later.status, "running");
        const dispatched = yield* Ref.get(commands);
        assert.deepEqual(
          dispatched.map((command) => command.type),
          ["delegated_task.request", "delegated_task.wake-policy"],
        );
        const wake = dispatched[1];
        assert.equal(
          wake?.type === "delegated_task.wake-policy" ? wake.completionWake : null,
          "always",
        );
      }).pipe(
        Effect.provide(
          layerOrchestratorService
            .pipe(Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})))
            .pipe(Layer.provide(dependencies)),
        ),
      );
    }),
  );
});
