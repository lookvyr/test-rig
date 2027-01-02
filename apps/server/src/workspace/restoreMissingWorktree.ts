import {
  isOfferedRuntimeMode,
  type OrchestrationV2AppThread,
  type RunId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../config.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { makeIsManagedWorktreePath } from "../worktreesDirectory.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { TaskFolders } from "./TaskFolders.ts";
import { makeWorktreeRecovery } from "./worktreeRecovery.ts";
import { makeWorktreeLease, withWorktreeLease } from "./worktreeLifecycle.ts";

type WorktreeThread = Pick<
  OrchestrationV2AppThread,
  "id" | "projectId" | "worktreePath" | "branch"
>;

export class WorktreeRestoreError extends Schema.TaggedError<WorktreeRestoreError>()(
  "WorktreeRestoreError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

const isWorktreeRestoreError = Schema.is(WorktreeRestoreError);

export class ThreadWorktreeRestore extends Context.Service<
  ThreadWorktreeRestore,
  {
    /** Check the checkout before reporting a new send as accepted. */
    readonly restore: (thread: WorktreeThread) => Effect.Effect<void, WorktreeRestoreError>;
    /** Also run pending setup at turn start, including for direct messages and resumed runs. */
    readonly prepare: (
      thread: WorktreeThread,
      runId: RunId,
    ) => Effect.Effect<void, WorktreeRestoreError>;
  }
>()("t3/workspace/restoreMissingWorktree/ThreadWorktreeRestore") {}

export const layer = Layer.effect(
  ThreadWorktreeRestore,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig;
    const git = yield* GitWorkflowService;
    const driver = yield* GitVcsDriver;
    const recovery = yield* makeWorktreeRecovery;
    const settings = yield* ServerSettingsService;
    const projects = yield* ProjectService;
    const folders = yield* TaskFolders;
    const projections = yield* ProjectionStoreV2;
    const setupScripts = yield* ProjectSetupScriptRunner;
    const managed = yield* makeIsManagedWorktreePath;
    const digest = yield* Digest.Digest;
    const withSetupLease = makeWorktreeLease();
    const pendingDir = path.join(stateDir, "pending-worktree-setup");
    const markerFor = (checkout: string) =>
      digest
        .digest(Digest.sha256, new TextEncoder().encode(path.resolve(checkout)))
        .pipe(Effect.map((hash) => path.join(pendingDir, Hex.encode(hash))));
    // Mark before recreating. A stopped request, restart or failed synchronous setup leaves
    // the next turn responsible for finishing setup, even if the folder now exists.
    const mark = (checkout: string, phase = "setup") =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(pendingDir, { recursive: true });
        yield* fs.writeFileString(yield* markerFor(checkout), phase);
      });

    const restore = Effect.fn("ThreadWorktreeRestore.restore")(function* (thread: WorktreeThread) {
      const { worktreePath, branch } = thread;
      if (worktreePath === null) return;
      const failure = (cause?: unknown) =>
        new WorktreeRestoreError({
          message: `Could not recreate the worktree for branch '${branch}' at ${worktreePath}. Check that the branch still exists and is not checked out elsewhere.`,
          cause,
        });
      yield* withWorktreeLease(
        path.resolve(worktreePath),
        Effect.gen(function* () {
          const folder = Option.getOrUndefined(yield* folders.find(worktreePath));
          const exists = yield* fs.exists(worktreePath);
          if (folder !== undefined) {
            if (branch === null) return;
            if (!exists) yield* mark(worktreePath);
            yield* folders
              .restore({ taskFolder: folder, branch })
              .pipe(
                Effect.mapError(
                  (error) => new WorktreeRestoreError({ message: error.detail, cause: error }),
                ),
              );
            return;
          }
          if (exists && (yield* fs.exists(path.join(worktreePath, ".git")))) {
            // A post-checkout hook or a restart can leave a usable checkout before submodule init.
            const marker = yield* markerFor(worktreePath);
            if ((yield* fs.exists(marker)) && (yield* fs.readFileString(marker)) === "creating") {
              const { worktreeSubmodules } = resolveProjectSettings(
                yield* settings.getSettings,
                thread.projectId,
              ).settings;
              yield* driver.initializeWorktreeSubmodules(worktreePath, {
                submodules: worktreeSubmodules,
              });
              yield* mark(worktreePath);
            }
            return;
          }
          if (!(yield* managed(worktreePath))) {
            if (exists || branch === null) return;
            return yield* new WorktreeRestoreError({
              message: `The worktree at ${worktreePath} is missing and outside the managed worktrees directory. Restore it before sending more work.`,
            });
          }
          const project = Option.getOrUndefined(yield* projects.getById(thread.projectId));
          if (project === undefined) return yield* failure();
          const cwd = project.workspaceRoot;
          const source = yield* recovery.source(cwd, worktreePath, branch);
          if (source === null) {
            if (branch === null && exists) return;
            return yield* failure();
          }
          if (exists) {
            // Only rebuild known generated folders. Never clear a path containing user files.
            const entries = yield* fs.readDirectory(worktreePath);
            for (const name of entries) {
              const entry = path.join(worktreePath, name);
              if (
                (name !== "node_modules" && name !== ".next") ||
                (yield* fs.stat(entry)).type !== "Directory" ||
                (yield* fs.realPath(entry)) !== path.join(yield* fs.realPath(worktreePath), name)
              )
                return yield* new WorktreeRestoreError({
                  message: `The folder at ${worktreePath} has files but no checkout. Move them aside before restoring the worktree.`,
                });
            }
            for (const name of entries)
              yield* fs.remove(path.join(worktreePath, name), { recursive: true });
          }
          yield* git.pruneWorktrees({ cwd });
          yield* mark(worktreePath, "creating");
          yield* git.createWorktree({ cwd, path: worktreePath, ...source.checkout });
          yield* mark(worktreePath);
          yield* source.forget;
        }),
      ).pipe(Effect.mapError((cause) => (isWorktreeRestoreError(cause) ? cause : failure(cause))));
    });

    const prepare = Effect.fn("ThreadWorktreeRestore.prepare")(function* (
      thread: WorktreeThread,
      runId: RunId,
    ) {
      const { worktreePath } = thread;
      if (worktreePath === null) return;
      yield* restore(thread);
      // Opening a terminal takes the checkout lease. Keep the setup lock separate so a
      // second thread sharing this checkout waits for synchronous setup without a deadlock.
      yield* withSetupLease(
        path.resolve(worktreePath),
        Effect.gen(function* () {
          const marker = yield* markerFor(worktreePath);
          if (!(yield* fs.exists(marker))) return;
          const current = yield* projections.getThreadShell(thread.id);
          if (
            !current ||
            current.worktreePath !== worktreePath ||
            current.activeRunId !== runId ||
            current.deletedAt !== null ||
            current.archivedAt !== null ||
            current.projectId !== thread.projectId ||
            current.branch !== thread.branch
          )
            return yield* new WorktreeRestoreError({
              message: "The thread changed while restoring its workspace.",
            });
          if (
            current.creationSource === "mcp" &&
            (!isOfferedRuntimeMode(current.runtimeMode) || current.interactionMode !== "default")
          )
            return;
          const setup = yield* setupScripts.runForThread({
            threadId: thread.id,
            projectId: thread.projectId,
            worktreePath,
            observeCompletion: {},
          });
          if (setup.status === "started" && setup.completion) {
            if (setup.async) yield* setup.completion.pipe(Effect.forkDetach);
            else {
              const { exitCode } = yield* setup.completion;
              if (exitCode !== 0)
                return yield* new WorktreeRestoreError({
                  message: `Restored workspace setup exited with ${exitCode ?? "no exit code"}. Send another message to retry setup.`,
                });
            }
          }
          yield* fs.remove(marker, { force: true });
        }),
      ).pipe(
        Effect.mapError((cause) =>
          isWorktreeRestoreError(cause)
            ? cause
            : new WorktreeRestoreError({
                message: `Could not set up the restored worktree at ${worktreePath}.`,
                cause,
              }),
        ),
      );
    });
    return { restore, prepare };
  }),
);

export const layerTest = Layer.succeed(ThreadWorktreeRestore, {
  restore: () => Effect.void,
  prepare: () => Effect.void,
});
