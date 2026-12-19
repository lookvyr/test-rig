import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  reportedScheduledRunStatus,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/unstable/process/ChildProcessSpawner";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { V2SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Tasks from "./ScheduledTaskService.ts";

const start = Date.parse("2026-10-06T12:00:00.000Z");
const at = (seconds: number) => DateTime.formatIso(DateTime.makeUnsafe(start + seconds * 1_000));
const threadId = ThreadId.make("thread:destination");
const projectId = ProjectId.make("project:local");
const input: ScheduledTaskUpsertInput = {
  id: ScheduledTaskId.make("task:build"),
  title: "Review builds",
  prompt: "Read the latest build output",
  schedule: { type: "interval", everyMs: 60_000 },
  workspaceStrategy: { type: "root" },
  runtimeMode: "auto",
  interactionMode: "default",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  projectId,
  enabled: true,
};

const shell = {
  id: threadId,
  projectId,
  archivedAt: null,
  deletedAt: null,
  worktreePath: "/workspace/test-worktree",
};
const makeHarness = Effect.fn("makeScheduleHarness")(function* (
  options: {
    readonly management?: Partial<ThreadManagement.ThreadManagementServiceShape>;
    readonly launch?: ThreadLaunch.ThreadLaunchService["Service"]["launch"];
    readonly gate?: ProcessRunner.ProcessRunner["Service"]["run"];
  } = {},
) {
  const work = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const service = Tasks.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(shell as never),
          getThreadEventSequence: () => Effect.never,
          streamStoredEventsFrom: () => Stream.never,
          ...options.management,
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({
          launch: options.launch ?? (() => Effect.succeed({ threadId } as never)),
        }),
        Layer.mock(ProcessRunner.ProcessRunner)(options.gate ? { run: options.gate } : {}),
        Layer.mock(Scheduler.Scheduler)({
          register: (_name, task) =>
            Effect.context<Effect.Services<typeof task>>().pipe(
              Effect.flatMap((context) =>
                Ref.set(work, task.pipe(Effect.provideContext(context), Effect.orDie)),
              ),
            ),
        }),
        NodeCrypto.layer,
      ),
    ),
  );
  return { service, poll: Effect.flatten(Ref.get(work)) };
});

const awaitTask = (
  service: Tasks.ScheduledTaskService["Service"],
  matches: (task: ScheduledTask | undefined) => boolean,
) =>
  service.subscribeList().pipe(
    Stream.filter(({ tasks }) => matches(tasks[0])),
    Stream.runHead,
    Effect.asVoid,
  );

it.effect.each(["continue", "fresh_session", "new_thread"] as const)(
  "launches a %s automation and returns the actual receiving thread",
  (threadMode) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const sends: Array<
        Parameters<ThreadManagement.ThreadManagementServiceShape["sendToThread"]>[0]
      > = [];
      let launches = 0;
      const harness = yield* makeHarness({
        launch: () =>
          Effect.sync(
            () =>
              ({ threadId: ++launches === 1 ? threadId : ThreadId.make("thread:next") }) as never,
          ),
        management: {
          sendToThread: (send) =>
            Effect.sync(() => {
              sends.push(send);
              return { delivery: "queued" } as never;
            }),
        },
      });
      yield* Effect.gen(function* () {
        const tasks = yield* Tasks.ScheduledTaskService;
        const { task } = yield* tasks.upsert({
          ...input,
          threadMode,
          sendMode: "auto",
          enabled: false,
        });
        expect(task.sendMode).toBe("auto");
        const first = yield* tasks.runNow({ id: task.id });
        expect(first.threadId).toBe(threadId);
        expect(first.task.threadId).toBe(threadMode === "new_thread" ? null : threadId);
        expect(reportedScheduledRunStatus(first.task)).toBe("running");
        yield* TestClock.adjust("1 second");
        const next = yield* tasks.runNow({ id: task.id });
        expect(next.threadId).toBe(threadMode === "new_thread" ? "thread:next" : threadId);
        expect(next.task.runCount).toBe(2);
        expect(launches).toBe(threadMode === "new_thread" ? 2 : 1);
        if (threadMode !== "new_thread") {
          expect(reportedScheduledRunStatus(next.task)).toBe("queued");
          expect(sends[0]?.mode).toBe(threadMode === "continue" ? "auto" : "queue");
          expect(sends[0]?.freshContext ?? false).toBe(threadMode === "fresh_session");
          expect(sends[0]?.modelSelection).toBeUndefined();
        }
      }).pipe(Effect.provide(harness.service), Effect.scoped);
    }).pipe(Effect.provide(V2SqlitePersistenceMemory)),
);

it.effect.each(["completed", "interrupted", "failed", "cancelled"] as const)(
  "restores a queued outcome after restart and handles a %s turn",
  (status) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const runId = RunId.make("run:received");
      let messageId = MessageId.make("message:unsent");
      const dispatch = yield* makeHarness({
        management: {
          sendToThread: (send) =>
            Effect.sync(() => {
              messageId = send.messageId!;
              return { delivery: "queued" } as never;
            }),
        },
      });
      const id = yield* Effect.gen(function* () {
        const tasks = yield* Tasks.ScheduledTaskService;
        const { task } = yield* tasks.upsert({
          ...input,
          threadId,
          schedule: { type: "once", runAt: at(60) },
        });
        yield* TestClock.adjust("1 minute");
        const result = yield* tasks.runNow({ id: task.id });
        expect(reportedScheduledRunStatus(result.task)).toBe("queued");
        expect(result.task.nextRunAt).toBeNull();
        return task.id;
      }).pipe(Effect.provide(dispatch.service), Effect.scoped);
      const resume = yield* Deferred.make<void>();
      const complete = yield* Deferred.make<void>();
      let queued = true;
      const run = { id: runId, userMessageId: messageId, rootNodeId: "node:root" };
      const watch = yield* makeHarness({
        management: {
          getThreadEventSequence: () => Effect.succeed(5),
          getThreadRecords: () =>
            Effect.sync(
              () =>
                ({
                  messages: [{ id: messageId, runId }],
                  runs: [{ ...run, status: queued ? "queued" : "running" }],
                  turnItems: [
                    {
                      type: "error",
                      nodeId: "node:root",
                      runId,
                      status: "failed",
                      failure: { message: "Rate limit reached" },
                    },
                  ],
                }) as never,
            ),
          waitForThread: () =>
            Effect.gen(function* () {
              if (queued) {
                yield* Deferred.await(resume);
                queued = false;
                return { run: { ...run, status: "running" } } as never;
              }
              yield* Deferred.await(complete);
              return { run: { ...run, status } } as never;
            }),
        },
      });
      yield* Effect.gen(function* () {
        const tasks = yield* Tasks.ScheduledTaskService;
        expect((yield* tasks.find(id))?.lastRunQueued).toBe(true);
        yield* Deferred.succeed(resume, undefined);
        yield* awaitTask(
          tasks,
          (row) => row?.lastRunQueued === false && row.lastRunInProgress === true,
        );
        yield* Deferred.succeed(complete, undefined);
        yield* awaitTask(tasks, (row) => row === undefined || row.lastRunInProgress === false);
        const final = yield* tasks.find(id);
        if (status === "completed") expect(final).toBeNull();
        else {
          expect(final?.lastRunStatus).toBe("failed");
          expect(final?.lastRunError).toBe(
            status === "failed"
              ? "Rate limit reached"
              : status === "interrupted"
                ? "The run was stopped."
                : "The run was cancelled.",
          );
          expect(final?.runCount).toBe(1);
        }
      }).pipe(Effect.provide(watch.service), Effect.scoped);
    }).pipe(Effect.provide(V2SqlitePersistenceMemory)),
);

it.effect.each(["queued", "held", "auto", "slash", "background", "legacy", "unread"] as const)(
  "does not stack a second timed prompt while the previous copy is %s",
  (state) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const runId = RunId.make("run:previous");
      const fresh = state === "background" || state === "legacy";
      const queuedRun = {
        id: runId,
        status: fresh ? "completed" : "queued",
        queueHeld: state === "held",
        userMessageId: "message:previous",
      };
      let promotions = 0;
      let sends = 0;
      const harness = yield* makeHarness({
        management: {
          getThreadRecords: (_id, _fields, filter) =>
            Effect.succeed({
              runs: fresh && filter?.runStatuses !== undefined ? [] : [queuedRun],
              providerThreads: [
                {
                  pendingBackgroundTasks: [
                    {
                      kind: "command",
                      awaited: true,
                      itemId: "item",
                      ...(state === "legacy" ? {} : { runId }),
                    },
                  ],
                },
              ],
              turnItems: [{ id: "item", runId }],
              messages: [
                {
                  id: queuedRun.userMessageId,
                  scheduledTaskId: input.id,
                  text: state === "slash" ? "/compact" : "check build",
                  attachments: [],
                },
              ],
            } as never),
          hasUnreadSteer: () => Effect.succeed(state === "unread"),
          steerQueuedRun: () =>
            Effect.sync(() => {
              promotions++;
              return true;
            }),
          sendToThread: () =>
            Effect.sync(() => {
              sends++;
              return { delivery: "queued" } as never;
            }),
        },
      });
      yield* Effect.gen(function* () {
        const service = yield* Tasks.ScheduledTaskService;
        const { task } = yield* service.upsert({
          ...input,
          threadId,
          threadMode: fresh ? "fresh_session" : "continue",
          sendMode: state === "queued" ? "queue" : "auto",
        });
        if (state === "unread") yield* service.runNow({ id: task.id });
        yield* TestClock.adjust("71 seconds");
        yield* harness.poll;
        yield* awaitTask(service, (current) => current?.nextRunAt === at(120));
        const reread = yield* service.find(task.id);
        expect(reread?.runCount).toBe(state === "unread" ? 1 : 0);
        expect(sends).toBe(state === "unread" ? 1 : 0);
        expect(promotions).toBe(state === "auto" ? 1 : 0);
        if (state === "held") expect(reread?.lastRunError).toContain("held");
        yield* service.runNow({ id: task.id });
        expect(sends).toBe(state === "unread" ? 2 : 1);
      }).pipe(Effect.provide(harness.service), Effect.scoped);
    }).pipe(Effect.provide(V2SqlitePersistenceMemory)),
);

it.effect.each([
  { code: 0, timedOut: false, sent: 1 },
  { code: 1, timedOut: false, sent: 0 },
  { code: 0, timedOut: true, sent: 0 },
])(
  "checks a timed shell command (exit $code, timeout $timedOut), but manual runs bypass it",
  ({ code, timedOut, sent }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const checks: ProcessRunner.ProcessRunInput[] = [];
      let launches = 0;
      const harness = yield* makeHarness({
        gate: (command) =>
          Effect.sync(() => {
            checks.push(command);
            return {
              code: ChildProcessSpawner.ExitCode(code),
              timedOut,
              stdout: "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            };
          }),
        launch: () =>
          Effect.sync(() => {
            launches++;
            return { threadId } as never;
          }),
      });
      yield* Effect.gen(function* () {
        const tasks = yield* Tasks.ScheduledTaskService;
        const { task } = yield* tasks.upsert({
          ...input,
          workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
          gateScript: "test -f ready",
        });
        yield* TestClock.adjust("65 seconds");
        yield* harness.poll;
        yield* awaitTask(tasks, (current) => current?.nextRunAt === at(120));
        expect(launches).toBe(sent);
        expect(checks).toHaveLength(1);
        expect(checks[0]?.args.at(-1)).toBe("test -f ready");
        expect(checks[0]?.timeout).toBe("60 seconds");
        expect(checks[0]?.cwd).toBe("/repo");
        if (timedOut) expect((yield* tasks.find(task.id))?.lastRunError).toContain("timed out");
        yield* tasks.runNow({ id: task.id });
        expect(checks).toHaveLength(1);
        expect(launches).toBe(sent + 1);
        expect((yield* tasks.upsert({ ...input, id: task.id })).task.gateScript).toBe(
          "test -f ready",
        );
        expect(
          (yield* tasks.upsert({ ...input, id: task.id, gateScript: null })).task.gateScript,
        ).toBeUndefined();
      }).pipe(Effect.provide(harness.service), Effect.scoped);
    }).pipe(Effect.provide(V2SqlitePersistenceMemory)),
);

it.effect.each([
  { accepted: false, once: true },
  { accepted: true, once: true },
  { accepted: false, once: false },
  { accepted: true, once: false },
])(
  "after a restart checks for an accepted receipt before retrying (once $once, accepted $accepted)",
  ({ once, accepted }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const sql = yield* SqlClient.SqlClient;
      const seed = yield* makeHarness();
      const { task } = yield* Effect.gen(function* () {
        const tasks = yield* Tasks.ScheduledTaskService;
        return yield* tasks.upsert({
          ...input,
          schedule: once ? { type: "once", runAt: at(60) } : input.schedule,
        });
      }).pipe(Effect.provide(seed.service), Effect.scoped);
      yield* sql`UPDATE scheduled_tasks SET last_run_at = ${at(64)}, last_run_status = 'running', updated_at = ${at(64)}`;
      if (accepted) {
        const commandId = CommandId.make(`scheduled-task:${task.id}:${start + 64_000}:scheduled`);
        yield* sql`INSERT INTO orchestration_command_receipts
        (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
        VALUES (${commandId}, 'thread', ${threadId}, 'message.dispatch', ${at(64)}, 1, 'accepted', NULL)`;
      }
      yield* TestClock.adjust("75 seconds");
      let launches = 0;
      const recovery = yield* makeHarness({
        launch: () =>
          Effect.sync(() => {
            launches++;
            return { threadId } as never;
          }),
      });
      yield* Effect.gen(function* () {
        const tasks = yield* Tasks.ScheduledTaskService;
        const restored = yield* tasks.find(task.id);
        expect(restored?.runCount).toBe(accepted ? 1 : 0);
        expect(restored?.nextRunAt).toBe(accepted ? (once ? null : at(120)) : at(60));
        yield* recovery.poll;
        yield* awaitTask(tasks, (current) => current?.runCount === 1);
        expect(launches).toBe(accepted ? 0 : 1);
        expect((yield* tasks.find(task.id))?.nextRunAt).toBe(once ? null : at(120));
      }).pipe(Effect.provide(recovery.service), Effect.scoped);
    }).pipe(Effect.provide(V2SqlitePersistenceMemory)),
);

it.effect("dispatches a second due task while the first launch remains stalled", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(start);
    const stalled = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const other = yield* Deferred.make<void>();
    const harness = yield* makeHarness({
      launch: (request) =>
        Effect.gen(function* () {
          if (request.title === "A") {
            yield* Deferred.succeed(stalled, undefined);
            yield* Deferred.await(release);
          } else yield* Deferred.succeed(other, undefined);
          return { threadId } as never;
        }),
    });
    yield* Effect.gen(function* () {
      const tasks = yield* Tasks.ScheduledTaskService;
      const { task } = yield* tasks.upsert({ ...input, title: "A", id: ScheduledTaskId.make("a") });
      yield* tasks.upsert({ ...input, title: "B", id: ScheduledTaskId.make("b") });
      yield* TestClock.adjust("1 minute");
      yield* harness.poll;
      yield* Deferred.await(stalled);
      yield* Deferred.await(other);
      expect((yield* tasks.find(task.id))?.lastRunStatus).toBe("running");
      yield* Deferred.succeed(release, undefined);
      yield* tasks.subscribeList().pipe(
        Stream.filter(({ tasks }) => tasks.every((task) => task.runCount === 1)),
        Stream.runHead,
      );
    }).pipe(Effect.provide(harness.service), Effect.scoped);
  }).pipe(Effect.provide(V2SqlitePersistenceMemory)),
);

it.effect("rejects stale authorization snapshots and archived or wrong-project destinations", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(start);
    let archived = true;
    const harness = yield* makeHarness({
      management: {
        getThreadShell: () =>
          Effect.succeed({ ...shell, archivedAt: archived ? at(0) : null } as never),
      },
    });
    yield* Effect.gen(function* () {
      const tasks = yield* Tasks.ScheduledTaskService;
      expect((yield* tasks.upsert({ ...input, threadId }).pipe(Effect.flip)).message).toContain(
        "archived",
      );
      archived = false;
      expect(
        (yield* tasks
          .upsert({ ...input, threadId, projectId: ProjectId.make("elsewhere") })
          .pipe(Effect.flip)).message,
      ).toContain("different project");
      const { task } = yield* tasks.upsert(input, null);
      yield* tasks.upsert({ ...input, threadId, runtimeMode: "full-access" });
      yield* tasks.upsert({ ...input, title: "Old replay" }, task).pipe(Effect.flip);
      yield* tasks.upsert({ ...input, title: "No replay" }, null).pipe(Effect.flip);
      const current = yield* tasks.find(task.id);
      expect(current?.threadId).toBe(threadId);
      expect(current?.runtimeMode).toBe("full-access");
      expect(current?.title).toBe(input.title);
    }).pipe(Effect.provide(harness.service), Effect.scoped);
  }).pipe(Effect.provide(V2SqlitePersistenceMemory)),
);

it.effect("executes a local gate through the process runner before timed dispatch", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(start);
    const runner = yield* ProcessRunner.ProcessRunner;
    let launches = 0;
    const harness = yield* makeHarness({
      gate: runner.run,
      launch: () =>
        Effect.sync(() => {
          launches++;
          return { threadId } as never;
        }),
    });
    yield* Effect.gen(function* () {
      const service = yield* Tasks.ScheduledTaskService;
      for (const [ordinal, gateScript] of ["exit 7", "exit 0"].entries()) {
        const { task } = yield* service.upsert({
          ...input,
          workspaceStrategy: { type: "existing_worktree", worktreePath: "." },
          gateScript,
        });
        yield* TestClock.adjust("1 minute");
        yield* harness.poll;
        yield* awaitTask(service, (row) => row?.nextRunAt !== task.nextRunAt);
        const current = yield* service.find(task.id);
        expect(current?.lastRunError).toBeNull();
        expect(launches).toBe(ordinal);
      }
    }).pipe(Effect.provide(harness.service), Effect.scoped);
  }).pipe(
    Effect.provide([
      ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer)),
      V2SqlitePersistenceMemory,
    ]),
  ),
);

it.effect("follows a bound thread to its new project with the same message and command ids", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(start);
    const other = ProjectId.make("project:moved");
    const deliveries: Array<
      Parameters<ThreadManagement.ThreadManagementServiceShape["sendToThread"]>[0]
    > = [];
    const harness = yield* makeHarness({
      management: {
        getThreadShell: () =>
          Effect.succeed({
            ...shell,
            projectId:
              deliveries.length === 0
                ? projectId
                : deliveries.length === 1
                  ? ProjectId.make("project:temporary")
                  : other,
          } as never),
        sendToThread: (request) => {
          deliveries.push(request);
          return request.projectId === other
            ? Effect.succeed({ delivery: "started" } as never)
            : Effect.fail(
                new ThreadManagement.ThreadManagementThreadNotFoundError({ threadId, projectId }),
              );
        },
      },
    });
    yield* Effect.gen(function* () {
      const service = yield* Tasks.ScheduledTaskService;
      const { task } = yield* service.upsert({ ...input, threadId });
      const result = yield* service.runNow({ id: task.id });
      expect(result.threadId).toBe(threadId);
      expect(result.task.projectId).toBe(other);
      expect(deliveries).toHaveLength(3);
      expect(deliveries[2]?.commandId).toBe(deliveries[0]?.commandId);
      expect(deliveries[2]?.messageId).toBe(deliveries[0]?.messageId);
      expect(deliveries[1]?.modelSelection).toBeUndefined();
      expect((yield* service.find(task.id))?.projectId).toBe(other);
    }).pipe(Effect.provide(harness.service), Effect.scoped);
  }).pipe(Effect.provide(V2SqlitePersistenceMemory)),
);

it.effect("follows a declined steer into the fallback run before reporting the outcome", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(start);
    const earlier = RunId.make("run:steer");
    const fallback = RunId.make("run:fallback");
    let messageId = MessageId.make("message:unsent");
    let runId = earlier;
    const waits: RunId[] = [];
    const harness = yield* makeHarness({
      management: {
        getThreadEventSequence: () => Effect.succeed(5),
        getThreadRecords: () =>
          Effect.sync(
            () =>
              ({
                messages: [{ id: messageId, runId }],
                runs: [
                  {
                    id: runId,
                    status: "running",
                    userMessageId: runId === earlier ? "message:other" : messageId,
                  },
                ],
                turnItems: [],
              }) as never,
          ),
        sendToThread: (send) =>
          Effect.sync(() => {
            messageId = send.messageId!;
            return { delivery: "steered" } as never;
          }),
        waitForThread: () =>
          Effect.sync(() => {
            waits.push(runId);
            return {
              run: { id: runId, status: runId === earlier ? "completed" : "interrupted" },
            } as never;
          }),
        awaitActiveSteerDelivery: () =>
          Effect.sync(() => {
            runId = fallback;
          }),
      },
    });
    yield* Effect.gen(function* () {
      const service = yield* Tasks.ScheduledTaskService;
      const { task } = yield* service.upsert({ ...input, threadId, sendMode: "auto" });
      yield* service.runNow({ id: task.id });
      yield* awaitTask(service, (row) => row?.lastRunInProgress === false);
      expect(waits).toEqual([earlier, fallback]);
      expect((yield* service.find(task.id))?.lastRunError).toBe("The run was stopped.");
    }).pipe(Effect.provide(harness.service), Effect.scoped);
  }).pipe(Effect.provide(V2SqlitePersistenceMemory)),
);

it.effect(
  "keeps a concurrent gate change, delivery preference and advanced slot during a slow legacy edit",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const validation = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        management: {
          getThreadShell: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(validation, undefined);
              yield* Deferred.await(release);
              return shell as never;
            }),
        },
      });
      yield* Effect.gen(function* () {
        const tasks = yield* Tasks.ScheduledTaskService;
        const { task } = yield* tasks.upsert({ ...input, gateScript: "exit 0" });
        const saving = yield* tasks
          .upsert({ ...input, threadId, title: "Legacy edit" })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(validation);
        yield* TestClock.adjust("15 seconds");
        yield* tasks.upsert({ ...input, gateScript: "exit 1", sendMode: "auto" });
        yield* tasks.runNow({ id: task.id });
        yield* Deferred.succeed(release, undefined);
        const { task: saved } = yield* Fiber.join(saving);
        expect(saved.title).toBe("Legacy edit");
        expect(saved.gateScript).toBe("exit 1");
        expect(saved.sendMode).toBe("auto");
        expect(saved.runCount).toBe(1);
        expect(saved.nextRunAt).toBe(at(75));
        expect(saved.updatedAt).toBe(at(15));
      }).pipe(Effect.provide(harness.service), Effect.scoped);
    }).pipe(Effect.provide(V2SqlitePersistenceMemory)),
);
