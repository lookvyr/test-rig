import * as NodeUtil from "node:util";
import type { PullRequestAction, PullRequestDetail } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { provideDispatchModeLimit } from "../../../orchestration-v2/DispatchModeLimit.ts";
import { OrchestratorV2 } from "../../../orchestration-v2/Orchestrator.ts";
import { newCommandId } from "../../threadAccess.ts";
import { PullRequestSyncReactor } from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import { denied } from "./access.ts";
import {
  afterWrite,
  currentHead,
  failed,
  gitHubContext,
  graphql,
  invalid,
  json,
  readPull,
  requestApproval,
  rest,
  revalidate,
  staleHead,
  type GitHubContext,
} from "./client.ts";
import type { MergeInput, RespondInput, ReviewInput, UpdateInput } from "./tools.ts";

type Loaded = Effect.Success<ReturnType<typeof readPull>>;
const refresh = Effect.fn("GitHubTools.refresh")(function* (ctx: GitHubContext, number: number) {
  yield* afterWrite(ctx.repo, number);
  yield* (yield* PullRequestSyncReactor).requestSync({ ...ctx.repo, number });
});

const allowed = (detail: PullRequestDetail, action: PullRequestAction) =>
  detail.capabilities.actions.includes(action) && detail.viewerPermissions.actions.includes(action);
const unsupported = () =>
  denied("This operation is unavailable for the selected pull request or GitHub account.");
const stepFailed = (step: string) =>
  failed(
    `GitHub could not ${step}. Check the PR before retrying as earlier changes may already be visible.`,
  );

const checkUpdate = Effect.fn("GitHubTools.checkUpdate")(function* (
  detail: PullRequestDetail,
  input: typeof UpdateInput.Type,
) {
  if (detail.state === "merged") return yield* unsupported();
  if (
    input.title === undefined &&
    input.body === undefined &&
    input.ready === undefined &&
    !input.state &&
    !input.addLabels &&
    !input.removeLabels &&
    !input.requestReviewers
  ) {
    return yield* invalid("Specify the PR fields to change.");
  }
  if (
    (input.title !== undefined || input.body !== undefined) &&
    !detail.capabilities.edit?.changeRequest
  )
    return yield* unsupported();
  if (input.ready !== undefined && !allowed(detail, input.ready ? "ready" : "draft"))
    return yield* unsupported();
  if (input.state && !allowed(detail, input.state === "open" ? "reopen" : "close"))
    return yield* unsupported();
  if (
    (input.addLabels || input.removeLabels) &&
    (!detail.capabilities.labels || detail.viewerPermissions.labels === false)
  )
    return yield* unsupported();
  if (
    input.addLabels?.some((name) =>
      input.removeLabels?.some((other) => other.toLowerCase() === name.toLowerCase()),
    )
  )
    return yield* invalid("A label cannot be both added and removed.");
  if (
    input.requestReviewers &&
    !(detail.capabilities.reviewers.request && detail.viewerPermissions.requestReviewers)
  )
    return yield* unsupported();
  const owner = detail.repository.split("/")[0]!;
  for (const login of input.requestReviewers ?? []) {
    if (
      !/^[a-z0-9-]+(?:\/[a-z0-9._-]+)?$/iu.test(login) ||
      (login.includes("/") && login.split("/")[0]!.toLowerCase() !== owner.toLowerCase())
    ) {
      return yield* invalid(
        "Use a GitHub login or a team slug from the repository's organization.",
      );
    }
  }
});

export const updatePull = Effect.fn("GitHubTools.update")(function* (
  input: typeof UpdateInput.Type,
) {
  const ctx = yield* gitHubContext(true, input);
  const { detail, pr } = yield* readPull(ctx, input);
  yield* checkUpdate(detail, input);
  const head = yield* currentHead(detail);
  const pin = yield* requestApproval(ctx, "Apply these changes to the GitHub pull request?", {
    pullRequest: pr.number,
    head,
    changes: input,
  });
  return yield* Effect.gen(function* () {
    const {
      service,
      ref,
      detail: latest,
    } = yield* readPull(ctx, { number: pr.number, expectedHeadSha: head });
    yield* checkUpdate(latest, input);
    if (input.state === "open" && latest.state === "closed")
      yield* service
        .runAction({ ...ref, action: "reopen" })
        .pipe(Effect.mapError(() => stepFailed("reopen the PR")));
    if (input.title !== undefined || input.body !== undefined) {
      yield* revalidate(ctx);
      yield* service
        .update({ ...ref, title: input.title, body: input.body })
        .pipe(Effect.mapError(() => stepFailed("update the PR text")));
    }
    if (input.ready !== undefined && input.ready === latest.isDraft) {
      yield* revalidate(ctx);
      yield* service
        .runAction({ ...ref, action: input.ready ? "ready" : "draft" })
        .pipe(Effect.mapError(() => stepFailed("change draft status")));
    }
    for (const [labels, applied] of [
      [input.addLabels, true],
      [input.removeLabels, false],
    ] as const) {
      if (!labels) continue;
      yield* revalidate(ctx);
      yield* service
        .setLabels({ ...ref, labels, applied })
        .pipe(Effect.mapError(() => stepFailed("change labels")));
    }
    if (input.requestReviewers) {
      yield* revalidate(ctx);
      yield* service
        .requestReviewers({
          ...ref,
          requested: true,
          reviewers: input.requestReviewers.map((id) =>
            id.includes("/")
              ? { id: id.split("/")[1]!, kind: "team" as const }
              : { id, kind: "user" as const },
          ),
        })
        .pipe(Effect.mapError(() => stepFailed("request reviews")));
    }
    if (input.state === "closed" && latest.state === "open") {
      yield* revalidate(ctx);
      yield* service
        .runAction({ ...ref, action: "close" })
        .pipe(Effect.mapError(() => stepFailed("close the PR")));
    }
    yield* refresh(ctx, pr.number);
    return pr;
  }).pipe(pin);
});

const checkResponse = Effect.fn("GitHubTools.checkResponse")(function* (
  loaded: Loaded,
  input: typeof RespondInput.Type,
) {
  const { service, ref, detail } = loaded;
  const { capabilities, viewerPermissions: viewer } = detail;
  if (input.body !== undefined && !input.body.trim())
    return yield* invalid("A comment cannot be empty.");
  if (input.body === undefined && input.resolved === undefined)
    return yield* invalid("Supply a comment, a resolution, or both.");
  if (input.resolved !== undefined && !input.reviewThreadId)
    return yield* invalid("Resolution requires a review thread ID.");
  if (
    input.body &&
    (!viewer.comment ||
      !capabilities.comment ||
      (input.reviewThreadId && !capabilities.review.reply))
  )
    return yield* unsupported();
  if (input.resolved !== undefined && (!viewer.resolve || !capabilities.review.resolve))
    return yield* unsupported();
  if (input.reviewThreadId) {
    const activity = yield* service
      .activity(ref)
      .pipe(Effect.mapError(() => failed("Cannot verify the review thread.")));
    const thread = activity.reviewThreads.find((item) => item.id === input.reviewThreadId);
    if (!thread) return yield* denied("The review thread is not part of this pull request.");
    return { path: thread.path, line: thread.line };
  }
  return {};
});

export const respondToPull = Effect.fn("GitHubTools.respond")(function* (
  input: typeof RespondInput.Type,
) {
  const ctx = yield* gitHubContext(true, input);
  const loaded = yield* readPull(ctx, input);
  const { detail, pr } = loaded;
  const location = yield* checkResponse(loaded, input);
  const head = yield* currentHead(detail);
  const pin = yield* requestApproval(ctx, "Post or resolve this GitHub discussion?", {
    pullRequest: pr.number,
    head,
    ...location,
    changes: input,
  });
  return yield* Effect.gen(function* () {
    const current = yield* readPull(ctx, { number: pr.number, expectedHeadSha: head });
    yield* checkResponse(current, input);
    const { ref, service } = current;
    if (input.body) {
      yield* revalidate(ctx);
      yield* (
        input.reviewThreadId
          ? service.replyToThread({ ...ref, threadId: input.reviewThreadId, body: input.body })
          : service.comment({ ...ref, body: input.body })
      ).pipe(Effect.mapError(() => stepFailed("post the comment")));
    }
    if (input.resolved !== undefined && input.reviewThreadId) {
      yield* revalidate(ctx);
      yield* service
        .setThreadResolution({ ...ref, threadId: input.reviewThreadId, resolved: input.resolved })
        .pipe(Effect.mapError(() => stepFailed("change the discussion resolution")));
    }
    yield* refresh(ctx, pr.number);
    return { ...pr, replied: !!input.body, resolved: input.resolved ?? null };
  }).pipe(pin);
});

const checkReview = Effect.fn("GitHubTools.checkReview")(function* (
  detail: PullRequestDetail,
  input: typeof ReviewInput.Type,
) {
  const review = detail.capabilities.review;
  if (
    !review.verdicts.includes(input.verdict) ||
    !detail.viewerPermissions.verdicts.includes(input.verdict)
  )
    return yield* unsupported();
  if (input.verdict === "approve" && !input.expectedHeadSha)
    return yield* invalid("Approving a review requires expectedHeadSha from pull_request_read.");
  if (
    input.verdict !== "comment" &&
    detail.viewer &&
    detail.author?.login.toLowerCase() === detail.viewer.toLowerCase()
  )
    return yield* denied("A GitHub author cannot approve or request changes on their own PR.");
  if (input.verdict === "request-changes" && !input.body?.trim())
    return yield* invalid("Explain the changes requested.");
  if (input.verdict === "comment" && !input.body?.trim() && !input.comments?.length)
    return yield* invalid("Specify review text or at least one line comment.");
  for (const comment of input.comments ?? []) {
    if (!review.inlineComment || (comment.startLine && !review.rangeComments))
      return yield* unsupported();
    if (
      !comment.body.trim() ||
      comment.path.startsWith("/") ||
      comment.path.split("/").some((part) => part === ".." || part === "") ||
      (comment.startLine && comment.startLine >= comment.line)
    )
      return yield* invalid(
        "Each review comment needs a repository path, a valid line or range, and nonempty text.",
      );
  }
});

export const reviewPull = Effect.fn("GitHubTools.review")(function* (
  input: typeof ReviewInput.Type,
) {
  const ctx = yield* gitHubContext(true, input);
  const { detail, pr } = yield* readPull(ctx, input);
  yield* checkReview(detail, input);
  const head = yield* currentHead(detail);
  const pin = yield* requestApproval(ctx, "Submit this GitHub review on this revision?", {
    pullRequest: pr.number,
    head,
    verdict: input.verdict,
    body: input.body,
    comments: input.comments,
  });
  return yield* Effect.gen(function* () {
    const current = yield* readPull(ctx, { number: pr.number, expectedHeadSha: head });
    yield* checkReview(current.detail, input);
    yield* revalidate(ctx);
    // The GitHub reviews endpoint accepts commit_id. Pin the submitted review even if a push
    // races the final read. Never let an approval silently attach to the default revision.
    yield* rest(ctx.repo, "submitReview", `pulls/${pr.number}/reviews`, {
      method: "POST",
      body: {
        commit_id: head,
        event:
          input.verdict === "request-changes" ? "REQUEST_CHANGES" : input.verdict.toUpperCase(),
        body: input.body ?? "",
        comments:
          input.comments?.map((comment) => {
            const side = comment.side === "old" ? "LEFT" : "RIGHT";
            return {
              path: comment.path,
              line: comment.line,
              side,
              body: comment.body,
              ...(comment.startLine ? { start_line: comment.startLine, start_side: side } : {}),
            };
          }) ?? [],
      },
    });
    yield* refresh(ctx, pr.number);
    return pr;
  }).pipe(pin);
});

const autoMerge = graphql(
  Schema.Struct({
    data: Schema.Struct({
      enablePullRequestAutoMerge: Schema.Struct({
        pullRequest: Schema.Struct({ number: Schema.Int, state: Schema.String }),
      }),
    }),
  }),
);
const enableAutoMutation = `mutation EnableAutoMerge($input: EnablePullRequestAutoMergeInput!) {
  enablePullRequestAutoMerge(input: $input) { pullRequest { number state } }
}`;
const rawPull = json(
  Schema.Struct({ node_id: Schema.String, head: Schema.Struct({ sha: Schema.String }) }),
);
const merge = json(
  Schema.Struct({ merged: Schema.Boolean, sha: Schema.optional(Schema.NullOr(Schema.String)) }),
);

const mergeScope = Effect.fn("GitHubTools.mergeScope")(function* (
  loaded: Loaded,
  input: typeof MergeInput.Type,
) {
  const { detail, service, ref } = loaded;
  const action = input.auto ? "enable-auto-merge" : "merge";
  if (!allowed(detail, action) || detail.state !== "open" || detail.isDraft)
    return yield* unsupported();
  const method =
    input.method ??
    (["merge", "squash", "rebase"] as const).find((item) => detail.mergeCapabilities[item]);
  if (
    !method ||
    !detail.mergeCapabilities[method] ||
    !detail.capabilities.mergeMethods.includes(method)
  )
    return yield* unsupported();
  if (!input.stack) return { method };
  if (input.auto || !detail.capabilities.stackActions)
    return yield* denied("GitHub stack merges require a one-time merge and native stack support.");
  const stack = yield* service
    .stack(ref, { includeDetails: true })
    .pipe(Effect.mapError(() => failed("GitHub could not read the stack.")));
  const end = stack?.layers.findIndex((layer) => layer.number === ref.number) ?? -1;
  if (!stack || end < 0) return yield* denied("The selected PR is not in a native stack.");
  const expectedStackHeads = [];
  for (const layer of stack.layers.slice(0, end + 1)) {
    if (layer.state === "merged") continue;
    if (
      layer.state !== "open" ||
      layer.isDraft ||
      !layer.headSha ||
      !/^[0-9a-f]{40}$/u.test(layer.headSha)
    )
      return yield* unsupported();
    expectedStackHeads.push({ number: layer.number, headSha: layer.headSha });
  }
  if (expectedStackHeads.at(-1)?.headSha !== input.expectedHeadSha) return yield* staleHead();
  return { method, stackNumber: stack.number, expectedStackHeads };
});

export const mergePull = Effect.fn("GitHubTools.merge")(function* (input: typeof MergeInput.Type) {
  const ctx = yield* gitHubContext(true, input);
  const loaded = yield* readPull(ctx, input);
  const { pr, detail } = loaded;
  const head = yield* currentHead(detail);
  const scope = yield* mergeScope(loaded, input);
  const question = input.auto
    ? "Enable ongoing GitHub auto-merge? GitHub may merge immediately or merge future pushes once requirements pass."
    : input.stack
      ? "Merge this GitHub stack through the selected PR at the listed revisions?"
      : "Merge this GitHub pull request at the listed revision?";
  const pin = yield* requestApproval(ctx, question, {
    pullRequest: pr.number,
    title: detail.title,
    head,
    base: detail.baseBranch,
    ...(input.settleThread === undefined ? {} : { settleThread: input.settleThread }),
    ...scope,
  });
  return yield* Effect.gen(function* () {
    const current = yield* readPull(ctx, { number: pr.number, expectedHeadSha: head });
    const latest = yield* mergeScope(current, input);
    if (
      !NodeUtil.isDeepStrictEqual(scope, latest) ||
      detail.baseBranch !== current.detail.baseBranch
    )
      return yield* staleHead();
    yield* revalidate(ctx);
    // Persist only an accepted merge. A failed local write must not invite a second merge.
    const remember = Effect.gen(function* () {
      const engine = yield* OrchestratorV2;
      const layers = scope.expectedStackHeads ?? [pr];
      yield* engine
        .dispatch({
          type: "thread.pull-request.merge-settlement",
          commandId: yield* newCommandId(),
          threadId: ctx.caller.id,
          pullRequests: layers.map(({ number }) => ({
            host: pr.host,
            repository: pr.repository,
            number,
          })),
          settleThread: input.settleThread ?? null,
        })
        .pipe(provideDispatchModeLimit(ctx.scope, ctx.caller));
      return {};
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Failed to save merge settlement after GitHub accepted the request",
          cause,
        ).pipe(
          Effect.as(
            input.settleThread === undefined
              ? {}
              : {
                  next:
                    "GitHub accepted the merge request but the thread preference was not saved. Do not merge again. " +
                    (input.settleThread
                      ? "This thread may stay open."
                      : "Use t3_thread_organize unsettle to keep the thread open."),
                },
          ),
        ),
      ),
    );
    if (scope.stackNumber !== undefined) {
      yield* current.service
        .runAction({
          ...current.ref,
          action: "merge",
          mergeMethod: scope.method,
          stackNumber: scope.stackNumber,
          expectedStackHeads: scope.expectedStackHeads,
        })
        .pipe(Effect.mapError(() => stepFailed("merge the stack")));
      const saved = yield* remember;
      for (const layer of scope.expectedStackHeads) yield* refresh(ctx, layer.number);
      return {
        ...pr,
        ...saved,
        state: null,
        note: "GitHub accepted the stack merge. Read the stack to check its final state.",
      };
    }
    if (input.auto) {
      const target = yield* rawPull(ctx.repo, "readAutoMergeTarget", `pulls/${pr.number}`);
      if (target.head.sha !== head) return yield* staleHead();
      yield* revalidate(ctx);
      const result = yield* autoMerge(ctx.repo, "enableAutoMerge", enableAutoMutation, {
        input: {
          pullRequestId: target.node_id,
          expectedHeadOid: head,
          mergeMethod: scope.method.toUpperCase(),
        },
      });
      const changed = result.data.enablePullRequestAutoMerge.pullRequest;
      if (changed.number !== pr.number)
        return yield* failed(
          "GitHub returned a different pull request. Check the PR before retrying.",
        );
      const saved = yield* remember;
      yield* refresh(ctx, pr.number);
      return {
        ...pr,
        ...saved,
        state: changed.state === "MERGED" ? ("merged" as const) : ("open" as const),
        note: "GitHub auto-merge was authorized, including later pushes.",
      };
    }
    const result = yield* merge(ctx.repo, "mergePullRequest", `pulls/${pr.number}/merge`, {
      method: "PUT",
      body: { sha: head, merge_method: scope.method },
    });
    if (!result.merged) return yield* failed("GitHub did not merge the selected revision.");
    const saved = yield* remember;
    yield* refresh(ctx, pr.number);
    return {
      ...pr,
      ...saved,
      state: "merged" as const,
      ...(result.sha ? { commitSha: result.sha } : {}),
    };
  }).pipe(pin);
});
