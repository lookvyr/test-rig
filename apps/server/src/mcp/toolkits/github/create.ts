import * as NodeUtil from "node:util";
import { PositiveInt } from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { provideDispatchModeLimit } from "../../../orchestration-v2/DispatchModeLimit.ts";
import { OrchestratorV2 } from "../../../orchestration-v2/Orchestrator.ts";
import { PullRequestSyncReactor } from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import { PullRequestService } from "../../../pullRequest/PullRequestService.ts";
import { decodePullRequestStacksJson } from "../../../pullRequest/gitHubPullRequestJson.ts";
import { GitVcsDriver } from "../../../vcs/GitVcsDriver.ts";
import { newCommandId } from "../../threadAccess.ts";
import { denied } from "./access.ts";
import {
  failed,
  gitHubContext,
  identity,
  invalid,
  json,
  requestApproval,
  rest,
  revalidate,
  staleHead,
  type GitHubContext,
} from "./client.ts";
import { CHILD_PULL_REQUEST_REPORT_NEXT, OPENED_PULL_REQUEST_NEXT } from "../pullRequests/tools.ts";
import type { CreateInput } from "./tools.ts";

const git = Effect.fn("GitHubTools.git")(function* (
  ctx: GitHubContext,
  args: ReadonlyArray<string>,
) {
  const driver = yield* GitVcsDriver;
  const result = yield* driver
    .execute({
      cwd: ctx.caller.worktreePath ?? ctx.project.workspaceRoot,
      operation: "github.pullRequestCreate",
      args,
      timeoutMs: 120_000,
    })
    .pipe(
      Effect.mapError(() =>
        failed(
          "Git could not verify or publish the selected branch. Check the checkout, its configured remote and branch permissions.",
        ),
      ),
    );
  if (result.stdoutTruncated || result.exitCode !== 0)
    return yield* failed("Git could not verify this operation.");
  return result.stdout.trim();
});

const validBranch = (name: string) =>
  name.length <= 255 &&
  !name.startsWith("-") &&
  !name.startsWith("refs/") &&
  !name.startsWith("/") &&
  !name.endsWith("/") &&
  !name.includes("..") &&
  !name.includes("@{") &&
  !name.includes("//") &&
  !/[\s~^:?*[\\]/u.test(name) &&
  !name
    .split("/")
    .some(
      (segment) => segment.startsWith(".") || segment.endsWith(".lock") || segment.endsWith("."),
    );

function matchesRepository(url: string, ctx: GitHubContext) {
  // A project may use either GitHub's HTTPS URL or its standard Git remote syntax.
  // Never send credentials or a caller-provided URL to Git or to an approval card.
  const remote = url.replace(/\.git$/iu, "").toLowerCase();
  const path = `${ctx.repo.host}/${ctx.repo.repository}`;
  return (
    remote === `https://${path}` ||
    remote === `ssh://git@${path}` ||
    remote === `git@${ctx.repo.host}:${ctx.repo.repository}`
  );
}

const localHead = Effect.fn("GitHubTools.localHead")(function* (
  ctx: GitHubContext,
  branch: string,
) {
  const sha = yield* git(ctx, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `refs/heads/${branch}^{commit}`,
  ]);
  if (!/^[a-f0-9]{40}$/u.test(sha))
    return yield* denied("Git did not return a complete branch revision.");
  return sha;
});

const matchingRefs = json(
  Schema.Array(
    Schema.Struct({ ref: Schema.String, object: Schema.Struct({ sha: Schema.String }) }),
  ),
);
const remoteHead = Effect.fn("GitHubTools.remoteHead")(function* (
  ctx: GitHubContext,
  branch: string,
) {
  const path = branch.split("/").map(encodeURIComponent).join("/");
  const refs = yield* matchingRefs(ctx.repo, "readRemoteBranch", `git/matching-refs/heads/${path}`);
  return refs.find((ref) => ref.ref === `refs/heads/${branch}`)?.object.sha ?? null;
});

const inspectPush = Effect.fn("GitHubTools.inspectPush")(function* (
  ctx: GitHubContext,
  remote: string,
) {
  const urls = yield* git(ctx, ["remote", "get-url", "--push", "--all", remote]);
  if (!matchesRepository(urls, ctx))
    return yield* denied("Only one push URL matching the GitHub project is supported.");
  const hookPath = yield* git(ctx, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "hooks/pre-push",
  ]);
  const fs = yield* FileSystem.FileSystem;
  const failure = () => denied("Unable to verify the pre-push hook.");
  if (!hookPath || !hookPath.startsWith("/")) return yield* failure();
  if (!(yield* fs.exists(hookPath).pipe(Effect.mapError(failure)))) return null;
  const hook = yield* fs.readFile(hookPath).pipe(Effect.mapError(failure));
  const crypto = yield* Digest.Digest;
  const digest = yield* crypto.digest(Digest.sha256, hook).pipe(Effect.mapError(failure));
  return { path: hookPath, sha256: Hex.encode(digest) };
});

const publish = Effect.fn("GitHubTools.publish")(function* (
  ctx: GitHubContext,
  branch: string,
  sha: string,
  previous: string | null,
) {
  const remote = ctx.project.repositoryIdentity?.locator.remoteName;
  if (!remote || !/^[a-z0-9][a-z0-9._-]*$/iu.test(remote))
    return yield* denied("A named GitHub remote is required for publishing.");
  const hook = yield* inspectPush(ctx, remote);
  yield* requestApproval(
    ctx,
    hook
      ? "Run this pre-push hook and publish the listed commit to GitHub?"
      : "Publish this exact commit to the GitHub branch?",
    { remote, branch, sha, previous, hook },
  );
  yield* revalidate(ctx);
  if (sha !== (yield* localHead(ctx, branch)) || previous !== (yield* remoteHead(ctx, branch)))
    return yield* staleHead();
  if (!NodeUtil.isDeepStrictEqual(hook, yield* inspectPush(ctx, remote)))
    return yield* denied("The pre-push hook changed. Request approval again.");
  // Use the reviewed object ID as the source. No force updates, other refs, tags or submodules.
  yield* git(ctx, [
    "-c",
    `remote.${remote}.mirror=false`,
    "push",
    "--porcelain",
    "--no-follow-tags",
    "--recurse-submodules=no",
    "--",
    remote,
    `${sha}:refs/heads/${branch}`,
  ]);
  const sync = yield* PullRequestSyncReactor;
  yield* sync.reopenChecks(ctx.caller.id, yield* newCommandId());
  if ((yield* remoteHead(ctx, branch)) !== sha)
    return yield* failed(
      "The branch was pushed but GitHub has not confirmed its revision. Check it before retrying.",
    );
});

const rawPull = Schema.Struct({
  number: PositiveInt,
  head: Schema.Struct({ sha: Schema.String, ref: Schema.String }),
  base: Schema.Struct({
    ref: Schema.String,
    repo: Schema.Struct({ default_branch: Schema.String }),
  }),
});
type RawPull = typeof rawPull.Type;

const branchPull = Effect.fn("GitHubTools.branchPull")(function* (
  ctx: GitHubContext,
  branch: string,
) {
  const params = new URLSearchParams({
    state: "open",
    head: `${ctx.repo.repository.split("/")[0]}:${branch}`,
    per_page: "2",
  });
  const pulls = yield* json(Schema.Array(rawPull))(
    ctx.repo,
    "findOpenPullRequest",
    `pulls?${params}`,
  );
  if (pulls.length > 1 || (pulls[0] && pulls[0].head.ref !== branch))
    return yield* invalid("Several open PRs match this branch. Select one explicitly.");
  return pulls[0];
});

const link = Effect.fn("GitHubTools.linkCreated")(function* (
  ctx: GitHubContext,
  pull: RawPull,
  created: boolean,
) {
  const pr = identity(ctx.repo, pull.number);
  const engine = yield* OrchestratorV2;
  yield* engine
    .dispatch({
      type: "thread.pull-request.link",
      commandId: yield* newCommandId(),
      threadId: ctx.caller.id,
      ...pr,
      source: created ? "created" : "agent",
    })
    .pipe(
      provideDispatchModeLimit(ctx.scope, ctx.caller),
      Effect.mapError(() => failed("The GitHub PR exists but could not be linked to this thread.")),
    );
  yield* (yield* PullRequestSyncReactor).requestSync(pr);
});

const stackPlan = Effect.fn("GitHubTools.stackPlan")(function* (ctx: GitHubContext, pull: RawPull) {
  const service = yield* PullRequestService;
  const layers = [{ number: pull.number, headSha: pull.head.sha }];
  let base = pull.base.ref;
  while (base !== pull.base.repo.default_branch) {
    const below = yield* branchPull(ctx, base);
    if (!below) break;
    if (layers.length >= 30 || layers.some((layer) => layer.number === below.number))
      return yield* invalid("The base chain is cyclic or too long to stack.");
    const ref = { ...ctx.repo, number: below.number, allowStale: false };
    yield* service.invalidate({ reference: ref });
    const stack = yield* service
      .stack(ref, { includeDetails: true })
      .pipe(Effect.mapError(() => failed("GitHub could not verify native stack support.")));
    if (stack) {
      if (stack.layers.at(-1)?.number !== below.number)
        return yield* denied("The base already has a different PR above it in a stack.");
      return {
        stack: stack.number,
        layers: layers.toReversed(),
        base: { number: below.number, headSha: below.head.sha },
      };
    }
    layers.push({ number: below.number, headSha: below.head.sha });
    base = below.base.ref;
  }
  return layers.length > 1 ? { stack: null, layers: layers.toReversed() } : null;
});

const joinStack = Effect.fn("GitHubTools.joinStack")(function* (ctx: GitHubContext, pull: RawPull) {
  const plan = yield* stackPlan(ctx, pull);
  if (!plan) return null;
  const pin = yield* requestApproval(ctx, "Add these GitHub PRs to a native stack?", plan);
  return yield* Effect.gen(function* () {
    const refreshed = yield* branchPull(ctx, pull.head.ref);
    if (!refreshed || !NodeUtil.isDeepStrictEqual(plan, yield* stackPlan(ctx, refreshed)))
      return yield* staleHead();
    yield* revalidate(ctx);
    const response = yield* rest(
      ctx.repo,
      "createPullRequestStack",
      plan.stack ? `stacks/${plan.stack}/add` : "stacks",
      {
        method: "POST",
        body: { pull_requests: plan.layers.map((layer) => layer.number) },
      },
    );
    const decoded = decodePullRequestStacksJson(`[${response.body}]`);
    if (Result.isFailure(decoded) || !decoded.success)
      return yield* failed(
        "GitHub accepted a stack request but its response could not be verified.",
      );
    const stack = decoded.success;
    return {
      number: stack.number,
      url: `https://${ctx.repo.host}/${ctx.repo.repository}/stack/${stack.number}`,
      numbers: stack.layers.map((layer) => layer.number),
    };
  }).pipe(pin);
});

export const createPull = Effect.fn("GitHubTools.createPull")(function* (
  input: typeof CreateInput.Type,
) {
  if (input.private)
    return yield* denied("Private PRs are unavailable on GitHub. Nothing was published.");
  const ctx = yield* gitHubContext(true);
  const delegated = ctx.caller.lineage.relationshipToParent === "subagent";
  const next = delegated ? CHILD_PULL_REQUEST_REPORT_NEXT : OPENED_PULL_REQUEST_NEXT;
  const branch = input.head ?? ctx.caller.branch;
  if (!branch || !validBranch(branch) || (input.base !== undefined && !validBranch(input.base)))
    return yield* invalid("Specify valid local head and base branch names.");
  const existing = yield* branchPull(ctx, branch);
  if (existing) {
    yield* link(ctx, existing, false);
    return {
      ...identity(ctx.repo, existing.number),
      headBranch: branch,
      created: false,
      next,
      note: "Linked the existing PR. Its branch and text were left unchanged.",
    };
  }
  const repo = yield* json(Schema.Struct({ default_branch: Schema.String }))(
    ctx.repo,
    "readDefaultBranch",
    "",
  );
  const base = input.base ?? repo.default_branch;
  if (base === branch || !validBranch(base))
    return yield* invalid("Choose a different valid base branch.");
  const sha = yield* localHead(ctx, branch);
  const remote = yield* remoteHead(ctx, branch);
  if (remote !== sha) {
    if (input.push === false)
      return yield* denied("Publish the selected revision to GitHub before opening this PR.");
    yield* publish(ctx, branch, sha, remote);
  }
  const body = {
    head: branch,
    base,
    title: input.title,
    body: input.body,
    draft: input.draft ?? false,
  };
  const pin = yield* requestApproval(
    ctx,
    "Open this GitHub pull request with the listed text and labels?",
    { ...body, sha, labels: input.labels ?? [] },
  );
  const pull = yield* Effect.gen(function* () {
    if ((yield* localHead(ctx, branch)) !== sha || (yield* remoteHead(ctx, branch)) !== sha)
      return yield* staleHead();
    yield* revalidate(ctx);
    return yield* json(rawPull)(ctx.repo, "openPullRequest", "pulls", { method: "POST", body });
  }).pipe(pin);
  const pr = identity(ctx.repo, pull.number);
  const notes: string[] = [];
  if (pull.head.sha !== sha || pull.head.ref !== branch || pull.base.ref !== base) {
    return {
      ...pr,
      created: true,
      headBranch: pull.head.ref,
      ...(delegated && { next }),
      note: "GitHub opened the PR on a different revision. Check it before continuing. No labels or stack changes were made.",
    };
  }
  const linked = yield* link(ctx, pull, true).pipe(Effect.result);
  if (Result.isFailure(linked)) notes.push(linked.failure.message);
  if (input.labels) {
    const applied = yield* revalidate(ctx).pipe(
      Effect.andThen(
        rest(ctx.repo, "applyPullRequestLabels", `issues/${pull.number}/labels`, {
          method: "POST",
          body: { labels: input.labels },
        }),
      ),
      pin,
      Effect.result,
    );
    if (Result.isFailure(applied)) notes.push("The PR is open. GitHub could not apply all labels.");
  }
  const stack =
    input.stack === false || base === repo.default_branch
      ? null
      : yield* joinStack(ctx, pull).pipe(
          Effect.catch((error) => {
            notes.push(`The PR is open without a confirmed stack. ${error.message}`);
            return Effect.succeed(null);
          }),
        );
  return {
    ...pr,
    created: true,
    headBranch: branch,
    ...(Result.isSuccess(linked) || delegated ? { next } : {}),
    ...(stack ? { stack } : {}),
    ...(notes.length ? { note: notes.join(" ") } : {}),
  };
});
