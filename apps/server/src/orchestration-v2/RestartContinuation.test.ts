import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as ServerSettings from "../serverSettings.ts";
import { restartContinuationRun, continueRestartedRun } from "./RestartContinuation.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "./IdAllocator.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EffectOutbox from "./EffectOutbox.ts";

const restartAt = DateTime.makeUnsafe("2026-11-20T10:00:00Z");
const threadId = ThreadId.make("thread:restart");
const runId = RunId.make("run:restart");
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const providerThreadId = ProviderThreadId.make("provider-thread:restart");
const sessionId = ProviderSessionId.make("session:restart");
const attemptId = RunAttemptId.make("attempt:restart");

function makeProjection() {
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("restart-project"),
      providerInstanceId: instanceId,
      lineage: { rootThreadId: threadId, relationshipToParent: null, parentThreadId: null },
      archivedAt: null,
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "gpt-6" },
        providerThreadId,
        activeAttemptId: attemptId,
        status: "running",
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        appThreadId: threadId,
        ownerNodeId: null,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: sessionId,
        nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
        status: "active",
      },
    ],
    providerSessions: [
      { id: sessionId, driver, providerInstanceId: instanceId, status: "running" },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make("turn:restart"),
        providerThreadId,
        runAttemptId: attemptId,
        status: "running",
      },
    ],
    runtimeRequests: [],
    attempts: [],
    nodes: [],
    subagents: [],
    messages: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
}

it("keeps human decisions, paused threads and ended provider turns out of automatic recovery", () => {
  const base = makeProjection();
  const request = {
    kind: "command",
    providerTurnId: base.providerTurns[0]!.id,
    status: "pending",
    responseCapability: { type: "live", providerSessionId: sessionId },
  };
  const cancelled = {
    ...request,
    status: "cancelled",
    responseCapability: { type: "not_resumable", reason: "server stopped" },
  };
  for (const changes of [
    { thread: { ...base.thread, settledOverride: "settled" } },
    { thread: { ...base.thread, snoozedUntil: DateTime.add(restartAt, { minutes: 1 }) } },
    { runtimeRequests: [request] },
    { runtimeRequests: [{ ...request, kind: "user_input" }] },
    { runtimeRequests: [cancelled] },
    { runtimeRequests: [{ ...cancelled, status: "expired" }] },
    { turnItems: [{ type: "secret_request", runId, secretStatus: "pending" }] },
    {
      providerTurns: [
        { ...base.providerTurns[0]!, ordinal: 1 },
        { ...base.providerTurns[0]!, ordinal: 2, status: "interrupted" },
      ],
    },
  ]) {
    assert.isUndefined(
      restartContinuationRun({ ...base, ...changes } as OrchestrationV2ThreadProjection, restartAt),
    );
  }
  for (const changes of [
    { thread: { ...base.thread, snoozedUntil: restartAt } },
    { runtimeRequests: [{ ...cancelled, providerTurnId: ProviderTurnId.make("older") }] },
    {
      runtimeRequests: [
        { ...request, kind: "user_input", responseCapability: { type: "message" } },
      ],
    },
    { runtimeRequests: [{ ...request, kind: "dynamic_tool_call" }] },
    { runtimeRequests: [{ ...request, kind: "auth_refresh" }] },
  ]) {
    assert.equal(
      restartContinuationRun({ ...base, ...changes } as OrchestrationV2ThreadProjection, restartAt)
        ?.id,
      runId,
    );
  }
});

it.effect(
  "rechecks expired approvals, interrupted secret requests and repeated crashes at dispatch",
  () =>
    Effect.gen(function* () {
      const base = makeProjection();
      const interrupted = {
        ...base.runs[0]!,
        status: "cancelled" as const,
        startedAt: restartAt,
        requestedAt: restartAt,
        completedAt: restartAt,
      };
      const stopped = {
        ...base,
        runs: [interrupted],
        providerTurns: [{ ...base.providerTurns[0]!, status: "cancelled" as const }],
      };
      const chain = Array.from({ length: 4 }, (_, i) => ({
        ...interrupted,
        id: i === 3 ? runId : RunId.make(`run:earlier-${i}`),
        ordinal: i + 1,
        ...(i === 0 ? {} : { restartContinuationOfRunId: RunId.make(`run:earlier-${i - 1}`) }),
      }));
      let projection: OrchestrationV2ThreadProjection = stopped;
      let dispatches = 0;
      const layer = Layer.merge(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          recoverDelegatedTask: () => Effect.void,
          getThreadRecords: () => Effect.succeed(projection),
          dispatch: () => {
            dispatches++;
            return Effect.succeed({} as never);
          },
        }),
        ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
      );
      for (const changes of [
        {
          runtimeRequests: [
            {
              kind: "command",
              status: "expired",
              providerTurnId: base.providerTurns[0]!.id,
              responseCapability: { type: "not_resumable", reason: "expired" },
            },
          ],
        },
        {
          turnItems: [
            { type: "secret_request", runId, secretStatus: "cancelled", completedAt: restartAt },
          ],
        },
        { runs: chain },
      ]) {
        projection = { ...stopped, ...changes } as OrchestrationV2ThreadProjection;
        yield* continueRestartedRun({ threadId, sourceRunId: runId }).pipe(Effect.provide(layer));
        assert.equal(dispatches, 0);
      }
      projection = {
        ...stopped,
        runs: chain.map((run, i) =>
          i === 1 ? { ...run, requestedAt: DateTime.subtract(restartAt, { minutes: 6 }) } : run,
        ),
      };
      yield* continueRestartedRun({ threadId, sourceRunId: runId }).pipe(Effect.provide(layer));
      assert.equal(dispatches, 1);
    }),
);

it("requires matching saved native state for an unfinished root run", () => {
  const projection = makeProjection();
  assert.equal(restartContinuationRun(projection, restartAt)?.id, runId);
  for (const invalid of [
    { ...projection, thread: { ...projection.thread, archivedAt: {} } },
    { ...projection, thread: { ...projection.thread, deletedAt: {} } },
    {
      ...projection,
      thread: { ...projection.thread, providerInstanceId: ProviderInstanceId.make("other") },
    },
    {
      ...projection,
      providerThreads: [{ ...projection.providerThreads[0]!, nativeThreadRef: null }],
    },
    {
      ...projection,
      providerSessions: [
        {
          ...projection.providerSessions[0]!,
          providerInstanceId: ProviderInstanceId.make("other"),
        },
      ],
    },
    { ...projection, providerTurns: [] },
    ...[
      "queued",
      "preparing",
      "starting",
      "waiting",
      "completed",
      "cancelled",
      "failed",
      "interrupted",
    ].map((status) => ({ ...projection, runs: [{ ...projection.runs[0]!, status }] })),
  ])
    assert.isUndefined(
      restartContinuationRun(invalid as OrchestrationV2ThreadProjection, restartAt),
    );
});

it("continues a live turn whose session the adapter never marked running", () => {
  const projection = makeProjection();
  // Codex, Claude, Cursor and ACP sessions stay "ready" for their whole life.
  const withSessionStatus = (status: string) =>
    ({
      ...projection,
      providerSessions: [{ ...projection.providerSessions[0]!, status }],
    }) as OrchestrationV2ThreadProjection;
  for (const status of ["starting", "ready", "running", "waiting"])
    assert.equal(restartContinuationRun(withSessionStatus(status), restartAt)?.id, runId, status);
  for (const status of ["stopped", "error"])
    assert.isUndefined(restartContinuationRun(withSessionStatus(status), restartAt), status);
});

it("recovers an admitted continuation after another crash before provider start", () => {
  const projection = makeProjection();
  const starting = {
    ...projection,
    runs: [
      {
        ...projection.runs[0]!,
        status: "starting" as const,
        restartContinuationOfRunId: RunId.make("run:previous-crash"),
      },
    ],
    providerThreads: [{ ...projection.providerThreads[0]!, status: "idle" as const }],
    providerSessions: [{ ...projection.providerSessions[0]!, status: "stopped" as const }],
    providerTurns: [],
  };
  assert.equal(restartContinuationRun(starting, restartAt)?.id, runId);
});

it("continues a settled root run only when the restart cancelled its background work", () => {
  const projection = makeProjection();
  const settled = {
    ...projection,
    runs: [{ ...projection.runs[0]!, status: "completed" as const }],
    providerThreads: [{ ...projection.providerThreads[0]!, status: "idle" as const }],
    providerSessions: [{ ...projection.providerSessions[0]!, status: "ready" as const }],
    providerTurns: [],
  };
  const lostWork = new Set([providerThreadId]);
  assert.isUndefined(restartContinuationRun(settled, restartAt));
  assert.equal(restartContinuationRun(settled, restartAt, lostWork)?.id, runId);
  // Work an older provider thread launched (before a provider switch) is not
  // this run's: its provider was never told about it and cannot continue it.
  assert.isUndefined(
    restartContinuationRun(
      settled,
      restartAt,
      new Set([ProviderThreadId.make("provider-thread:claude")]),
    ),
  );
  for (const invalid of [
    { ...settled, thread: { ...settled.thread, archivedAt: {} } },
    { ...settled, thread: { ...settled.thread, deletedAt: {} } },
    { ...settled, runs: [{ ...settled.runs[0]!, status: "failed" as const }] },
    {
      ...settled,
      providerThreads: [{ ...settled.providerThreads[0]!, nativeThreadRef: null }],
    },
  ])
    assert.isUndefined(
      restartContinuationRun(invalid as OrchestrationV2ThreadProjection, restartAt, lostWork),
    );
});

it.effect("prompts a settled thread's continuation with the note of its lost work", () =>
  Effect.gen(function* () {
    const base = makeProjection();
    const work = [{ kind: "shell" as const, label: "sleep 25 && echo DONE" }];
    const projection = {
      ...base,
      runs: [{ ...base.runs[0]!, status: "completed", restartCancelledBackgroundWork: work }],
      providerTurns: [{ ...base.providerTurns[0]!, status: "completed" }],
    } as unknown as OrchestrationV2ThreadProjection;
    const commands: Parameters<
      ThreadManagementService.ThreadManagementService["Service"]["dispatch"]
    >[0][] = [];
    yield* continueRestartedRun({ threadId, sourceRunId: runId }).pipe(
      Effect.provide(
        Layer.merge(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            recoverDelegatedTask: () => Effect.void,
            getThreadRecords: () => Effect.succeed(projection),
            dispatch: (command) => {
              commands.push(command);
              return Effect.succeed({} as never);
            },
          }),
          ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
        ),
      ),
    );
    assert.lengthOf(commands, 1);
    const command = commands[0]!;
    assert.equal(
      command.type === "message.dispatch" ? command.restartContinuationOfRunId : null,
      runId,
    );
    assert.include(
      command.type === "message.dispatch" ? command.text : "",
      "sleep 25 && echo DONE",
    );
    assert.notInclude(command.type === "message.dispatch" ? command.text : "", "Continue where");
  }),
);

it.effect("does not continue a failed run that lost background work", () =>
  Effect.gen(function* () {
    const base = makeProjection();
    const projection = {
      ...base,
      runs: [
        {
          ...base.runs[0]!,
          status: "failed",
          restartCancelledBackgroundWork: [{ kind: "shell" as const, label: "sleep 25" }],
        },
      ],
      providerTurns: [{ ...base.providerTurns[0]!, status: "failed" }],
    } as unknown as OrchestrationV2ThreadProjection;
    const commands: Parameters<
      ThreadManagementService.ThreadManagementService["Service"]["dispatch"]
    >[0][] = [];
    yield* continueRestartedRun({ threadId, sourceRunId: runId }).pipe(
      Effect.provide(
        Layer.merge(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            recoverDelegatedTask: () => Effect.void,
            getThreadRecords: () => Effect.succeed(projection),
            dispatch: (command) => {
              commands.push(command);
              return Effect.succeed({} as never);
            },
          }),
          ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
        ),
      ),
    );
    assert.lengthOf(commands, 0);
  }),
);

it.effect.each([
  [false, undefined],
  [true, undefined],
  [false, true],
  [true, false],
] as const)(
  "atomically records restart intent with cancellation when opt-in is %s and project override is %s",
  ([enabled, projectOverride]) =>
    Effect.gen(function* () {
      let committed: Parameters<EventSink.EventSinkV2["Service"]["commitCommand"]>[0] | undefined;
      const recovery = yield* ProviderRuntimeRecovery.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeSqliteClient.layerMemory(),
            ServerSettings.layerTest({
              continueThreadsAfterServerUpdate: enabled,
              projectSettingsOverrides:
                projectOverride === undefined
                  ? {}
                  : {
                      [ProjectId.make("restart-project")]: {
                        continueThreadsAfterServerUpdate: projectOverride,
                      },
                    },
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getRecoveryThreadIds: () => Effect.succeed([threadId]),
              getRuntimeRecoveryProjection: () => Effect.succeed(makeProjection()),
            }),
            Layer.mock(EventSink.EventSinkV2)({
              commitCommand: (input) => {
                committed = input;
                return Effect.succeed({ committed: true, cancelledEffectCount: 1 } as never);
              },
            }),
            IdAllocator.layer,
            Layer.mock(EffectWorker.OrchestrationEffectWorkerV2)({
              runRecoveryOnce: Effect.succeed(false),
            }),
            Layer.mock(EffectOutbox.EffectOutboxV2)({
              reconcileAfterProcessLoss: Effect.succeed({ requeued: 0, cancelled: 0 }),
            }),
          ),
        ),
      );
      yield* recovery.reconcile("startup");
      assert.isDefined(committed);
      assert.isTrue(
        committed!.events.some(
          (event) => event.type === "run.updated" && event.payload.status === "cancelled",
        ),
      );
      assert.lengthOf(committed!.effects, (projectOverride ?? enabled) ? 1 : 0);
      if (projectOverride ?? enabled)
        assert.deepEqual(committed!.effects[0]?.request, {
          type: "provider-runtime.continue",
          sourceRunId: runId,
        });
    }),
);

it.effect("skips dispatch when a parent Stop committed before the child's recovery", () =>
  Effect.gen(function* () {
    const base = makeProjection();
    const now = yield* DateTime.now;
    const parentThreadId = ThreadId.make("parent");
    const projection = {
      ...base,
      thread: {
        ...base.thread,
        lineage: {
          rootThreadId: parentThreadId,
          parentThreadId,
          relationshipToParent: "subagent" as const,
        },
      },
      runs: [{ ...base.runs[0]!, status: "cancelled" as const, requestedAt: now }],
    };
    let checkedOwner = false;
    yield* continueRestartedRun({ threadId, sourceRunId: runId }).pipe(
      Effect.provide(
        Layer.merge(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadRecords: () => Effect.succeed(projection),
            wasStoppedByParent: (thread, since) => {
              checkedOwner = thread.lineage.parentThreadId === parentThreadId && since === now;
              return Effect.succeed(true);
            },
            dispatch: () => Effect.die("Stopped children must not restart"),
            recoverDelegatedTask: () => Effect.void,
          }),
          ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
        ),
      ),
    );
    assert.isTrue(checkedOwner);
  }),
);

it.effect("does not duplicate delivery and yields to newer user work or opt-out", () =>
  Effect.gen(function* () {
    let projection = makeProjection();
    const now = yield* DateTime.now;
    projection = {
      ...projection,
      runs: [
        { ...projection.runs[0]!, status: "cancelled", startedAt: now, completedAt: now },
        {
          ...projection.runs[0]!,
          id: RunId.make("run:discarded-wake"),
          ordinal: 2,
          status: "cancelled",
          startedAt: null,
          completedAt: now,
        },
      ],
    };
    const commands: Parameters<
      ThreadManagementService.ThreadManagementService["Service"]["dispatch"]
    >[0][] = [];
    const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
      recoverDelegatedTask: () => Effect.void,
      getThreadRecords: () => Effect.succeed(projection),
      dispatch: (command) => {
        commands.push(command);
        if (command.type === "message.dispatch")
          projection = { ...projection, messages: [{ id: command.messageId } as never] };
        return Effect.succeed({} as never);
      },
    });
    const enabled = Layer.merge(
      threads,
      ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
    );
    yield* continueRestartedRun({ threadId, sourceRunId: runId }).pipe(Effect.provide(enabled));
    yield* continueRestartedRun({ threadId, sourceRunId: runId }).pipe(Effect.provide(enabled));
    assert.lengthOf(commands, 1);
    assert.match(String(commands[0]!.commandId), /run:restart$/);
    if (commands[0]!.type === "message.dispatch")
      assert.equal(commands[0]!.restartContinuationOfRunId, runId);
    projection = {
      ...projection,
      messages: [],
      runs: [
        ...projection.runs,
        {
          ...projection.runs[0]!,
          id: RunId.make("run:user-newer"),
          ordinal: 3,
          status: "completed",
        },
      ],
    };
    yield* continueRestartedRun({ threadId, sourceRunId: runId }).pipe(Effect.provide(enabled));
    assert.lengthOf(commands, 1);
    projection = { ...projection, runs: [projection.runs[0]!] };
    yield* continueRestartedRun({ threadId, sourceRunId: runId }).pipe(
      Effect.provide(
        Layer.merge(threads, ServerSettings.layerTest({ continueThreadsAfterServerUpdate: false })),
      ),
    );
    assert.lengthOf(commands, 1);
  }),
);

it.effect("prepares no continuation for background work another provider thread launched", () =>
  Effect.gen(function* () {
    const base = makeProjection();
    const claudeThreadId = ProviderThreadId.make("provider-thread:claude");
    // A Claude turn left a background subagent open, then the thread switched
    // to Codex and its turn settled. Recovery would cancel Claude's work.
    const projection = {
      ...base,
      runs: [{ ...base.runs[0]!, status: "completed" }],
      providerTurns: [{ ...base.providerTurns[0]!, status: "completed" }],
      turnItems: [
        {
          id: "turn-item:claude-subagent",
          runId: RunId.make("run:claude"),
          providerThreadId: claudeThreadId,
          type: "subagent",
          status: "running",
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    const writes: Parameters<EventSink.EventSinkV2["Service"]["writeWithEffects"]>[0][] = [];
    const recovery = yield* ProviderRuntimeRecovery.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeSqliteClient.layerMemory(),
          ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getRecoveryThreadIds: () => Effect.succeed([threadId]),
            getRuntimeRecoveryProjection: () => Effect.succeed(projection),
          }),
          Layer.mock(EventSink.EventSinkV2)({
            writeWithEffects: (input) =>
              Effect.sync(() => {
                writes.push(input);
                return [];
              }),
          }),
          IdAllocator.layer,
          Layer.mock(EffectWorker.OrchestrationEffectWorkerV2)({}),
          Layer.mock(EffectOutbox.EffectOutboxV2)({}),
        ),
      ),
    );
    yield* recovery.prepareForShutdown;
    assert.lengthOf(writes, 0);
    // The same work on the Codex run's own provider thread is continued.
    const ownWork = {
      ...projection,
      turnItems: [{ ...projection.turnItems[0]!, providerThreadId }],
    } as OrchestrationV2ThreadProjection;
    const ownRecovery = yield* ProviderRuntimeRecovery.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeSqliteClient.layerMemory(),
          ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getRecoveryThreadIds: () => Effect.succeed([threadId]),
            getRuntimeRecoveryProjection: () => Effect.succeed(ownWork),
          }),
          Layer.mock(EventSink.EventSinkV2)({
            writeWithEffects: (input) =>
              Effect.sync(() => {
                writes.push(input);
                return [];
              }),
          }),
          IdAllocator.layer,
          Layer.mock(EffectWorker.OrchestrationEffectWorkerV2)({}),
          Layer.mock(EffectOutbox.EffectOutboxV2)({}),
        ),
      ),
    );
    yield* ownRecovery.prepareForShutdown;
    assert.deepEqual(
      writes.map((write) => write.effects[0]?.request),
      [{ type: "provider-runtime.continue", sourceRunId: runId }],
    );
  }),
);

it.effect("does not cancel or resume a run that completes while shutdown intent commits", () =>
  Effect.gen(function* () {
    let projection = makeProjection();
    const commits: Parameters<EventSink.EventSinkV2["Service"]["commitCommand"]>[0][] = [];
    const recovery = yield* ProviderRuntimeRecovery.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeSqliteClient.layerMemory(),
          ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getRecoveryThreadIds: () => Effect.succeed([threadId]),
            getRuntimeRecoveryProjection: () => Effect.sync(() => projection),
          }),
          Layer.mock(EventSink.EventSinkV2)({
            writeWithEffects: (input) =>
              Effect.sync(() => {
                assert.lengthOf(input.events, 0);
                assert.equal(input.effects[0]?.request.type, "provider-runtime.continue");
                projection = {
                  ...projection,
                  runs: [{ ...projection.runs[0]!, status: "completed" }],
                };
                return [];
              }),
            commitCommand: (input) =>
              Effect.sync(() => {
                commits.push(input);
                return { committed: true, cancelledEffectCount: 0 } as never;
              }),
          }),
          IdAllocator.layer,
          Layer.mock(EffectWorker.OrchestrationEffectWorkerV2)({
            runRecoveryOnce: Effect.succeed(false),
          }),
          Layer.mock(EffectOutbox.EffectOutboxV2)({
            reconcileAfterProcessLoss: Effect.succeed({ requeued: 0, cancelled: 0 }),
          }),
        ),
      ),
    );
    yield* recovery.prepareForShutdown;
    yield* recovery.reconcile("shutdown");
    assert.isFalse(
      commits.some((commit) => commit.events.some((event) => event.type === "run.updated")),
    );
    let dispatched = false;
    yield* continueRestartedRun({ threadId, sourceRunId: runId }).pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            recoverDelegatedTask: () => Effect.void,
            getThreadRecords: () => Effect.succeed(projection),
            dispatch: () =>
              Effect.sync(() => {
                dispatched = true;
                return {} as never;
              }),
          }),
        ),
      ),
    );
    assert.isFalse(dispatched);
  }),
);

it("ignores a restart-cut wake but honors a newer interrupted run", () => {
  const projection = makeProjection();
  const wake = {
    ...projection.runs[0]!,
    id: RunId.make("run:cut-wake"),
    ordinal: 2,
    startedAt: null,
    status: "starting" as const,
  };
  assert.equal(
    restartContinuationRun({ ...projection, runs: [...projection.runs, wake] }, restartAt)?.id,
    runId,
  );
  assert.isUndefined(
    restartContinuationRun(
      {
        ...projection,
        runs: [...projection.runs, { ...wake, status: "interrupted" }],
      },
      restartAt,
    ),
  );
});

it.each(["stopped", "error"] as const)(
  "does not wake settled work owned by an already %s session",
  (status) => {
    const projection = makeProjection();
    assert.isUndefined(
      restartContinuationRun(
        {
          ...projection,
          runs: [{ ...projection.runs[0]!, status: "completed" }],
          providerSessions: [{ ...projection.providerSessions[0]!, status }],
        },
        restartAt,
        new Set([providerThreadId]),
      ),
    );
  },
);

it.effect.each(["running", "waiting"])(
  "wakes a %s run to restart the native subagent it waited on",
  (status) =>
    Effect.gen(function* () {
      const base = makeProjection();
      const item = (id: string, extra: Record<string, unknown>) => ({
        id,
        threadId,
        runId,
        nodeId: null,
        status: "running",
        ...extra,
      });
      const projection = {
        ...base,
        runs: [{ ...base.runs[0]!, status }],
        providerTurns: [
          { ...base.providerTurns[0]!, status: status === "waiting" ? "completed" : "running" },
        ],
        turnItems: [
          // Codex keeps a native subagent on its own child provider thread.
          item("item:native", {
            type: "subagent",
            origin: "provider_native",
            providerThreadId: ProviderThreadId.make("provider-thread:child"),
            nativeItemRef: { driver, nativeId: "agent-1" },
            title: "Sleeper",
            childThreadId: ThreadId.make("thread:child"),
          }),
          item("item:shell", { type: "command_execution", providerThreadId, input: "ls" }),
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      let committed: Parameters<EventSink.EventSinkV2["Service"]["commitCommand"]>[0] | undefined;
      const recovery = yield* ProviderRuntimeRecovery.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeSqliteClient.layerMemory(),
            ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getRecoveryThreadIds: () => Effect.succeed([threadId]),
              getRuntimeRecoveryProjection: () => Effect.succeed(projection),
            }),
            Layer.mock(EventSink.EventSinkV2)({
              commitCommand: (input) => {
                committed = input;
                return Effect.succeed({ committed: true, cancelledEffectCount: 0 } as never);
              },
            }),
            IdAllocator.layer,
            Layer.mock(EffectWorker.OrchestrationEffectWorkerV2)({}),
            Layer.mock(EffectOutbox.EffectOutboxV2)({
              listByCommandId: () => Effect.succeed([]),
              reconcileAfterProcessLoss: Effect.succeed({ requeued: 0, cancelled: 0 }),
            }),
          ),
        ),
      );
      yield* recovery.reconcile("startup");
      const work = (committed?.events ?? []).flatMap((event) =>
        event.type === "run.background-work-cancelled" ? [event.payload] : [],
      );
      // The subagent is reported on the run that awaited it. A running run's
      // shell died with its turn.
      assert.deepEqual(work, [
        {
          runId,
          restartCancelledBackgroundWork: [
            { kind: "subagent", label: "Sleeper (id agent-1)", id: "item:native", runId },
            ...(status === "waiting"
              ? [{ kind: "shell" as const, label: "ls", id: "item:shell", runId }]
              : []),
          ],
        },
      ]);
      assert.deepEqual(
        committed?.effects.map((effect) => effect.request),
        [{ type: "provider-runtime.continue", sourceRunId: runId }],
      );
    }),
);
