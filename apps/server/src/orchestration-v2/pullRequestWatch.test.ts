import type {
  PullRequestCheck,
  PullRequestComment,
  ThreadPullRequestWatch,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import {
  PULL_REQUEST_WATCH_WAKE_LIMIT,
  evaluatePullRequestWatch,
  pullRequestWatchMessage,
} from "./pullRequestWatch.ts";

const STARTED = "2026-10-02T12:00:00.000Z";

const watch = (overrides: Partial<ThreadPullRequestWatch> = {}): ThreadPullRequestWatch => ({
  startedAt: STARTED,
  headSha: null,
  failedChecks: [],
  passed: false,
  passedChecks: [],
  remarksThrough: STARTED,
  remarkIds: [],
  conflicting: false,
  wakes: 0,
  ...overrides,
});

const check = (name: string, status: PullRequestCheck["status"]): PullRequestCheck => ({
  name,
  status,
  description: null,
  url: `https://ci.example/${name}`,
});

type Detail = Parameters<typeof evaluatePullRequestWatch>[1];

const detail = (overrides: Partial<Detail> = {}): Detail => ({
  provider: "github",
  headSha: "aaaaaaaaaa",
  checks: [check("lint", "success"), check("test", "pending")],
  mergeability: "mergeable",
  viewer: "agent-user",
  author: { login: "agent-user", name: null, avatarUrl: null },
  ...overrides,
});

const remark = (
  login: string,
  createdAt: string,
  body = "Please rename this.",
): PullRequestComment => ({
  id: `${login}-${createdAt}`,
  kind: "review-comment",
  author: { login, name: null, avatarUrl: null },
  body,
  createdAt,
  url: `https://github.com/o/r/pull/1#${login}`,
  path: "src/index.ts",
  reviewState: null,
});

const noRemarks: ReadonlyArray<PullRequestComment> = [];

describe("evaluatePullRequestWatch", () => {
  const anHourLater = (
    first: ThreadPullRequestWatch,
    read: Detail,
  ): ReadonlyArray<ReadonlyArray<string>> => {
    const kinds: Array<ReadonlyArray<string>> = [];
    let current = first;
    for (let minute = 0; minute <= 60; minute += 10) {
      const { changes, next } = evaluatePullRequestWatch(current, read, noRemarks, minute * 60_000);
      kinds.push(changes.map((change) => change.kind));
      current = next;
    }
    return kinds;
  };

  it("does not tell a watch saved before the no-checks clock that its seen head has none", () => {
    // Such a watch may have seen this head's checks pending, which records nothing.
    const legacy = watch({ headSha: "aaaaaaaaaa" });
    assert.isTrue(anHourLater(legacy, detail({ checks: [] })).every((kinds) => kinds.length === 0));
    const pushed = anHourLater(legacy, detail({ headSha: "bbbbbbbbbb", checks: [] }));
    assert.deepEqual(pushed.flat(), ["no-checks"]);
  });

  it("never reports missing checks on a host whose checks it cannot read", () => {
    const azure = detail({
      provider: "azure-devops",
      checks: [],
    });
    assert.isTrue(anHourLater(watch(), azure).every((kinds) => kinds.length === 0));
  });
  it("wakes again when the other checks finish after the required ones passed", () => {
    const required = (name: string, status: PullRequestCheck["status"]) => ({
      ...check(name, status),
      required: true,
    });
    const early = detail({
      checks: [required("test", "success"), check("e2e", "pending")],
    });
    const first = evaluatePullRequestWatch(watch(), early, noRemarks);
    assert.deepEqual(first.changes, [{ kind: "checks-passed", count: 1, required: true }]);

    const done = detail({
      checks: [required("test", "success"), check("e2e", "success")],
    });
    const final = evaluatePullRequestWatch(first.next, done, noRemarks);
    assert.deepEqual(
      final.changes.map((change) => change.kind),
      ["checks-passed"],
    );
    assert.deepEqual(evaluatePullRequestWatch(final.next, done, noRemarks).changes, []);
    // A later advisory job running and passing is not more news.
    const botPending = detail({ checks: [...done.checks, check("bot", "pending")] });
    const churn = evaluatePullRequestWatch(final.next, botPending, noRemarks);
    assert.deepEqual(churn.changes, []);
    const botDone = detail({ checks: [...done.checks, check("bot", "success")] });
    assert.deepEqual(evaluatePullRequestWatch(churn.next, botDone, noRemarks).changes, []);

    // A pending check that turns required on the next read still finishes with one wake.
    const promoted = detail({
      checks: [required("test", "success"), required("e2e", "success")],
    });
    const gated = evaluatePullRequestWatch(first.next, promoted, noRemarks);
    assert.deepEqual(gated.changes, [{ kind: "checks-passed", count: 2, required: true }]);
    assert.deepEqual(evaluatePullRequestWatch(gated.next, promoted, noRemarks).changes, []);

    // Nothing else was pending when the required ones passed, so nothing more is owed.
    const green = evaluatePullRequestWatch(watch(), done, noRemarks);
    assert.deepEqual(green.changes, [{ kind: "checks-passed", count: 1, required: true }]);
    assert.deepEqual(evaluatePullRequestWatch(green.next, botDone, noRemarks).changes, []);
  });

  it("reports an owed non-required failure once after the required notice", () => {
    const required = { ...check("test", "success"), required: true };
    const early = detail({ checks: [required, check("e2e", "pending")] });
    const first = evaluatePullRequestWatch(watch(), early, noRemarks);
    assert.deepEqual(first.changes, [{ kind: "checks-passed", count: 1, required: true }]);
    const failed = detail({ checks: [required, check("e2e", "failure")] });
    const failure = evaluatePullRequestWatch(first.next, failed, noRemarks);
    assert.deepEqual(failure.changes, [
      { kind: "checks-failed", failed: [check("e2e", "failure")] },
    ]);
    const repeated = evaluatePullRequestWatch(failure.next, failed, noRemarks);
    assert.deepEqual(repeated.changes, []);
    const recovered = detail({ checks: [required, check("e2e", "success")] });
    const final = evaluatePullRequestWatch(repeated.next, recovered, noRemarks);
    assert.deepEqual(final.changes, [{ kind: "checks-passed", count: 2, required: false }]);
    assert.deepEqual(evaluatePullRequestWatch(final.next, recovered, noRemarks).changes, []);
  });

  it("clears old-head owed checks when a new head is pushed", () => {
    const required = { ...check("test", "success"), required: true };
    const early = detail({ checks: [required, check("e2e", "pending")] });
    const first = evaluatePullRequestWatch(watch(), early, noRemarks);
    assert.deepEqual(first.next.owedChecks, ["e2e"]);
    const unreadHead = detail({ headSha: "bbbbbbbbbb", checks: [] });
    const unread = evaluatePullRequestWatch(first.next, unreadHead, noRemarks);
    assert.deepEqual(unread.changes, []);
    assert.deepEqual(unread.next.owedChecks, []);
    const pushed = detail({ ...unreadHead, checks: [required] });
    const newHead = evaluatePullRequestWatch(unread.next, pushed, noRemarks);
    assert.deepEqual(newHead.changes, [{ kind: "checks-passed", count: 1, required: true }]);
    assert.deepEqual(newHead.next.owedChecks, []);
    const lateResult = detail({ ...pushed, checks: [required, check("e2e", "success")] });
    const final = evaluatePullRequestWatch(newHead.next, lateResult, noRemarks);
    assert.deepEqual(final.changes, []);
    assert.deepEqual(evaluatePullRequestWatch(final.next, lateResult, noRemarks).changes, []);
  });

  it("reports each failure at once, even while another check never finishes", () => {
    const bot = check("CodeRabbit", "pending");
    const first = detail({ checks: [check("lint", "failure"), check("test", "pending"), bot] });
    const lint = evaluatePullRequestWatch(watch(), first, noRemarks);
    assert.deepEqual(lint.changes, [{ kind: "checks-failed", failed: [check("lint", "failure")] }]);
    assert.deepEqual(evaluatePullRequestWatch(lint.next, first, noRemarks).changes, []);

    // A different job failing later is news of its own.
    const second = detail({ checks: [check("lint", "failure"), check("test", "failure"), bot] });
    const test = evaluatePullRequestWatch(lint.next, second, noRemarks);
    assert.deepEqual(test.changes, [{ kind: "checks-failed", failed: [check("test", "failure")] }]);

    // A rerun leaves the list while it runs, so failing again is reported again.
    const rerun = evaluatePullRequestWatch(test.next, first, noRemarks);
    assert.equal(evaluatePullRequestWatch(rerun.next, second, noRemarks).changes.length, 1);

    // A push reports its failures, even ones that failed between two passes.
    const pushed = detail({ ...second, headSha: "bbbbbbbbbb" });
    assert.equal(evaluatePullRequestWatch(test.next, pushed, noRemarks).changes.length, 1);
  });

  it("reports passed once the required checks pass, whatever the others do", () => {
    const required = (name: string, status: PullRequestCheck["status"]) => ({
      ...check(name, status),
      required: true,
    });
    const green = detail({
      checks: [required("test", "success"), required("lint", "success"), check("bot", "pending")],
    });
    const passed = evaluatePullRequestWatch(watch(), green, noRemarks);
    assert.deepEqual(passed.changes, [{ kind: "checks-passed", count: 2, required: true }]);
    assert.deepEqual(evaluatePullRequestWatch(passed.next, green, noRemarks).changes, []);

    // Where nothing is marked required, every check has to pass.
    const plain = detail({ checks: [check("test", "success"), check("bot", "pending")] });
    assert.deepEqual(evaluatePullRequestWatch(watch(), plain, noRemarks).changes, []);
  });

  it("reports passed again when a required check shows up already passed", () => {
    const required = (name: string, status: PullRequestCheck["status"]) => ({
      ...check(name, status),
      required: true,
    });
    const tests = detail({
      checks: [required("Tests", "success"), check("Smoke Tests", "pending")],
    });
    const first = evaluatePullRequestWatch(watch(), tests, noRemarks);
    assert.deepEqual(first.changes, [{ kind: "checks-passed", count: 1, required: true }]);

    // The gate job was created and finished between two passes, so it was never seen pending.
    const gated = detail({
      checks: [
        required("Tests", "success"),
        check("Smoke Tests", "success"),
        required("Smoke Tests Gate", "success"),
      ],
    });
    const second = evaluatePullRequestWatch(first.next, gated, noRemarks);
    assert.deepEqual(second.changes, [{ kind: "checks-passed", count: 2, required: true }]);
    assert.deepEqual(evaluatePullRequestWatch(second.next, gated, noRemarks).changes, []);

    // Seen pending first, the gate is reported once it passes, as before.
    const pending = detail({
      checks: [required("Tests", "success"), required("Smoke Tests Gate", "pending")],
    });
    const waiting = evaluatePullRequestWatch(first.next, pending, noRemarks);
    assert.deepEqual(waiting.changes, []);
    assert.deepEqual(evaluatePullRequestWatch(waiting.next, gated, noRemarks).changes, [
      { kind: "checks-passed", count: 2, required: true },
    ]);
  });

  it("does not wake again for an advisory check that appears already passed", () => {
    const first = evaluatePullRequestWatch(
      watch(),
      detail({ checks: [check("test", "success")] }),
      noRemarks,
    );
    assert.deepEqual(first.changes, [{ kind: "checks-passed", count: 1, required: false }]);
    const both = detail({ checks: [check("test", "success"), check("lint", "success")] });
    assert.deepEqual(evaluatePullRequestWatch(first.next, both, noRemarks).changes, []);
  });

  it("does not wake a watch saved before passed checks were recorded", () => {
    const green = detail({ checks: [{ ...check("test", "success"), required: true }] });
    const told = watch({ headSha: "aaaaaaaaaa", passed: true });
    const saved = evaluatePullRequestWatch(told, green, noRemarks);
    assert.deepEqual(saved.changes, []);
    assert.deepEqual(saved.next.passedChecks, ["test"]);
  });

  it("keeps remarks for a later pass when the conversation was not read whole", () => {
    const comments = [remark("reviewer", "2026-10-02T12:06:00Z")];
    const partial = evaluatePullRequestWatch(watch(), detail(), null);
    assert.deepEqual(partial.changes, []);
    assert.equal(
      evaluatePullRequestWatch(partial.next, detail(), comments).changes[0]?.kind,
      "remarks",
    );
  });

  it("reports a remark that shows up late with the same time as a reported one", () => {
    const first = remark("reviewer", "2026-10-02T12:06:00Z");
    const late = { ...remark("bot", "2026-10-02T12:06:00Z"), id: "late" };
    const reported = evaluatePullRequestWatch(watch(), detail(), [first]);
    const again = evaluatePullRequestWatch(reported.next, detail(), [first, late]);
    assert.deepEqual(again.changes, [{ kind: "remarks", remarks: [late] }]);
    assert.deepEqual(again.next.remarkIds, [first.id, "late"]);
  });

  it("reports edits after the watermark once and counts them toward the wake limit", () => {
    const old = remark("greptile[bot]", "2026-10-02T11:00:00Z");
    const watching = watch({
      headSha: "aaaaaaaaaa",
      remarkIds: [old.id],
      wakes: PULL_REQUEST_WATCH_WAKE_LIMIT - 1,
    });
    assert.deepEqual(evaluatePullRequestWatch(watching, detail(), [old]).changes, []);
    const edited = { ...old, editedAt: "2026-10-02T12:06:00Z" };
    const report = evaluatePullRequestWatch(watching, detail(), [edited]);
    assert.deepEqual(report.changes, [{ kind: "remarks", remarks: [edited] }]);
    assert.equal(report.next.remarksThrough, edited.editedAt);
    assert.deepEqual(report.next.remarkIds, [old.id]);
    assert.isTrue(report.exhausted);
    assert.deepEqual(evaluatePullRequestWatch(report.next, detail(), [edited]).changes, []);
    const late = { ...edited, id: "late" };
    assert.deepEqual(evaluatePullRequestWatch(report.next, detail(), [edited, late]).changes, [
      { kind: "remarks", remarks: [late] },
    ]);
  });

  it("does not treat a failed check read as a rerun", () => {
    const failed = detail({ checks: [check("lint", "failure")] });
    const reported = evaluatePullRequestWatch(watch(), failed, noRemarks);
    assert.equal(reported.changes.length, 1);
    const unreadable = evaluatePullRequestWatch(reported.next, detail({ checks: [] }), noRemarks);
    assert.deepEqual(evaluatePullRequestWatch(unreadable.next, failed, noRemarks).changes, []);
  });

  it("wakes for the pull request's author when the agent is someone else", () => {
    const contributor = detail({ author: { login: "contributor", name: null, avatarUrl: null } });
    const reply = remark("contributor", "2026-10-02T12:06:00Z");
    assert.deepEqual(evaluatePullRequestWatch(watch(), contributor, [reply]).changes, [
      { kind: "remarks", remarks: [reply] },
    ]);
    // Without a viewer, the author is taken to be the agent.
    const noViewer = detail({ viewer: undefined, author: contributor.author });
    assert.deepEqual(evaluatePullRequestWatch(watch(), noViewer, [reply]).changes, []);
  });

  it("reports remarks from others once and never the agent's own", () => {
    const comments = [
      remark("agent-user", "2026-10-02T12:05:00Z", "Fixed in the latest push."),
      remark("macroscope-app[bot]", "2026-10-02T12:06:00Z"),
      remark("reviewer", "2026-10-02T11:00:00Z", "Older than the watch."),
    ];
    const report = evaluatePullRequestWatch(watch(), detail(), comments);
    assert.deepEqual(report.changes, [{ kind: "remarks", remarks: [comments[1]!] }]);
    assert.equal(report.next.remarksThrough, "2026-10-02T12:06:00Z");
    assert.deepEqual(evaluatePullRequestWatch(report.next, detail(), comments).changes, []);
  });

  it("reports a conflict once, until the branch is clean again", () => {
    const conflicting = detail({ mergeability: "conflicting" });
    const first = evaluatePullRequestWatch(watch(), conflicting, noRemarks);
    assert.deepEqual(first.changes, [{ kind: "conflicting" }]);
    // GitHub answers "unknown" while it recomputes after a push; that is not a resolution.
    const recomputing = evaluatePullRequestWatch(
      first.next,
      detail({ mergeability: "unknown" }),
      noRemarks,
    );
    assert.deepEqual(
      evaluatePullRequestWatch(recomputing.next, conflicting, noRemarks).changes,
      [],
    );
    const clean = evaluatePullRequestWatch(first.next, detail(), noRemarks);
    assert.deepEqual(evaluatePullRequestWatch(clean.next, conflicting, noRemarks).changes, [
      { kind: "conflicting" },
    ]);
  });

  it("does not spend the comment wake limit on check results", () => {
    const tired = watch({ headSha: "aaaaaaaaaa", wakes: PULL_REQUEST_WATCH_WAKE_LIMIT - 1 });
    const result = evaluatePullRequestWatch(
      tired,
      detail({ checks: [check("lint", "failure")] }),
      noRemarks,
    );
    assert.isFalse(result.exhausted);
    assert.equal(result.next.wakes, 0);
  });

  it("stops after the wake limit unless the head moves", () => {
    const comments = [remark("reviewer", "2026-10-02T12:10:00Z")];
    const tired = watch({ headSha: "aaaaaaaaaa", wakes: PULL_REQUEST_WATCH_WAKE_LIMIT - 1 });
    assert.isTrue(evaluatePullRequestWatch(tired, detail(), comments).exhausted);
    const pushed = evaluatePullRequestWatch(tired, detail({ headSha: "cccccccccc" }), comments);
    assert.isFalse(pushed.exhausted);
    assert.equal(pushed.next.wakes, 1);
  });
});

describe("host merge readiness", () => {
  const ready = detail({
    approvalDecision: "approved",
    mergeReadiness: { status: "ready", reason: "GitHub merge state: CLEAN" },
  });

  const notificationFor = (report: ReturnType<typeof evaluatePullRequestWatch>) =>
    pullRequestWatchMessage({
      number: 1,
      url: "https://github.com/o/r/pull/1",
      baseBranch: "main",
      headSha: report.next.headSha,
      report,
    }).notification.summary;

  it("establishes a review-required baseline without turning a plain comment into review news", () => {
    const comment = {
      ...remark("alex", "2026-10-02T12:06:00Z"),
      kind: "issue-comment" as const,
      path: null,
    };
    const reported = evaluatePullRequestWatch(
      watch(),
      detail({ approvalDecision: "review-required" }),
      [comment],
    );
    assert.deepEqual(reported.changes, [{ kind: "remarks", remarks: [comment] }]);
    assert.equal(reported.next.approvalDecision, "review-required");
    assert.equal(notificationFor(reported), "#1: new comments");
    assert.equal(reported.next.wakes, 1);
    const nextComment = { ...comment, id: "another", createdAt: "2026-10-02T12:07:00Z" };
    const again = evaluatePullRequestWatch(
      reported.next,
      detail({ approvalDecision: "review-required" }),
      [comment, nextComment],
    );
    assert.equal(notificationFor(again), "#1: new comments");
  });

  it("reports an initial approval without claiming it changed", () => {
    const reported = evaluatePullRequestWatch(
      watch(),
      detail({ approvalDecision: "approved" }),
      noRemarks,
    );
    assert.equal(notificationFor(reported), "#1: review decision reported");
    assert.deepEqual(reported.changes, [
      { kind: "approval-changed", decision: "approved", reason: "initial" },
    ]);
  });

  it("silently establishes a non-actionable verdict for an older watch after a push", () => {
    const reported = evaluatePullRequestWatch(
      watch({ headSha: "old-head" }),
      detail({ approvalDecision: "review-required" }),
      noRemarks,
    );
    assert.deepEqual(reported.changes, []);
    assert.equal(reported.next.approvalDecision, "review-required");
  });

  it("does not claim a new commit was confirmed when the host omitted its SHA", () => {
    const baseline = watch({ headSha: "aaaaaaaaaa", approvalDecision: "approved" });
    const reported = evaluatePullRequestWatch(
      baseline,
      detail({ headSha: undefined, approvalDecision: "approved" }),
      noRemarks,
    );
    assert.deepEqual(reported.changes, []);
    const changed = evaluatePullRequestWatch(
      baseline,
      detail({ headSha: undefined, approvalDecision: "review-required" }),
      noRemarks,
    );
    assert.equal(notificationFor(changed), "#1: review decision changed");
  });

  it("distinguishes actual verdict changes from revalidation on a new commit and a missing verdict", () => {
    const baseline = watch({ headSha: "aaaaaaaaaa", approvalDecision: "review-required" });
    const approval = evaluatePullRequestWatch(
      baseline,
      detail({ approvalDecision: "approved" }),
      noRemarks,
    );
    assert.equal(notificationFor(approval), "#1: review decision changed");
    const newHead = evaluatePullRequestWatch(
      approval.next,
      detail({ headSha: "bbbbbbbbbb", approvalDecision: "approved" }),
      noRemarks,
    );
    assert.equal(notificationFor(newHead), "#1: review decision confirmed on new commit");
    const missing = evaluatePullRequestWatch(
      newHead.next,
      detail({ headSha: "bbbbbbbbbb" }),
      noRemarks,
    );
    assert.equal(notificationFor(missing), "#1: review decision not reported");
  });

  it("reports an already-ready PR, combines its approval and comment, and stays quiet afterwards", () => {
    const review = {
      ...remark("alex", "2026-10-02T12:06:00Z", "Looks good."),
      kind: "review" as const,
      reviewState: "APPROVED",
    };
    const report = evaluatePullRequestWatch(watch(), ready, [review]);
    assert.deepEqual(
      report.changes.map((change) => change.kind),
      ["remarks", "approval-changed", "merge-readiness-changed"],
    );
    assert.deepEqual(evaluatePullRequestWatch(report.next, ready, [review]).changes, []);
    const message = pullRequestWatchMessage({
      number: 1,
      url: "https://github.com/o/r/pull/1",
      baseBranch: "main",
      headSha: report.next.headSha,
      report,
    });
    assert.include(message.text, '"Looks good."');
    assert.include(message.text, "Host review decision on aaaaaaa: approved");
    assert.include(message.text, "ready to merge on aaaaaaa (GitHub merge state: CLEAN)");
    assert.include(message.text, "before any authorized merge");
  });

  it("reports readiness after an earlier approval without repeating that approval", () => {
    const blocked = detail({
      ...ready,
      mergeReadiness: { status: "blocked", reason: "GitHub merge state: BLOCKED" },
    });
    const first = evaluatePullRequestWatch(watch(), blocked, noRemarks);
    assert.deepEqual(
      first.changes.map((change) => change.kind),
      ["approval-changed"],
    );
    const second = evaluatePullRequestWatch(first.next, ready, noRemarks);
    assert.deepEqual(
      second.changes.map((change) => change.kind),
      ["merge-readiness-changed"],
    );
  });

  it("reports revoked approval and blocked readiness, including on a new commit", () => {
    const first = evaluatePullRequestWatch(watch(), ready, noRemarks);
    const blocked = detail({
      headSha: "bbbbbbbbbb",
      approvalDecision: "review-required",
      mergeReadiness: { status: "blocked", reason: "GitHub merge state: BLOCKED" },
    });
    const report = evaluatePullRequestWatch(first.next, blocked, noRemarks);
    assert.deepEqual(
      report.changes.map((change) => change.kind),
      ["approval-changed", "merge-readiness-changed"],
    );
    assert.deepEqual(evaluatePullRequestWatch(report.next, blocked, noRemarks).changes, []);
    assert.deepEqual(
      evaluatePullRequestWatch(
        first.next,
        { ...ready, headSha: "bbbbbbbbbb" },
        noRemarks,
      ).changes.map((change) => change.kind),
      ["approval-changed", "merge-readiness-changed"],
    );
  });

  it("does not infer readiness from passing checks or approval alone", () => {
    const report = evaluatePullRequestWatch(
      watch(),
      detail({ approvalDecision: "approved", checks: [check("test", "success")] }),
      noRemarks,
    );
    assert.deepEqual(
      report.changes.map((change) => change.kind),
      ["checks-passed", "approval-changed"],
    );
    assert.isUndefined(report.next.mergeReadiness);
  });

  it("records an initial unknown silently and reports loss of a previously known verdict", () => {
    const unknown = detail({
      mergeReadiness: { status: "unknown", reason: "GitHub merge state: UNKNOWN" },
    });
    assert.deepEqual(evaluatePullRequestWatch(watch(), unknown, noRemarks).changes, []);
    const first = evaluatePullRequestWatch(watch(), ready, noRemarks);
    const missing = evaluatePullRequestWatch(first.next, detail(), noRemarks);
    assert.equal(missing.next.approvalDecision, null);
    assert.equal(missing.next.mergeReadiness?.status, "unknown");
    assert.deepEqual(
      missing.changes.map((change) => change.kind),
      ["approval-changed", "merge-readiness-changed"],
    );
    assert.deepEqual(evaluatePullRequestWatch(missing.next, detail(), noRemarks).changes, []);
  });

  it("distinguishes queue readiness and queue entry, and does not spend the comment wake limit", () => {
    const queued = detail({
      mergeReadiness: { status: "queue-required", reason: "GitHub merge state: CLEAN" },
    });
    const first = evaluatePullRequestWatch(
      watch({ wakes: PULL_REQUEST_WATCH_WAKE_LIMIT - 1 }),
      queued,
      [remark("alex", "2026-10-02T12:06:00Z")],
    );
    assert.isFalse(first.exhausted);
    assert.equal(first.next.wakes, 0);
    const report = evaluatePullRequestWatch(
      first.next,
      { ...queued, mergeReadiness: { status: "queued", reason: "GitHub merge state: CLEAN" } },
      noRemarks,
    );
    assert.deepEqual(
      report.changes.map((change) => change.kind),
      ["merge-readiness-changed"],
    );
    const message = pullRequestWatchMessage({
      number: 1,
      url: "https://github.com/o/r/pull/1",
      baseBranch: "main",
      headSha: report.next.headSha,
      report,
    });
    assert.include(message.text, "in the merge queue; it has not merged yet");
  });
});

describe("pullRequestWatchMessage", () => {
  it("tells the agent what changed and marks failures for the timeline", () => {
    const report = evaluatePullRequestWatch(
      watch(),
      detail({ checks: [check("lint", "failure")] }),
      [remark("reviewer", "2026-10-02T12:10:00Z", "<!-- bot -->Needs a test.")],
    );
    const message = pullRequestWatchMessage({
      number: 12,
      url: "https://github.com/o/r/pull/12",
      baseBranch: "main",
      headSha: report.next.headSha,
      report,
    });
    assert.include(message.text, "- Checks failed on aaaaaaa:\n  - lint https://ci.example/lint");
    assert.include(message.text, '  - reviewer on src/index.ts: "Needs a test."');
    assert.include(message.text, "unwatch_pull_request");
    assert.deepEqual(message.notification, {
      source: { kind: "monitor" },
      outcome: "failed",
      summary: "#12: checks failed, new comments",
    });
  });
});

it("distinguishes checks awaiting maintainers and tracks an unfinished gate without treating a missing head as a push", () => {
  const pending = evaluatePullRequestWatch(watch(), detail(), []);
  assert.isTrue(pending.next.checksPending);
  const approval = check("build", "action-required");
  const required = evaluatePullRequestWatch(
    pending.next,
    detail({ headSha: undefined, checks: [approval] }),
    [],
  );
  assert.equal(required.next.headSha, pending.next.headSha);
  assert.deepEqual(required.changes, [{ kind: "maintainer-action", checks: [approval] }]);
  assert.isFalse(required.next.checksPending);
  assert.deepEqual(
    evaluatePullRequestWatch(required.next, detail({ checks: [approval] }), []).changes,
    [],
  );
  const missing = evaluatePullRequestWatch(
    watch(),
    detail({ checks: [{ ...approval, placeholder: true }] }),
    [],
  );
  assert.deepEqual(missing.changes, []);
  assert.isFalse(missing.next.passed);
});

it("reports each real merge queue removal once, suppressing historical and merged entries", () => {
  const removal = { id: "first", removedAt: "2025-01-01T00:00:00Z", reason: "failed checks" };
  const old = evaluatePullRequestWatch(watch(), detail({ mergeQueueRemoval: removal }), []);
  assert.deepEqual(old.changes, []);
  const current = { ...removal, id: "current", removedAt: STARTED };
  const report = evaluatePullRequestWatch(old.next, detail({ mergeQueueRemoval: current }), []);
  assert.deepEqual(report.changes, [{ kind: "merge-queue-removed", reason: "failed checks" }]);
  assert.deepEqual(
    evaluatePullRequestWatch(report.next, detail({ mergeQueueRemoval: current }), []).changes,
    [],
  );
  assert.deepEqual(
    evaluatePullRequestWatch(
      report.next,
      detail({ mergeQueueRemoval: { ...current, id: "merged", reason: "merged" } }),
      [],
    ).changes,
    [],
  );
});
