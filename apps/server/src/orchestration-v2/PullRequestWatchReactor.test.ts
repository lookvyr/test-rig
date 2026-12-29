import * as AgentPullRequestEnds from "./AgentPullRequestEnds.ts";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  ProjectId,
  ProviderInstanceId,
  type OrchestrationV2DomainEvent,
  type ServerSettings as ServerSettingsValue,
  PullRequestOperationError,
  ThreadId,
  type PullRequestComment,
  type PullRequestDetail,
  type ThreadPullRequestWatch,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import type { ProviderChangeRequestActivity } from "../pullRequest/PullRequestProvider.ts";
import * as DateTime from "effect/DateTime";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as Clock from "effect/Clock";
import { v2PullRequestThread } from "./testkit/pullRequestFixtures.ts";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { TestClock } from "effect/testing";
import { PullRequestProviderError } from "../pullRequest/PullRequestProvider.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";

const NOW = "2026-10-06T12:00:00.000Z";
const watch: ThreadPullRequestWatch = {
  startedAt: NOW,
  headSha: "head",
  checksPending: false,
  checksAwaitedSince: null,
  awaitingApproval: [],
  mergeQueueRemovalId: null,
  owedChecks: [],
  failedChecks: [],
  passed: false,
  passedChecks: [],
  remarksThrough: NOW,
  remarkIds: [],
  conflicting: false,
  wakes: 0,
};
const comment = (id: string, editedAt?: string): PullRequestComment => ({
  id,
  kind: "review-comment",
  author: { login: "bot", name: null, avatarUrl: null },
  body: `Report ${id}`,
  createdAt: "2026-10-06T11:00:00.000Z",
  ...(editedAt ? { editedAt } : {}),
  url: null,
  path: "src/index.ts",
  reviewState: null,
});
const detail: PullRequestDetail = {
  provider: "github",
  projectId: ProjectId.make("watch-project"),
  projectTitle: "Watch",
  workspaceRoot: "/watch",
  repository: "owner/repository",
  number: 7,
  title: "Watched pull request",
  body: "",
  url: "https://github.com/owner/repository/pull/7",
  state: "open",
  isDraft: false,
  headBranch: "feature",
  baseBranch: "main",
  headSha: "head",
  checks: [],
  mergeability: "mergeable",
  viewer: "agent",
  author: { login: "agent", name: null, avatarUrl: null },
  additions: 0,
  deletions: 0,
  changedFiles: 0,
  createdAt: NOW,
  updatedAt: NOW,
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  mergeCapabilities: { merge: true, squash: true, rebase: true },
  capabilities: {
    diff: true,
    comment: true,
    actions: [],
    mergeMethods: [],
    search: false,
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
  },
  viewerPermissions: {
    actions: [],
    comment: true,
    resolve: true,
    verdicts: [],
    requestReviewers: false,
  },
};
const activity = (
  overrides: Partial<ProviderChangeRequestActivity> = {},
): ProviderChangeRequestActivity => ({
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreadsTruncated: false,
  reviewThreads: [],
  commits: [],
  ...overrides,
});
type SyncCommand = Extract<
  OrchestrationV2ServerCommand,
  { type: "thread.pull-request-watch.sync" }
>;
const crypto = Crypto.make({
  randomBytes: (size) => new Uint8Array(size).fill(1),
  digest: (_algorithm, data) => Effect.succeed(data),
});

const harness = Effect.fn("PullRequestWatchTest.harness")(function* (
  options: {
    disabled?: boolean;
    watchFeed?: PullRequestService.PullRequestService["Service"]["watchFeed"];
    watchFingerprint?: PullRequestService.PullRequestService["Service"]["watchFingerprint"];
    invalidate?: PullRequestService.PullRequestService["Service"]["invalidate"];
    dispatch?: (
      command: SyncCommand,
    ) => Effect.Effect<void, Orchestrator.OrchestratorDispatchError>;
    detail?: PullRequestService.PullRequestService["Service"]["detail"];
    activity?: PullRequestService.PullRequestService["Service"]["watchActivity"];
    threadComments?: PullRequestService.PullRequestService["Service"]["threadComments"];
  } = {},
) {
  const threads = yield* Ref.make<ReadonlyArray<ProjectionStore.ProjectionThreadPullRequests>>([
    {
      id: ThreadId.make("watch-thread"),
      projectId: ProjectId.make("watch-project"),
      lineage: {
        rootThreadId: ThreadId.make("watch-thread"),
        parentThreadId: null,
        relationshipToParent: null,
      },
      settledAt: null,
      settledOverride: null,
      pullRequestAssociation: null,
      pullRequests: [
        {
          host: "github.com",
          repository: "owner/repository",
          number: 7,
          source: "manual",
          linkedAt: NOW,
          url: "https://github.com/owner/repository/pull/7",
          snapshot: null,
          stack: null,
          watch,
        },
      ],
    },
  ]);
  const commands = yield* Ref.make<ReadonlyArray<SyncCommand>>([]);
  const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const settings = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.provide(
      ServerSettings.layerTest({ sourceControlProviders: { github: !options.disabled } }),
    ),
  );
  const changes = yield* Queue.unbounded<ServerSettingsValue>();
  const enable = (github: boolean) =>
    settings
      .updateSettings({ sourceControlProviders: { github } })
      .pipe(Effect.flatMap((next) => Queue.offer(changes, next)));
  const publish = (thread: ProjectionStore.ProjectionThreadPullRequests) =>
    PubSub.publish(events, {
      type: "thread.pull-request-synced",
      id: EventId.make("watch-changed"),
      threadId: thread.id,
      occurredAt: DateTime.makeUnsafe(NOW),
      payload: {
        ...v2PullRequestThread({
          id: thread.id,
          projectId: thread.projectId,
          title: "Watch",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          runtimeMode: "auto",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          pullRequests: thread.pullRequests ?? [],
          createdAt: NOW,
          updatedAt: NOW,
          archivedAt: null,
          settledAt: null,
          settledOverride: null,
          latestUserMessageAt: NOW,
        }),
        lastVisitedAt: null,
      },
    });
  let fingerprintRead = 0;
  const dependencies = Layer.mergeAll(
    AgentPullRequestEnds.layer,
    Layer.succeed(Crypto.Crypto, crypto),
    Layer.succeed(ServerSettings.ServerSettingsService, {
      ...settings,
      subscribeChanges: Effect.succeed(Stream.fromQueue(changes)),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getThreadsWithPullRequests: () => Ref.get(threads),
    }),
    Layer.mock(PullRequestService.PullRequestService)({
      watchFeed: options.watchFeed ?? (() => Effect.succeed(null)),
      watchFingerprint:
        options.watchFingerprint ??
        (() =>
          Effect.succeed({ status: String(fingerprintRead++), remarks: String(fingerprintRead) })),
      invalidate: options.invalidate ?? (() => Effect.void),
      detail: options.detail ?? (() => Effect.succeed(detail)),
      watchActivity: options.activity ?? (() => Effect.succeed(activity())),
      threadComments: options.threadComments ?? (() => Effect.die("unexpected reply page")),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      streamDomainEvents: Stream.fromPubSub(events),
      dispatch: (command) => {
        if (command.type !== "thread.pull-request-watch.sync")
          return Effect.die("unexpected command");
        return (options.dispatch?.(command) ?? Effect.void).pipe(
          Effect.andThen(Ref.update(commands, (current) => [...current, command])),
          Effect.andThen(
            Ref.update(threads, (current) =>
              current.map((thread) =>
                thread.id !== command.threadId
                  ? thread
                  : {
                      ...thread,
                      pullRequests: thread.pullRequests!.map((link) => {
                        const update = [command, ...(command.others ?? [])].find(
                          (candidate) =>
                            candidate.number === link.number &&
                            candidate.host === link.host &&
                            candidate.repository === link.repository &&
                            candidate.startedAt === link.watch?.startedAt,
                        );
                        if (!update) return link;
                        const { watch: _previous, ...rest } = link;
                        return update.watch ? { ...rest, watch: update.watch } : rest;
                      }),
                    },
              ),
            ),
          ),
          Effect.as({ sequence: 1, storedEvents: [] }),
        );
      },
    }),
  );
  const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(dependencies));
  return { reactor, commands, threads, enable, publish };
});

it.effect("a plain comment establishes the review baseline and wakes with only comment news", () =>
  Effect.gen(function* () {
    const fresh = {
      ...comment("new-comment"),
      kind: "issue-comment" as const,
      path: null,
      createdAt: "2026-10-06T12:01:00.000Z",
    };
    const fixture = yield* harness({
      detail: () => Effect.succeed({ ...detail, approvalDecision: "review-required" }),
      activity: () => Effect.succeed(activity({ comments: [fresh], commentCount: 1 })),
    });
    yield* fixture.reactor.sweep;
    const commands = yield* Ref.get(fixture.commands);
    assert.equal(commands.length, 1);
    assert.equal(commands[0]?.wake?.notification.summary, "#7: new comments");
    assert.equal(commands[0]?.watch?.approvalDecision, "review-required");
    assert.equal(commands[0]?.watch?.wakes, 1);
    yield* fixture.reactor.sweep;
    assert.equal((yield* Ref.get(fixture.commands)).length, 1);
  }),
);

it.effect("reads every reply page and sees a tail edit with an unchanged comment count", () =>
  Effect.gen(function* () {
    let tail = comment("tail", "2026-10-06T12:06:00.000Z");
    const pages: string[] = [];
    const first = comment("first");
    const fixture = yield* harness({
      activity: () =>
        Effect.succeed(
          activity({
            comments: [first],
            commentCount: 3,
            commentsTruncated: true,
            reviewThreads: [
              {
                id: "thread",
                path: "src/index.ts",
                line: 1,
                side: "right",
                isResolved: false,
                isOutdated: false,
                comments: [first],
                commentCount: 3,
                nextCommentsCursor: "page-2",
              },
            ],
          }),
        ),
      threadComments: (input) =>
        Effect.sync(() => {
          pages.push(input.cursor);
          return input.cursor === "page-2"
            ? { comments: [comment("middle")], nextCursor: "page-3" }
            : { comments: [tail], nextCursor: null };
        }),
    });
    yield* fixture.reactor.sweep;
    let recorded = yield* Ref.get(fixture.commands);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]?.watch?.remarksThrough, tail.editedAt);
    assert.include(recorded[0]?.wake?.text ?? "", "Report tail");
    yield* fixture.reactor.sweep;
    assert.equal((yield* Ref.get(fixture.commands)).length, 1);
    tail = { ...tail, body: "Edited tail", editedAt: "2026-10-06T12:08:00.000Z" };
    yield* fixture.reactor.sweep;
    recorded = yield* Ref.get(fixture.commands);
    assert.equal(recorded.length, 2);
    assert.include(recorded[1]?.wake?.text ?? "", "Edited tail");
    assert.deepEqual(pages, ["page-2", "page-3", "page-2", "page-3", "page-2", "page-3"]);
  }),
);

it.effect.each(["missing-threads", "cycle", "failed-page", "short-page"] as const)(
  "does not advance the comment watermark on %s",
  (scenario) =>
    Effect.gen(function* () {
      const first = comment("first", "2026-10-06T12:06:00.000Z");
      let reads = 0;
      const fixture = yield* harness({
        activity: () =>
          Effect.succeed(
            activity({
              comments: [first],
              commentCount: 2,
              commentsTruncated: true,
              reviewThreadsTruncated: scenario === "missing-threads",
              reviewThreads: [
                {
                  id: "thread",
                  path: "src/index.ts",
                  line: 1,
                  side: "right",
                  isResolved: false,
                  isOutdated: false,
                  comments: [first],
                  commentCount: 2,
                  nextCommentsCursor: "page-2",
                },
              ],
            }),
          ),
        threadComments: () => {
          reads++;
          if (scenario === "failed-page")
            return Effect.fail(
              new PullRequestOperationError({
                operation: "threadComments",
                detail: "transient page failure",
              }),
            );
          return Effect.succeed({
            comments: [],
            nextCursor: scenario === "cycle" ? "page-2" : null,
          });
        },
      });
      yield* fixture.reactor.sweep;
      assert.isEmpty(yield* Ref.get(fixture.commands));
      assert.equal(reads, scenario === "missing-threads" ? 0 : 1);
      assert.equal(
        (yield* Ref.get(fixture.threads))[0]?.pullRequests?.[0]?.watch?.remarksThrough,
        NOW,
      );
    }),
);

it.effect("rate-limit pauses retain the watch and retry after the reported reset", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const reset = Date.parse(NOW) + 30 * 60_000;
    let reads = 0;
    const fixture = yield* harness({
      detail: () =>
        Effect.gen(function* () {
          reads++;
          const now = yield* Clock.currentTimeMillis;
          if (now < reset)
            return yield* new PullRequestOperationError({
              operation: "detail",
              detail: "host paused",
              cause: new PullRequestProviderError({
                provider: "github",
                operation: "detail",
                reason: "rate-limited",
                retryAt: reset,
                detail: "host paused",
              }),
            });
          return detail;
        }),
      activity: () =>
        Effect.succeed(
          activity({ comments: [comment("resumed", "2026-10-06T12:30:00.000Z")], commentCount: 1 }),
        ),
    });
    for (let pass = 0; pass < 20; pass++) {
      yield* fixture.reactor.sweep;
      yield* TestClock.adjust("1 minute");
    }
    assert.isEmpty(yield* Ref.get(fixture.commands));
    assert.isDefined((yield* Ref.get(fixture.threads))[0]?.pullRequests?.[0]?.watch);
    yield* TestClock.setTime(reset);
    yield* fixture.reactor.sweep;
    assert.equal((yield* Ref.get(fixture.commands)).length, 1);
    assert.equal(reads, 21);
  }),
);

it.effect("settling ends a watch without a host read and unsetting does not restore it", () =>
  Effect.gen(function* () {
    let reads = 0;
    const fixture = yield* harness({
      detail: () =>
        Effect.sync(() => {
          reads++;
          return detail;
        }),
    });
    yield* Ref.update(fixture.threads, (threads) =>
      threads.map((thread) => ({ ...thread, settledOverride: "settled" as const })),
    );
    yield* fixture.reactor.sweep;
    assert.equal(reads, 0);
    assert.isNull((yield* Ref.get(fixture.commands))[0]?.watch);
    assert.isUndefined((yield* Ref.get(fixture.threads))[0]?.pullRequests?.[0]?.watch);
    yield* Ref.update(fixture.threads, (threads) =>
      threads.map((thread) => ({ ...thread, settledOverride: null })),
    );
    yield* fixture.reactor.sweep;
    assert.equal(reads, 0);
  }),
);

it.effect("includes complete review threads even when the flat conversation omits them", () =>
  Effect.gen(function* () {
    const reply = comment("thread-only", "2026-10-06T12:06:00.000Z");
    const fixture = yield* harness({
      activity: () =>
        Effect.succeed(
          activity({
            reviewThreads: [
              {
                id: "thread",
                path: "src/index.ts",
                line: 1,
                side: "right",
                isResolved: false,
                isOutdated: false,
                comments: [reply],
              },
            ],
          }),
        ),
    });
    yield* fixture.reactor.sweep;
    assert.include((yield* Ref.get(fixture.commands))[0]?.wake?.text ?? "", "Report thread-only");
  }),
);

it.effect("persists readiness with one combined wake and no repeat on the next sweep", () =>
  Effect.gen(function* () {
    let current: PullRequestDetail = {
      ...detail,
      approvalDecision: "approved",
      mergeReadiness: { status: "blocked", reason: "GitHub merge state: BLOCKED" },
    };
    const fixture = yield* harness({ detail: () => Effect.succeed(current) });
    yield* fixture.reactor.sweep;
    current = {
      ...current,
      mergeReadiness: { status: "ready", reason: "GitHub merge state: CLEAN" },
    };
    yield* fixture.reactor.sweep;
    yield* fixture.reactor.sweep;
    const commands = yield* Ref.get(fixture.commands);
    assert.equal(commands.length, 2);
    assert.include(commands[0]!.wake!.text, "review decision");
    assert.include(commands[1]!.wake!.text, "ready to merge");
    assert.notInclude(commands[1]!.wake!.text, "review decision");
    assert.equal(commands[1]!.watch?.mergeReadiness?.status, "ready");
    current = { ...current, state: "closed" };
    yield* fixture.reactor.sweep;
    assert.isNull((yield* Ref.get(fixture.commands)).at(-1)!.watch);
  }),
);

it.effect("shares reads within a project, isolates projects, and wakes each watching thread", () =>
  Effect.gen(function* () {
    const reads: ProjectId[] = [];
    let activities = 0;
    const fixture = yield* harness({
      watchFingerprint: () => Effect.succeed(null),
      detail: (ref) =>
        Effect.sync(() => {
          reads.push(ref.projectId);
          return { ...detail, approvalDecision: "approved" as const };
        }),
      activity: () =>
        Effect.sync(() => {
          activities++;
          return activity();
        }),
    });
    yield* Ref.update(fixture.threads, ([first]) => [
      first!,
      { ...first!, id: ThreadId.make("second") },
      { ...first!, id: ThreadId.make("other-project"), projectId: ProjectId.make("other") },
    ]);
    yield* fixture.reactor.sweep;
    assert.equal(reads.length, 2);
    assert.equal(activities, 2);
    assert.equal((yield* Ref.get(fixture.commands)).filter((command) => command.wake).length, 3);
    yield* fixture.reactor.sweep;
    assert.equal(reads.length, 2);
    yield* TestClock.adjust("10 minutes");
    yield* fixture.reactor.sweep;
    assert.equal(reads.length, 4);
  }),
);

it.effect("fingerprints gate reads without losing approval and queue-readiness updates", () =>
  Effect.gen(function* () {
    let current: PullRequestDetail = {
      ...detail,
      approvalDecision: "review-required",
      mergeReadiness: { status: "blocked", reason: "GitHub merge state: BLOCKED" },
    };
    let status = "blocked";
    let remarks = "quiet";
    let reads = 0;
    let activities = 0;
    let invalidations = 0;
    const fixture = yield* harness({
      watchFingerprint: () => Effect.succeed({ status, remarks }),
      invalidate: () =>
        Effect.sync(() => {
          invalidations++;
        }),
      detail: () =>
        Effect.sync(() => {
          reads++;
          return current;
        }),
      activity: () =>
        Effect.sync(() => {
          activities++;
          return activity();
        }),
    });
    yield* fixture.reactor.sweep;
    yield* fixture.reactor.sweep;
    assert.equal(reads, 1);
    assert.equal(activities, 1);
    current = {
      ...current,
      approvalDecision: "approved",
      mergeReadiness: { status: "queue-required", reason: "GitHub merge state: CLEAN" },
    };
    status = "queue-required";
    yield* fixture.reactor.sweep;
    const update = (yield* Ref.get(fixture.commands)).at(-1)!;
    assert.include(update.wake!.text, "approved");
    assert.include(update.wake!.text, "ready for the merge queue");
    assert.equal(reads, 2);
    assert.equal(activities, 1);
    remarks = "new-review";
    yield* fixture.reactor.sweep;
    assert.equal(activities, 2);
    assert.equal(invalidations, 3);
    yield* TestClock.adjust("30 minutes");
    yield* fixture.reactor.sweep;
    assert.equal(activities, 3);
  }),
);

it.effect("unknown readiness keeps detail polling even with a stable fingerprint", () =>
  Effect.gen(function* () {
    let reads = 0;
    let activities = 0;
    const fixture = yield* harness({
      watchFingerprint: () => Effect.succeed({ status: "stable", remarks: "stable" }),
      detail: () =>
        Effect.sync(() => {
          reads++;
          return {
            ...detail,
            mergeReadiness: { status: "unknown" as const, reason: "Host is computing readiness" },
          };
        }),
      activity: () =>
        Effect.sync(() => {
          activities++;
          return activity();
        }),
    });
    yield* fixture.reactor.sweep;
    yield* fixture.reactor.sweep;
    assert.equal(reads, 2);
    assert.equal(activities, 1);
  }),
);

it.effect("an incomplete activity read is retried despite an unchanged fingerprint", () =>
  Effect.gen(function* () {
    let activities = 0;
    const fixture = yield* harness({
      watchFingerprint: () => Effect.succeed({ status: "stable", remarks: "stable" }),
      activity: () =>
        Effect.sync(() => {
          activities++;
          return activity({ commentsTruncated: true, reviewThreadsTruncated: true });
        }),
    });
    yield* fixture.reactor.sweep;
    yield* fixture.reactor.sweep;
    assert.equal(activities, 2);
    assert.equal(
      (yield* Ref.get(fixture.threads))[0]!.pullRequests![0]!.watch!.remarksThrough,
      NOW,
    );
  }),
);

it.effect("a new or restarted watch gets a full read despite a quiet PR", () =>
  Effect.gen(function* () {
    let activities = 0;
    const fixture = yield* harness({
      watchFingerprint: () => Effect.succeed({ status: "stable", remarks: "stable" }),
      activity: () =>
        Effect.sync(() => {
          activities++;
          return activity();
        }),
    });
    yield* fixture.reactor.sweep;
    yield* Ref.update(fixture.threads, ([first]) => [
      first!,
      { ...first!, id: ThreadId.make("new") },
    ]);
    yield* fixture.reactor.sweep;
    assert.equal(activities, 2);
    yield* Ref.update(fixture.threads, (threads) =>
      threads.map((thread) => ({
        ...thread,
        pullRequests: thread.pullRequests!.map((link) => ({
          ...link,
          watch: { ...link.watch!, startedAt: "2026-10-06T13:00:00.000Z" },
        })),
      })),
    );
    yield* fixture.reactor.sweep;
    assert.equal(activities, 3);
  }),
);

it.effect(
  "a refused wake does not block peers and retries without waiting for the quiet interval",
  () =>
    Effect.gen(function* () {
      let refuse = true;
      const fixture = yield* harness({
        watchFingerprint: () => Effect.succeed({ status: "stable", remarks: "stable" }),
        detail: () => Effect.succeed({ ...detail, approvalDecision: "approved" }),
        dispatch: (command) =>
          refuse && command.threadId === "watch-thread"
            ? Effect.fail(
                new Orchestrator.OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause: "retry",
                }),
              )
            : Effect.void,
      });
      yield* Ref.update(fixture.threads, ([first]) => [
        first!,
        { ...first!, id: ThreadId.make("peer") },
      ]);
      yield* fixture.reactor.sweep;
      assert.deepEqual(
        (yield* Ref.get(fixture.commands)).map((command) => command.threadId),
        ["peer"],
      );
      refuse = false;
      yield* fixture.reactor.sweep;
      assert.deepEqual(
        (yield* Ref.get(fixture.commands)).map((command) => command.threadId),
        ["peer", "watch-thread"],
      );
    }),
);

it.effect.each(["closed", "merged"] as const)("reports the final %s state exactly once", (state) =>
  Effect.gen(function* () {
    const fixture = yield* harness({
      detail: () =>
        Effect.succeed({ ...detail, state, mergeCommitSha: "abc12345678", mergedBy: "maintainer" }),
    });
    yield* fixture.reactor.sweep;
    const commands = yield* Ref.get(fixture.commands);
    assert.isNull(commands[0]!.watch);
    assert.include(commands[0]!.wake!.text, state);
    if (state === "merged") {
      assert.include(commands[0]!.wake!.text, "into main by maintainer as abc12345678");
      assert.include(commands[0]!.wake!.notification.summary, "abc1234");
    }
    yield* fixture.reactor.sweep;
    assert.equal((yield* Ref.get(fixture.commands)).length, 1);
  }),
);

it.effect("a fingerprint rate-limit pause neither reads detail nor spends the failure budget", () =>
  Effect.gen(function* () {
    const fixture = yield* harness({
      watchFingerprint: () =>
        Effect.fail(
          new PullRequestOperationError({
            operation: "watchFingerprint",
            detail: "paused",
            cause: new PullRequestProviderError({
              provider: "github",
              operation: "fingerprint",
              reason: "rate-limited",
              detail: "paused",
            }),
          }),
        ),
      detail: () => Effect.die("must not read while paused"),
    });
    for (let i = 0; i < 10; i++) yield* fixture.reactor.sweep;
    assert.isEmpty(yield* Ref.get(fixture.commands));
    assert.isDefined((yield* Ref.get(fixture.threads))[0]!.pullRequests![0]!.watch);
  }),
);

it.effect("suspends GitHub reads and notifications while GitHub is off", () =>
  Effect.gen(function* () {
    let reads = 0;
    const fixture = yield* harness({
      disabled: true,
      detail: () =>
        Effect.sync(() => {
          reads++;
          return detail;
        }),
    });
    yield* fixture.reactor.sweep;
    assert.equal(reads, 0);
    assert.deepEqual(yield* Ref.get(fixture.commands), []);
  }),
);

it.effect(
  "waits out stale previous-head reads after a push and reports only the new revision",
  () =>
    Effect.gen(function* () {
      let head = "head";
      const fixture = yield* harness({
        detail: () =>
          Effect.sync(() => ({ ...detail, headSha: head, approvalDecision: "approved" as const })),
      });
      yield* Ref.update(fixture.threads, (threads) =>
        threads.map((thread) => ({
          ...thread,
          pullRequests: thread.pullRequests!.map((link) => ({
            ...link,
            watch: { ...watch, pushedAt: "2099-01-01T00:00:00.000Z", checksResetId: "push" },
          })),
        })),
      );
      yield* fixture.reactor.sweep;
      assert.deepEqual(yield* Ref.get(fixture.commands), []);
      head = "newhead";
      yield* fixture.reactor.sweep;
      const commands = yield* Ref.get(fixture.commands);
      assert.equal(commands.length, 1);
      assert.include(commands[0]!.wake!.text, "newhead");
      assert.equal(commands[0]!.expectedWatch?.checksResetId, "push");
      assert.isUndefined(commands[0]!.watch?.pushedAt);
    }),
);

it.effect(
  "shares one live subscription, reads on a hint and releases on disable and last unwatch",
  () =>
    Effect.gen(function* () {
      const lifetimes = yield* Queue.unbounded<"open" | "close">();
      const hints = yield* Queue.unbounded<void>();
      const reads = yield* Queue.unbounded<number>();
      const wakes = yield* Queue.unbounded<string>();
      let latest = 0;
      const fixture = yield* harness({
        watchFeed: () =>
          Effect.succeed({
            account: "one-account",
            changes: Stream.unwrap(
              Effect.acquireRelease(Queue.offer(lifetimes, "open"), () =>
                Queue.offer(lifetimes, "close"),
              ).pipe(Effect.as(Stream.fromQueue(hints))),
            ),
          }),
        watchFingerprint: () => Effect.succeed(null),
        detail: () => Queue.offer(reads, latest).pipe(Effect.as(detail)),
        activity: () =>
          Effect.succeed(
            activity(
              latest === 0
                ? {}
                : {
                    comments: [comment("changed", "2026-10-06T12:15:00.000Z")],
                    commentCount: 1,
                  },
            ),
          ),
        dispatch: (command) =>
          command.wake ? Queue.offer(wakes, command.threadId).pipe(Effect.asVoid) : Effect.void,
      });
      const [first] = yield* Ref.get(fixture.threads);
      const second = { ...first!, id: ThreadId.make("other-watch-thread") };
      yield* Ref.set(fixture.threads, [first!, second]);
      yield* fixture.reactor.start();
      assert.equal(yield* Queue.take(lifetimes), "open");
      assert.equal(yield* Queue.take(reads), 0);
      latest++;
      yield* Queue.offer(hints, undefined);
      assert.equal(yield* Queue.take(reads), 1);
      assert.deepEqual([yield* Queue.take(wakes), yield* Queue.take(wakes)].sort(), [
        second.id,
        first!.id,
      ]);
      yield* fixture.enable(false);
      assert.equal(yield* Queue.take(lifetimes), "close");
      yield* fixture.reactor.sweep;
      assert.equal(yield* Queue.size(reads), 0);
      yield* fixture.enable(true);
      assert.equal(yield* Queue.take(lifetimes), "open");
      yield* Ref.set(fixture.threads, [second]);
      yield* fixture.publish({ ...first!, pullRequests: [] });
      yield* Ref.set(fixture.threads, []);
      yield* fixture.publish({ ...second, pullRequests: [] });
      assert.equal(yield* Queue.take(lifetimes), "close");
      assert.equal(yield* Queue.size(lifetimes), 0);
      yield* Ref.set(fixture.threads, [first!]);
      yield* fixture.publish(first!);
      assert.equal(yield* Queue.take(lifetimes), "open");
      assert.equal(yield* Queue.take(reads), 1);
    }),
);

it.effect("does not give a new watcher another thread's read failures", () =>
  Effect.gen(function* () {
    const fixture = yield* harness({
      detail: () =>
        Effect.fail(new PullRequestOperationError({ operation: "detail", detail: "missing" })),
    });
    for (let i = 0; i < 7; i++) yield* fixture.reactor.sweep;
    yield* Ref.update(fixture.threads, ([first]) => [
      first!,
      { ...first!, id: ThreadId.make("new-watcher") },
    ]);
    yield* fixture.reactor.sweep;
    const [prior, recent] = yield* Ref.get(fixture.threads);
    assert.isUndefined(prior!.pullRequests![0]!.watch);
    assert.isDefined(recent!.pullRequests![0]!.watch);
    assert.deepEqual(
      (yield* Ref.get(fixture.commands)).map((command) => command.threadId),
      [prior!.id],
    );
  }),
);

it.effect("counts minimized replies without exposing or waiting forever on them", () =>
  Effect.gen(function* () {
    const first = comment("public", "2026-10-06T12:06:00.000Z");
    const fixture = yield* harness({
      activity: () =>
        Effect.succeed(
          activity({
            comments: [first],
            commentCount: 2,
            commentsTruncated: true,
            reviewThreads: [
              {
                id: "r",
                path: "file",
                line: 1,
                side: "right",
                isResolved: false,
                isOutdated: false,
                comments: [first],
                commentCount: 2,
                nextCommentsCursor: "more",
              },
            ],
          }),
        ),
      threadComments: (_, mode) => {
        assert.equal(mode, "conversation");
        return Effect.succeed({ comments: [], hiddenCount: 1, nextCursor: null });
      },
    });
    yield* fixture.reactor.sweep;
    const [command] = yield* Ref.get(fixture.commands);
    assert.include(command?.wake?.text ?? "", "Report public");
    assert.equal(command?.watch?.remarksThrough, first.editedAt);
  }),
);

it.effect("defers a paged scan's new tail until edits to the prefix can be seen", () =>
  Effect.gen(function* () {
    let scan = 0;
    const fixture = yield* harness({
      watchFingerprint: () => Effect.succeed({ status: "still", remarks: "still" }),
      activity: (_, cursor) =>
        Effect.sync(() => {
          if (cursor) {
            assert.equal(cursor.commentsAfter, "more");
            return activity({
              comments: [comment("tail", "2026-10-06T12:05:00.000Z")],
              commentCount: 2,
            });
          }
          scan++;
          return activity({
            comments: [
              comment(
                "prefix",
                scan === 1 ? "2026-10-06T12:01:00.000Z" : "2026-10-06T12:04:00.000Z",
              ),
            ],
            commentCount: 2,
            commentsTruncated: true,
            nextRemarks: { commentsAfter: "more", reviewsAfter: null },
            remarksReadAt: Date.parse(
              scan === 1 ? "2026-10-06T12:02:00.000Z" : "2026-10-06T12:06:00.000Z",
            ),
          });
        }),
    });
    yield* fixture.reactor.sweep;
    assert.isEmpty(yield* Ref.get(fixture.commands));
    yield* fixture.reactor.sweep;
    const first = (yield* Ref.get(fixture.commands))[0];
    assert.equal(first?.watch?.remarksThrough, "2026-10-06T12:01:00.000Z");
    assert.notInclude(first?.wake?.text ?? "", "Report tail");
    yield* fixture.reactor.sweep;
    yield* fixture.reactor.sweep;
    const last = (yield* Ref.get(fixture.commands)).at(-1);
    assert.equal(last?.watch?.remarksThrough, "2026-10-06T12:05:00.000Z");
    assert.include(last?.wake?.text ?? "", "Report prefix");
    assert.include(last?.wake?.text ?? "", "Report tail");
    assert.equal(scan, 2);
  }),
);

it.effect("restarts a repeated top-level cursor without advancing the previous watermark", () =>
  Effect.gen(function* () {
    let beginnings = 0;
    const fixture = yield* harness({
      activity: (_, cursor) => {
        if (!cursor) beginnings++;
        return Effect.succeed(
          activity({
            comments: [comment("prefix", "2026-10-06T12:03:00.000Z")],
            commentsTruncated: true,
            nextRemarks: { commentsAfter: "repeat", reviewsAfter: null },
            remarksReadAt: Date.parse("2026-10-06T12:05:00.000Z"),
          }),
        );
      },
    });
    for (let i = 0; i < 3; i++) yield* fixture.reactor.sweep;
    assert.equal(beginnings, 2);
    assert.isEmpty(yield* Ref.get(fixture.commands));
  }),
);
