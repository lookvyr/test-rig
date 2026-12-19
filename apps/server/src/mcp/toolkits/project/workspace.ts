import {
  OrchestratorMcpFailure,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type Project,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { GitVcsDriver } from "../../../vcs/GitVcsDriver.ts";
import { TaskFolders } from "../../../workspace/TaskFolders.ts";
import { unavailable } from "../../threadAccess.ts";
import type { LaunchWorkspace } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const existingWorktree = Effect.fn("mcp.existingWorktree")(function* (
  cwd: string,
  requested: string,
) {
  const git = yield* GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const denied = invalid(
    "worktreePath must be an absolute path to one of the project's Git worktrees. Use t3_worktree_list to find it.",
  );
  if (!path.isAbsolute(requested)) return yield* denied;
  const real = (file: string) => fs.realPath(file).pipe(Effect.orElseSucceed(() => null));
  const wanted = yield* real(requested);
  if (wanted === null) return yield* denied;
  const listing = yield* git
    .execute({
      operation: "mcp.projectWorktrees",
      cwd,
      args: ["worktree", "list", "--porcelain", "-z"],
    })
    .pipe(Effect.mapError(() => denied));
  const commonDirectory = (root: string) =>
    git
      .execute({
        operation: "mcp.commonGitDirectory",
        cwd: root,
        args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      })
      .pipe(
        Effect.flatMap(({ stdout }) => real(stdout.trimEnd())),
        Effect.mapError(() => denied),
      );
  for (const record of listing.stdout.split("\0\0")) {
    const fields = record.split("\0");
    if (
      fields.some(
        (field) => field === "bare" || field === "prunable" || field.startsWith("prunable "),
      )
    )
      continue;
    const candidate = fields
      .find((field) => field.startsWith("worktree "))
      ?.slice("worktree ".length);
    if (candidate === undefined || (yield* real(candidate)) !== wanted) continue;
    // Reject a stale registration whose checkout was replaced with another repository.
    const common = yield* commonDirectory(cwd);
    if (common === null || common !== (yield* commonDirectory(candidate))) return yield* denied;
    const branch = fields
      .find((field) => field.startsWith("branch refs/heads/"))
      ?.slice("branch refs/heads/".length);
    return {
      type: "existing_worktree" as const,
      worktreePath: candidate,
      ...(branch === undefined ? {} : { branch }),
    };
  }
  return yield* denied;
});

const defaultBase = Effect.fn("mcp.worktreeDefaultBase")(function* (cwd: string) {
  const git = yield* GitVcsDriver;
  const remote = yield* git.resolvePrimaryRemoteName(cwd).pipe(
    Effect.flatMap((name) =>
      git
        .resolveDefaultBranchName(cwd, name)
        .pipe(Effect.map((branch) => (branch === null ? null : `${name}/${branch}`))),
    ),
    Effect.orElseSucceed(() => null),
  );
  if (remote !== null) return remote;
  return yield* git
    .execute({
      operation: "mcp.worktreeLocalBase",
      cwd,
      args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
    })
    .pipe(
      Effect.map(({ stdout }) => stdout.trim() || "HEAD"),
      Effect.orElseSucceed(() => "HEAD"),
    );
});

const hasCommit = Effect.fn("mcp.hasWorktreeBase")(function* (
  cwd: string,
  revision: string,
  startFromOrigin: boolean,
) {
  const git = yield* GitVcsDriver;
  if (yield* git.resolveCommit({ cwd, revision }).pipe(Effect.isSuccess)) return true;
  if (!startFromOrigin) return false;
  const branch = revision.replace(/^origin\//, "");
  if (
    !(yield* git
      .remoteExists({ cwd, remoteName: "origin" })
      .pipe(Effect.orElseSucceed(() => false)))
  )
    return false;
  if (
    yield* git
      .resolveRemoteTrackingCommit({ cwd, refName: branch, fallbackRemoteName: "origin" })
      .pipe(Effect.isSuccess)
  )
    return true;
  // An unpublished local stack never enters this path. Check a remote-only branch
  // before accepting work that would otherwise fail during background preparation.
  if (
    !(yield* git
      .execute({
        operation: "mcp.checkRemoteBase",
        cwd,
        args: ["check-ref-format", `refs/heads/${branch}`],
      })
      .pipe(Effect.isSuccess))
  )
    return false;
  return yield* git
    .fetchRemote({ cwd, remoteName: "origin", refName: branch })
    .pipe(
      Effect.andThen(
        git.resolveRemoteTrackingCommit({ cwd, refName: branch, fallbackRemoteName: "origin" }),
      ),
      Effect.isSuccess,
    );
});

interface ResolvedWorkspace {
  readonly workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  readonly projectBaseRef?: string;
}

export const resolveLaunchWorkspace = Effect.fn("mcp.resolveLaunchWorkspace")(function* (
  project: Project | undefined,
  requested: typeof LaunchWorkspace.Type | undefined,
): Effect.fn.Return<
  ResolvedWorkspace,
  OrchestratorMcpFailure,
  GitVcsDriver | FileSystem.FileSystem | Path.Path | ServerSettingsService | TaskFolders
> {
  if (requested === undefined || requested.type === "root")
    return { workspaceStrategy: requested ?? { type: "root" } };
  if (requested.type === "existing_worktree") {
    if (project === undefined) return yield* invalid("The project was not found.");
    return {
      workspaceStrategy: yield* existingWorktree(project.workspaceRoot, requested.worktreePath),
    };
  }
  // A retry can outlive the base or run after the branch was created.
  if (project === undefined)
    return { workspaceStrategy: { ...requested, baseRef: requested.baseRef ?? "HEAD" } };
  const git = yield* GitVcsDriver;
  const taskFolders = yield* TaskFolders;
  const cwd = project.workspaceRoot;
  const settings = yield* (yield* ServerSettingsService).getSettings.pipe(
    Effect.mapError(unavailable),
  );
  const startFromOrigin =
    requested.startFromOrigin ??
    resolveProjectSettings(settings, project.id, project).settings.newWorktreesStartFromOrigin;
  const covers = yield* taskFolders.covers({
    workspaceRoot: cwd,
    addedFolders: project.addedFolders ?? [],
  });
  if (!covers && requested.repositories?.length)
    return yield* invalid("Choose only repositories listed in the project's tracked folders.");
  const plan = covers
    ? yield* taskFolders
        .plan({ projectId: project.id, repositories: requested.repositories })
        .pipe(Effect.mapError((error) => invalid(error.detail)))
    : undefined;
  const projectIsGit = plan?.projectIsWorktree ?? true;
  const baseRef = requested.baseRef ?? (projectIsGit ? yield* defaultBase(cwd) : "HEAD");
  if (baseRef.startsWith("-") || baseRef.includes("\0"))
    return yield* invalid("Choose a Git branch, tag or commit as baseRef.");
  const { branch } = requested;
  if (branch !== undefined) {
    if (
      branch.startsWith("-") ||
      branch.includes("\0") ||
      branch.includes("@{") ||
      !(yield* git
        .execute({
          operation: "mcp.checkWorktreeBranch",
          cwd,
          args: ["check-ref-format", "--branch", branch],
        })
        .pipe(Effect.isSuccess))
    )
      return yield* invalid("Choose a valid new Git branch name or omit branch to generate one.");
    if (projectIsGit) {
      const names = yield* git
        .listLocalBranchNames(cwd)
        .pipe(
          Effect.mapError(() =>
            invalid("Could not read local branches. Use a Git project or the root workspace."),
          ),
        );
      const conflict = names.find(
        (name) => name === branch || name.startsWith(`${branch}/`) || branch.startsWith(`${name}/`),
      );
      if (conflict !== undefined)
        return yield* invalid(
          `Branch '${branch}' conflicts with existing branch '${conflict}'. Choose another name or omit branch.`,
        );
    }
  }
  const workspaceStrategy = { ...requested, baseRef, startFromOrigin };
  if (!projectIsGit || (yield* hasCommit(cwd, baseRef, startFromOrigin)))
    return { workspaceStrategy };
  // In a multi-repo project a branch may exist only in one of the selected
  // repositories. Keep that choice for it and let the project use its HEAD.
  for (const repository of plan?.chosen ?? []) {
    if (
      (yield* hasCommit(repository.path, baseRef, startFromOrigin)) &&
      (yield* hasCommit(cwd, "HEAD", false))
    )
      return { workspaceStrategy, projectBaseRef: "HEAD" };
  }
  return yield* invalid(
    `The worktree base '${baseRef}' does not resolve to a commit in this project. Use a Git project with a commit, choose an existing base, or use the root workspace. No thread was created.`,
  );
});
