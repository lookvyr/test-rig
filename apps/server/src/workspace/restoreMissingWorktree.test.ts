// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import { ProjectId, ThreadId, RunId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { ChildProcessSpawner } from "effect/process";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { makeWorktreeRecovery } from "./worktreeRecovery.ts";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerConfig } from "../config.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TaskFolders from "./TaskFolders.ts";
import { layer, ThreadWorktreeRestore } from "./restoreMissingWorktree.ts";

const fixture = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "test-rig-restore-"))),
    ),
    (directory) => Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
  );
  const cwd = NodePath.join(root, "project");
  const worktreePath = NodePath.join(root, "worktrees", "project", "checkout");
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  NodeFS.mkdirSync(cwd);
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--allow-empty",
    "-m",
    "base",
  );
  git("worktree", "add", "-b", "worker", worktreePath);
  NodeFS.writeFileSync(NodePath.join(worktreePath, "notes.md"), "already done");
  git("-C", worktreePath, "add", "notes.md");
  git(
    "-C",
    worktreePath,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "-m",
    "worker result",
  );
  git("worktree", "remove", worktreePath);
  const runId = RunId.make("worker-turn");
  const thread = {
    id: ThreadId.make("worker"),
    projectId: ProjectId.make("project"),
    worktreePath,
    branch: "worker",
  };
  let plan = false;
  let code = 0;
  let setupCount = 0;
  let created = 0;
  let interrupted = false;
  let retries = 0;
  const driver = Layer.mock(GitVcsDriver)({
    initializeWorktreeSubmodules: () =>
      Effect.sync(() => {
        retries++;
      }),
    execute: (input) =>
      Effect.sync(() => {
        const result = NodeChildProcess.spawnSync("git", [...input.args], {
          cwd: input.cwd,
          encoding: "utf8",
        });
        if (result.status !== 0 && !input.allowNonZeroExit) throw new Error(result.stderr);
        return {
          exitCode: ChildProcessSpawner.ExitCode(result.status ?? 1),
          stdout: result.stdout,
          stderr: result.stderr,
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      }),
  });
  const makeLayer = () =>
    layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ServerConfig.layerTest(cwd, root),
          ServerSettings.layerTest({}),
          TaskFolders.layerTest,
          driver,
          Layer.mock(ProjectService)({
            getById: () => Effect.succeed(Option.some({ workspaceRoot: cwd } as never)),
          }),
          Layer.mock(GitWorkflowService)({
            pruneWorktrees: () =>
              Effect.sync(() => {
                git("worktree", "prune");
              }),
            createWorktree: (input) =>
              Effect.gen(function* () {
                created++;
                git(
                  "worktree",
                  "add",
                  ...(input.newRefName ? ["-b", input.newRefName] : []),
                  input.path!,
                  input.refName,
                );
                if (interrupted) return yield* Effect.interrupt;
                return {} as never;
              }),
          }),
          Layer.mock(ProjectionStoreV2)({
            getThreadShell: () =>
              Effect.sync(
                () =>
                  ({
                    ...thread,
                    creationSource: "mcp",
                    activeRunId: runId,
                    deletedAt: null,
                    archivedAt: null,
                    runtimeMode: "auto",
                    interactionMode: plan ? "plan" : "default",
                  }) as OrchestrationV2ThreadShell,
              ),
          }),
          Layer.mock(ProjectSetupScriptRunner)({
            runForThread: (input) =>
              Effect.sync(() => {
                expect(input.worktreePath).toBe(worktreePath);
                expect(input.observeCompletion).toBeDefined();
                setupCount++;
                return {
                  status: "started" as const,
                  scriptId: "setup",
                  scriptName: "Setup",
                  scriptCommand: "setup",
                  terminalId: "setup",
                  cwd: worktreePath,
                  async: false,
                  completion: Effect.succeed({ exitCode: code, durationMs: 10 }),
                };
              }),
          }),
        ),
      ),
      Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
    );
  const restart = () => Effect.service(ThreadWorktreeRestore).pipe(Effect.provide(makeLayer()));
  return {
    root,
    thread,
    runId,
    restart,
    git,
    counts: () => [created, setupCount],
    interrupt: () => {
      interrupted = true;
    },
    retries: () => retries,
    recovery: makeWorktreeRecovery.pipe(
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, driver)),
    ),
    setCode: (value: number) => {
      code = value;
    },
    setPlan: (value: boolean) => {
      plan = value;
    },
  };
});

it.effect(
  "restores the same branch before accepting a send and runs setup once after restart",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture;
        const restore = yield* f.restart();
        yield* restore.restore(f.thread);
        expect(f.git("-C", f.thread.worktreePath, "branch", "--show-current")).toBe("worker");
        expect(NodeFS.readFileSync(NodePath.join(f.thread.worktreePath, "notes.md"), "utf8")).toBe(
          "already done",
        );
        expect(f.counts()).toEqual([1, 0]);
        const restarted = yield* f.restart();
        yield* Effect.all(
          [restarted.prepare(f.thread, f.runId), restarted.prepare(f.thread, f.runId)],
          { concurrency: 2 },
        );
        expect(f.counts()).toEqual([1, 1]);
      }),
    ),
);

it.effect(
  "honors a permission change and retries a failed synchronous setup without replacing the checkout",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture;
        const service = yield* f.restart();
        f.setPlan(true);
        yield* service.prepare(f.thread, f.runId);
        expect(f.counts()).toEqual([1, 0]);
        f.setPlan(false);
        f.setCode(23);
        const failure = yield* Effect.flip(service.prepare(f.thread, f.runId));
        expect(failure.message).toContain("exited with 23");
        f.setCode(0);
        yield* (yield* f.restart()).prepare(f.thread, f.runId);
        expect(f.counts()).toEqual([1, 2]);
      }),
    ),
);

it.effect("does not recreate an unmanaged checkout through a symlink", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* fixture;
      const service = yield* f.restart();
      const alias = NodePath.join(f.root, "worktrees", "alias");
      NodeFS.symlinkSync(f.root, alias, "dir");
      const failure = yield* Effect.flip(
        service.restore({ ...f.thread, worktreePath: NodePath.join(alias, "checkout") }),
      );
      expect(failure.message).toContain("outside the managed worktrees directory");
      expect(f.counts()).toEqual([0, 0]);
    }),
  ),
);

it.effect.each(["saved", "pushed", "base", "detached"] as const)(
  "recreates a missing checkout from its %s commit",
  (source) =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture;
        const { worktreePath } = f.thread;
        const worker = f.git("rev-parse", "worker");
        if (source === "saved") {
          f.git("worktree", "add", worktreePath, "worker");
          yield* (yield* f.recovery).save(worktreePath, "worker");
          f.git("worktree", "remove", worktreePath);
        }
        if (source === "pushed") {
          f.git("remote", "add", "origin", ".");
          f.git("update-ref", "refs/remotes/origin/worker", worker);
        }
        if (source === "detached") {
          f.git("worktree", "add", "--detach", worktreePath, worker);
          NodeFS.rmSync(worktreePath, { recursive: true });
        }
        f.git("branch", "-D", "worker");
        const service = yield* f.restart();
        yield* service.restore({ ...f.thread, branch: source === "detached" ? null : "worker" });
        expect(f.git("-C", worktreePath, "rev-parse", "HEAD")).toBe(
          source === "base" ? f.git("rev-parse", "main") : worker,
        );
        expect(f.git("-C", worktreePath, "branch", "--show-current")).toBe(
          ["pushed", "base"].includes(source) ? "worker" : "",
        );
        expect(f.git("for-each-ref", "refs/test-rig/removed-worktrees")).toBe("");
      }),
    ),
);

it.effect("restores a checkout with only generated folders but leaves other files alone", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* fixture;
      const service = yield* f.restart();
      const file = NodePath.join(f.thread.worktreePath, "notes.md");
      NodeFS.mkdirSync(NodePath.join(f.thread.worktreePath, "node_modules"), { recursive: true });
      NodeFS.writeFileSync(file, "keep me");
      expect((yield* Effect.flip(service.restore(f.thread))).message).toContain(
        "files but no checkout",
      );
      expect(NodeFS.readFileSync(file, "utf8")).toBe("keep me");
      NodeFS.unlinkSync(file);
      yield* service.prepare(f.thread, f.runId);
      expect(NodeFS.readFileSync(file, "utf8")).toBe("already done");
      expect(f.counts()).toEqual([1, 1]);
    }),
  ),
);

it.effect("completes submodules and setup after a checkout was interrupted", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* fixture;
      f.interrupt();
      const service = yield* f.restart();
      yield* Effect.exit(service.restore(f.thread));
      const resumed = yield* f.restart();
      yield* resumed.prepare(f.thread, f.runId);
      yield* resumed.restore(f.thread);
      expect(f.retries()).toBe(1);
      expect(f.counts()).toEqual([1, 1]);
    }),
  ),
);
