import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../../../config.ts";
import { v2Project } from "../../../orchestration-v2/testkit/fixtures.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as Git from "../../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import { LaunchWorkspace } from "./tools.ts";
import { resolveLaunchWorkspace } from "./workspace.ts";

const decodeWorkspace = Schema.decodeUnknownEffect(LaunchWorkspace);

const services = Layer.mergeAll(
  Git.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "mcp-workspace-" })),
    Layer.provide(VcsProcess.layer),
  ),
  TaskFolders.layerTest,
  ServerSettings.layerTest({
    newWorktreesStartFromOrigin: false,
    projectSettingsOverrides: { [v2Project.id]: { newWorktreesStartFromOrigin: true } },
  }),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const makeWorkspace = Effect.gen(function* () {
  const git = yield* Git.GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "mcp-launch-workspace-" });
  const cwd = `${root}/project`;
  yield* fs.makeDirectory(cwd);
  const run = (...args: string[]) => git.execute({ operation: "test.workspace", cwd, args });
  yield* run("init", "-b", "trunk");
  yield* run(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "Initial",
  );
  const project = { ...v2Project, workspaceRoot: cwd, deletedAt: null };
  return { cwd, root, run, project, fs };
});

it.effect("binds only registered Git checkouts, resolving aliases and the actual branch", () =>
  Effect.gen(function* () {
    const { root, project, run, fs } = yield* makeWorkspace;
    const checkout = `${root}/feature checkout`;
    const alias = `${root}/alias`;
    yield* run("worktree", "add", "-b", "feature", checkout);
    yield* fs.symlink(checkout, alias);
    const bind = (worktreePath: string) =>
      resolveLaunchWorkspace(project, { type: "existing_worktree", worktreePath, branch: "stale" });
    expect(yield* bind(alias)).toEqual({
      workspaceStrategy: {
        type: "existing_worktree",
        worktreePath: yield* fs.realPath(checkout),
        branch: "feature",
      },
    });
    expect((yield* bind(root).pipe(Effect.flip)).code).toBe("invalid_request");
    expect((yield* bind("../feature checkout").pipe(Effect.flip)).code).toBe("invalid_request");
    yield* fs.rename(checkout, `${root}/moved`);
    yield* fs.makeDirectory(checkout);
    yield* run("init", checkout);
    expect((yield* bind(checkout).pipe(Effect.flip)).code).toBe("invalid_request");
  }).pipe(Effect.provide(services)),
);

it.effect(
  "defaults a new checkout to remote then local HEAD and rejects invalid bases and branch conflicts before creating anything",
  () =>
    Effect.gen(function* () {
      const { root, project, run } = yield* makeWorkspace;
      const newWorktree = yield* decodeWorkspace({ type: "worktree" });
      expect((yield* resolveLaunchWorkspace(project, newWorktree)).workspaceStrategy).toEqual({
        type: "worktree",
        baseRef: "trunk",
        startFromOrigin: true,
      });
      yield* run("remote", "add", "origin", `${root}/local-remote`);
      yield* run("update-ref", "refs/remotes/origin/main", "HEAD");
      yield* run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
      expect((yield* resolveLaunchWorkspace(project, newWorktree)).workspaceStrategy).toEqual({
        type: "worktree",
        baseRef: "origin/main",
        startFromOrigin: true,
      });
      const stacked = {
        type: "worktree" as const,
        baseRef: "trunk",
        branch: "stack/next",
        startFromOrigin: false,
      };
      expect((yield* resolveLaunchWorkspace(project, stacked)).workspaceStrategy).toEqual(stacked);
      yield* run("branch", "feature/current");
      for (const branch of [
        "trunk",
        "feature",
        "feature/current/nested",
        "-f",
        "bad..name",
        "@{-1}",
      ]) {
        expect(
          (yield* resolveLaunchWorkspace(project, { ...stacked, branch }).pipe(Effect.flip)).code,
        ).toBe("invalid_request");
      }
      for (const baseRef of ["unknown", "--help"]) {
        expect(
          (yield* resolveLaunchWorkspace(project, { ...stacked, baseRef }).pipe(Effect.flip)).code,
        ).toBe("invalid_request");
      }
      expect(
        (yield* resolveLaunchWorkspace(project, {
          ...stacked,
          repositories: [{ path: root }],
        }).pipe(Effect.flip)).code,
      ).toBe("invalid_request");
      expect(
        (yield* run("worktree", "list", "--porcelain")).stdout.match(/^worktree /gm),
      ).toHaveLength(1);
      expect(
        (yield* resolveLaunchWorkspace(undefined, { ...stacked, branch: "trunk" }))
          .workspaceStrategy,
      ).toEqual({ ...stacked, branch: "trunk" });
    }).pipe(Effect.provide(services)),
);

it.effect(
  "keeps the selected repository's stack base when the project root lacks that branch",
  () =>
    Effect.gen(function* () {
      const { project, cwd, root, run } = yield* makeWorkspace;
      const extra = { name: "nested", path: `${root}/nested` };
      yield* run("clone", "--local", cwd, extra.path);
      yield* run("-C", extra.path, "branch", "nested-only");
      const folders = Layer.mock(TaskFolders.TaskFolders)({
        covers: () => Effect.succeed(true),
        plan: () =>
          Effect.succeed({
            projectRoot: cwd,
            projectIsWorktree: true,
            covered: [extra],
            chosen: [extra],
          }),
      });
      const requested = {
        type: "worktree" as const,
        baseRef: "nested-only",
        startFromOrigin: false,
        repositories: [{ path: extra.path }],
      };
      expect(
        yield* resolveLaunchWorkspace(project, requested).pipe(Effect.provide(folders)),
      ).toEqual({ workspaceStrategy: requested, projectBaseRef: "HEAD" });
    }).pipe(Effect.provide(services)),
);
