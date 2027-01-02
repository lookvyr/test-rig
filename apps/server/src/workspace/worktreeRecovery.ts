import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Path from "effect/Path";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";

/** A branch can be pruned after a merge. Keep its last commit reachable until the next checkout. */
export const makeWorktreeRecovery = Effect.gen(function* () {
  const git = yield* GitVcsDriver;
  const digest = yield* Digest.Digest;
  const path = yield* Path.Path;
  const savedRef = (checkout: string, branch: string | null) =>
    digest
      .digest(
        Digest.sha256,
        new TextEncoder().encode(JSON.stringify([path.resolve(checkout), branch])),
      )
      .pipe(Effect.map((hash) => "refs/test-rig/removed-worktrees/" + Hex.encode(hash)));
  const run = (cwd: string, args: string[], allowNonZeroExit = false) =>
    git.execute({ operation: "worktreeRecovery", cwd, args, allowNonZeroExit });
  const update = (cwd: string, args: string[]) =>
    run(cwd, ["-c", "core.hooksPath=/dev/null", "update-ref", ...args]).pipe(Effect.asVoid);
  const save = Effect.fn("worktreeRecovery.save")(function* (checkout: string, branch: string) {
    yield* update(checkout, [yield* savedRef(checkout, branch), "HEAD"]);
  });
  const source = Effect.fn("worktreeRecovery.source")(function* (
    cwd: string,
    checkout: string,
    branch: string | null,
  ) {
    const ref = yield* savedRef(checkout, branch);
    const commit = (name: string) =>
      run(
        cwd,
        ["rev-parse", "--quiet", "--verify", "--end-of-options", name + "^{commit}"],
        true,
      ).pipe(Effect.map((out) => (out.exitCode === 0 ? out.stdout.trim() : null)));
    const saved = yield* commit(ref);
    const forget =
      saved === null
        ? Effect.void
        : update(cwd, ["-d", ref, saved]).pipe(Effect.ignore({ log: true }));
    if (branch !== null && (yield* commit("refs/heads/" + branch)))
      return { checkout: { refName: branch }, forget };
    // As upstream does, check out the saved commit detached if the branch was deleted.
    if (saved) return { checkout: { refName: saved }, forget };
    // A manually deleted folder can still have a registered detached HEAD. Read it before pruning.
    const list = yield* run(cwd, ["worktree", "list", "--porcelain", "-z"]);
    for (const record of list.stdout.split("\0\0")) {
      const [location, head, status] = record.split("\0");
      if (
        location?.startsWith("worktree ") &&
        path.resolve(location.slice(9)) === path.resolve(checkout) &&
        status === "detached" &&
        head?.startsWith("HEAD ") &&
        (yield* commit(head.slice(5)))
      )
        return { checkout: { refName: head.slice(5) }, forget };
    }
    if (branch === null) return null;

    // A push already updates tracking refs. Prefer a newer descendant if multiple remotes have it.
    const remotes = (yield* run(cwd, ["remote"])).stdout.trim().split("\n").filter(Boolean);
    const pushRemote = (yield* run(
      cwd,
      ["config", "--get", "branch." + branch + ".pushRemote"],
      true,
    )).stdout.trim();
    const primary = remotes.includes("origin") ? "origin" : remotes[0];
    const remotePrefix = remotes.find((remote) => branch.startsWith(remote + "/"));
    const published = remotePrefix ? branch.slice(remotePrefix.length + 1) : branch;
    let pushed: string | undefined;
    for (const remote of new Set([pushRemote, primary, ...remotes])) {
      if (!remote || !remotes.includes(remote)) continue;
      for (const name of new Set([branch, published])) {
        const candidate = "refs/remotes/" + remote + "/" + name;
        if (!(yield* commit(candidate))) continue;
        if (
          !pushed ||
          (yield* run(cwd, ["merge-base", "--is-ancestor", pushed, candidate], true)).exitCode === 0
        )
          pushed = candidate;
      }
    }
    if (pushed) return { checkout: { refName: pushed, newRefName: branch }, forget };
    const local = (yield* run(cwd, ["symbolic-ref", "-q", "HEAD"], true)).stdout.trim();
    const base =
      local && (yield* commit(local))
        ? local
        : primary
          ? "refs/remotes/" + primary + "/HEAD"
          : undefined;
    const baseCommit = base ? yield* commit(base) : null;
    const fallback = baseCommit ?? (yield* commit("HEAD"));
    return fallback
      ? {
          checkout: {
            refName: fallback,
            newRefName: branch,
            ...(base && baseCommit ? { baseRefName: base } : {}),
          },
          forget,
        }
      : null;
  });
  return { save, source };
});
