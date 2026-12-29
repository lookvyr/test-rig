import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  resolveIdleCompaction,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import { V2SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { idleCompactionWindow, type IdleCompactionRecords } from "./IdleCompaction.ts";
import * as IdleCompactionService from "./IdleCompactionService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const NOW_MS = Date.parse("2026-10-19T12:00:00.000Z");
const MINUTE_MS = 60_000;
const at = (offset = 0) => DateTime.makeUnsafe(NOW_MS + offset);
const threadId = ThreadId.make("idle-thread");
const runId = RunId.make("run-1");
const nodeId = NodeId.make("root-node");
const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const providerThreadId = ProviderThreadId.make("provider-thread");
const modelSelection = { instanceId, model: "claude-opus-5-5" };

function records(
  usage: { readonly usedTokens?: number; readonly cacheExpiresInMs?: number } = {},
): { -readonly [Key in keyof IdleCompactionRecords]: IdleCompactionRecords[Key] } {
  const messageId = MessageId.make("message-1");
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Idle thread",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: at(-MINUTE_MS),
      updatedAt: at(),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: at(),
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed",
        requestedAt: at(-MINUTE_MS),
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: "Explain this code",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: at(-MINUTE_MS),
        updatedAt: at(-MINUTE_MS),
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: nodeId,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        createdAt: at(-MINUTE_MS),
        updatedAt: at(),
      },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make("provider-turn-1"),
        providerThreadId,
        nodeId,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        tokenUsage: {
          usedTokens: usage.usedTokens ?? 250_000,
          ...(usage.cacheExpiresInMs === undefined
            ? {}
            : { promptCacheExpiresAt: DateTime.formatIso(at(usage.cacheExpiresInMs)) }),
          updatedAt: DateTime.formatIso(at()),
        },
      },
    ],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
  };
}

describe("idleCompactionWindow", () => {
  it("starts two minutes before the cache Claude reported expires", () => {
    expect(idleCompactionWindow(records({ cacheExpiresInMs: 60 * MINUTE_MS }), NOW_MS)).toEqual({
      runId,
      startMs: NOW_MS + 58 * MINUTE_MS,
      endMs: NOW_MS + 60 * MINUTE_MS,
    });
    // A 5m cache whose last request started 3 minutes before the run ended.
    const late = records({ cacheExpiresInMs: 2 * MINUTE_MS });
    expect(idleCompactionWindow(late, NOW_MS)).toMatchObject({ startMs: NOW_MS });
    expect(idleCompactionWindow(late, NOW_MS + 2 * MINUTE_MS)).toBeNull();
  });

  it("skips small contexts, unknown expiry, other providers, switched threads, and compactions", () => {
    const cache = { cacheExpiresInMs: 60 * MINUTE_MS };
    expect(idleCompactionWindow(records({ ...cache, usedTokens: 199_999 }), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records(), NOW_MS)).toBeNull();
    const codex = records(cache);
    codex.providerThreads = [
      { ...codex.providerThreads[0]!, driver: ProviderDriverKind.make("codex") },
    ];
    expect(idleCompactionWindow(codex, NOW_MS)).toBeNull();
    const switched = records(cache);
    switched.thread = { ...switched.thread, providerInstanceId: ProviderInstanceId.make("codex") };
    expect(idleCompactionWindow(switched, NOW_MS)).toBeNull();
    const compacted = records(cache);
    compacted.messages = [{ ...compacted.messages[0]!, text: "/compact" }];
    expect(idleCompactionWindow(compacted, NOW_MS)).toBeNull();
    const archived = records(cache);
    archived.thread = { ...archived.thread, archivedAt: at() };
    expect(idleCompactionWindow(archived, NOW_MS)).toBeNull();
  });

  it("ignores a queued message that was removed or steered before it started", () => {
    const steered = records({ cacheExpiresInMs: 60 * MINUTE_MS });
    steered.runs = [
      ...steered.runs,
      {
        ...steered.runs[0]!,
        id: RunId.make("run-2"),
        ordinal: 2,
        userMessageId: MessageId.make("message-2"),
        status: "cancelled",
        startedAt: null,
        completedAt: at(),
      },
    ];
    expect(idleCompactionWindow(steered, NOW_MS)?.runId).toBe(runId);
    // A turn that did start and was then cancelled stays the latest run.
    steered.runs = steered.runs.map((run) => ({ ...run, startedAt: at(-MINUTE_MS) }));
    expect(idleCompactionWindow(steered, NOW_MS)).toBeNull();
  });

  it("skips subagents, side chats and workflow steps", () => {
    const cache = { cacheExpiresInMs: 60 * MINUTE_MS };
    const subagent = records(cache);
    subagent.thread = {
      ...subagent.thread,
      lineage: {
        rootThreadId: ThreadId.make("parent"),
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent",
      },
    };
    expect(idleCompactionWindow(subagent, NOW_MS)).toBeNull();
    const sideChat = records(cache);
    sideChat.thread = {
      ...sideChat.thread,
      lineage: {
        rootThreadId: ThreadId.make("parent"),
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "fork",
        sideChat: true,
      },
    };
    expect(idleCompactionWindow(sideChat, NOW_MS)).toBeNull();
    const step = records(cache);
    step.thread = { ...step.thread, lineage: { ...step.thread.lineage, workflowStep: true } };
    expect(idleCompactionWindow(step, NOW_MS)).toBeNull();
  });
});

const seed = Effect.fn("seedIdleThread")(function* (value: IdleCompactionRecords) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const event = { threadId, occurredAt: at() };
  yield* store.apply({
    ...event,
    id: EventId.make("e1"),
    type: "thread.created",
    payload: value.thread,
  });
  yield* store.apply({
    ...event,
    id: EventId.make("e2"),
    type: "run.created",
    runId,
    nodeId,
    driver,
    providerInstanceId: instanceId,
    payload: value.runs[0]!,
  });
  yield* store.apply({
    ...event,
    id: EventId.make("e3"),
    type: "message.updated",
    payload: value.messages[0]!,
  });
  yield* store.apply({
    ...event,
    id: EventId.make("e4"),
    type: "provider-thread.updated",
    payload: value.providerThreads[0]!,
  });
  yield* store.apply({
    ...event,
    id: EventId.make("e5"),
    type: "provider-turn.updated",
    nodeId,
    driver,
    payload: value.providerTurns[0]!,
  });
});

const runService = Effect.fn("runIdleCompactionService")(function* (
  cacheExpiresInMs: number,
  drive: (input: {
    readonly commands: Queue.Queue<OrchestrationV2ServerCommand>;
    /** Moves the service's wall clock without running its timers, as a sleeping machine does. */
    readonly sleepMachine: (ms: number) => void;
    /** Sends the completion of an older run again, as delegated-result updates do. */
    readonly resendOlderCompletion: Effect.Effect<void>;
  }) => Effect.Effect<void>,
  settingsOverride: Partial<typeof DEFAULT_SERVER_SETTINGS> = {},
  options: {
    readonly seedExtra?: Effect.Effect<void, never, ProjectionStore.ProjectionStoreV2>;
  } = {},
) {
  yield* TestClock.setTime(NOW_MS);
  const value = records({ cacheExpiresInMs });
  yield* seed(value);
  if (options.seedExtra !== undefined) yield* options.seedExtra;
  const serverSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    compactIdleThreads: "beforeCacheExpires" as const,
    ...settingsOverride,
  };
  // An ineligible thread is ruled out from its row, before any history is read.
  const readsHistory =
    resolveIdleCompaction(serverSettings, instanceId) === "beforeCacheExpires" &&
    serverSettings.providers.claudeAgent.enabled;
  const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const commands = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
  const reads = yield* Queue.unbounded<void>();
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const dependencies = Layer.mergeAll(
    Layer.succeed(ProjectionStore.ProjectionStoreV2, {
      ...store,
      getThreadRecords: (...args) =>
        store.getThreadRecords(...args).pipe(Effect.tap(() => Queue.offer(reads, undefined))),
    }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(serverSettings),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      streamDomainEvents: Stream.fromQueue(events),
      dispatch: (command) =>
        Queue.offer(commands, command).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
    }),
  );
  yield* Effect.gen(function* () {
    const testClock = yield* Clock.Clock;
    let skewMs = 0;
    const wallMs = () => testClock.currentTimeMillisUnsafe() + skewMs;
    const wallNanos = () => testClock.currentTimeNanosUnsafe() + BigInt(skewMs) * 1_000_000n;
    const machineClock: Clock.Clock = {
      currentTimeMillisUnsafe: wallMs,
      currentTimeMillis: Effect.sync(wallMs),
      currentTimeNanosUnsafe: wallNanos,
      currentTimeNanos: Effect.sync(wallNanos),
      monotonicTimeNanosUnsafe: () => testClock.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: Effect.sync(() => testClock.monotonicTimeNanosUnsafe()),
      sleep: (duration) => testClock.sleep(duration),
    };
    const service = yield* IdleCompactionService.make;
    yield* service.start().pipe(Effect.provideService(Clock.Clock, machineClock));
    const completion = Queue.offer(events, {
      id: EventId.make("completed"),
      type: "run.updated",
      threadId,
      runId,
      nodeId,
      driver,
      providerInstanceId: instanceId,
      occurredAt: at(),
      payload: value.runs[0]!,
    }).pipe(Effect.asVoid);
    yield* completion;
    if (readsHistory) yield* Queue.take(reads);
    yield* drive({
      resendOlderCompletion: Effect.gen(function* () {
        const olderRunId = RunId.make("run-0");
        yield* Queue.offer(events, {
          id: EventId.make("older-completed"),
          type: "run.updated",
          threadId,
          runId: olderRunId,
          nodeId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: at(),
          payload: { ...value.runs[0]!, id: olderRunId, ordinal: 0 },
        });
        // One read finds the newer run is latest, and one more waits for it instead.
        yield* Queue.take(reads);
        yield* Queue.take(reads);
      }),
      commands,
      sleepMachine: (ms) => {
        skewMs += ms;
      },
    });
  }).pipe(Effect.provide(dependencies));
});

const withStore = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(ProjectionStore.layer.pipe(Layer.provide(V2SqlitePersistenceMemory))),
    Effect.scoped,
  );

it.effect("sends /compact as Test Rig once the cache is about to expire", () =>
  withStore(
    runService(5 * MINUTE_MS, ({ commands }) =>
      Effect.gen(function* () {
        yield* TestClock.adjust("2 minutes");
        expect(yield* Queue.size(commands)).toBe(0);
        yield* TestClock.adjust("1 minute");
        expect(yield* Queue.take(commands)).toMatchObject({
          type: "message.dispatch",
          threadId,
          text: "/compact",
          idleCompaction: "beforeCacheExpires",
          createdBy: "agent",
          creationSource: "server",
        });
      }),
    ),
  ),
);

it.effect("waits through a long cache in short steps and still compacts on time", () =>
  withStore(
    runService(60 * MINUTE_MS, ({ commands }) =>
      Effect.gen(function* () {
        yield* TestClock.adjust("57 minutes");
        expect(yield* Queue.size(commands)).toBe(0);
        yield* TestClock.adjust("1 minute");
        expect(yield* Queue.take(commands)).toMatchObject({ text: "/compact" });
      }),
    ),
  ),
);

it.effect("still compacts on time after a short sleep pauses its timers", () =>
  withStore(
    runService(60 * MINUTE_MS, ({ commands, sleepMachine }) =>
      Effect.gen(function* () {
        sleepMachine(10 * MINUTE_MS);
        // Timers resume from where they paused; the wall clock reads 10 minutes later.
        yield* TestClock.adjust("47 minutes");
        expect(yield* Queue.size(commands)).toBe(0);
        yield* TestClock.adjust("1 minute");
        expect(yield* Queue.take(commands)).toMatchObject({ text: "/compact" });
      }),
    ),
  ),
);

it.effect("skips the compaction after sleeping past the cache expiry", () =>
  withStore(
    runService(60 * MINUTE_MS, ({ commands, sleepMachine }) =>
      Effect.gen(function* () {
        sleepMachine(61 * MINUTE_MS);
        yield* TestClock.adjust("1 hour");
        expect(yield* Queue.size(commands)).toBe(0);
      }),
    ),
  ),
);

it.effect("keeps waiting when an older run's completion is sent again", () =>
  withStore(
    runService(5 * MINUTE_MS, ({ commands, resendOlderCompletion }) =>
      Effect.gen(function* () {
        yield* TestClock.adjust("1 minute");
        yield* resendOlderCompletion;
        yield* TestClock.adjust("2 minutes");
        expect(yield* Queue.take(commands)).toMatchObject({ text: "/compact" });
      }),
    ),
  ),
);

const expectNoCompaction = ({
  commands,
}: {
  readonly commands: Queue.Queue<OrchestrationV2ServerCommand>;
}) =>
  Effect.gen(function* () {
    yield* TestClock.adjust("10 minutes");
    expect(yield* Queue.size(commands)).toBe(0);
  });

const expectCompaction = ({
  commands,
}: {
  readonly commands: Queue.Queue<OrchestrationV2ServerCommand>;
}) =>
  Effect.gen(function* () {
    yield* TestClock.adjust("3 minutes");
    expect(yield* Queue.take(commands)).toMatchObject({ text: "/compact" });
  });

it.effect("does nothing when idle threads compact when you return", () =>
  withStore(runService(5 * MINUTE_MS, expectNoCompaction, { compactIdleThreads: "onReturn" })),
);

it.effect("does nothing when idle threads never compact", () =>
  withStore(runService(5 * MINUTE_MS, expectNoCompaction, { compactIdleThreads: "off" })),
);

it.effect("follows the Claude instance's own mode over the default", () =>
  Effect.gen(function* () {
    yield* withStore(
      runService(5 * MINUTE_MS, expectCompaction, {
        compactIdleThreads: "off",
        providerInstances: {
          [instanceId]: { driver, config: { idleCompaction: "beforeCacheExpires" } },
        },
      }),
    );
    yield* withStore(
      runService(5 * MINUTE_MS, expectNoCompaction, {
        providerInstances: { [instanceId]: { driver, config: { idleCompaction: "off" } } },
      }),
    );
  }),
);

it.effect("still compacts after a queued message was removed before it started", () =>
  withStore(
    runService(
      5 * MINUTE_MS,
      expectCompaction,
      {},
      {
        seedExtra: Effect.gen(function* () {
          const store = yield* ProjectionStore.ProjectionStoreV2;
          const removedRun = {
            ...records().runs[0]!,
            id: RunId.make("run-2"),
            ordinal: 2,
            userMessageId: MessageId.make("message-2"),
            status: "cancelled" as const,
            startedAt: null,
          };
          yield* store.apply({
            id: EventId.make("e6"),
            threadId,
            occurredAt: at(),
            type: "run.created",
            runId: removedRun.id,
            nodeId,
            driver,
            providerInstanceId: instanceId,
            payload: removedRun,
          });
        }).pipe(Effect.orDie),
      },
    ),
  ),
);

it.effect("does nothing when the older Claude provider toggle is off", () =>
  withStore(
    runService(
      5 * MINUTE_MS,
      ({ commands }) =>
        Effect.gen(function* () {
          yield* TestClock.adjust("10 minutes");
          expect(yield* Queue.size(commands)).toBe(0);
        }),
      {
        providers: {
          ...DEFAULT_SERVER_SETTINGS.providers,
          claudeAgent: { ...DEFAULT_SERVER_SETTINGS.providers.claudeAgent, enabled: false },
        },
      },
    ),
  ),
);
