import { sideChatParentThreadId } from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import { resolveProjectScripts, settleProjectScript } from "@t3tools/shared/projectScripts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TerminalManager } from "../terminal/Manager.ts";
import { TaskFolders } from "../workspace/TaskFolders.ts";
import { worktreeHasActiveThread } from "../workspace/worktreeOwners.ts";
import { PendingSettleScripts, type PendingScript } from "./PendingSettleScripts.ts";
import { ProjectStoreV2 } from "./ProjectStore.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";

/** A single worker bounds simultaneous environment teardown. The database
 * holds jobs until the terminal accepts a command. A wakeup carries no
 * checkout state, so the last owner leaving always triggers a fresh decision. */
export const make = Effect.gen(function* () {
  const pending = yield* PendingSettleScripts;
  const projects = yield* ProjectStoreV2;
  const projections = yield* ProjectionStoreV2;
  const terminals = yield* TerminalManager;
  const taskFolders = yield* TaskFolders;
  const scripts = yield* ProjectSetupScriptRunner;
  const settings = yield* ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const scope = yield* Effect.scope;
  const runningRoots = new Set<string>();
  const delivered = new Set<string>();

  const inspect = Effect.fn("SettleScriptWorker.inspect")(function* (job: PendingScript) {
    const thread = yield* projections
      .getThread(job.threadId)
      .pipe(Effect.catchTag("ProjectionStoreThreadNotFoundError", () => Effect.succeed(null)));
    if (
      thread === null ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      thread.captain != null ||
      thread.settledOverride !== "settled" ||
      thread.settledAt === null ||
      DateTime.formatIso(thread.settledAt) !== job.settledAt ||
      thread.projectId !== job.projectId ||
      thread.worktreePath !== job.worktreePath
    )
      return "drop" as const;
    const project = yield* projects.getShell(job.projectId);
    if (Option.isNone(project)) return "drop" as const;
    const script = settleProjectScript(
      resolveProjectScripts(yield* settings.getSettings, project.value),
    );
    if (script === null) return "drop" as const;
    if (!(yield* fs.exists(job.worktreePath))) {
      yield* Effect.logWarning("Skipped settle action for missing worktree", {
        threadId: job.threadId,
      });
      return "drop" as const;
    }
    const owners = yield* taskFolders.checkoutOwners(job.worktreePath);
    if (owners.projectUsesPath || !owners.threads.some((entry) => entry.id === thread.id))
      return "drop" as const;
    // A fork, side chat or subagent sharing its parent's checkout leaves
    // teardown to that parent, even if the parent has already finished.
    if (owners.threads.some((entry) => entry.id === thread.lineage.parentThreadId))
      return "drop" as const;
    if (runningRoots.has(owners.root)) return "wait" as const;
    // Side chats have no settle control. An idle one follows its parent,
    // while a running turn, queued message, or open approval always wins.
    const snapshot = yield* projections.getShellSnapshot({
      threadIds: owners.threads.map((entry) => entry.id),
    });
    const rows = new Map(
      [...snapshot.threads, ...snapshot.archivedThreads].map((row) => [row.id, row]),
    );
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    for (const owner of owners.threads) {
      const row = rows.get(owner.id);
      if (
        !row ||
        row.worktreePath !== owner.worktreePath ||
        row.projectId !== owner.projectId ||
        worktreeHasActiveThread(row, now)
      )
        return "wait" as const;
      const parent = sideChatParentThreadId(row.lineage);
      const inherits =
        row.settledOverride === null &&
        parent !== null &&
        rows.get(parent)?.settledOverride === "settled";
      if (
        (owner.active || (row.archivedAt === null && row.settledOverride !== "settled")) &&
        !inherits
      )
        return "wait" as const;
      if (yield* terminals.hasActiveSubprocess({ threadId: owner.id })) return "wait" as const;
    }
    const covered = (yield* pending.list).filter((other) =>
      owners.threads.some(
        (owner) => owner.id === other.threadId && owner.worktreePath === other.worktreePath,
      ),
    );
    if (!covered.some((other) => other.eventId === job.eventId)) return "drop" as const;
    return { root: owners.root, covered, project: project.value, script };
  });

  // A completed shell write must never be repeated when a transient SQL error
  // delays its acknowledgment. Match by event ID, not by activity timestamp.
  const acknowledge = (jobs: ReadonlyArray<PendingScript>) =>
    pending.acknowledge(jobs).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          for (const job of jobs) delivered.delete(job.eventId);
        }),
      ),
    );

  const run = Effect.fn("SettleScriptWorker.run")(function* (
    job: PendingScript,
    handled: Set<string>,
  ) {
    if (delivered.has(job.eventId)) return yield* acknowledge([job]);
    const initial = yield* inspect(job);
    if (initial === "drop") return yield* acknowledge([job]);
    if (initial === "wait") return;
    let covered = initial.covered;
    const beforeSettleWrite = inspect(job).pipe(
      Effect.map((check) => {
        if (
          check === "drop" ||
          check === "wait" ||
          check.root !== initial.root ||
          check.script.id !== initial.script.id ||
          check.script.command !== initial.script.command
        )
          return false;
        covered = check.covered;
        return true;
      }),
      Effect.catch((cause) =>
        Effect.logWarning("Settle ownership recheck failed", { cause }).pipe(Effect.as(false)),
      ),
    );
    // Opening and writing are interruptible. After a successful write, finish
    // recording delivery before honoring a graceful shutdown.
    const completion = yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const launch = yield* restore(
          scripts.runForThread({
            threadId: job.threadId,
            projectId: job.projectId,
            project: initial.project,
            worktreePath: job.worktreePath,
            trigger: "settle",
            observeCompletion: {},
            beforeSettleWrite,
          }),
        ).pipe(Effect.result);
        // An interrupted start stays queued. A reported write failure can be
        // ambiguous, so never blindly type the same command into another shell.
        if (launch._tag === "Failure") {
          yield* Effect.logWarning("Could not start settle action", {
            threadId: job.threadId,
            cause: launch.failure.message,
          });
          yield* acknowledge(covered);
          return null;
        }
        const result = launch.success;
        if (result.status === "no-script") {
          if (!result.deferred) yield* acknowledge([job]);
          return null;
        }
        for (const entry of covered) {
          delivered.add(entry.eventId);
          handled.add(entry.eventId);
        }
        runningRoots.add(initial.root);
        const release = pending.begin(covered.map((entry) => entry.threadId));
        const fiber = yield* (result.completion ?? Effect.void).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              runningRoots.delete(initial.root);
              release();
            }),
          ),
          Effect.interruptible,
          Effect.forkIn(scope),
        );
        yield* acknowledge(covered);
        return fiber;
      }),
    );
    if (completion === null) return;
    // A stuck command keeps its own checkout reserved without starving every
    // other checkout. Timing out the wait never interrupts the user's command.
    const done = yield* Fiber.await(completion).pipe(Effect.timeoutOption("5 minutes"));
    if (Option.isNone(done))
      yield* Effect.logWarning("Settle action is still running", { threadId: job.threadId });
  });

  let scheduled = false;
  const worker = yield* makeDrainableWorker((_request: void) =>
    Effect.gen(function* () {
      scheduled = false;
      const jobs = yield* pending.list;
      const handled = new Set<string>();
      for (const job of jobs) {
        if (handled.has(job.eventId)) continue;
        yield* run(job, handled).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning("Settle action deferred", {
                  threadId: job.threadId,
                  cause: Cause.pretty(cause),
                }),
          ),
        );
      }
    }),
  );
  const wake = Effect.suspend(() => {
    if (scheduled) return Effect.void;
    scheduled = true;
    return worker.enqueue(undefined).pipe(Effect.asVoid);
  });
  return { wake, drain: worker.drain };
});
