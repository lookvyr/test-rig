import * as Scheduler from "../scheduling/Scheduler.ts";
import * as NodeUtil from "node:util";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  ThreadId,
  ScheduledTaskError,
  ScheduledTaskId,
  ScheduledTaskUpsertInput,
  ProviderInstanceId,
  ModelSelection,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as SqlClient from "effect/sql/SqlClient";

import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { V2SqlitePersistenceMemory as SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const isScheduledTaskError = Schema.is(ScheduledTaskError);
const encodeModelSelection = Schema.encodeEffect(Schema.fromJsonString(ModelSelection));
const encodeWorkspaceStrategy = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ThreadLaunchWorkspaceStrategy),
);

const insertRow = (
  sql: SqlClient.SqlClient,
  row: {
    id: string | null;
    next: string | null;
    enabled: number;
    status: string;
    scheduleJson?: string;
    prompt?: string;
  },
  now: string,
) =>
  sql`INSERT INTO scheduled_tasks ${sql.insert({
    task_id: row.id,
    title: "task",
    prompt: row.prompt ?? "Run task",
    enabled: row.enabled,
    schedule_json: row.scheduleJson ?? '{"type":"interval","everyMs":60000}',
    project_id: "project:test",
    thread_id: null,
    workspace_strategy_json: '{"type":"root"}',
    model_selection_json: '{"instanceId":"codex","model":"gpt-5"}',
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_by: "user",
    creation_source: "web",
    created_at: now,
    updated_at: now,
    next_run_at: row.next,
    last_run_at: null,
    last_run_status: row.status,
    last_run_error: null,
    run_count: 0,
  })}`;

it.effect(
  "queues bound-thread runs and records dispatch acceptance without waiting for completion",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-10-06T12:00:00.000Z";
      yield* TestClock.setTime(Date.parse(now));
      yield* insertRow(sql, { id: "bound", next: null, enabled: 0, status: "never" }, now);
      yield* sql`UPDATE scheduled_tasks SET thread_id = 'thread:bound' WHERE task_id = 'bound'`;
      const sends: Array<
        Parameters<ThreadManagementService.ThreadManagementService["Service"]["sendToThread"]>[0]
      > = [];
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        // A paused schedule can be run explicitly. Acceptance ends the scheduler's
        // reservation; subsequent runs can be queued while earlier agent work lives on.
        for (const count of [1, 2]) {
          const { task } = yield* service.runNow({ id: ScheduledTaskId.make("bound") });
          assert.equal(task.lastRunStatus, "succeeded");
          assert.equal(task.runCount, count);
          assert.isFalse(task.enabled);
          assert.isNull(task.nextRunAt);
          yield* TestClock.adjust("1 second");
        }
        assert.equal(sends.length, 2);
        for (const send of sends) {
          assert.equal(send.mode, "queue");
          assert.isUndefined(send.modelSelection);
          assert.equal(send.threadId, "thread:bound");
          assert.equal(send.scheduledTaskId, "bound");
          assert.equal(send.text, "Run task");
        }
        assert.notEqual(sends[0]!.commandId, sends[1]!.commandId);
      }).pipe(
        Effect.provide(
          ScheduledTaskService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
                Layer.mock(ThreadManagementService.ThreadManagementService)({
                  getThreadShell: () => Effect.never,
                  sendToThread: (input) =>
                    Effect.sync(() => {
                      sends.push(input);
                      return {} as never;
                    }),
                }),
                NodeCrypto.layer,
                Scheduler.layer,
              ),
            ),
          ),
        ),
        Effect.scoped,
      );
    }).pipe(Effect.provide(SqlitePersistenceMemory)),
);

it.effect("loads only due tasks and skips corrupt due rows without decoding settled tasks", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-09-09T12:00:00.000Z";
    const secret = "PROMPT-SECRET-DO-NOT-LOG";
    const credential = "CREDENTIAL-SECRET-DO-NOT-LOG";
    for (const row of [
      { id: "due-now", next: now, enabled: 1, status: "never" },
      // Ids that cannot decode as ScheduledTaskId — empty, whitespace-only,
      // and NULL (SQLite's TEXT primary key admits it).
      { id: "", next: now, enabled: 1, status: "never" },
      { id: "   ", next: now, enabled: 1, status: "never" },
      { id: null, next: now, enabled: 1, status: "never" },
      {
        id: "due-earlier",
        next: "2026-09-09T11:00:00.000Z",
        enabled: 1,
        status: "failed",
      },
      // An unparseable next_run_at sorts before every real timestamp, so it
      // passes the due filter and would defect the poll if not skipped.
      { id: "due-bad-date", next: "", enabled: 1, status: "never" },
      {
        id: "due-corrupt",
        next: now,
        enabled: 1,
        status: "never",
        scheduleJson: "broken",
      },
      {
        id: "due-cred",
        next: now,
        enabled: 1,
        status: "never",
        scheduleJson: `{"type":"interval","everyMs":"${credential}"}`,
      },
      { id: "disabled", next: now, enabled: 0, status: "never", scheduleJson: "broken" },
      {
        id: "future",
        next: "2026-09-09T12:00:00.001Z",
        enabled: 1,
        status: "never",
        scheduleJson: "broken",
      },
      {
        id: "unscheduled",
        next: null,
        enabled: 1,
        status: "never",
        scheduleJson: "broken",
      },
      { id: "running", next: now, enabled: 1, status: "running", scheduleJson: "broken" },
    ]) {
      yield* insertRow(sql, { ...row, prompt: secret }, now);
    }
    const warnings: unknown[] = [];
    const tasks = yield* ScheduledTaskService.listDueTasks(DateTime.makeUnsafe(now)).pipe(
      Effect.provide(
        Logger.layer([
          Logger.make(({ message }) => {
            warnings.push(message);
          }),
        ]),
      ),
    );
    assert.deepEqual(
      tasks.map((task) => task.id),
      ["due-earlier", "due-now"],
    );
    // Corrupt rows sort between the healthy due rows; each is skipped with a
    // warning instead of stopping the poll.
    assert.equal(warnings.length, 6);
    const annotations = warnings.map(
      (warning) => (warning as ReadonlyArray<unknown>)[1] as Record<string, unknown>,
    );
    assert.deepEqual(
      annotations.map((annotation) => annotation.taskId),
      ["due-bad-date", null, "", "   ", "due-corrupt", "due-cred"],
    );
    // The typed diagnostic carries a taskId only when the stored id itself
    // decodes; the corrupt-id rows are still skipped, not fatal.
    const causes = annotations.map((annotation) => annotation.cause);
    assert.deepEqual(
      causes.map((cause) => (isScheduledTaskError(cause) ? cause.taskId : undefined)),
      [undefined, undefined, undefined, undefined, "due-corrupt", "due-cred"],
    );
    for (const cause of causes) {
      if (cause !== undefined) assert.isTrue(isScheduledTaskError(cause));
    }
    const rendered = NodeUtil.inspect(annotations, { depth: null });
    assert.isFalse(rendered.includes(secret));
    assert.isFalse(rendered.includes(credential));
    const running = yield* sql<{
      last_run_status: string;
    }>`SELECT last_run_status FROM scheduled_tasks WHERE task_id = 'running'`;
    assert.equal(running[0]?.last_run_status, "running");
  }).pipe(Effect.provide(SqlitePersistenceMemory)),
);

it.effect(
  "releases interrupted runs on startup and still executes due tasks, skipping corrupt rows",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-09-09T12:00:00.000Z";
      // An interval that decodes but overflows the representable DateTime
      // range must not defect recovery or the poll.
      const hugeInterval = '{"type":"interval","everyMs":9000000000000000}';
      for (const row of [
        { id: "stuck-valid", next: now, status: "running" },
        { id: "stuck-corrupt", next: now, status: "running", scheduleJson: "broken" },
        { id: "stuck-huge", next: now, status: "running", scheduleJson: hugeInterval },
        { id: null, next: now, status: "running" },
        // A due row with an unparseable next_run_at must not defect the poll
        // before the healthy due tasks run.
        { id: "due-bad-date", next: "", status: "never" },
        { id: "due-healthy", next: now, status: "never" },
        { id: "due-huge", next: now, status: "never", scheduleJson: hugeInterval },
        { id: "due-second", next: now, status: "never" },
        { id: "due-third", next: now, status: "never" },
      ]) {
        yield* insertRow(sql, { ...row, enabled: 1 }, now);
      }

      // it.effect freezes the clock; pin it just past the seeded due time so
      // the poll sees the rows as due.
      yield* TestClock.setTime(Date.parse(now) + 1_000);
      // The fourth launch is held open so its in-flight state is visible. Other
      // dispatches complete independently while the scheduler stays available.
      const dispatched = yield* Ref.make(0);
      const lastDispatched = yield* Deferred.make<void>();
      const releaseLast = yield* Deferred.make<void>();
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            Layer.provideMerge(
              ScheduledTaskService.layer,
              Layer.mergeAll(
                Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                  launch: () =>
                    Ref.updateAndGet(dispatched, (n) => n + 1).pipe(
                      Effect.andThen((n) =>
                        n === 4
                          ? Deferred.succeed(lastDispatched, undefined).pipe(
                              Effect.andThen(Deferred.await(releaseLast)),
                            )
                          : Effect.void,
                      ),
                      Effect.andThen(Effect.die(new Error("test launch failure"))),
                    ),
                }),
                Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                NodeCrypto.layer,
                Scheduler.layer,
              ),
            ),
          );
          // The poll loop delays before its first pass, so the frozen test
          // clock must advance once to trigger it.
          yield* TestClock.adjust("6 seconds");
          yield* Deferred.await(lastDispatched);
          // markRunning commits before the fourth launch, so due-third is running.
          const inflight = yield* sql<{
            last_run_status: string;
          }>`SELECT last_run_status FROM scheduled_tasks WHERE task_id = 'due-third'`;
          assert.equal(inflight[0]?.last_run_status, "running");
          yield* Deferred.succeed(releaseLast, undefined);
        }),
      );

      const rows = yield* sql<{
        task_id: string | null;
        last_run_status: string;
        last_run_error: string | null;
        next_run_at: string | null;
        run_count: number;
      }>`SELECT task_id, last_run_status, last_run_error, next_run_at, run_count
       FROM scheduled_tasks ORDER BY task_id`;
      const byId = new Map(rows.map((row) => [row.task_id, row]));
      assert.equal(rows.length, 9);
      // The decodable stuck run is rescheduled for its next occurrence; the
      // undecodable and unrepresentable rows are released without a next run.
      // A NULL id must still match its own row — `= NULL` never does.
      assert.equal(byId.get("stuck-valid")?.last_run_status, "failed");
      assert.isNotNull(byId.get("stuck-valid")?.next_run_at);
      assert.equal(byId.get("stuck-corrupt")?.last_run_status, "failed");
      assert.equal(byId.get(null)?.last_run_status, "failed");
      const stuckHuge = byId.get("stuck-huge");
      assert.equal(stuckHuge?.last_run_status, "failed");
      assert.isNull(stuckHuge?.next_run_at);
      for (const id of ["stuck-valid", "stuck-corrupt", "stuck-huge", null]) {
        const row = byId.get(id);
        assert.equal(row?.last_run_error, "Run was interrupted by a server restart.");
        assert.equal(row?.run_count, 1);
      }
      // The healthy due tasks were dispatched and recorded failed runs; the
      // corrupt due row was skipped without running.
      for (const id of ["due-healthy", "due-huge", "due-second"]) {
        const row = byId.get(id);
        assert.equal(row?.last_run_status, "failed");
        assert.isTrue(row?.last_run_error?.includes("test launch failure") === true);
        assert.equal(row?.run_count, 1);
      }
      assert.isNull(byId.get("due-huge")?.next_run_at);
      assert.equal(byId.get("due-bad-date")?.last_run_status, "never");
      assert.equal(byId.get("due-bad-date")?.run_count, 0);
    }).pipe(Effect.provide(SqlitePersistenceMemory)),
);

it.effect(
  "treats a next_run_at corrupted before the dispatch re-read as not due instead of defecting the poll",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-09-09T12:00:00.000Z";
      // Equal next_run_at means dispatch order follows task_id order.
      for (const row of [
        { id: "run-a", next: now, status: "never" },
        { id: "run-b-victim", next: now, status: "never" },
        { id: "run-c", next: now, status: "never" },
        { id: "run-d", next: now, status: "never" },
      ]) {
        yield* insertRow(sql, { ...row, enabled: 1 }, now);
      }
      yield* TestClock.setTime(Date.parse(now) + 1_000);
      const dispatched = yield* Ref.make(0);
      const lastDispatched = yield* Deferred.make<void>();
      const releaseLast = yield* Deferred.make<void>();
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            Layer.provideMerge(
              ScheduledTaskService.layer,
              Layer.mergeAll(
                Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                  launch: () =>
                    Ref.updateAndGet(dispatched, (n) => n + 1).pipe(
                      // A concurrent writer (the CLI shares the SQLite file)
                      // corrupts the next row between the poll read and its
                      // dispatch re-read. Serial dispatch makes the
                      // interleaving deterministic.
                      Effect.andThen((n) =>
                        n === 1
                          ? sql`UPDATE scheduled_tasks
                                SET next_run_at = ''
                                WHERE task_id = 'run-b-victim'`.pipe(Effect.asVoid, Effect.orDie)
                          : n === 3
                            ? Deferred.succeed(lastDispatched, undefined).pipe(
                                Effect.andThen(Deferred.await(releaseLast)),
                              )
                            : Effect.void,
                      ),
                      Effect.andThen(Effect.die(new Error("test launch failure"))),
                    ),
                }),
                Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                NodeCrypto.layer,
                Scheduler.layer,
              ),
            ),
          );
          yield* TestClock.adjust("6 seconds");
          // The third dispatch (run-d) can only happen after the victim's
          // re-read was handled — a receipt that the poll fiber survived.
          yield* Deferred.await(lastDispatched);
          assert.equal(yield* Ref.get(dispatched), 3);
          const rows = yield* sql<{
            task_id: string;
            last_run_status: string;
            next_run_at: string | null;
            run_count: number;
          }>`SELECT task_id, last_run_status, next_run_at, run_count
             FROM scheduled_tasks ORDER BY task_id`;
          const byId = new Map(rows.map((row) => [row.task_id, row]));
          const victim = byId.get("run-b-victim");
          assert.equal(victim?.last_run_status, "never");
          assert.equal(victim?.run_count, 0);
          assert.equal(victim?.next_run_at, "");
          for (const id of ["run-a", "run-c"]) {
            const row = byId.get(id);
            assert.equal(row?.last_run_status, "failed");
            assert.equal(row?.run_count, 1);
          }
          yield* Deferred.succeed(releaseLast, undefined);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistenceMemory)),
);

for (const mutation of ["edit", "pause", "delete", "replace"] as const) {
  it.effect(`preserves a concurrent ${mutation} while dispatch is awaiting acceptance`, () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-10-06T12:00:00.000Z";
      yield* TestClock.setTime(Date.parse(now));
      const id = ScheduledTaskId.make("concurrent");
      yield* insertRow(
        sql,
        { id, next: "2026-10-06T13:00:00.000Z", enabled: 1, status: "never" },
        now,
      );
      const dispatched = yield* Deferred.make<void>();
      const accepted = yield* Deferred.make<void>();
      let launches = 0;
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const before = (yield* service.list()).tasks[0]!;
        const run = yield* service.runNow({ id }).pipe(Effect.forkChild);
        yield* Deferred.await(dispatched);
        const pending = (yield* service.list()).tasks[0]!;
        assert.equal(pending.lastRunStatus, "running");
        assert.equal(pending.runCount, 0);
        const duplicate = yield* Effect.result(service.runNow({ id }));
        assert.equal(duplicate._tag, "Failure");
        assert.equal(launches, 1);

        if (mutation === "edit") {
          yield* service.upsert({
            ...before,
            requireExisting: true,
            title: "Edited during dispatch",
            schedule: { type: "interval", everyMs: 120_000 },
          });
        } else if (mutation === "pause") {
          yield* service.setEnabled({ id, enabled: false });
        } else {
          yield* service.delete({ id });
          const staleSave = yield* Effect.result(
            service.upsert({ ...before, requireExisting: true }),
          );
          assert.equal(staleSave._tag, "Failure");
          if (mutation === "replace") yield* service.upsert({ ...before, title: "Replacement" });
        }
        yield* Deferred.succeed(accepted, undefined);
        yield* Fiber.join(run);
        const { tasks, timeZone } = yield* service.list();
        assert.equal(timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
        if (mutation === "delete") {
          assert.deepEqual(tasks, []);
        } else {
          const after = tasks[0]!;
          assert.equal(after.runCount, mutation === "replace" ? 0 : 1);
          assert.equal(after.lastRunStatus, mutation === "replace" ? "never" : "succeeded");
          if (mutation === "edit") {
            assert.equal(after.title, "Edited during dispatch");
            assert.equal(after.nextRunAt, "2026-10-06T12:02:00.000Z");
          } else if (mutation === "pause") {
            assert.isFalse(after.enabled);
            assert.isNull(after.nextRunAt);
          } else {
            assert.equal(after.title, "Replacement");
          }
        }
      }).pipe(
        Effect.provide(
          ScheduledTaskService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                  launch: () =>
                    Effect.sync(() => {
                      launches++;
                    }).pipe(
                      Effect.andThen(Deferred.succeed(dispatched, undefined)),
                      Effect.andThen(Deferred.await(accepted)),
                      Effect.as({} as never),
                    ),
                }),
                Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                NodeCrypto.layer,
                Scheduler.layer,
              ),
            ),
          ),
        ),
        Effect.scoped,
      );
    }).pipe(Effect.provide(SqlitePersistenceMemory)),
  );
}

for (const instanceId of ["codex", "claude-code"]) {
  it.effect(`launches ${instanceId} with the saved model, permissions, and workspace`, () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-10-06T12:00:00.000Z";
      yield* TestClock.setTime(Date.parse(now));
      const id = ScheduledTaskId.make(`provider-${instanceId}`);
      yield* insertRow(sql, { id, next: null, enabled: 0, status: "never" }, now);
      const selection = {
        instanceId: ProviderInstanceId.make(instanceId),
        model: "saved-model",
        options: [{ id: "reasoning", value: "high" }],
      };
      const workspace = { type: "worktree", baseRef: "release", startFromOrigin: false } as const;
      const selectionJson = yield* encodeModelSelection(selection);
      const workspaceJson = yield* encodeWorkspaceStrategy(workspace);
      yield* sql`UPDATE scheduled_tasks SET model_selection_json = ${selectionJson}, workspace_strategy_json = ${workspaceJson}, runtime_mode = 'approval-required', interaction_mode = 'plan' WHERE task_id = ${id}`;
      const launches: Array<
        Parameters<ThreadLaunchService.ThreadLaunchService["Service"]["launch"]>[0]
      > = [];
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.runNow({ id });
        assert.equal(task.lastRunStatus, "succeeded");
        assert.equal(launches.length, 1);
        assert.deepEqual(launches[0]!.modelSelection, selection);
        assert.deepEqual(launches[0]!.workspaceStrategy, workspace);
        assert.equal(launches[0]!.runtimeMode, "approval-required");
        assert.equal(launches[0]!.interactionMode, "plan");
        assert.equal(launches[0]!.initialMessage?.scheduledTaskId, id);
      }).pipe(
        Effect.provide(
          ScheduledTaskService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                  launch: (input) =>
                    Effect.sync(() => {
                      launches.push(input);
                      return {} as never;
                    }),
                }),
                Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                NodeCrypto.layer,
                Scheduler.layer,
              ),
            ),
          ),
        ),
        Effect.scoped,
      );
    }).pipe(Effect.provide(SqlitePersistenceMemory)),
  );
}

for (const mutation of ["edit", "pause", "delete", "recreate"] as const) {
  it.effect(`preserves a concurrent ${mutation} before rescheduling a missed fixed-time task`, () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-10-06T12:00:00.000Z";
      yield* TestClock.setTime(Date.parse(now));
      yield* insertRow(
        sql,
        { id: "missed-a-block", next: "2026-10-06T10:00:00.000Z", enabled: 1, status: "never" },
        now,
      );
      yield* insertRow(
        sql,
        {
          id: "missed-b-victim",
          next: "2026-10-06T11:00:00.000Z",
          enabled: 1,
          status: "never",
          scheduleJson: '{"type":"fixed_time","timeOfDay":"11:00"}',
        },
        now,
      );
      yield* insertRow(sql, { id: "missed-c-drain", next: now, enabled: 1, status: "never" }, now);
      const blocked = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const drained = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* Deferred.await(blocked);
        const before = (yield* service.list()).tasks.find((task) => task.id === "missed-b-victim")!;
        if (mutation === "edit") {
          yield* service.upsert({
            ...before,
            requireExisting: true,
            schedule: { type: "interval", everyMs: 120_000 },
          });
        } else if (mutation === "pause") {
          yield* service.setEnabled({ id: before.id, enabled: false });
        } else {
          yield* service.delete({ id: before.id });
          if (mutation === "recreate")
            yield* service.upsert({
              ...before,
              title: "Replacement",
              schedule: { type: "interval", everyMs: 180_000 },
            });
        }
        const saved = (yield* service.list()).tasks.find((task) => task.id === before.id);
        yield* Deferred.succeed(release, undefined);
        yield* Deferred.await(drained);
        const after = (yield* service.list()).tasks.find((task) => task.id === before.id);
        assert.deepEqual(after, saved);
      }).pipe(
        Effect.provide(
          ScheduledTaskService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                  launch: (input) =>
                    input.initialMessage?.scheduledTaskId === "missed-a-block"
                      ? Deferred.succeed(blocked, undefined).pipe(
                          Effect.andThen(Deferred.await(release)),
                          Effect.as({} as never),
                        )
                      : Deferred.succeed(drained, undefined).pipe(Effect.andThen(Effect.never)),
                }),
                Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                NodeCrypto.layer,
                Scheduler.layer,
              ),
            ),
          ),
        ),
        Effect.scoped,
      );
    }).pipe(Effect.provide(SqlitePersistenceMemory)),
  );
}

const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const onceInput = {
  commandId: "once",
  title: "Check CI",
  prompt: "Check whether CI is green.",
  enabled: true,
  projectId: "project:test",
  schedule: { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
};
// Each launch takes two minutes, so a manual run can start before the run time and end after it.
const slowLaunchLayer = ScheduledTaskService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: () => TestClock.adjust("2 minutes").pipe(Effect.as({} as never)),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      NodeCrypto.layer,
      Scheduler.layer,
    ),
  ),
);

it.effect(
  "deleting a thread removes its own schedules and only ends the pending run of a reusable schedule",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = "2026-11-01T09:00:00.000Z";
      for (const id of ["bound", "moved", "fresh"])
        yield* insertRow(sql, { id, next: null, enabled: 0, status: "never" }, at);
      yield* sql`UPDATE scheduled_tasks SET thread_id='worker' WHERE task_id='bound'`;
      yield* sql`UPDATE scheduled_tasks SET thread_id='another' WHERE task_id='moved'`;
      yield* sql`UPDATE scheduled_tasks SET last_run_status='succeeded', pending_outcome_thread_id='worker',
      pending_outcome_message_id='message' WHERE task_id='fresh'`;
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.deleteForThread(ThreadId.make("worker"));
        yield* service.deleteForThread(ThreadId.make("worker"));
      }).pipe(Effect.provide(slowLaunchLayer));
      const rows =
        yield* sql`SELECT task_id, thread_id, last_run_status, pending_outcome_thread_id FROM scheduled_tasks ORDER BY task_id`;
      assert.deepEqual(rows, [
        {
          task_id: "fresh",
          thread_id: null,
          last_run_status: "failed",
          pending_outcome_thread_id: null,
        },
        {
          task_id: "moved",
          thread_id: "another",
          last_run_status: "never",
          pending_outcome_thread_id: null,
        },
      ]);
    }).pipe(Effect.provide(SqlitePersistenceMemory)),
);

it.effect(
  "the first poll corrects a future interval slot without launching or changing paused tasks",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const saved = "2026-11-01T09:00:00.000Z";
      const next = "2026-11-01T09:01:00.000Z";
      yield* TestClock.setTime(Date.parse("2026-11-01T06:00:00Z"));
      yield* insertRow(sql, { id: "active", next, enabled: 1, status: "never" }, saved);
      yield* insertRow(sql, { id: "paused", next, enabled: 0, status: "never" }, saved);
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        // Registration forks the first poll. Drain it without advancing the next tick.
        yield* TestClock.adjust(0);
        const { tasks } = yield* service.list();
        assert.equal(
          tasks.find((task) => task.id === "active")?.nextRunAt,
          "2026-11-01T06:01:00.000Z",
        );
        assert.equal(tasks.find((task) => task.id === "paused")?.nextRunAt, next);
        assert.isTrue(tasks.every((task) => task.runCount === 0));
      }).pipe(Effect.provide(slowLaunchLayer), Effect.scoped);
    }).pipe(Effect.provide(SqlitePersistenceMemory)),
);

it.effect("runs a one-time schedule once and rejects past times", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:59:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeUpsertInput(onceInput);
      const created = yield* service.upsert(decoded);
      assert.deepEqual(created.task.schedule, { type: "once", runAt: "2026-11-01T08:00:00.000Z" });
      assert.equal(created.task.nextRunAt, "2026-11-01T08:00:00.000Z");

      // A manual run that starts before the time keeps the scheduled run, even if it ends after.
      const early = yield* service.runNow({ id: created.task.id });
      assert.equal(early.task.nextRunAt, "2026-11-01T08:00:00.000Z");

      const due = yield* service.runNow({ id: created.task.id });
      assert.isNull(due.task.nextRunAt);
      assert.isNull((yield* service.list()).tasks[0]?.nextRunAt);

      // Editing only the title of a task that already ran still saves.
      const renamed = yield* service.upsert({ ...decoded, title: "Renamed" });
      assert.isNull(renamed.task.nextRunAt);

      yield* service.setEnabled({ id: created.task.id, enabled: false });
      const resumed = yield* service
        .setEnabled({ id: created.task.id, enabled: true })
        .pipe(Effect.flip);
      assert.equal(resumed.message, "The run time has passed. Pick a time in the future.");

      const past = yield* service
        .upsert({ ...decoded, commandId: undefined, title: "Late" })
        .pipe(Effect.flip);
      assert.equal(past.message, "The run time has passed. Pick a time in the future.");
    }).pipe(Effect.provide(slowLaunchLayer), Effect.scoped);
  }).pipe(Effect.provide(SqlitePersistenceMemory)),
);

it.effect("keeps a one-time run after a restart interrupts an earlier manual run", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse("2026-11-01T07:59:00.000Z"));
    const created = yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      return yield* service.upsert(yield* decodeUpsertInput(onceInput));
    }).pipe(Effect.provide(slowLaunchLayer), Effect.scoped);
    yield* sql`UPDATE scheduled_tasks SET last_run_status = 'running', last_run_at = '2026-11-01T07:59:00.000Z'`;

    yield* TestClock.setTime(Date.parse("2026-11-01T08:05:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const [task] = (yield* service.list()).tasks;
      assert.equal(task?.id, created.task.id);
      assert.equal(task?.lastRunStatus, "failed");
      assert.equal(task?.nextRunAt, "2026-11-01T08:00:00.000Z");
    }).pipe(Effect.provide(slowLaunchLayer), Effect.scoped);
  }).pipe(Effect.provide(SqlitePersistenceMemory)),
);

it.effect("starts each run of a fresh-session bound task in a new provider session", () =>
  Effect.gen(function* () {
    const now = "2026-10-06T12:00:00.000Z";
    yield* TestClock.setTime(Date.parse(now));
    const sends: Array<
      Parameters<ThreadManagementService.ThreadManagementService["Service"]["sendToThread"]>[0]
    > = [];
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const base = {
        title: "Nightly check",
        prompt: "Check the build.",
        enabled: false,
        schedule: { type: "interval" as const, everyMs: 3_600_000 },
        projectId: "project:test" as never,
        workspaceStrategy: { type: "root" as const },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
      };
      // Unbound tasks start a new thread every run, so the flag is not kept.
      const unbound = yield* service.upsert({ ...base, freshSession: true });
      assert.isFalse(unbound.task.freshSession ?? false);
      const bound = yield* service.upsert({
        ...base,
        threadId: "thread:bound" as never,
        freshSession: true,
      });
      assert.isTrue(bound.task.freshSession);
      // An update that omits the flag keeps it.
      const renamed = yield* service.upsert({
        ...base,
        id: bound.task.id,
        title: "Renamed",
        threadId: "thread:bound" as never,
      });
      assert.isTrue(renamed.task.freshSession);
      yield* service.runNow({ id: bound.task.id });
      assert.equal(sends.length, 1);
      assert.isTrue(sends[0]!.freshContext);
      const cleared = yield* service.upsert({
        ...base,
        id: bound.task.id,
        threadId: "thread:bound" as never,
        freshSession: false,
      });
      assert.isFalse(cleared.task.freshSession);
      yield* TestClock.adjust("1 second");
      yield* service.runNow({ id: bound.task.id });
      assert.isUndefined(sends[1]!.freshContext);
    }).pipe(
      Effect.provide(
        ScheduledTaskService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
              Layer.mock(ThreadManagementService.ThreadManagementService)({
                getThreadShell: () =>
                  Effect.succeed({
                    projectId: "project:test",
                    archivedAt: null,
                    deletedAt: null,
                  } as never),
                getThreadEventSequence: () => Effect.never,
                sendToThread: (input) =>
                  Effect.sync(() => {
                    sends.push(input);
                    return {} as never;
                  }),
              }),
              NodeCrypto.layer,
              Scheduler.layer,
            ),
          ),
        ),
      ),
      Effect.scoped,
    );
  }).pipe(Effect.provide(SqlitePersistenceMemory)),
);
