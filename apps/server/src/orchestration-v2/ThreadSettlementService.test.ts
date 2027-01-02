import { assert, describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  EventId,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
  type PullRequestSummary,
  type ThreadPullRequestLink,
  type ServerSettings as ContractServerSettings,
  type ServerSettingsPatch,
  GitManagerError,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as GitManager from "../git/GitManager.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadSettlementService from "./ThreadSettlementService.ts";
import * as PendingScripts from "./PendingSettleScripts.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";

const NOW_MS = Date.parse("2026-06-10T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;

function at(offsetMs: number): DateTime.Utc {
  return DateTime.makeUnsafe(NOW_MS + offsetMs);
}

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: at(-30 * DAY_MS),
    updatedAt: at(-10 * DAY_MS),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

describe("isAutoSettlementCandidate", () => {
  it("leaves an unseen blocked action open unless its result goes to a parent", () => {
    const blocked = { ...shell(), hasUnseenPermissionDenial: true };
    expect(ThreadSettlementService.isAutoSettlementCandidate(blocked, NOW_MS)).toBe(false);
    const parentThreadId = ThreadId.make("parent");
    const delegated = {
      ...blocked,
      lineage: {
        parentThreadId,
        rootThreadId: parentThreadId,
        relationshipToParent: "subagent" as const,
      },
    };
    expect(ThreadSettlementService.isAutoSettlementCandidate(delegated, NOW_MS)).toBe(true);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        { ...blocked, hasUnseenPermissionDenial: false },
        NOW_MS,
      ),
    ).toBe(true);
  });

  it("excludes overridden, pinned, blocked, and working threads", () => {
    expect(ThreadSettlementService.isAutoSettlementCandidate(shell(), NOW_MS)).toBe(true);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(shell({ archivedAt: at(-1) }), NOW_MS),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ settledOverride: "settled" }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ settledOverride: "active" }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(shell({ pinnedAt: at(-1) }), NOW_MS),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ autoSettleDisabledAt: at(-1) }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ activityRunStatus: "running" }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({
          pendingRuntimeRequest: { kind: "approval" } as never,
        }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ pendingBackgroundTasks: [{ taskId: "review", kind: "subagent" }] }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ pendingBackgroundTasks: [{ taskId: "tests", kind: "command", awaited: true }] }),
        NOW_MS,
      ),
    ).toBe(false);
  });

  it("settles a stale thread that only left a dev server running", () => {
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ pendingBackgroundTasks: [{ taskId: "dev", kind: "command" }] }),
        NOW_MS,
      ),
    ).toBe(true);
  });

  it("keeps snoozed threads parked through completion and wakes on fresh errors", () => {
    const snoozed = shell({
      snoozedUntil: at(60 * 60 * 1_000),
      snoozedAt: at(-60 * 60 * 1_000),
    });
    expect(ThreadSettlementService.isAutoSettlementCandidate(snoozed, NOW_MS)).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ ...snoozed, status: "failed", latestRunCompletedAt: at(-30 * 60 * 1_000) }),
        NOW_MS,
      ),
    ).toBe(true);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ ...snoozed, status: "completed", latestRunCompletedAt: at(-30 * 60 * 1_000) }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ ...snoozed, status: "failed", latestRunCompletedAt: at(-2 * 60 * 60 * 1_000) }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ ...snoozed, status: "failed", latestRunCompletedAt: snoozed.snoozedAt }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ ...snoozed, status: "failed", latestRunCompletedAt: null }),
        NOW_MS,
      ),
    ).toBe(false);
    // Expired snooze is no longer a park.
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ ...snoozed, snoozedUntil: at(-1) }),
        NOW_MS,
      ),
    ).toBe(true);
  });
});

describe("threadHasQueuedTurnStart", () => {
  it("holds a fresh unadopted user message inside the grace window only", () => {
    const fresh = shell({ latestUserMessageAt: at(-1_000) });
    expect(ThreadSettlementService.threadHasQueuedTurnStart(fresh, NOW_MS)).toBe(true);
    // Adoption stamps the run with the message time, clearing the hold.
    expect(
      ThreadSettlementService.threadHasQueuedTurnStart(
        shell({
          latestUserMessageAt: at(-1_000),
          latestRunId: "run-1" as never,
          latestRunRequestedAt: at(-500),
        }),
        NOW_MS,
      ),
    ).toBe(false);
    // Outside the grace window the stale message no longer blocks.
    expect(
      ThreadSettlementService.threadHasQueuedTurnStart(
        shell({ latestUserMessageAt: at(-ThreadSettlementService.QUEUED_TURN_START_GRACE_MS - 1) }),
        NOW_MS,
      ),
    ).toBe(false);
    // Client clocks ahead of the server must not extend the hold.
    expect(
      ThreadSettlementService.threadHasQueuedTurnStart(
        shell({ latestUserMessageAt: at(ThreadSettlementService.QUEUED_TURN_START_GRACE_MS + 1) }),
        NOW_MS,
      ),
    ).toBe(false);
    // A failed start clears the hold immediately.
    expect(
      ThreadSettlementService.threadHasQueuedTurnStart(
        shell({ latestUserMessageAt: at(-1_000), status: "failed" }),
        NOW_MS,
      ),
    ).toBe(false);
  });
});

describe("resolveAutoSettlementAt", () => {
  it("uses the latest activity time when the inactivity window elapses", () => {
    const idle = shell({
      latestUserMessageAt: at(-4 * DAY_MS),
      latestRunRequestedAt: at(-4 * DAY_MS),
      latestRunStartedAt: at(-4 * DAY_MS),
      latestRunCompletedAt: at(-3 * DAY_MS),
    });
    const input = {
      thread: idle,
      pullRequest: null,
      nowMs: NOW_MS,
      autoSettleAfterDays: 2,
      autoSettleOnMerge: true,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toEqual(at(-3 * DAY_MS));
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({ ...input, autoSettleAfterDays: 5 }),
    ).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({ ...input, autoSettleAfterDays: null }),
    ).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({ ...input, thread: shell() }),
    ).toBeNull();
  });

  it("keeps threads with a pull request out of inactivity settlement when asked", () => {
    const idle = shell({
      latestUserMessageAt: at(-4 * DAY_MS),
      latestRunCompletedAt: at(-3 * DAY_MS),
    });
    const input = {
      thread: idle,
      pullRequest: {
        state: "closed" as const,
        mergedAt: null,
        closedAt: DateTime.formatIso(at(-5 * DAY_MS)),
      },
      nowMs: NOW_MS,
      autoSettleAfterDays: 2,
      autoSettleOnMerge: false,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).not.toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        pullRequest: {
          state: "merged" as const,
          mergedAt: DateTime.formatIso(at(-5 * DAY_MS)),
          closedAt: null,
        },
        autoSettleKeepPullRequests: true,
      }),
    ).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        pullRequest: null,
        autoSettleKeepPullRequests: true,
      }),
    ).toEqual(at(-3 * DAY_MS));
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        thread: { ...idle, branchPullRequest: { number: 7, url: "https://github.com/o/r/pull/7" } },
        pullRequest: null,
        autoSettleKeepPullRequests: true,
      } as never),
    ).toBeNull();
  });

  it("never auto-settles a captain for inactivity or a terminal pull request", () => {
    const ordinary = shell({ latestUserMessageAt: at(-10 * DAY_MS) });
    const terminalAt = DateTime.formatIso(at(-DAY_MS));
    const captain = { ...ordinary, captain: { promotedAt: DateTime.formatIso(at(-9 * DAY_MS)) } };
    for (const pullRequest of [
      null,
      { state: "merged" as const, mergedAt: terminalAt },
      { state: "closed" as const, closedAt: terminalAt },
    ]) {
      const input = {
        pullRequest,
        nowMs: NOW_MS,
        autoSettleAfterDays: pullRequest ? null : 7,
        autoSettleOnMerge: true,
      };
      expect(
        ThreadSettlementService.resolveAutoSettlementAt({ ...input, thread: ordinary }),
      ).not.toBeNull();
      expect(
        ThreadSettlementService.resolveAutoSettlementAt({ ...input, thread: captain }),
      ).toBeNull();
    }
  });

  it("settles on merge only after the user's last action and preserves the activity time", () => {
    const thread = shell({
      latestUserMessageAt: at(-2 * 60 * 60 * 1_000),
      latestRunCompletedAt: at(-90 * 60 * 1_000),
    });
    const input = {
      thread,
      pullRequest: {
        state: "merged" as const,
        mergedAt: DateTime.formatIso(at(-60 * 60 * 1_000)),
      },
      nowMs: NOW_MS,
      autoSettleAfterDays: null,
      autoSettleOnMerge: true,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toEqual(at(-90 * 60 * 1_000));
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({ ...input, autoSettleOnMerge: false }),
    ).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        pullRequest: { state: "merged", mergedAt: DateTime.formatIso(at(-3 * 60 * 60 * 1_000)) },
      }),
    ).toBeNull();
    // A thread without messages still has a stable timestamp when its PR closes.
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        thread: shell(),
        pullRequest: { state: "closed", closedAt: DateTime.formatIso(at(-1)) },
        autoSettleOnMerge: false,
      }),
    ).toEqual(shell().createdAt);
  });

  it("keeps a multi-PR thread active until every linked PR is terminal", () => {
    const link = (
      number: number,
      state: "open" | "merged" | "closed" | null,
    ): ThreadPullRequestLink => ({
      host: "github.com",
      repository: "owner/repo",
      number,
      url: `https://github.com/owner/repo/pull/${number}`,
      source: "manual",
      linkedAt: DateTime.formatIso(at(-40 * DAY_MS)),
      stack: null,
      snapshot:
        state === null
          ? null
          : {
              state,
              title: "Change",
              headBranch: `feature-${number}`,
              baseBranch: "main",
              isDraft: false,
              updatedAt: DateTime.formatIso(at(-1)),
              syncedAt: DateTime.formatIso(at(-1)),
              mergedAt: state === "merged" ? DateTime.formatIso(at(-1)) : null,
              closedAt: state === "closed" ? DateTime.formatIso(at(-1)) : null,
            },
    });
    const merged = { ...link(1, "merged"), source: "agent" as const };
    const review = { ...merged, reviewTarget: true as const };
    const settle = (...pullRequests: ThreadPullRequestLink[]) =>
      ThreadSettlementService.resolveAutoSettlementAt({
        thread: shell({ latestUserMessageAt: at(-600_000), pullRequests, worktreePath: "/review" }),
        pullRequest: null,
        nowMs: NOW_MS,
        autoSettleAfterDays: null,
        autoSettleOnMerge: true,
      });
    const withPreference = (pr: ThreadPullRequestLink, value: boolean, enabled = true) =>
      ThreadSettlementService.resolveAutoSettlementAt({
        thread: {
          ...shell({ latestUserMessageAt: at(-600_000), pullRequests: [pr] }),
          settleOnMerge: { "github.com/owner/repo#1": value },
        },
        pullRequest: null,
        nowMs: NOW_MS,
        autoSettleAfterDays: null,
        autoSettleOnMerge: enabled,
      });
    expect(withPreference(review, false)).toBeNull();
    expect(withPreference(merged, true)).toEqual(at(-600_000));
    expect(withPreference(merged, true, false)).toBeNull();
    expect(withPreference(link(2, "merged"), false)).toEqual(at(-600_000));
    expect(withPreference(link(1, "closed"), false)).toEqual(at(-600_000));
    expect(settle(merged)).toBeNull();
    expect(settle(review)).toEqual(at(-600_000));
    expect(
      settle({
        ...review,
        watch: {
          startedAt: DateTime.formatIso(at(-600_000)),
          headSha: null,
          failedChecks: [],
          passed: false,
          remarksThrough: DateTime.formatIso(at(-600_000)),
          remarkIds: [],
          conflicting: false,
          wakes: 0,
        },
      }),
    ).toBeNull();
    expect(settle(review, link(2, "open"))).toBeNull();
    expect(settle({ ...review, linkedAt: DateTime.formatIso(at(0)) })).toBeNull();
    // An unrelated recent merge cannot revive a stale personal PR as a settlement signal.
    const owned = link(2, "merged");
    expect(
      settle(merged, {
        ...owned,
        snapshot: { ...owned.snapshot!, mergedAt: DateTime.formatIso(at(-1_200_000)) },
      }),
    ).toBeNull();
    // A linked stack counts when the thread owns one layer.
    expect(
      settle(merged, {
        ...owned,
        snapshot: {
          ...owned.snapshot!,
          headBranch: "main",
          baseBranch: "trunk",
          mergedAt: DateTime.formatIso(at(-1_200_000)),
        },
      }),
    ).toEqual(at(-600_000));
    for (const state of ["open", null, "closed", "merged"] as const) {
      const result = ThreadSettlementService.resolveAutoSettlementAt({
        thread: shell({
          latestUserMessageAt: at(-30 * DAY_MS),
          pullRequests: [link(1, "merged"), link(2, state)],
        }),
        pullRequest: null,
        nowMs: NOW_MS,
        autoSettleAfterDays: 2,
        autoSettleOnMerge: true,
      });
      expect(result).toEqual(state === "open" || state === null ? null : at(-30 * DAY_MS));
    }
  });

  it("settles inactive threads even when their pull request remains open", () => {
    const input = {
      thread: shell({ latestUserMessageAt: at(-30 * DAY_MS) }),
      pullRequest: { state: "open" as const },
      nowMs: NOW_MS,
      autoSettleAfterDays: 2,
      autoSettleOnMerge: true,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toEqual(at(-30 * DAY_MS));
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({ ...input, autoSettleAfterDays: null }),
    ).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        thread: shell({ latestUserMessageAt: at(-DAY_MS) }),
      }),
    ).toBeNull();
  });
});

const NOW = "2026-08-28T12:00:00.000Z";
const PROJECT_ID = ProjectId.make("settlement-project");
const LINKED_PROJECT_ID = ProjectId.make("linked-settlement-project");

describe("autoSettlementSettingsKey", () => {
  it("distinguishes a project that inherits the threshold from one that disables it", () => {
    const inherits = ThreadSettlementService.autoSettlementSettingsKey({
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: { [PROJECT_ID]: { sidebarAutoSettleOnMerge: true } },
    });
    const never = ThreadSettlementService.autoSettlementSettingsKey({
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: {
        [PROJECT_ID]: { sidebarAutoSettleOnMerge: true, sidebarAutoSettleAfterDays: null },
      },
    });
    assert.notStrictEqual(inherits, never);
  });

  it("ignores project overrides that do not touch settlement", () => {
    const base = ThreadSettlementService.autoSettlementSettingsKey({
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: { [PROJECT_ID]: { sidebarAutoSettleOnMerge: false } },
    });
    const unrelated = ThreadSettlementService.autoSettlementSettingsKey({
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: {
        [LINKED_PROJECT_ID]: { defaultThreadEnvMode: "worktree" },
        [PROJECT_ID]: { sidebarAutoSettleOnMerge: false, defaultAutoPull: true },
      },
    });
    assert.strictEqual(base, unrelated);
  });
});

type AutoSettleCommand = Extract<OrchestrationV2Command, { readonly type: "thread.auto-settle" }>;

const testCrypto = SecureRandom.make((size) => new Uint8Array(size).fill(1));

function makeProject(
  id: ProjectId = PROJECT_ID,
  workspaceRoot = "/workspace/project",
): OrchestrationProjectShell {
  return {
    id,
    title: `Project ${id}`,
    workspaceRoot,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: NOW,
  };
}

function makeThread(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return shell({
    id: ThreadId.make(id),
    projectId: PROJECT_ID,
    title: id,
    createdAt: DateTime.makeUnsafe("2026-08-01T00:00:00.000Z"),
    updatedAt: DateTime.makeUnsafe("2026-08-20T00:00:00.000Z"),
    latestUserMessageAt: DateTime.makeUnsafe("2026-08-20T00:00:00.000Z"),
    ...overrides,
  });
}

function makeSnapshot(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  projects: ReadonlyArray<OrchestrationProjectShell> = [makeProject()],
): OrchestrationV2ShellSnapshot {
  return {
    schemaVersion: 1,
    snapshotSequence: 1,
    projects,
    threads,
    archivedThreads: [],
  };
}

function makePullRequestSummary(input: {
  readonly projectId: ProjectId;
  readonly repository: string;
  readonly number: number;
  readonly state: "open" | "closed" | "merged";
  readonly updatedAt?: string;
}): PullRequestSummary {
  return {
    provider: "github",
    projectId: input.projectId,
    repository: input.repository,
    number: input.number,
    title: "Pull request",
    url: `https://example.test/${input.repository}/pull/${input.number}`,
    state: input.state,
    headBranch: "feature",
    baseBranch: "main",
    updatedAt: input.updatedAt ?? NOW,
  };
}

function makeBranchPullRequest(state: "open" | "closed" | "merged") {
  return {
    number: 42,
    title: "Pull request",
    url: "https://example.test/owner/repository/pull/42",
    baseRef: "main",
    headRef: "feature",
    state,
    repositoryKey: "example.test/owner/repository",
    updatedAt: NOW,
    closedAt: state === "closed" ? NOW : null,
    mergedAt: state === "merged" ? NOW : null,
  } satisfies GitManager.GitBranchPullRequest;
}

interface HarnessOptions {
  readonly snapshot: OrchestrationV2ShellSnapshot;
  readonly settings?: ContractServerSettings;
  readonly branchPullRequest?: GitManager.GitManager["Service"]["branchPullRequest"];
  readonly pullRequestSummary?: PullRequestService.PullRequestService["Service"]["summary"];
  readonly existingWorktreePaths?: ReadonlyArray<string>;
  readonly hasActiveSubprocess?: TerminalManager.TerminalManager["Service"]["hasActiveSubprocess"];
  readonly onDispatch?: (command: AutoSettleCommand) => Effect.Effect<void>;
  /** Threads `getThread` returns when a `thread.settled` event is handled. */
  readonly currentThreads?: ReadonlyArray<OrchestrationV2AppThread>;
  readonly checkoutRoot?: (path: string) => string;
  readonly onOpen?: (
    input: ProjectSetupScriptRunner.ProjectSetupScriptRunnerInput,
  ) => Effect.Effect<void>;
  readonly completion?: (
    threadId: string,
  ) => Effect.Effect<ProjectSetupScriptRunner.ProjectSetupScriptCompletion>;
  readonly unstarted?: ReadonlyArray<PendingScripts.PendingScript>;
}

const makeHarness = Effect.fn("makeThreadSettlementHarness")(function* (options: HarnessOptions) {
  const activation = yield* Deferred.make<void>();
  const snapshots = yield* Ref.make(options.snapshot);
  const snapshotReadCount = yield* Ref.make(0);
  const snapshotReads = yield* Queue.unbounded<number>();
  const candidateReads = yield* Ref.make<ReadonlyArray<string | undefined>>([]);
  const settings = yield* Ref.make(options.settings ?? DEFAULT_SERVER_SETTINGS);
  const settingsChanges = yield* PubSub.unbounded<ContractServerSettings>();
  const mergedPullRequests = yield* PubSub.unbounded<PullRequestService.PullRequestMergeEvent>();
  const commands = yield* Ref.make<ReadonlyArray<AutoSettleCommand>>([]);
  const branchCalls = yield* Ref.make<
    ReadonlyArray<{ readonly cwd: string; readonly branch: string }>
  >([]);
  const summaryCalls = yield* Ref.make<
    ReadonlyArray<{
      readonly projectId: ProjectId;
      readonly repository: string;
      readonly number: number;
    }>
  >([]);
  const summaryRecovery = yield* Ref.make<ReadonlyArray<boolean | undefined>>([]);
  const invalidatedCwds = yield* Ref.make<ReadonlyArray<string>>([]);
  const domainEvents = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const closedIdle = yield* Queue.unbounded<{ readonly threadId: string }>();
  const scriptRuns =
    yield* Queue.unbounded<ProjectSetupScriptRunner.ProjectSetupScriptRunnerInput>();
  const current = new Map(options.currentThreads?.map((thread) => [thread.id, thread]));
  const jobs = new Map(options.unstarted?.map((job) => [job.threadId, job]));
  const delivered = new Set<string>();
  const location = (path: string) => options.checkoutRoot?.(path) ?? path;

  const updateSettings = (patch: ServerSettingsPatch) =>
    Effect.gen(function* () {
      const next = applyServerSettingsPatch(yield* Ref.get(settings), patch);
      yield* Ref.set(settings, next);
      yield* PubSub.publish(settingsChanges, next);
      return next;
    });

  const branchPullRequest: GitManager.GitManager["Service"]["branchPullRequest"] = (input) =>
    Ref.update(branchCalls, (calls) => [...calls, input]).pipe(
      Effect.andThen(options.branchPullRequest?.(input) ?? Effect.succeed(null)),
    );
  const pullRequestSummary: PullRequestService.PullRequestService["Service"]["summary"] = (
    input,
    readOptions,
  ) =>
    Effect.gen(function* () {
      yield* Ref.update(summaryCalls, (calls) => [...calls, input]);
      yield* Ref.update(summaryRecovery, (values) => [
        ...values,
        readOptions?.recoverTransientFailure,
      ]);
      return yield* (
        options.pullRequestSummary?.(input, readOptions) ??
          Effect.succeed(
            makePullRequestSummary({
              ...input,
              state: "open",
            }),
          )
      );
    });

  const dispatch: Orchestrator.OrchestratorV2Shape["dispatch"] = (command) => {
    if (command.type !== "thread.auto-settle") {
      return Effect.die(new Error(`Unexpected command: ${command.type}`));
    }
    return Ref.update(commands, (recorded) => [...recorded, command]).pipe(
      Effect.andThen(options.onDispatch?.(command) ?? Effect.void),
      Effect.as({ sequence: 1, storedEvents: [] }),
    );
  };

  const serverSettings = ServerSettings.ServerSettingsService.of({
    start: Effect.void,
    ready: Effect.void,
    getSettings: Ref.get(settings),
    updateSettings,
    streamChanges: Stream.fromPubSub(settingsChanges),
    subscribeChanges: PubSub.subscribe(settingsChanges).pipe(
      Effect.map((subscription) => Stream.fromSubscription(subscription)),
    ),
  });

  const dependencies = Layer.mergeAll(
    Layer.mock(PendingScripts.PendingSettleScripts)({
      list: Effect.sync(() => [...jobs.values()]),
      acknowledge: (completed) =>
        Effect.sync(() => {
          for (const job of completed) {
            if (jobs.get(job.threadId)?.eventId === job.eventId) jobs.delete(job.threadId);
          }
        }),
      begin: () => () => {},
    }),
    Layer.mock(TaskFolders.TaskFolders)({
      checkoutOwners: (target) =>
        Effect.sync(() => ({
          root: location(target),
          projectUsesPath: false,
          threads: [...current.values()].flatMap((thread) =>
            thread.worktreePath === null ||
            thread.deletedAt !== null ||
            location(thread.worktreePath) !== location(target)
              ? []
              : [
                  {
                    id: thread.id,
                    projectId: thread.projectId,
                    worktreePath: thread.worktreePath,
                    active: thread.archivedAt === null && thread.settledOverride !== "settled",
                  },
                ],
          ),
        })),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      getShell: () =>
        Effect.succeed(
          Option.some({
            ...makeProject(),
            scripts: [
              {
                id: "cleanup",
                name: "Cleanup",
                command: "echo done",
                icon: "build" as const,
                runOnWorktreeCreate: false,
                runOnSettle: true,
              },
            ],
          }),
        ),
      listShells: () => Ref.get(snapshots).pipe(Effect.map((snapshot) => snapshot.projects)),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getShellSnapshot: ({ threadIds } = {}) =>
        Effect.sync(() =>
          makeSnapshot(
            [...current.values()]
              .filter((thread) => threadIds?.includes(thread.id) !== false)
              .map((thread) => makeThread(thread.id, { ...thread, latestUserMessageAt: null })),
          ),
        ),
      getSettlementCandidates: (threadId) =>
        Ref.update(candidateReads, (reads) => [...reads, threadId]).pipe(
          Effect.andThen(Ref.updateAndGet(snapshotReadCount, (count) => count + 1)),
          Effect.tap((count) => Queue.offer(snapshotReads, count)),
          Effect.andThen(Ref.get(snapshots)),
          Effect.map((snapshot) =>
            threadId === undefined
              ? snapshot.threads
              : snapshot.threads.filter((thread) => thread.id === threadId),
          ),
        ),
      getThread: (threadId) => {
        const thread = current.get(threadId);
        return thread
          ? Effect.succeed(thread)
          : Effect.die(new Error(`Unexpected thread read: ${threadId}`));
      },
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      streamDomainEvents: Stream.fromPubSub(domainEvents),
      dispatch,
    }),
    Layer.mock(TerminalManager.TerminalManager)({
      hasActiveSubprocess: options.hasActiveSubprocess ?? (() => Effect.succeed(false)),
      closeOnSettle: (input) => Queue.offer(closedIdle, input).pipe(Effect.asVoid),
    }),
    Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
      runForThread: (input) =>
        Effect.gen(function* () {
          if (options.onOpen) yield* options.onOpen(input);
          if (input.beforeSettleWrite && !(yield* input.beforeSettleWrite))
            return { status: "no-script", deferred: true } as const;
          yield* Queue.offer(scriptRuns, input);
          return {
            status: "started",
            terminalId: "fixture",
            cwd: input.worktreePath,
            async: true,
            scriptId: "cleanup",
            scriptName: "Cleanup",
            scriptCommand: "echo done",
            completion:
              options.completion?.(input.threadId) ??
              Effect.succeed({ exitCode: 0, durationMs: 1 }),
          } as const;
        }),
    }),
    Layer.mock(GitManager.GitManager)({
      branchPullRequest,
      invalidateStatus: (cwd) => Ref.update(invalidatedCwds, (cwds) => [...cwds, cwd]),
    }),
    Layer.mock(PullRequestService.PullRequestService)({
      summary: pullRequestSummary,
      subscribeMerges: PubSub.subscribe(mergedPullRequests).pipe(
        Effect.map((subscription) => Stream.fromSubscription(subscription)),
      ),
    }),
    Layer.succeed(ServerSettings.ServerSettingsService, serverSettings),
    Layer.succeed(ServerActivation.ServerActivation, Deferred.await(activation)),
    Layer.succeed(SecureRandom.SecureRandom, testCrypto),
    FileSystem.layerNoop({
      exists: (path) => Effect.succeed(options.existingWorktreePaths?.includes(path) ?? false),
    }),
  );

  return {
    activation,
    snapshots,
    snapshotReadCount,
    snapshotReads,
    candidateReads,
    commands,
    branchCalls,
    summaryCalls,
    summaryRecovery,
    invalidatedCwds,
    closedIdle,
    scriptRuns,
    jobs,
    current,
    publishEvent: (event: OrchestrationV2DomainEvent) =>
      Effect.gen(function* () {
        if (
          event.type === "thread.settled" &&
          event.payload.worktreePath !== null &&
          event.payload.settledAt !== null &&
          !delivered.has(event.id)
        ) {
          delivered.add(event.id);
          jobs.set(event.threadId, {
            eventId: event.id,
            threadId: event.threadId,
            projectId: event.payload.projectId,
            worktreePath: event.payload.worktreePath,
            settledAt: DateTime.formatIso(event.payload.settledAt),
          });
        }
        return yield* PubSub.publish(domainEvents, event);
      }),
    updateSettings,
    publishMerge: PubSub.publish(mergedPullRequests, {
      projectId: PROJECT_ID,
      repository: "owner/repository",
      number: 42,
      mergedAt: NOW,
    }),
    layer: ThreadSettlementService.layer.pipe(Layer.provide(dependencies)),
  };
});

const startHarness = Effect.fn("startThreadSettlementHarness")(function* (
  reactor: ThreadSettlementService.ThreadSettlementServiceV2["Service"],
  activation: Deferred.Deferred<void>,
  snapshotReads: Queue.Queue<number>,
) {
  yield* reactor.start();
  yield* Deferred.succeed(activation, undefined);
  yield* Queue.take(snapshotReads);
  yield* reactor.drain;
});

describe("ThreadSettlementServiceV2 worker", () => {
  it.effect(
    "settles delivered workers even with ordinary auto-settlement off, sparing moved and busy threads",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(NOW));
          const captain = makeThread("captain", { captain: { promotedAt: NOW } });
          const worker = makeThread("delivered", {
            lineage: {
              parentThreadId: captain.id,
              rootThreadId: captain.id,
              relationshipToParent: "subagent",
            },
          });
          const moved = {
            ...worker,
            id: ThreadId.make("moved"),
            takenOver: { at: NOW, lineage: captain.lineage },
          };
          const fixture = yield* makeHarness({
            settings: {
              ...DEFAULT_SERVER_SETTINGS,
              sidebarAutoSettleAfterDays: null,
              sidebarAutoSettleOnMerge: false,
            },
            snapshot: makeSnapshot([
              captain,
              worker,
              moved,
              {
                ...worker,
                id: ThreadId.make("busy"),
                pendingBackgroundTasks: [{ taskId: "test", kind: "subagent" }],
              },
              { ...worker, id: ThreadId.make("pinned"), pinnedAt: worker.createdAt },
              { ...worker, id: ThreadId.make("terminal") },
            ]),
            hasActiveSubprocess: ({ threadId }) => Effect.succeed(threadId === "terminal"),
          });
          yield* Effect.gen(function* () {
            const reactor = yield* ThreadSettlementService.ThreadSettlementServiceV2;
            yield* startHarness(reactor, fixture.activation, fixture.snapshotReads);
            expect((yield* Ref.get(fixture.commands)).map((command) => command.threadId)).toEqual([
              worker.id,
            ]);
          }).pipe(Effect.provide(fixture.layer));
        }),
      ),
  );
  it.effect("skips inactive and merged threads with a live terminal command, then retries", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const inactive = makeThread("inactive");
        const merged = makeThread("merged", {
          branch: "feature",
          latestRunCompletedAt: DateTime.makeUnsafe(Date.parse(NOW) - DAY_MS),
        });
        const idle = makeThread("idle");
        const active = new Set<string>([inactive.id, merged.id]);
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([inactive, merged, idle]),
          branchPullRequest: () => Effect.succeed(makeBranchPullRequest("merged")),
          hasActiveSubprocess: ({ threadId }) => Effect.succeed(active.has(threadId)),
        });
        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          expect((yield* Ref.get(fixture.commands)).map((command) => command.threadId)).toEqual([
            idle.id,
          ]);
          active.clear();
          yield* Ref.set(fixture.snapshots, makeSnapshot([inactive, merged]));
          yield* TestClock.adjust("1 minute");
          yield* Queue.take(fixture.snapshotReads);
          yield* service.drain;
          expect((yield* Ref.get(fixture.commands)).map((command) => command.threadId)).toEqual([
            idle.id,
            inactive.id,
            merged.id,
          ]);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("honors disabled settings loaded during a closed-PR settlement check", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([
            makeThread("closed", {
              branch: "feature",
              latestRunCompletedAt: DateTime.makeUnsafe(Date.parse(NOW) - DAY_MS),
            }),
          ]),
          branchPullRequest: () => Effect.succeed(makeBranchPullRequest("closed")),
          hasActiveSubprocess: () =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(false),
            ),
        });
        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* service.start();
          yield* Deferred.succeed(fixture.activation, undefined);
          yield* Deferred.await(entered);
          yield* fixture.updateSettings({
            sidebarAutoSettleOnMerge: false,
            sidebarAutoSettleAfterDays: null,
          });
          yield* Deferred.succeed(release, undefined);
          yield* service.drain;
          expect(yield* Ref.get(fixture.commands)).toEqual([]);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("settles a linked merged PR on an ordinary thread but keeps a captain active", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const thread = makeThread("merged-link", {
          pullRequests: [
            {
              host: "example.test",
              repository: "owner/repository",
              number: 42,
              url: "https://example.test/owner/repository/pull/42",
              source: "manual",
              linkedAt: "2026-08-20T00:00:00.000Z",
              snapshot: {
                state: "merged",
                title: "Pull request",
                headBranch: "feature",
                baseBranch: "main",
                isDraft: false,
                updatedAt: NOW,
                syncedAt: NOW,
                mergedAt: NOW,
              },
              stack: null,
            },
          ],
        });
        const captain = makeThread("captain", {
          captain: { promotedAt: NOW },
          pullRequests: thread.pullRequests,
        });
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([thread, captain]),
          settings: { ...DEFAULT_SERVER_SETTINGS, sidebarAutoSettleAfterDays: null },
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          expect((yield* Ref.get(fixture.commands)).map((command) => command.threadId)).toEqual([
            thread.id,
          ]);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("does not rediscover dismissed PRs for merge-based settlement", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const thread = makeThread("dismissed-pr", {
          branch: "feature",
          branchPullRequest: {
            projectId: PROJECT_ID,
            repository: "owner/repository",
            number: 42,
            url: "https://example.test/owner/repository/pull/42",
          },
          pullRequests: [
            {
              host: "example.test",
              repository: "owner/repository",
              number: 42,
              url: "https://example.test/owner/repository/pull/42",
              source: "stack-dismissed",
              linkedAt: NOW,
              snapshot: null,
              stack: null,
            },
          ],
        });
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([thread]),
          settings: { ...DEFAULT_SERVER_SETTINGS, sidebarAutoSettleAfterDays: null },
          branchPullRequest: () => Effect.succeed(makeBranchPullRequest("merged")),
        });
        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          assert.deepEqual(yield* Ref.get(fixture.commands), []);
          assert.deepEqual(yield* Ref.get(fixture.branchCalls), []);
          assert.deepEqual(yield* Ref.get(fixture.summaryCalls), []);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("settles only the project opted in while environment settlement is disabled", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const thread = makeThread("project-opt-in", {
          latestRunCompletedAt: DateTime.makeUnsafe("2026-08-25T00:00:00.000Z"),
        });
        const other = makeThread("environment-off", { projectId: ProjectId.make("other-project") });
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([thread, other]),
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            sidebarAutoSettleAfterDays: null,
            sidebarAutoSettleOnMerge: false,
            projectSettingsOverrides: { [PROJECT_ID]: { sidebarAutoSettleAfterDays: 2 } },
          },
        });
        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          const commands = yield* Ref.get(fixture.commands);
          expect(commands.map((command) => command.threadId)).toEqual([thread.id]);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("dispatches the last activity time with the v2 snapshot guard", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const thread = makeThread("inactive-open-pr", {
          branch: "feature",
          latestRunCompletedAt: DateTime.makeUnsafe("2026-08-25T00:00:00.000Z"),
        });
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([thread]),
          settings: { ...DEFAULT_SERVER_SETTINGS, sidebarAutoSettleAfterDays: 2 },
          branchPullRequest: () => Effect.succeed(makeBranchPullRequest("open")),
        });
        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          const commands = yield* Ref.get(fixture.commands);
          expect(commands).toHaveLength(1);
          expect(commands[0]?.settledAt).toEqual(thread.latestRunCompletedAt);
          expect(commands[0]?.snapshotAt).toEqual(thread.updatedAt);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("settles an inactive thread whose folder is not a repository", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        // A worktree thread of a plain folder holding several repositories: its own folder has no
        // branch pull request, so the lookup there fails rather than finding none.
        const worktreePath = "/worktrees/shop/feature/shop";
        const thread = makeThread("plain-folder", {
          branch: "feature",
          worktreePath,
          latestRunCompletedAt: DateTime.makeUnsafe("2026-08-25T00:00:00.000Z"),
        });
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([thread]),
          existingWorktreePaths: [worktreePath],
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            sidebarAutoSettleAfterDays: 2,
            sidebarAutoSettleKeepPullRequests: true,
          },
          branchPullRequest: () =>
            Effect.fail(
              new GitManagerError({
                operation: "branchPullRequest",
                cwd: worktreePath,
                detail: "not a git repository",
              }),
            ),
        });
        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          const commands = yield* Ref.get(fixture.commands);
          expect(commands.map((command) => command.threadId)).toEqual([thread.id]);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("skips the branch recheck when a terminal link would settle nothing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const previous = {
          projectId: PROJECT_ID,
          repository: "owner/repository",
          number: 1,
          url: "https://example.test/owner/repository/pull/1",
        };
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot(
            [
              makeThread("resumed-manual", {
                branch: "main",
                linkedPullRequest: previous,
                latestUserMessageAt: DateTime.makeUnsafe("2026-08-28T00:00:00.000Z"),
              }),
            ],
            [makeProject()],
          ),
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            sidebarAutoSettleAfterDays: null,
            sidebarAutoSettleOnMerge: true,
          },
          branchPullRequest: () => Effect.succeed(makeBranchPullRequest("open")),
          pullRequestSummary: (input) =>
            Effect.succeed({
              ...makePullRequestSummary({ ...input, state: "merged" }),
              mergedAt: "2026-08-27T00:00:00.000Z",
            }),
        });
        yield* Effect.gen(function* () {
          const reactor = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(reactor, fixture.activation, fixture.snapshotReads);
          assert.deepStrictEqual(yield* Ref.get(fixture.commands), []);
          assert.strictEqual((yield* Ref.get(fixture.summaryCalls)).length, 1);
          assert.deepStrictEqual(yield* Ref.get(fixture.branchCalls), []);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("reevaluates immediately after a pull request merge", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const periodicLookupStarted = yield* Deferred.make<void>();
        const releasePeriodicLookup = yield* Deferred.make<void>();
        const mergedThreadSettled = yield* Deferred.make<void>();
        const branchLookupCount = yield* Ref.make(0);
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([
            makeThread("merged-in-app", {
              latestUserMessageAt: DateTime.makeUnsafe("2026-08-27T00:00:00.000Z"),
              linkedPullRequest: {
                projectId: PROJECT_ID,
                repository: "Owner/Repository",
                number: 42,
                url: "https://example.test/owner/repository/pull/42",
              },
            }),
            makeThread("slow-periodic-lookup", {
              branch: "another-feature",
              latestUserMessageAt: DateTime.makeUnsafe("2026-08-27T00:00:00.000Z"),
            }),
          ]),
          branchPullRequest: () =>
            Ref.updateAndGet(branchLookupCount, (count) => count + 1).pipe(
              Effect.flatMap((count) =>
                count === 1
                  ? Effect.succeed(makeBranchPullRequest("open"))
                  : Deferred.succeed(periodicLookupStarted, undefined).pipe(
                      Effect.andThen(Deferred.await(releasePeriodicLookup)),
                      Effect.as(makeBranchPullRequest("open")),
                    ),
              ),
            ),
          onDispatch: () => Deferred.succeed(mergedThreadSettled, undefined),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(reactor, fixture.activation, fixture.snapshotReads);
          yield* fixture.updateSettings({ sidebarAutoSettleAfterDays: 4 });
          yield* Deferred.await(periodicLookupStarted);

          yield* fixture.publishMerge;
          yield* Deferred.await(mergedThreadSettled);

          assert.deepStrictEqual(
            (yield* Ref.get(fixture.commands)).map((command) => command.threadId),
            [ThreadId.make("merged-in-app")],
          );
          yield* Deferred.succeed(releasePeriodicLookup, undefined);
          yield* reactor.drain;
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect(
    "settles branch threads on a pull request merge without waiting for the next sweep",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(NOW));
          const state = yield* Ref.make<"open" | "merged">("open");
          const mergedThreadSettled = yield* Deferred.make<void>();
          const fixture = yield* makeHarness({
            snapshot: makeSnapshot([
              makeThread("branch-thread", {
                branch: "saved-feature",
                latestUserMessageAt: DateTime.makeUnsafe("2026-08-27T00:00:00.000Z"),
              }),
            ]),
            branchPullRequest: () => Ref.get(state).pipe(Effect.map(makeBranchPullRequest)),
            onDispatch: () => Deferred.succeed(mergedThreadSettled, undefined),
          });

          yield* Effect.gen(function* () {
            const reactor = yield* ThreadSettlementService.ThreadSettlementServiceV2;
            yield* startHarness(reactor, fixture.activation, fixture.snapshotReads);
            assert.deepStrictEqual(yield* Ref.get(fixture.commands), []);
            assert.deepStrictEqual(yield* Ref.get(fixture.invalidatedCwds), []);

            yield* Ref.set(state, "merged");
            yield* fixture.publishMerge;
            yield* Deferred.await(mergedThreadSettled);

            assert.deepStrictEqual(
              (yield* Ref.get(fixture.commands)).map((command) => command.threadId),
              [ThreadId.make("branch-thread")],
            );
            assert.deepStrictEqual(yield* Ref.get(fixture.invalidatedCwds), ["/workspace/project"]);
            yield* reactor.drain;
          }).pipe(Effect.provide(fixture.layer));
        }),
      ),
  );

  it.effect("a merge does not settle threads linked to an unrelated pull request", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const mergedThreadSettled = yield* Deferred.make<void>();
        const mergeLookupStarted = yield* Deferred.make<void>();
        const releaseMergeLookup = yield* Deferred.make<void>();
        const lookupCount = yield* Ref.make(0);
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([
            makeThread("merged-in-app", {
              latestUserMessageAt: DateTime.makeUnsafe("2026-08-27T00:00:00.000Z"),
              linkedPullRequest: {
                projectId: PROJECT_ID,
                repository: "owner/repository",
                number: 42,
                url: "https://example.test/owner/repository/pull/42",
              },
            }),
            makeThread("unrelated-linked", {
              latestUserMessageAt: DateTime.makeUnsafe("2026-08-27T00:00:00.000Z"),
              linkedPullRequest: {
                projectId: PROJECT_ID,
                repository: "owner/repository",
                number: 99,
                url: "https://example.test/owner/repository/pull/99",
              },
            }),
          ]),
          pullRequestSummary: (input) =>
            Ref.updateAndGet(lookupCount, (count) => count + 1).pipe(
              // The initial sweep looks up both linked threads; the merge
              // sweep only looks up the unrelated one, since the merged
              // thread settles from the event itself.
              Effect.tap((count) =>
                count === 3 ? Deferred.succeed(mergeLookupStarted, undefined) : Effect.void,
              ),
              Effect.tap((count) =>
                count === 3 ? Deferred.await(releaseMergeLookup) : Effect.void,
              ),
              Effect.map(() => makePullRequestSummary({ ...input, state: "open" })),
            ),
          onDispatch: () => Deferred.succeed(mergedThreadSettled, undefined),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(reactor, fixture.activation, fixture.snapshotReads);
          assert.deepStrictEqual(yield* Ref.get(fixture.commands), []);

          yield* fixture.publishMerge;
          yield* Deferred.await(mergeLookupStarted);
          yield* Deferred.await(mergedThreadSettled);
          yield* Deferred.succeed(releaseMergeLookup, undefined);
          yield* reactor.drain;

          assert.deepStrictEqual(
            (yield* Ref.get(fixture.commands)).map((command) => command.threadId),
            [ThreadId.make("merged-in-app")],
          );
          assert.deepStrictEqual(
            (yield* Ref.get(fixture.summaryCalls))
              .map((call) => call.number)
              .toSorted((left, right) => left - right),
            [42, 99, 99],
          );
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("looks up the branch pull request from a thread's live worktree", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot(
            [
              makeThread("live-worktree", {
                branch: "feature/live",
                worktreePath: "/workspace/project-root/.worktrees/live",
              }),
              makeThread("deleted-worktree", {
                branch: "feature/deleted",
                worktreePath: "/workspace/project-root/.worktrees/deleted",
              }),
            ],
            [makeProject(PROJECT_ID, "/workspace/project-root")],
          ),
          existingWorktreePaths: ["/workspace/project-root/.worktrees/live"],
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            sidebarAutoSettleAfterDays: null,
            sidebarAutoSettleOnMerge: true,
          },
        });

        yield* Effect.gen(function* () {
          const reactor = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(reactor, fixture.activation, fixture.snapshotReads);

          assert.deepStrictEqual(
            new Set(yield* Ref.get(fixture.branchCalls)),
            new Set([
              { cwd: "/workspace/project-root/.worktrees/live", branch: "feature/live" },
              { cwd: "/workspace/project-root", branch: "feature/deleted" },
            ]),
          );
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );
});

describe("ThreadSettlementServiceV2 terminals", () => {
  const appThread = (
    id: string,
    settledOverride: OrchestrationV2AppThread["settledOverride"],
  ): OrchestrationV2AppThread => {
    const threadId = ThreadId.make(id);
    return {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: PROJECT_ID,
      title: id,
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: DateTime.makeUnsafe(NOW),
      updatedAt: DateTime.makeUnsafe(NOW),
      archivedAt: null,
      settledOverride,
      settledAt: settledOverride === "settled" ? DateTime.makeUnsafe(NOW) : null,
      lastVisitedAt: null,
      deletedAt: null,
    };
  };
  const settledEvent = (thread: OrchestrationV2AppThread): OrchestrationV2DomainEvent => ({
    type: "thread.settled",
    id: EventId.make(`event:settled:${thread.id}`),
    threadId: thread.id,
    occurredAt: DateTime.makeUnsafe(NOW),
    payload: thread,
  });

  it.effect("closes the thread's idle terminals when it settles", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const thread = appThread("settled-thread", "settled");
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([]),
          currentThreads: [thread],
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          yield* fixture.publishEvent(settledEvent(thread));
          assert.deepStrictEqual(yield* Queue.take(fixture.closedIdle), { threadId: thread.id });
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("runs the project's settle action in the thread's own worktree", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const thread = { ...appThread("worktree-thread", "settled"), worktreePath: "/wt/a" };
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([]),
          currentThreads: [thread],
          existingWorktreePaths: ["/wt/a"],
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          yield* fixture.publishEvent(settledEvent(thread));
          assert.deepStrictEqual(yield* Queue.take(fixture.closedIdle), { threadId: thread.id });
          const run = yield* Queue.take(fixture.scriptRuns);
          assert.strictEqual(run.trigger, "settle");
          assert.strictEqual(run.worktreePath, "/wt/a");
          assert.strictEqual(run.threadId, thread.id);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("skips the settle action for captains and threads in the project checkout", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const local = appThread("local-thread", "settled");
        const captain = {
          ...appThread("captain", "settled"),
          worktreePath: "/wt/c",
          captain: { promotedAt: NOW },
        };
        const marker = { ...appThread("marker-worktree", "settled"), worktreePath: "/wt/m" };
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([]),
          currentThreads: [local, captain, marker],
          existingWorktreePaths: ["/wt/c", "/wt/m"],
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          yield* fixture.publishEvent(settledEvent(local));
          yield* fixture.publishEvent(settledEvent(captain));
          yield* fixture.publishEvent(settledEvent(marker));
          // Events run in order, so the first run belongs to the marker only if both skipped.
          assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, marker.id);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect.each(["fork", "side chat", "task folder", "independent"])(
    "defers and deduplicates a shared checkout with a live %s",
    (kind) =>
      Effect.scoped(
        Effect.gen(function* () {
          const primary = { ...appThread("primary", "settled"), worktreePath: "/wt/a" };
          const other = {
            ...appThread("other", "active"),
            worktreePath: kind === "task folder" ? "/wt/a/packages/shop" : "/wt/a",
            ...(kind === "independent" || kind === "task folder"
              ? {}
              : {
                  lineage: {
                    ...primary.lineage,
                    parentThreadId: primary.id,
                    sideChat: kind === "side chat",
                    relationshipToParent: "fork" as const,
                  },
                }),
          };
          const marker = { ...appThread("marker", "settled"), worktreePath: "/wt/marker" };
          const fixture = yield* makeHarness({
            snapshot: makeSnapshot([]),
            currentThreads: [primary, other, marker],
            existingWorktreePaths: [primary.worktreePath, other.worktreePath, marker.worktreePath],
            checkoutRoot: (path) => (path.startsWith("/wt/a") ? "/wt/a" : path),
          });
          yield* Effect.gen(function* () {
            const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
            yield* startHarness(service, fixture.activation, fixture.snapshotReads);
            yield* fixture.publishEvent(settledEvent(primary));
            yield* fixture.publishEvent(settledEvent(marker));
            expect((yield* Queue.take(fixture.scriptRuns)).threadId).toBe(marker.id);
            expect(fixture.jobs.has(primary.id)).toBe(true);
            const settled = {
              ...other,
              settledOverride: "settled" as const,
              settledAt: primary.settledAt,
            };
            fixture.current.set(other.id, settled);
            yield* fixture.publishEvent(settledEvent(settled));
            expect((yield* Queue.take(fixture.scriptRuns)).threadId).toBe(primary.id);
            yield* fixture.publishEvent(settledEvent(primary));
            yield* fixture.publishEvent(settledEvent(settled));
            yield* service.drain;
            expect(yield* Queue.size(fixture.scriptRuns)).toBe(0);
            expect(fixture.jobs.size).toBe(0);
          }).pipe(Effect.provide(fixture.layer));
        }),
      ),
  );

  it.effect("an idle side chat inherits settlement, a live command defers the shared action", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const primary = { ...appThread("primary", "settled"), worktreePath: "/wt/a" };
        const side = {
          ...appThread("side", null),
          worktreePath: "/wt/a",
          lineage: {
            rootThreadId: primary.id,
            parentThreadId: primary.id,
            sideChat: true,
            relationshipToParent: "fork" as const,
          },
        };
        const marker = { ...appThread("marker", "settled"), worktreePath: "/wt/m" };
        let busy = true;
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([]),
          currentThreads: [primary, side, marker],
          existingWorktreePaths: [primary.worktreePath, marker.worktreePath],
          hasActiveSubprocess: ({ threadId }) => Effect.succeed(threadId === side.id && busy),
        });
        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          yield* fixture.publishEvent(settledEvent(primary));
          yield* fixture.publishEvent(settledEvent(marker));
          expect((yield* Queue.take(fixture.scriptRuns)).threadId).toBe(marker.id);
          yield* service.drain;
          expect(fixture.jobs.has(primary.id)).toBe(true);
          busy = false;
          yield* TestClock.adjust("1 minute");
          yield* Queue.take(fixture.snapshotReads);
          yield* service.drain;
          expect((yield* Queue.take(fixture.scriptRuns)).threadId).toBe(primary.id);
          expect(fixture.jobs.size).toBe(0);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("recovers only unstarted jobs still bound to the settled checkout", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const current = { ...appThread("current", "settled"), worktreePath: "/wt/current" };
        const moved = { ...appThread("moved", "settled"), worktreePath: "/wt/new" };
        const active = { ...appThread("active", "active"), worktreePath: "/wt/resumed" };
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([]),
          currentThreads: [current, moved, active],
          existingWorktreePaths: [current.worktreePath, moved.worktreePath, active.worktreePath],
          unstarted: [current, moved, active].map((thread) => ({
            eventId: EventId.make(`queued:${thread.id}`),
            threadId: thread.id,
            projectId: thread.projectId,
            worktreePath: thread.id === moved.id ? "/wt/old" : thread.worktreePath,
            settledAt: DateTime.formatIso(current.settledAt!),
          })),
        });
        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          const runs = yield* Queue.takeAll(fixture.scriptRuns);
          expect(runs.map((input) => input.threadId)).toEqual([current.id]);
          expect(fixture.jobs.size).toBe(0);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("rechecks for an owner arriving during shell startup and resumes after it leaves", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const primary = { ...appThread("primary", "settled"), worktreePath: "/wt/primary" };
        const other = { ...appThread("other", "active"), worktreePath: "/wt/primary" };
        const marker = { ...appThread("marker", "settled"), worktreePath: "/wt/marker" };
        let opened = false;
        const opening = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([]),
          currentThreads: [primary, marker],
          existingWorktreePaths: [primary.worktreePath, marker.worktreePath],
          onOpen: ({ threadId }) =>
            Effect.gen(function* () {
              if (threadId !== primary.id || opened) return;
              opened = true;
              yield* Deferred.succeed(opening, undefined);
              yield* Deferred.await(release);
            }),
        });
        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          yield* fixture.publishEvent(settledEvent(primary));
          yield* Deferred.await(opening);
          fixture.current.set(other.id, other);
          yield* Deferred.succeed(release, undefined);
          yield* fixture.publishEvent(settledEvent(marker));
          expect((yield* Queue.take(fixture.scriptRuns)).threadId).toBe(marker.id);
          expect(fixture.jobs.has(primary.id)).toBe(true);
          fixture.current.delete(other.id);
          yield* fixture.publishEvent({
            id: EventId.make("other:deleted"),
            threadId: other.id,
            type: "thread.deleted",
            occurredAt: DateTime.makeUnsafe(NOW),
            payload: { ...other, deletedAt: DateTime.makeUnsafe(NOW) },
          });
          expect((yield* Queue.take(fixture.scriptRuns)).threadId).toBe(primary.id);
          yield* service.drain;
          expect(fixture.jobs.size).toBe(0);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("serializes settle commands and discards a checkout moved while waiting", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const first = { ...appThread("first", "settled"), worktreePath: "/wt/first" };
        const next = { ...appThread("next", "settled"), worktreePath: "/wt/next" };
        const marker = { ...appThread("marker", "settled"), worktreePath: "/wt/marker" };
        const completion = yield* Deferred.make<void>();
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([]),
          currentThreads: [first, next, marker],
          existingWorktreePaths: [
            first.worktreePath,
            next.worktreePath,
            marker.worktreePath,
            "/wt/moved",
          ],
          completion: (id) =>
            (id === first.id ? Deferred.await(completion) : Effect.void).pipe(
              Effect.as({ exitCode: 0, durationMs: 100 }),
            ),
        });
        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          yield* fixture.publishEvent(settledEvent(first));
          expect((yield* Queue.take(fixture.scriptRuns)).threadId).toBe(first.id);
          yield* fixture.publishEvent(settledEvent(next));
          yield* fixture.publishEvent(settledEvent(marker));
          for (const thread of [first, next, marker])
            expect((yield* Queue.take(fixture.closedIdle)).threadId).toBe(thread.id);
          expect(yield* Queue.size(fixture.scriptRuns)).toBe(0);
          fixture.current.set(next.id, { ...next, worktreePath: "/wt/moved" });
          yield* Deferred.succeed(completion, undefined);
          expect((yield* Queue.take(fixture.scriptRuns)).threadId).toBe(marker.id);
          yield* service.drain;
          expect(fixture.jobs.size).toBe(0);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("leaves a subagent's shared worktree to its parent", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const parent = { ...appThread("parent-thread", "active"), worktreePath: "/wt/p" };
        const child = {
          ...appThread("child-thread", "settled"),
          worktreePath: "/wt/p",
          lineage: {
            parentThreadId: parent.id,
            relationshipToParent: "subagent" as const,
            rootThreadId: parent.id,
          },
        };
        const marker = { ...appThread("marker-worktree", "settled"), worktreePath: "/wt/m" };
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([]),
          currentThreads: [parent, child, marker],
          existingWorktreePaths: ["/wt/p", "/wt/m"],
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          yield* fixture.publishEvent(settledEvent(child));
          yield* fixture.publishEvent(settledEvent(marker));
          assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, marker.id);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("keeps the terminals of a thread re-engaged before the event ran", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const settled = appThread("reengaged-thread", "settled");
        const reengaged = appThread("reengaged-thread", "active");
        const marker = appThread("marker-thread", "settled");
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([]),
          currentThreads: [reengaged, marker],
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          yield* fixture.publishEvent(settledEvent(settled));
          // Events run in order, so the first close belongs to the later
          // event only if the re-engaged thread was skipped.
          yield* fixture.publishEvent(settledEvent(marker));
          assert.deepStrictEqual(yield* Queue.take(fixture.closedIdle), { threadId: marker.id });
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );
});

describe("ThreadSettlementServiceV2 single-thread sweeps", () => {
  it.effect("a finished run reads only its own thread's settlement candidate", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const finished = makeThread("finished-run");
        const other = makeThread("other-thread");
        const fixture = yield* makeHarness({
          snapshot: makeSnapshot([finished, other]),
          settings: { ...DEFAULT_SERVER_SETTINGS, sidebarAutoSettleAfterDays: 3 },
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* startHarness(service, fixture.activation, fixture.snapshotReads);
          yield* Ref.set(fixture.candidateReads, []);
          yield* fixture.publishEvent({
            type: "provider-session.detached",
            id: EventId.make("event:detached"),
            threadId: finished.id,
            occurredAt: DateTime.makeUnsafe(NOW),
            payload: {
              providerSessionId: ProviderSessionId.make("provider-session:finished"),
              detachedAt: DateTime.makeUnsafe(NOW),
            },
          });
          yield* Queue.take(fixture.snapshotReads);
          yield* service.drain;
          assert.deepStrictEqual(yield* Ref.get(fixture.candidateReads), [finished.id]);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );
});
