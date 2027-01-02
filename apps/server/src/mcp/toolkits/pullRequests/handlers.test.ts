import {
  EnvironmentId,
  ProjectId,
  RunId,
  ProviderInstanceId,
  ProviderDriverKind,
  ProviderThreadId,
  ThreadId,
  type OrchestrationV2ServerCommand as OrchestrationCommand,
  type OrchestrationProjectShell,
  type PullRequestSummary,
  PullRequestOperationError,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as ProviderContinuationRequests from "../../../orchestration-v2/ProviderContinuationRequests.ts";
import { PullRequestService } from "../../../pullRequest/PullRequestService.ts";
import * as PullRequestWatchService from "../../../pullRequest/PullRequestWatchService.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";

import { detail as githubDetail } from "../github/testkit.ts";
import {
  checkDispatchModeLimit,
  provideDispatchModeLimit,
} from "../../../orchestration-v2/DispatchModeLimit.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import {
  type PullRequestTestThread,
  v2PullRequestThread,
} from "../../../orchestration-v2/testkit/pullRequestFixtures.ts";
import { PullRequestSyncReactor } from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { listThreadPullRequests, PullRequestsToolkitHandlersLive } from "./handlers.ts";
import { PullRequestLinkFailedError, PullRequestsToolkit } from "./tools.ts";

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");

const testCrypto = SecureRandom.make((size) => new Uint8Array(size).fill(7));

const invocation = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  threadId: THREAD_ID,
  providerSessionId: "provider-session-1",
  providerInstanceId: ProviderInstanceId.make("codex"),
  capabilities: new Set(capabilities),
  issuedAt: 1,
});

function makeProject(
  repositoryIdentity: OrchestrationProjectShell["repositoryIdentity"] = {
    canonicalKey: "github.com/t3tools/t3code",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:T3Tools/T3Code.git",
    },
    provider: "github",
    displayName: "T3Tools/T3Code",
    owner: "T3Tools",
    name: "T3Code",
  },
): OrchestrationProjectShell {
  return {
    id: PROJECT_ID,
    title: "Project",
    workspaceRoot: "/workspace/project",
    defaultModelSelection: null,
    scripts: [],
    repositoryIdentity,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
  };
}

function makeThread(pullRequests: ReadonlyArray<ThreadPullRequestLink>): PullRequestTestThread {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-20T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    latestUserMessageAt: "2026-08-20T00:00:00.000Z",
  };
}

function makeLink(
  number: number,
  overrides: Partial<ThreadPullRequestLink> & {
    readonly headBranch?: string;
    readonly baseBranch?: string;
  } = {},
): ThreadPullRequestLink {
  const { headBranch, baseBranch, ...rest } = overrides;
  return {
    host: "github.com",
    repository: "t3tools/t3code",
    number,
    url: `https://github.com/t3tools/t3code/pull/${number}`,
    source: "manual",
    linkedAt: "2026-08-10T00:00:00.000Z",
    snapshot:
      headBranch === undefined
        ? null
        : {
            state: "open",
            title: `PR ${number}`,
            headBranch,
            baseBranch: baseBranch ?? "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: "2026-08-27T00:00:00.000Z",
          },
    stack: null,
    ...rest,
  };
}

const summary: PullRequestSummary = {
  provider: "github",
  projectId: PROJECT_ID,
  repository: "t3tools/t3code",
  number: 9,
  url: "https://github.com/t3tools/t3code/pull/9",
  title: "A fix",
  state: "open",
  headBranch: "feature",
  baseBranch: "main",
  updatedAt: "2026-08-20T00:00:00.000Z",
};

const passing = { name: "test", status: "success" as const, url: null, description: null };
const passingDetail = {
  ...githubDetail,
  projectId: PROJECT_ID,
  number: summary.number,
  repository: summary.repository,
  url: summary.url,
  checks: [passing],
};

interface HarnessOptions {
  readonly captainId?: ThreadId;
  readonly detail?: PullRequestService["Service"]["detail"];
  readonly target?: PullRequestTestThread;
  readonly summary?: PullRequestService["Service"]["summary"];
  readonly snoozedUntil?: DateTime.Utc;
  readonly disabled?: boolean;
  readonly inactive?: boolean;
  readonly callerRead?: Deferred.Deferred<void>;
  readonly provider?: ProviderInstanceId;
  readonly thread?: PullRequestTestThread | null;
  readonly project?: OrchestrationProjectShell | null;
  /** A rejection the orchestrator reports as the dispatch error's cause. */
  readonly reject?: (command: OrchestrationCommand) => string | null;
}

const makeHarness = Effect.fn("makePullRequestsToolkitHarness")(function* (
  options: HarnessOptions = {},
) {
  const commands = yield* Ref.make<ReadonlyArray<OrchestrationCommand>>([]);
  const thread = options.thread === undefined ? makeThread([]) : options.thread;
  const project = options.project === undefined ? makeProject() : options.project;
  const activeRun = yield* Ref.make(options.inactive ? null : RunId.make("run:caller"));
  const provider = yield* Ref.make(options.provider ?? ProviderInstanceId.make("codex"));
  const getShell = (id: ThreadId) =>
    Effect.gen(function* () {
      const activeRunId = yield* Ref.get(activeRun);
      const providerInstanceId = yield* Ref.get(provider);
      if (options.callerRead && id === THREAD_ID)
        yield* Deferred.succeed(options.callerRead, undefined);
      const source = id === THREAD_ID ? thread : (options.target ?? thread);
      const captain = id === options.captainId ? { promotedAt: "2026-08-01T00:00:00.000Z" } : null;
      return source
        ? { ...v2PullRequestThread(source), captain, id, activeRunId, providerInstanceId }
        : null;
    });
  const dispatch: Orchestrator.OrchestratorV2Shape["dispatch"] = (command) =>
    Effect.gen(function* () {
      if ("threadId" in command) {
        yield* checkDispatchModeLimit(command, command.threadId, getShell).pipe(
          Effect.mapError(
            (cause) =>
              new Orchestrator.OrchestratorCommandRejectedError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );
      }
      const rejection = options.reject?.(command) ?? null;
      if (rejection !== null)
        return yield* new Orchestrator.OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: rejection,
        });
      yield* Ref.update(commands, (recorded) => [...recorded, command]);
      return { sequence: 1, storedEvents: [] };
    });
  const syncs: number[] = [];
  const dependencies = Layer.mergeAll(
    ServerSettings.layerTest({ sourceControlProviders: { github: !options.disabled } }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: getShell,
      getProjectThreadRecords: ({ threadId }) =>
        getShell(threadId).pipe(Effect.map((shell) => ({ thread: shell }) as never)),
    }),
    Layer.mock(PullRequestService)({
      summary: options.summary ?? (() => Effect.succeed(summary)),
      ...(options.detail && { detail: options.detail }),
    }),
    Layer.mock(PullRequestSyncReactor)({
      requestSync: ({ number }) =>
        Effect.sync(() => {
          syncs.push(number);
        }),
    }),
    Layer.mock(ProjectService.ProjectService)({
      getShell: () => Effect.succeed(Option.fromNullishOr(project)),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      getThreadShell: (id) =>
        getShell(id).pipe(
          Effect.map((shell) => shell && { ...shell, snoozedUntil: options.snoozedUntil ?? null }),
        ),
      dispatch,
    }),
    Layer.succeed(SecureRandom.SecureRandom, testCrypto),
  );
  const handlers = yield* Layer.build(
    PullRequestsToolkitHandlersLive.layer.pipe(
      Layer.provideMerge(PullRequestWatchService.layer),
      Layer.provide(dependencies),
    ),
  );
  const toolkit = yield* Effect.provideContext(PullRequestsToolkit, handlers);
  const call = <Name extends keyof typeof PullRequestsToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = [
      "pull-requests",
      "orchestration",
    ],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      // Failure mode is "error", so a delivered result is always the success shape.
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof PullRequestsToolkit.tools)[Name]>,
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        ...invocation(capabilities),
        ...(options.provider && { providerInstanceId: options.provider }),
      }),
      Effect.provide(dependencies),
    );
  const watches = yield* Effect.provideContext(
    PullRequestWatchService.PullRequestWatchService,
    handlers,
  );
  return { commands, call, syncs, activeRun, provider, watches };
});

describe("pull request toolkit handlers", () => {
  it.effect(
    "links unique URLs to another eligible thread, refreshes existing links and reports invalid inputs",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ thread: makeThread([makeLink(1)]) });
        const threadId = ThreadId.make("target");
        const invalid = [
          "https://github.com/t3tools/t3code/issues/7",
          "https://github.com.evil.example/t3tools/t3code/pull/7",
          "bogus",
        ];
        const result = yield* harness.call("link_pull_requests", {
          threadId,
          urls: [makeLink(1).url, makeLink(2).url, makeLink(2).url + "/files", ...invalid],
        });
        expect(result).toEqual({
          linked: [{ host: "github.com", repository: "t3tools/t3code", numbers: [2] }],
          alreadyLinked: [{ host: "github.com", repository: "t3tools/t3code", numbers: [1] }],
          linkedCount: 1,
          invalidUrls: invalid,
        });
        expect(harness.syncs).toEqual([1]);
        expect(yield* Ref.get(harness.commands)).toMatchObject([
          { type: "thread.pull-request.link", threadId, number: 2 },
        ]);
      }),
  );

  it.effect(
    "keeps unknown and dismissed items out of state-based removal and pages filtered results",
    () =>
      Effect.gen(function* () {
        const closed = makeLink(60, { headBranch: "old" });
        const harness = yield* makeHarness({
          thread: makeThread([
            ...Array.from({ length: 51 }, (_, i) => makeLink(i + 1, { headBranch: "change-" + i })),
            { ...closed, snapshot: { ...closed.snapshot!, state: "closed" } },
            makeLink(61),
            makeLink(62, { source: "stack-dismissed", headBranch: "dismissed" }),
          ]),
        });
        const page = yield* harness.call("list_thread_pull_requests", { states: ["open"] });
        expect(page.pullRequests).toHaveLength(50);
        expect(page.nextCursor).toBe("50");
        const last = yield* harness.call("list_thread_pull_requests", {
          states: ["open"],
          cursor: page.nextCursor!,
        });
        expect(last.pullRequests.map((link) => link.number)).toEqual([51]);
        expect(last.nextCursor).toBeNull();
        const result = yield* harness.call("unlink_pull_requests", {
          states: ["closed", "merged"],
        });
        expect(result).toEqual({
          unlinked: [
            { host: "github.com", repository: "t3tools/t3code", state: "closed", numbers: [60] },
          ],
          unlinkedCount: 1,
          remaining: 52,
        });
        expect(yield* Ref.get(harness.commands)).toMatchObject([
          { type: "thread.pull-request.unlink", number: 60 },
        ]);
      }),
  );

  it.effect(
    "resolves numeric references and refuses disabled, stale and unauthorized operations",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        expect(yield* harness.call("link_pull_request", { number: 7 })).toMatchObject({
          url: makeLink(7).url,
        });
        const disabled = yield* makeHarness({ disabled: true });
        expect(
          yield* disabled.call("watch_pull_request", { number: 3 }).pipe(Effect.flip),
        ).toMatchObject({ code: "capability_denied" });
        expect(
          yield* disabled.call("link_pull_requests", { urls: [makeLink(1).url] }).pipe(Effect.flip),
        ).toMatchObject({ code: "capability_denied" });
        expect(yield* Ref.get(disabled.commands)).toHaveLength(0);
        const inactive = yield* makeHarness({ inactive: true });
        expect(
          yield* inactive.call("link_pull_request", { number: 7 }).pipe(Effect.flip),
        ).toMatchObject({ code: "parent_not_active" });
        expect(
          yield* harness
            .call("list_thread_pull_requests", { threadId: ThreadId.make("another") }, [
              "pull-requests",
            ])
            .pipe(Effect.flip),
        ).toMatchObject({ code: "capability_denied" });
      }),
  );

  it.effect("refuses a credential without the pull-requests capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* harness
        .call("list_thread_pull_requests", {}, ["preview"])
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "McpCapabilityUnavailableError",
        capability: "pull-requests",
        threadId: THREAD_ID,
      });
      expect(yield* Ref.get(harness.commands)).toEqual([]);
    }),
  );

  it.effect("links by URL with source agent on the token's thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("link_pull_request", {
        url: "https://github.com/T3Tools/T3Code/pull/123/files",
      });
      expect(result).toEqual({
        host: "github.com",
        repository: "t3tools/t3code",
        number: 123,
        url: "https://github.com/T3Tools/T3Code/pull/123/files",
        alreadyLinked: false,
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        {
          type: "thread.pull-request.link",
          threadId: THREAD_ID,
          host: "github.com",
          repository: "t3tools/t3code",
          number: 123,
          source: "agent",
        },
      ]);
    }),
  );

  it.effect.each(["pending", "passing", "failing"] as const)(
    "takes a fresh %s rollup and dispatches only its evidence",
    (checksState) =>
      Effect.gen(function* () {
        const fixture = yield* makeHarness({
          detail: (ref, options) => {
            expect(checksState).toBe("passing");
            expect(ref.allowStale).toBe(false);
            expect(options?.bypassCache).toBe(true);
            return Effect.succeed(passingDetail);
          },
          summary: (ref, options) => {
            expect(ref).toMatchObject({
              allowStale: false,
              projectId: PROJECT_ID,
              host: "github.com",
              repository: summary.repository,
            });
            expect(options).toEqual({ recoverTransientFailure: false, bypassCache: true });
            return Effect.succeed({ ...summary, checksState });
          },
        });
        const result = yield* fixture.call("watch_pull_request", {
          url: summary.url,
          until: "merged",
        });
        expect(result.checksState).toBe(checksState);
        if (checksState === "passing") expect(result.next).toContain("already pass");
        expect(yield* Ref.get(fixture.commands)).toMatchObject([
          {
            until: "merged",
            checksPending: checksState === "pending",
            expectedEndedWatch: null,
          },
        ]);
      }),
  );

  it.effect("defaults only an omitted target to the branch PR, including a new unsynced PR", () =>
    Effect.gen(function* () {
      const branch = {
        ...makeThread([makeLink(2)]),
        branch: "feature",
        branchPullRequest: summary,
      };
      const fixture = yield* makeHarness({ thread: branch });
      expect(yield* fixture.call("watch_pull_request", {})).toMatchObject({ number: 9 });
      expect(yield* fixture.call("unwatch_pull_request", {})).toMatchObject({
        number: 9,
        watching: false,
      });
      expect(
        yield* fixture
          .call("watch_pull_request", { repository: summary.repository })
          .pipe(Effect.flip),
      ).toMatchObject({ _tag: "PullRequestTargetIncompleteError" });
      expect(yield* Ref.get(fixture.commands)).toMatchObject([
        { number: 9, watching: true },
        { number: 9, watching: false },
      ]);

      const opened = makeLink(9, { source: "created" });
      const fresh = yield* makeHarness({ thread: { ...makeThread([opened]), branch: "feature" } });
      expect(yield* fresh.call("watch_pull_request", {})).toMatchObject({ number: 9 });
      for (const link of [
        makeLink(2),
        opened,
        makeLink(9, { source: "created", headBranch: "feature" }),
      ]) {
        const other = yield* makeHarness({ thread: { ...makeThread([link]), branch: "other" } });
        expect(yield* other.call("watch_pull_request", {}).pipe(Effect.flip)).toMatchObject({
          _tag: "PullRequestBranchHasNoneError",
        });
        expect(yield* Ref.get(other.commands)).toEqual([]);
      }
    }),
  );

  it.effect.each([
    "started",
    "target",
    "cancelled",
    "changed-provider",
    "revoked",
    "timeout",
    "unrelated",
  ] as const)("checks a Claude continuation before the first link (%s)", (mode) =>
    Effect.gen(function* () {
      const callerRead = yield* Deferred.make<void>();
      const fixture = yield* makeHarness({
        inactive: true,
        callerRead,
        provider: ProviderInstanceId.make("claude"),
      });
      const wakes = yield* ProviderContinuationRequests.ProviderContinuationRequests;
      yield* wakes.offer({
        threadId: mode === "unrelated" ? ThreadId.make("other") : THREAD_ID,
        driver: ProviderDriverKind.make("claude"),
        providerThreadId: ProviderThreadId.make("provider:claude"),
        detail: null,
      });
      const operation = yield* fixture
        .call("link_pull_request", {
          url: summary.url,
          ...(mode === "target" && { threadId: ThreadId.make("target") }),
        })
        .pipe(
          Effect.provideService(
            McpInvocationContext.credentialIsCurrent,
            Effect.succeed(mode !== "revoked"),
          ),
          Effect.result,
          Effect.forkChild,
        );
      yield* Deferred.await(callerRead);
      yield* TestClock.adjust("1 millis");
      if (mode !== "unrelated") {
        expect(operation.pollUnsafe()).toBeUndefined();
        if (mode === "timeout") yield* TestClock.adjust("60 seconds");
        else {
          const offered = yield* wakes.take;
          const started = wakes.track!(THREAD_ID);
          offered.settle();
          yield* TestClock.adjust("1 millis");
          expect(operation.pollUnsafe()).toBeUndefined();
          if (mode === "changed-provider")
            yield* Ref.set(fixture.provider, ProviderInstanceId.make("codex"));
          if (mode !== "cancelled") yield* Ref.set(fixture.activeRun, RunId.make("run:native"));
          started();
        }
      }
      const result = yield* Fiber.join(operation);
      if (mode === "started" || mode === "target") {
        expect(result._tag).toBe("Success");
        expect(yield* Ref.get(fixture.commands)).toHaveLength(1);
      } else {
        expect(result).toMatchObject({ _tag: "Failure", failure: { code: "parent_not_active" } });
        expect(yield* Ref.get(fixture.commands)).toEqual([]);
      }
    }).pipe(Effect.provide(ProviderContinuationRequests.layer)),
  );

  it.effect.each([undefined, ThreadId.make("target")])(
    "rejects an old watch after Stop and a new turn even on the same provider (%s)",
    (threadId) =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const fixture = yield* makeHarness({
          summary: () =>
            Deferred.succeed(reading, undefined).pipe(
              Effect.andThen(Deferred.await(resume)),
              Effect.as(summary),
            ),
        });
        const watch = yield* fixture
          .call("watch_pull_request", { url: summary.url, ...(threadId ? { threadId } : {}) })
          .pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(reading);
        yield* Ref.set(fixture.activeRun, null);
        yield* Ref.set(fixture.activeRun, RunId.make("run:replacement"));
        yield* Deferred.succeed(resume, undefined);
        expect(yield* Fiber.join(watch)).toMatchObject({ _tag: "PullRequestWatchFailedError" });
        expect(yield* Ref.get(fixture.commands)).toEqual([]);
        yield* fixture.call("watch_pull_request", {
          url: summary.url,
          ...(threadId ? { threadId } : {}),
        });
        expect(yield* Ref.get(fixture.commands)).toHaveLength(1);
      }),
  );

  it.effect.each([
    "held",
    "unavailable",
    "truncated",
    "unreported",
    "approval",
    "running",
    "failing",
    "closed",
  ] as const)("checks an optimistic rollup against fresh workflow evidence (%s)", (kind) =>
    Effect.gen(function* () {
      const fixture = yield* makeHarness({
        summary: () => Effect.succeed({ ...summary, checksState: "passing" }),
        detail: () => {
          if (kind === "unavailable")
            return Effect.fail(
              new PullRequestOperationError({ operation: "detail", detail: "offline" }),
            );
          if (kind === "closed") return Effect.succeed({ ...passingDetail, state: "closed" });
          if (kind === "unreported") return Effect.succeed({ ...passingDetail, checks: [] });
          if (kind === "approval")
            return Effect.succeed({ ...passingDetail, workflowApprovalsRequired: 1 });
          return Effect.succeed({
            ...passingDetail,
            checks: [
              passing,
              {
                ...passing,
                name: "release",
                status:
                  kind === "held"
                    ? "action-required"
                    : kind === "running"
                      ? "pending"
                      : kind === "failing"
                        ? "failure"
                        : "success",
                placeholder: kind === "truncated",
              },
            ],
          });
        },
      });
      const result = yield* fixture.call("watch_pull_request", { url: summary.url });
      if (kind === "closed") {
        expect(result).toMatchObject({ watching: false, state: "closed" });
        expect(yield* Ref.get(fixture.commands)).toEqual([]);
        return;
      }
      expect(result.next).toBeUndefined();
      expect(result.checksState).toBe(
        kind === "failing"
          ? "failing"
          : kind === "unavailable" || kind === "unreported"
            ? undefined
            : "pending",
      );
      const [command] = yield* Ref.get(fixture.commands);
      expect(command).toMatchObject({ watching: true });
      if (kind === "unavailable" || kind === "unreported")
        expect(command).not.toHaveProperty("checksPending");
      else expect(command).toMatchObject({ checksPending: kind !== "failing" });
    }),
  );

  it.effect.each([true, false])(
    "uses the caller's lineage when linking across threads (child caller %s)",
    (childCaller) =>
      Effect.gen(function* () {
        const targetId = ThreadId.make("target");
        const parentId = childCaller ? targetId : THREAD_ID;
        const child = {
          ...makeThread([]),
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent" as const,
          },
        };
        const fixture = yield* makeHarness(
          childCaller ? { thread: child, target: makeThread([]) } : { target: child },
        );
        const link = yield* fixture.call("link_pull_request", {
          threadId: targetId,
          url: summary.url,
        });
        if (childCaller) expect(link.next).toContain("PR <full URL>");
        else expect(link.next).toBeUndefined();
        const bulk = yield* fixture.call("link_pull_requests", {
          threadId: targetId,
          urls: [summary.url],
        });
        expect(bulk.next).toBe(link.next);
      }),
  );

  it.effect("a toolkit stop supersedes a service start still resolving the same PR", () =>
    Effect.gen(function* () {
      const resolving = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const fixture = yield* makeHarness();
      const caller = v2PullRequestThread(makeThread([]));
      const start = yield* fixture.watches
        .setWatching(
          Effect.gen(function* () {
            yield* Deferred.succeed(resolving, undefined);
            yield* Deferred.await(resume);
            return {
              caller,
              thread: caller,
              guard: provideDispatchModeLimit(invocation([]), caller),
              target: {
                host: "github.com",
                repository: summary.repository,
                number: summary.number,
                url: summary.url,
              },
              confirmBranch: false,
              watching: true,
            };
          }),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(resolving);
      yield* fixture.call("unwatch_pull_request", { url: summary.url });
      yield* fixture.call("watch_pull_request", {
        threadId: ThreadId.make("other"),
        url: summary.url,
      });
      yield* Deferred.succeed(resume, undefined);
      expect(yield* Fiber.join(start)).toMatchObject({ watching: false, wasWatching: false });
      expect(yield* Ref.get(fixture.commands)).toMatchObject([
        { threadId: THREAD_ID, watching: false },
        { threadId: "other", watching: true },
      ]);
    }),
  );

  it.effect("a later unwatch wins even if the first summary is still in flight", () =>
    Effect.gen(function* () {
      const reading = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const fixture = yield* makeHarness({
        summary: () =>
          Deferred.succeed(reading, undefined).pipe(
            Effect.andThen(Deferred.await(resume)),
            Effect.as(summary),
          ),
      });
      const start = yield* fixture
        .call("watch_pull_request", { url: summary.url })
        .pipe(Effect.forkChild);
      yield* Deferred.await(reading);
      yield* fixture.call("unwatch_pull_request", { url: summary.url });
      yield* Deferred.succeed(resume, undefined);
      expect((yield* Fiber.join(start)).watching).toBe(false);
      expect(yield* Ref.get(fixture.commands)).toMatchObject([{ watching: false }]);
    }),
  );

  it.effect(
    "closed PRs return immediately, transient errors leave the first check to the reactor",
    () =>
      Effect.gen(function* () {
        const closed = yield* makeHarness({
          summary: () => Effect.succeed({ ...summary, state: "closed" }),
        });
        expect(yield* closed.call("watch_pull_request", { url: summary.url })).toMatchObject({
          state: "closed",
          watching: false,
        });
        expect(yield* Ref.get(closed.commands)).toHaveLength(0);
        const retry = yield* makeHarness({
          summary: () =>
            Effect.fail(new PullRequestOperationError({ operation: "summary", detail: "offline" })),
        });
        yield* retry.call("watch_pull_request", { url: summary.url });
        const [command] = yield* Ref.get(retry.commands);
        expect(command).toMatchObject({ watching: true });
        expect(command).not.toHaveProperty("checksPending");
      }),
  );

  it.effect("explains that stopping a watch leaves the thread snoozed", () =>
    Effect.gen(function* () {
      const snoozedUntil = "2099-11-12T13:14:15.000Z";
      const fixture = yield* makeHarness({ snoozedUntil: DateTime.makeUnsafe(snoozedUntil) });
      expect(yield* fixture.call("unwatch_pull_request", { url: summary.url })).toMatchObject({
        snoozedUntil,
        next: expect.stringContaining(snoozedUntil),
      });
    }),
  );

  it.effect("watching an unlinked pull request links it first", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("watch_pull_request", {
        url: "https://github.com/t3tools/t3code/pull/9",
      });
      // The harness thread never changes, so the result reports what it still holds.
      expect(result).toMatchObject({ number: 9, watching: false, wasWatching: false });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        {
          type: "thread.pull-request.watch",
          number: 9,
          watching: true,
          link: { url: "https://github.com/t3tools/t3code/pull/9", source: "agent" },
        },
      ]);
    }),
  );

  it.effect("refuses to watch a merged pull request and stops an existing watch", () =>
    Effect.gen(function* () {
      const watch = {
        startedAt: "2026-08-20T00:00:00.000Z",
        headSha: null,
        failedChecks: [],
        passed: false,
        remarksThrough: "2026-08-20T00:00:00.000Z",
        remarkIds: [],
        conflicting: false,
        wakes: 0,
      };
      const merged = makeLink(1, { headBranch: "done" });
      const harness = yield* makeHarness({
        thread: makeThread([
          { ...merged, snapshot: merged.snapshot && { ...merged.snapshot, state: "merged" } },
          makeLink(2, { headBranch: "idle" }),
          makeLink(3, { headBranch: "watched", watch }),
        ]),
      });
      const ended = yield* harness.call("watch_pull_request", {
        repository: "t3tools/t3code",
        number: 1,
      });
      expect(ended).toMatchObject({
        watching: false,
        state: "merged",
        next: expect.stringContaining("already merged"),
      });
      expect(
        yield* harness.call("unwatch_pull_request", { repository: "t3tools/t3code", number: 3 }),
      ).toMatchObject({ wasWatching: true });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.watch", number: 3, watching: false },
      ]);
    }),
  );

  it.effect("links by repository and number, defaulting the host to the project's", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("link_pull_request", {
        repository: "T3Tools/Other",
        number: 7,
      });
      expect(result).toEqual({
        host: "github.com",
        repository: "t3tools/other",
        number: 7,
        url: "https://github.com/t3tools/other/pull/7",
        alreadyLinked: false,
      });
    }),
  );

  it.effect("builds the URL in the project host's own shape", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        project: makeProject({
          canonicalKey: "gitlab.com/group/sub/project",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "git@gitlab.com:group/sub/project.git",
          },
          provider: "gitlab",
          displayName: "group/sub/project",
        }),
      });
      const result = yield* harness.call("link_pull_request", {
        repository: "group/sub/project",
        number: 42,
      });
      expect(result.url).toBe("https://gitlab.com/group/sub/project/-/merge_requests/42");
      expect(result.host).toBe("gitlab.com");
    }),
  );

  it.effect("links a numeric Forgejo reference with its remote's web origin and mount path", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        project: makeProject({
          canonicalKey: "forge.example/git/owner/repo",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "http://forge.example:3000/git/owner/repo.git",
          },
          provider: "forgejo",
          displayName: "git/owner/repo",
        }),
      });
      const result = yield* harness.call("link_pull_request", {
        repository: "git/owner/repo",
        number: 42,
      });
      expect(result).toEqual({
        host: "forge.example:3000",
        repository: "git/owner/repo",
        number: 42,
        url: "http://forge.example:3000/git/owner/repo/pulls/42",
        alreadyLinked: false,
      });
      const other = yield* harness.call("link_pull_request", {
        host: "other.example",
        repository: "owner/repo",
        number: 42,
      });
      expect(other.url).toBe("https://other.example/owner/repo/pull/42");
    }),
  );

  it.effect("rejects a target that names neither a URL nor repository and number", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* harness
        .call("link_pull_request", { repository: "x/y" })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "PullRequestTargetIncompleteError" });
      const unknown = yield* harness
        .call("link_pull_request", {
          url: "https://github.com/t3tools/t3code/issues/1?token=private-value",
        })
        .pipe(Effect.flip);
      expect(unknown).toMatchObject({ _tag: "PullRequestUrlInvalidError" });
      expect(unknown.message).not.toContain("private-value");
      expect(yield* Ref.get(harness.commands)).toEqual([]);
    }),
  );

  it.effect("treats a duplicate link as alreadyLinked rather than an error", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([makeLink(123)]),
        reject: (command) =>
          command.type === "thread.pull-request.link" ? "already linked" : null,
      });
      const result = yield* harness.call("link_pull_request", {
        url: "https://github.com/t3tools/t3code/pull/123",
      });
      expect(result.alreadyLinked).toBe(true);
    }),
  );

  it.effect("unlinks a linked pull request and reports a missing one as wasLinked=false", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([makeLink(5)]),
        reject: (command) =>
          command.type === "thread.pull-request.unlink" && command.number !== 5
            ? "not linked"
            : null,
      });
      const linked = yield* harness.call("unlink_pull_request", {
        repository: "t3tools/t3code",
        number: 5,
      });
      expect(linked).toMatchObject({
        next: expect.stringContaining("settleThread:false"),
        host: "github.com",
        repository: "t3tools/t3code",
        number: 5,
        wasLinked: true,
      });
      const missing = yield* harness.call("unlink_pull_request", {
        url: "https://github.com/t3tools/t3code/pull/9",
      });
      expect(missing.wasLinked).toBe(false);
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.unlink", number: 5 },
      ]);
    }),
  );

  it("reports an older Forgejo link's HTTP port when listing thread links", () => {
    const result = listThreadPullRequests(
      makeThread([
        makeLink(42, {
          host: "forge.example",
          url: "http://forge.example:3000/t3tools/t3code/pulls/42",
        }),
      ]),
    );
    expect(result.pullRequests[0]?.host).toBe("forge.example:3000");
  });

  it.effect("fails cleanly when the token's thread no longer exists", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ thread: null });
      const error = yield* harness.call("list_thread_pull_requests", {}).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "PullRequestThreadNotFoundError", threadId: THREAD_ID });
    }),
  );

  it.effect("lists visible links with host state and derived chain order", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([
          makeLink(3, { headBranch: "feat-c", baseBranch: "feat-b", source: "agent" }),
          makeLink(1, { headBranch: "feat-a", baseBranch: "main", source: "created" }),
          makeLink(2, { headBranch: "feat-b", baseBranch: "feat-a", source: "agent" }),
          makeLink(9, { source: "stack-dismissed" }),
          makeLink(10),
        ]),
      });
      const result = yield* harness.call("list_thread_pull_requests", {});
      expect(result.pullRequests.map((entry) => entry.number)).toEqual([3, 1, 2, 10]);
      expect(result.pullRequests[0]).toEqual({
        host: "github.com",
        repository: "t3tools/t3code",
        number: 3,
        url: "https://github.com/t3tools/t3code/pull/3",
        source: "agent",
        watching: false,
        state: "open",
        title: "PR 3",
        headBranch: "feat-c",
        baseBranch: "feat-b",
        isDraft: false,
        stack: { kind: "derived", position: 3, size: 3 },
      });
      expect(result.pullRequests[3]).toMatchObject({
        number: 10,
        state: null,
        title: null,
        headBranch: null,
        stack: null,
      });
      expect(result.chains).toEqual([
        { kind: "derived", numbers: [1, 2, 3] },
        { kind: "derived", numbers: [10] },
      ]);
    }),
  );
});

describe("listThreadPullRequests", () => {
  it("reports a native stack position for each member", () => {
    const stack = {
      kind: "native" as const,
      id: "stack-1",
      number: 1,
      url: "https://github.com/t3tools/t3code/stack/1",
      base: "main",
      layers: [
        { number: 1, headBranch: "a", state: "open" as const },
        { number: 2, headBranch: "b", state: "open" as const },
      ],
    };
    const result = listThreadPullRequests({
      pullRequests: [
        makeLink(2, { stack, source: "stack" }),
        makeLink(1, { stack, source: "created" }),
      ],
    });
    expect(result.pullRequests.map((entry) => [entry.number, entry.stack])).toEqual([
      [2, { kind: "native", position: 2, size: 2 }],
      [1, { kind: "native", position: 1, size: 2 }],
    ]);
    expect(result.chains).toEqual([{ kind: "native", numbers: [1, 2] }]);
  });
});

it("keeps failure diagnostics as the cause rather than exposing them in the tool message", () => {
  const cause = new Error("database internals");
  const failure = new PullRequestLinkFailedError({ cause });
  expect(failure.message).toBe("Could not link the pull request.");
  expect(failure.cause).toBe(cause);
});

it.effect("starts a watch from a stale closed snapshot so the host can confirm reopening", () =>
  Effect.gen(function* () {
    const link = makeLink(7, { headBranch: "feature" });
    const fixture = yield* makeHarness({
      thread: makeThread([{ ...link, snapshot: { ...link.snapshot!, state: "closed" } }]),
    });
    yield* fixture.call("watch_pull_request", { repository: "t3tools/t3code", number: 7 });
    expect((yield* Ref.get(fixture.commands))[0]).toMatchObject({
      type: "thread.pull-request.watch",
      watching: true,
    });
  }),
);

it.effect("a direct worker of a captain can start and stop its own PR watches", () =>
  Effect.gen(function* () {
    const parent = ThreadId.make("captain");
    const fixture = yield* makeHarness({
      captainId: parent,
      thread: {
        ...makeThread([makeLink(7, { headBranch: "feature" })]),
        lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent: "subagent" },
      },
    });
    const pr = { repository: "t3tools/t3code", number: 7 };
    yield* fixture.call("watch_pull_request", pr);
    yield* fixture.call("unwatch_pull_request", pr);
    const watches = (yield* Ref.get(fixture.commands)).filter(
      (command) => command.type === "thread.pull-request.watch",
    );
    expect(watches).toMatchObject([
      { threadId: THREAD_ID, watching: true },
      { threadId: THREAD_ID, watching: false },
    ]);
    const link = yield* fixture.call("link_pull_request", { url: summary.url });
    expect(link.next).toContain("PR <full URL>");
  }),
);

it.effect("subagents report to their parent instead of starting a watch", () =>
  Effect.gen(function* () {
    const fixture = yield* makeHarness({
      thread: {
        ...makeThread([]),
        lineage: {
          rootThreadId: ThreadId.make("parent"),
          parentThreadId: ThreadId.make("parent"),
          relationshipToParent: "subagent",
        },
      },
    });
    const error = yield* fixture
      .call("watch_pull_request", { repository: "t3tools/t3code", number: 7 })
      .pipe(Effect.flip);
    expect(error).toMatchObject({ _tag: "PullRequestWatchFromSubagentError" });
    expect(yield* Ref.get(fixture.commands)).toEqual([]);
    yield* fixture.call("unwatch_pull_request", { repository: "t3tools/t3code", number: 7 });
    const link = yield* fixture.call("link_pull_request", { url: summary.url });
    expect(link.next).toContain("PR <full URL>, head <SHA>");
    const links = yield* fixture.call("link_pull_requests", { urls: [summary.url] });
    expect(links.next).toBe(link.next);
  }),
);
