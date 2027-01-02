import { layerTest as worktreeRestoreTest } from "../workspace/restoreMissingWorktree.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "./ProjectStore.ts";
const workspaceTestLayer = Layer.mergeAll(
  Layer.mock(ProjectStore.ProjectStoreV2)({}),
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-thread-management-" }),
).pipe(Layer.provideMerge(NodeServices.layer));
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  RuntimeRequestId,
  MessageId,
  NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2Run,
  type OrchestrationV2ProviderThread,
  ProviderThreadId,
  ProviderDriverKind,
  ProviderSessionId,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderAdapter from "./ProviderAdapter.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

it("stamps authoritative provenance on commands that create threads or messages", () => {
  const command: OrchestrationV2Command = {
    type: "thread.create",
    createdBy: "agent",
    creationSource: "mcp",
    commandId: CommandId.make("command:thread-management:create"),
    threadId: ThreadId.make("thread:thread-management:create"),
    projectId: ProjectId.make("project:thread-management"),
    title: "Thread management",
    workflowRun: {
      environmentId: EnvironmentId.make("local"),
      runId: "run",
      workflow: "test",
      step: "step",
    },
    reviewPullRequest: {
      host: "github.com",
      repository: "example/repo",
      number: 42,
      url: "https://github.com/example/repo/pull/42",
    },
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5-codex",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  };

  const stamped = ThreadManagementService.withCreationProvenance(command, {
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).toMatchObject({ createdBy: "user", creationSource: "web" });
  expect(stamped).not.toHaveProperty("reviewPullRequest");
  expect(stamped).not.toHaveProperty("workflowRun");
});

it("discards client-supplied agent attribution on question answers", () => {
  const stamped = ThreadManagementService.withCreationProvenance(
    {
      type: "runtime-request.respond",
      commandId: CommandId.make("command:respond"),
      requestId: RuntimeRequestId.make("request:question"),
      threadId: ThreadId.make("thread:child"),
      createdBy: "agent",
      creationSource: "mcp",
      answeredBy: { threadId: ThreadId.make("thread:parent") },
      answers: { color: "Green" },
    },
    { createdBy: "user", creationSource: "web" },
  );
  expect(stamped).toMatchObject({ createdBy: "user", creationSource: "web" });
  expect(stamped).not.toHaveProperty("answeredBy");
});

it("leaves commands that do not create durable authored content unchanged", () => {
  const command: OrchestrationV2Command = {
    type: "run.interrupt",
    commandId: CommandId.make("command:thread-management:interrupt"),
    threadId: ThreadId.make("thread:thread-management:interrupt"),
    runId: RunId.make("run:thread-management:interrupt"),
  };

  expect(
    ThreadManagementService.withCreationProvenance(command, {
      createdBy: "user",
      creationSource: "web",
    }),
  ).toBe(command);
});

it("identifies every existing thread that must be hydrated before dispatch", () => {
  const sourceThreadId = ThreadId.make("thread:thread-management:source");
  const targetThreadId = ThreadId.make("thread:thread-management:target");
  const parentThreadId = ThreadId.make("thread:thread-management:parent");

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:thread-management:create"),
      threadId: targetThreadId,
      projectId: ProjectId.make("project:thread-management"),
      title: "Created thread",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    }),
  ).toEqual([]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.archive",
      commandId: CommandId.make("command:thread-management:archive"),
      threadId: targetThreadId,
    }),
  ).toEqual([targetThreadId]);

  // Read-state commands skip transcript hydration entirely: they fire on
  // every activity bump while a thread is open and never touch messages.
  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.visit",
      commandId: CommandId.make("command:thread-management:visit"),
      threadId: targetThreadId,
      visitedAt: "2026-07-30T00:00:00.000Z",
    }),
  ).toEqual([]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.mark-unread",
      commandId: CommandId.make("command:thread-management:mark-unread"),
      threadId: targetThreadId,
    }),
  ).toEqual([]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.fork",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:thread-management:fork"),
      sourceThreadId,
      targetThreadId,
      sourcePoint: {
        type: "run",
        runId: RunId.make("run:thread-management:source"),
      },
    }),
  ).toEqual([sourceThreadId]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.merge_back",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:thread-management:merge"),
      sourceThreadId,
      targetThreadId,
      sourcePoint: {
        type: "run",
        runId: RunId.make("run:thread-management:source"),
      },
    }),
  ).toEqual([sourceThreadId, targetThreadId]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "delegated_task.request",
      createdBy: "agent",
      creationSource: "provider",
      commandId: CommandId.make("command:thread-management:delegate"),
      parentThreadId,
      parentRunId: RunId.make("run:thread-management:parent"),
      parentNodeId: NodeId.make("node:thread-management:parent"),
      task: "Inspect the migration",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
    }),
  ).toEqual([parentThreadId]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "delegated_task.wake-policy",
      commandId: CommandId.make("command:thread-management:wake-policy"),
      parentThreadId,
      taskId: NodeId.make("node:thread-management:delegated"),
      completionWake: "always",
    }),
  ).toEqual([parentThreadId]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.created.record",
      commandId: CommandId.make("command:thread-management:record"),
      parentThreadId,
      parentRunId: RunId.make("run:thread-management:parent"),
      parentNodeId: NodeId.make("node:thread-management:parent"),
      targetThreadId,
      targetRunId: null,
    }),
  ).toEqual([parentThreadId, targetThreadId]);
});

it("derives thread management messages from structural error attributes", () => {
  const projectId = ProjectId.make("project:thread-management:errors");
  const threadId = ThreadId.make("thread:thread-management:errors");
  const runId = RunId.make("run:thread-management:errors");
  const messageId = MessageId.make("message:thread-management:errors");
  const infrastructureCause = new Error("private sqlite detail");

  const threadNotFound = new ThreadManagementService.ThreadManagementThreadNotFoundError({
    projectId,
    threadId,
  });
  expect(threadNotFound).toMatchObject({ projectId, threadId });
  expect(threadNotFound.message).toBe(`Thread ${threadId} was not found in project ${projectId}.`);

  const runNotFound = new ThreadManagementService.ThreadManagementRunNotFoundError({
    threadId,
    runId,
  });
  expect(runNotFound).toMatchObject({ threadId, runId });
  expect(runNotFound.message).toBe(`Run ${runId} does not belong to thread ${threadId}.`);

  const archived = new ThreadManagementService.ThreadManagementThreadArchivedError({
    threadId,
  });
  expect(archived).toMatchObject({ threadId });
  expect(archived.message).toBe(`Thread ${threadId} is archived and cannot receive messages.`);

  const notSteerable = new ThreadManagementService.ThreadManagementNoSteerableRunError({
    threadId,
    mode: "restart",
  });
  expect(notSteerable).toMatchObject({
    threadId,
    mode: "restart",
  });
  expect(notSteerable.message).toBe(
    `Thread ${threadId} has no running turn that can be restarted.`,
  );

  const notInterruptible = new ThreadManagementService.ThreadManagementThreadNotInterruptibleError({
    threadId,
    runId,
  });
  expect(notInterruptible).toMatchObject({ threadId, runId });
  expect(notInterruptible.message).toBe(`Run ${runId} is not currently interruptible.`);

  const listFailure = new ThreadManagementService.ThreadManagementProjectThreadsListError({
    projectId,
    cause: infrastructureCause,
  });
  expect(listFailure).toMatchObject({ projectId, cause: infrastructureCause });
  expect(listFailure.message).toBe(`Unable to list threads in project ${projectId}.`);
  expect(listFailure.message).not.toContain(infrastructureCause.message);

  const durableProjectionFailure =
    new ThreadManagementService.ThreadManagementDurableRunProjectionError({
      threadId,
      messageId,
    });
  expect(durableProjectionFailure).toMatchObject({ threadId, messageId });
  expect(durableProjectionFailure.message).toBe(
    `Message ${messageId} was accepted on thread ${threadId} without a durable run projection.`,
  );
});

it.effect("classifies projection infrastructure failures separately from a missing thread", () => {
  const projectId = ProjectId.make("project:thread-management:projection-failure");
  const threadId = ThreadId.make("thread:thread-management:projection-failure");
  const infrastructureCause = new Error("sqlite read failed");
  const projectionError = new Orchestrator.OrchestratorProjectionError({
    threadId,
    cause: infrastructureCause,
  });
  const testLayer = ThreadManagementService.layer.pipe(
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(workspaceTestLayer),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        getThreadProjection: () => Effect.fail(projectionError),
      }),
    ),
  );

  return Effect.gen(function* () {
    const service = yield* ThreadManagementService.ThreadManagementService;
    const error = yield* Effect.flip(service.getProjectThread({ projectId, threadId }));

    expect(error).toBeInstanceOf(ThreadManagementService.ThreadManagementProjectionLoadError);
    expect(error).toMatchObject({
      projectId,
      threadId,
      cause: projectionError,
    });
    expect(error.message).toBe(`Unable to load thread ${threadId} in project ${projectId}.`);
  }).pipe(Effect.provide(testLayer));
});

it.effect("uses thread-not-found only after a projection loads outside the project", () => {
  const projectId = ProjectId.make("project:thread-management:requested");
  const otherProjectId = ProjectId.make("project:thread-management:other");
  const threadId = ThreadId.make("thread:thread-management:wrong-project");
  const projection = {
    thread: {
      id: threadId,
      projectId: otherProjectId,
      deletedAt: null,
    },
  } as OrchestrationV2ThreadProjection;
  const testLayer = ThreadManagementService.layer.pipe(
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(workspaceTestLayer),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        getThreadProjection: () => Effect.succeed(projection),
      }),
    ),
  );

  return Effect.gen(function* () {
    const service = yield* ThreadManagementService.ThreadManagementService;
    const error = yield* Effect.flip(service.getProjectThread({ projectId, threadId }));

    expect(error).toBeInstanceOf(ThreadManagementService.ThreadManagementThreadNotFoundError);
    expect(error).toMatchObject({ projectId, threadId });
    expect("cause" in error).toBe(false);
  }).pipe(Effect.provide(testLayer));
});

it.effect("preserves failed legacy materialization when reading checkpoint context", () => {
  const threadId = ThreadId.make("thread:thread-management:checkpoint-import-failure");
  const importError = new LegacyV1ThreadImporter.LegacyV1ThreadImportError({
    threadId,
    operation: "hydrate transcript for",
    cause: new Error("checkpoint import failed"),
  });
  const testLayer = ThreadManagementService.layerWithLegacyImporter.pipe(
    Layer.provide(worktreeRestoreTest),
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(workspaceTestLayer),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getCheckpointContext: () =>
            Effect.succeed({ runs: [], checkpointScopes: [], checkpoints: [] }),
        }),
        Layer.mock(LegacyV1ThreadImporter.LegacyV1ThreadImporter)({
          ensureTranscript: () => Effect.fail(importError),
        }),
      ),
    ),
  );
  return Effect.gen(function* () {
    const service = yield* ThreadManagementService.ThreadManagementService;
    const error = yield* service.getCheckpointContext(threadId).pipe(Effect.flip);
    expect(error).toBeInstanceOf(Orchestrator.OrchestratorProjectionError);
    expect(error).toMatchObject({ threadId, cause: importError });
  }).pipe(Effect.provide(testLayer));
});

it.effect.each([
  { finalStatus: "completed" as const, timedOut: false },
  { finalStatus: "failed" as const, timedOut: false },
  { finalStatus: "cancelled" as const, timedOut: false },
  { finalStatus: "interrupted" as const, timedOut: false },
  { finalStatus: "rolled_back" as const, timedOut: false },
  { finalStatus: "running" as const, timedOut: true },
  { finalStatus: "missing" as const },
])("waitForThread timeout final read when selected run is $finalStatus", (scenario) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-timeout");
    const threadId = ThreadId.make("thread:thread-management:wait-timeout");
    const runId = RunId.make("run:thread-management:wait-timeout");
    const subscribed = yield* Deferred.make<void>();
    let reads = 0;
    const projection = (status: OrchestrationV2Run["status"] | "missing") =>
      ({
        thread: { id: threadId, projectId, deletedAt: null },
        runs: status === "missing" ? [] : [{ id: runId, status }],
        messages: [],
      }) as unknown as OrchestrationV2ThreadProjection;
    const testLayer = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(workspaceTestLayer),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          // No run update arrives, so the timeout path runs while a final
          // projection read can still observe a terminal run.
          streamStoredEventsFrom: () =>
            Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
              Stream.drain,
              Stream.concat(Stream.never),
            ),
          getThreadRecords: () =>
            Effect.sync(() => {
              reads += 1;
              return projection(reads === 1 ? "running" : scenario.finalStatus);
            }),
        }),
      ),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(testLayer),
    );
    const fiber = yield* service
      .waitForThread({
        projectId,
        threadId,
        runId,
        timeoutMs: 1,
      })
      .pipe(Effect.result, Effect.forkChild);
    yield* Deferred.await(subscribed);
    yield* TestClock.adjust(Duration.millis(1));
    const result = yield* Fiber.join(fiber);

    if (scenario.finalStatus === "missing") {
      expect(result._tag).toBe("Failure");
      expect(result).toMatchObject({
        failure: expect.any(ThreadManagementService.ThreadManagementRunNotFoundError),
      });
      expect(result).toMatchObject({
        failure: { threadId, runId },
      });
    } else {
      expect(result._tag).toBe("Success");
      expect(result).toMatchObject({
        success: {
          threadId,
          timedOut: scenario.timedOut,
          run: { id: runId, status: scenario.finalStatus },
        },
      });
    }
  }),
);

it.effect(
  "wait follows Send now and restart continuations and ignores unrelated queue entries",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:wait");
      const threadId = ThreadId.make("thread:wait");
      const thread = { id: threadId, projectId, deletedAt: null };
      const first = {
        id: RunId.make("run:first"),
        ordinal: 1,
        status: "completed",
        userMessageId: "a",
        completedAt: DateTime.makeUnsafe(100),
      };
      const second = {
        id: RunId.make("run:second"),
        ordinal: 2,
        status: "queued",
        userMessageId: "b",
      };
      const removed = {
        ...second,
        status: "cancelled",
        startedAt: null,
        completedAt: DateTime.makeUnsafe(50),
      };
      const promoted = { id: "b", runId: first.id, role: "user" };
      const third = {
        ...first,
        id: RunId.make("run:third"),
        ordinal: 3,
        restartContinuationOfRunId: second.id,
      };
      const control = { runs: [first, second] as unknown[], messages: [] as unknown[] };
      const testLayer = ThreadManagementService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
            workspaceTestLayer,
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadEventSequence: () => Effect.succeed(0),
              restartContinuationPending: () => Effect.succeed(false),
              delegatedTaskResultPending: () => Effect.succeed(false),
              streamStoredEventsFrom: () => Stream.empty,
              getThreadRecords: () =>
                Effect.succeed({
                  thread,
                  ...control,
                  subagents: [],
                  providerThreads: [],
                } as unknown as OrchestrationV2ThreadProjection),
            }),
          ),
        ),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(testLayer),
      );
      const wait = (
        runId?: RunId,
        options: { untilDelegatedWorkSettled?: boolean; untilStarted?: boolean } = {},
      ) =>
        service.waitForThread({
          projectId,
          threadId,
          timeoutMs: 10,
          ...(runId ? { runId } : {}),
          ...options,
        });
      control.runs = [first, { ...second, queueHeld: true }];
      expect((yield* wait()).run?.id).toBe(first.id);
      control.runs = [first, removed];
      expect((yield* wait()).run?.id).toBe(first.id);
      expect((yield* wait(second.id)).run?.status).toBe("cancelled");
      control.messages = [promoted];
      expect((yield* wait(second.id)).run?.id).toBe(first.id);
      control.runs = [{ ...first, status: "running" }, removed];
      expect(yield* wait(second.id, { untilStarted: true })).toMatchObject({
        run: { id: first.id },
        timedOut: false,
      });
      control.runs = [
        { ...first, status: "cancelled" },
        { ...removed, restartContinuationOfRunId: first.id },
        third,
      ];
      control.messages = [];
      expect(yield* wait(first.id)).toMatchObject({ run: { id: third.id }, timedOut: false });
      control.runs = [first, second];
      control.messages = [{ ...promoted, runId: second.id }];
      expect(yield* wait(first.id, { untilDelegatedWorkSettled: true })).toMatchObject({
        resultRun: { id: first.id },
        timedOut: false,
      });
      // A provider's wake still belongs to this task after a second message steers it.
      control.runs = [
        first,
        { ...second, status: "completed", completedAt: DateTime.makeUnsafe(101) },
      ];
      control.messages = [
        {
          ...promoted,
          runId: second.id,
          notification: {
            source: { kind: "command" },
            outcome: "completed",
            summary: "Command completed",
          },
        },
        { id: "steer", runId: second.id, role: "user" },
      ];
      expect((yield* wait(first.id, { untilDelegatedWorkSettled: true })).resultRun?.id).toBe(
        second.id,
      );
    }),
);

it.effect("waitForThread reads the run again only when the run updates", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-event");
    const threadId = ThreadId.make("thread:thread-management:wait-event");
    const runId = RunId.make("run:thread-management:wait-event");
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    let status: OrchestrationV2Run["status"] = "running";
    let reads = 0;
    const stored = (sequence: number, event: object) =>
      ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
    const testLayer = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(workspaceTestLayer),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          // Only the run.updated stream carries events in this test.
          streamStoredEventsFrom: (input) =>
            input?.eventType === "run.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromQueue(events)),
                )
              : Stream.never,
          getThreadRecords: () =>
            Effect.sync(() => {
              reads += 1;
              return {
                thread: { id: threadId, projectId, deletedAt: null },
                runs: [{ id: runId, status }],
              } as unknown as OrchestrationV2ThreadProjection;
            }),
        }),
      ),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(testLayer),
    );
    const fiber = yield* service
      .waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 })
      .pipe(Effect.forkChild);
    yield* Deferred.await(subscribed);
    status = "completed";
    yield* Queue.offer(events, stored(1, { type: "run.updated", payload: { id: "other-run" } }));
    yield* Queue.offer(events, stored(2, { type: "run.updated", payload: { id: runId, status } }));
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({ timedOut: false, run: { id: runId, status: "completed" } });
    // The first read plus one for this run's update. The other run caused none.
    expect(reads).toBe(2);
  }),
);

it.effect.each(["idle", "completed-target", "missing-target", "wrong-project"] as const)(
  "public Stop does not dispatch unrelated work for %s",
  (scenario) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:public-stop");
      const threadId = ThreadId.make("thread:public-stop");
      const completedRunId = RunId.make("run:completed");
      const newerRunId = RunId.make("run:newer");
      const projection = {
        thread: { id: threadId, projectId, deletedAt: null },
        runs: [
          { id: completedRunId, status: "completed", ordinal: 1 },
          ...(scenario === "idle" ? [] : [{ id: newerRunId, status: "running", ordinal: 2 }]),
        ],
        providerTurns: [],
      } as unknown as OrchestrationV2ThreadProjection;
      let dispatches = 0;
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(
          ThreadManagementService.layer.pipe(
            Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
            Layer.provide(workspaceTestLayer),
            Layer.provide(
              Layer.mock(Orchestrator.OrchestratorV2)({
                getThreadRecords: () => Effect.succeed(projection),
                dispatch: () =>
                  Effect.sync(() => {
                    dispatches++;
                  }).pipe(Effect.andThen(Effect.die("Unexpected Stop dispatch"))),
              }),
            ),
          ),
        ),
      );
      const result = yield* service
        .interruptThread({
          projectId: scenario === "wrong-project" ? ProjectId.make("project:unrelated") : projectId,
          threadId,
          commandId: CommandId.make(`stop:${scenario}`),
          ...(scenario === "idle"
            ? {}
            : {
                runId: scenario === "missing-target" ? RunId.make("run:missing") : completedRunId,
              }),
        })
        .pipe(Effect.result);
      expect(dispatches).toBe(0);
      if (scenario === "idle") {
        expect(result).toMatchObject({ _tag: "Success", success: { type: "no_active_run" } });
      } else if (scenario === "completed-target") {
        expect(result).toMatchObject({
          _tag: "Success",
          success: { type: "already_terminal", run: { id: completedRunId } },
        });
      } else {
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag:
              scenario === "missing-target"
                ? "ThreadManagementRunNotFoundError"
                : "ThreadManagementThreadNotFoundError",
          },
        });
      }
    }),
);

it.effect.each(["live", "no-session", "unsupported-runtime"] as const)(
  "marks background work awaited on the thread's active provider thread with state %s",
  (state) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:background-wait");
      const providerThreadId = ProviderThreadId.make("provider-thread:background-wait");
      const providerSessionId = ProviderSessionId.make("provider-session:background-wait");
      const driver = ProviderDriverKind.make("claudeAgent");
      const now = yield* DateTime.now;
      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [{ taskId: "tests", kind: "command" }],
        contextUsage: null,
        nativeMetadata: null,
        createdAt: now,
        updatedAt: now,
      };
      const calls: Array<{ providerThreadId: ProviderThreadId; awaited: boolean }> = [];
      const runtime = {
        driver,
        providerSessionId,
        ...(state === "unsupported-runtime"
          ? {}
          : {
              awaitBackgroundTasks: (input: {
                readonly providerThread: OrchestrationV2ProviderThread;
                readonly taskIds: ReadonlyArray<string>;
                readonly awaited: boolean;
              }) =>
                Effect.sync(() => {
                  calls.push({
                    providerThreadId: input.providerThread.id,
                    awaited: input.awaited,
                  });
                  return { matched: input.taskIds.filter((taskId) => taskId === "tests") };
                }),
            }),
      } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: () =>
                Effect.succeed({
                  thread: {
                    id: threadId,
                    deletedAt: null,
                    activeProviderThreadId: providerThreadId,
                  },
                  providerThreads: [providerThread],
                } as unknown as OrchestrationV2ThreadProjection),
            }),
            Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
              get: () =>
                Effect.succeed(state === "no-session" ? Option.none() : Option.some(runtime)),
            }),
          ),
        ),
        Layer.provide(workspaceTestLayer),
      );
      const result = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        if (state === "live") {
          const unmatched = yield* service
            .awaitBackgroundTasks({ threadId, taskIds: ["gone"], awaited: true })
            .pipe(Effect.flip);
          expect(unmatched.reason).toBe("unmatched");
          expect(
            yield* service.awaitBackgroundTasks({ threadId, taskIds: ["gone"], awaited: false }),
          ).toEqual({ matched: [], unmatched: ["gone"] });
        }
        return yield* service
          .awaitBackgroundTasks({ threadId, taskIds: ["tests", "finished"], awaited: true })
          .pipe(Effect.result);
      }).pipe(Effect.provide(Layer.merge(layerTest, ThreadCommandExecutor.layer)));

      if (state === "live") {
        expect(result).toMatchObject({
          success: { matched: ["tests"], unmatched: ["finished"] },
        });
        expect(calls).toEqual([
          { providerThreadId, awaited: true },
          { providerThreadId, awaited: false },
          { providerThreadId, awaited: true },
        ]);
      } else {
        expect(result).toMatchObject({
          failure: {
            _tag: "ThreadManagementBackgroundWaitError",
            reason: state === "no-session" ? "unavailable" : "unsupported",
          },
        });
        expect(calls).toEqual([]);
      }
    }),
);

it.effect.each([
  { status: "completed" as const, settles: true },
  { status: "failed" as const, settles: false },
  { status: "interrupted" as const, settles: false },
])("settleAfterRun settles only when the run $status", ({ status, settles }) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:settle-after-run");
    const threadId = ThreadId.make("thread:thread-management:settle-after-run");
    const runId = RunId.make("run:thread-management:settle-after-run");
    const dispatched: OrchestrationV2ServerCommand[] = [];
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(workspaceTestLayer),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [{ id: runId, status }],
            } as unknown as OrchestrationV2ThreadProjection),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );

    yield* service.settleAfterRun({ projectId, threadId, runId });

    expect(dispatched).toEqual(
      settles
        ? [
            {
              type: "thread.settle",
              commandId: CommandId.make(`server:settle-after-run:${runId}`),
              threadId,
              expectedRunId: runId,
            },
          ]
        : [],
    );
  }),
);

it.effect.each([false, true])(
  "settleThread dispatches immediately outside its own active turn (own agent: %s)",
  (byOwnAgent) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:settle-immediate");
      const commandId = CommandId.make("settle-immediate");
      const dispatched: OrchestrationV2ServerCommand[] = [];
      yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        const result = yield* service.settleThread({ threadId, commandId, byOwnAgent });
        expect(result).toEqual({ sequence: 1 });
        expect(dispatched).toEqual([{ type: "thread.settle", threadId, commandId }]);
      }).pipe(
        Effect.provide(
          ThreadManagementService.layer.pipe(
            Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
            Layer.provide(workspaceTestLayer),
            Layer.provide(
              Layer.mock(Orchestrator.OrchestratorV2)({
                getThreadShell: () =>
                  Effect.succeed({
                    id: threadId,
                    activeRunId: byOwnAgent ? null : RunId.make("run:other-active"),
                  } as never),
                dispatch: (command) =>
                  Effect.sync(() => {
                    dispatched.push(command);
                    return { sequence: 1, storedEvents: [] } as never;
                  }),
              }),
            ),
          ),
        ),
      );
    }),
);
