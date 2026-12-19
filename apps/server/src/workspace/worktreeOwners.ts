import type {
  OrchestrationProjectShell,
  OrchestrationV2ThreadShell,
  TaskFolder,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

import type { WorktreeOwner } from "../orchestration-v2/ProjectionStore.ts";

interface Paths {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
}

/** A deleted subdirectory can still be the recorded workspace. Resolve the
 * deepest existing ancestor so an alias above that directory still counts. */
export const canonicalWorktreePath = Effect.fn("canonicalWorktreePath")(function* (
  { fs, path }: Paths,
  target: string,
) {
  let current = path.resolve(target);
  const missing: string[] = [];
  for (;;) {
    const result = yield* fs.realPath(current).pipe(Effect.result);
    if (result._tag === "Success") return path.join(result.success, ...missing.toReversed());
    const parent = path.dirname(current);
    if (result.failure.reason._tag !== "NotFound" || parent === current)
      return yield* result.failure;
    missing.push(path.basename(current));
    current = parent;
  }
});

export function insideCheckout(path: Path.Path, root: string, target: string) {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Resolve once per distinct binding, for this decision only. Aliases may be
 * retargeted between a confirmation, provider shutdown, and the actual removal. */
export const pathsAtCheckout = Effect.fn("pathsAtCheckout")(function* (
  deps: Paths,
  checkout: string,
  paths: Iterable<string>,
) {
  const root = yield* canonicalWorktreePath(deps, checkout);
  const matches = yield* Effect.filter(
    new Set(paths),
    (candidate) =>
      insideCheckout(deps.path, checkout, candidate) || insideCheckout(deps.path, root, candidate)
        ? Effect.succeed(true)
        : canonicalWorktreePath(deps, candidate).pipe(
            Effect.map((resolved) => insideCheckout(deps.path, root, resolved)),
          ),
    { concurrency: 8 },
  );
  return new Set(matches);
});

export const findCheckoutOwners = Effect.fn("findCheckoutOwners")(function* <
  T extends { readonly id: ThreadId; readonly worktreePath: string | null },
>(
  deps: Paths,
  root: string,
  threads: ReadonlyArray<T>,
  projects: ReadonlyArray<Pick<OrchestrationProjectShell, "workspaceRoot" | "addedFolders">>,
) {
  const projectPaths = projects.flatMap((project) => [
    project.workspaceRoot,
    ...(project.addedFolders ?? []).map((folder) => folder.path),
  ]);
  const matches = yield* pathsAtCheckout(deps, root, [
    ...projectPaths,
    ...threads.flatMap((thread) => (thread.worktreePath === null ? [] : [thread.worktreePath])),
  ]);
  return {
    projectUsesPath: projectPaths.some((target) => matches.has(target)),
    threads: threads.filter(
      (thread) => thread.worktreePath !== null && matches.has(thread.worktreePath),
    ),
  };
});

export interface CheckoutOwners {
  readonly root: string;
  readonly taskFolder?: TaskFolder;
  readonly threads: ReadonlyArray<WorktreeOwner>;
  readonly projectUsesPath: boolean;
}

export function hasOtherOwner(
  owners: Pick<CheckoutOwners, "projectUsesPath" | "threads">,
  allowed: ReadonlyArray<ThreadId> = [],
) {
  return owners.projectUsesPath || owners.threads.some(({ id }) => !allowed.includes(id));
}

export const sharedCheckoutMessage =
  "Kept the checkout because another thread or project uses it or a folder inside it.";

/** A settlement never overrides active work, including provider background tasks. */
export function worktreeHasActiveThread(thread: OrchestrationV2ThreadShell, now: number): boolean {
  const messageAt =
    thread.latestUserMessageAt == null
      ? -Infinity
      : DateTime.toEpochMillis(thread.latestUserMessageAt);
  const turnAt = Math.max(
    ...[thread.latestRunRequestedAt, thread.latestRunStartedAt, thread.latestRunCompletedAt].map(
      (at) => (at == null ? -Infinity : DateTime.toEpochMillis(at)),
    ),
  );
  return (
    (thread.status !== "failed" && messageAt > turnAt && Math.abs(now - messageAt) <= 120_000) ||
    thread.pendingRuntimeRequest != null ||
    (thread.pendingBackgroundTasks?.length ?? 0) > 0 ||
    thread.activityRunStatus != null ||
    thread.activeRunId != null ||
    thread.status === "queued"
  );
}
