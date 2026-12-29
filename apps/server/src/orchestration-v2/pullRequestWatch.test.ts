import {
  MessageId,
  ThreadId,
  type PullRequestCheck,
  type PullRequestComment,
  type ThreadPullRequestWatch,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  PULL_REQUEST_WATCH_WAKE_LIMIT,
  PULL_REQUEST_ENDED_CLOSING,
  combineQueuedCheckNotice,
  combinePullRequestWatchWakes,
  evaluatePullRequestWatch,
  pullRequestWatchEndMessage,
  pullRequestWatchWillWake,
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

const run = (id: number) => `https://github.com/o/r/actions/runs/${id}`;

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

const codeRabbitReply = (status: string, action = "Action performed") =>
  `<!-- coderabbit-ai-generated:v1 -->

<!-- This is an auto-generated reply by CodeRabbit -->
<!-- CodeRabbit review command invocation: test -->
<details>
<summary>${action}</summary>
<dl>
<dd>
<br>

${status}

> Note: CodeRabbit is an incremental review system and does not re-review already reviewed commits.

</dd>
</dl>
</details>`;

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

  it.each([true, false])("baselines already-passed checks (required: %s)", (required) => {
    const green = detail({ checks: [{ ...check("test", "success"), required }] });
    const baseline = evaluatePullRequestWatch(watch({ awaitingBaseline: "all" }), green, noRemarks);
    assert.deepEqual(baseline.changes, []);
    assert.equal(baseline.next.headSha, green.headSha);
    assert.isTrue(baseline.next.passed);
    assert.deepEqual(baseline.next.passedChecks, ["test"]);
    assert.isFalse(baseline.exhausted);
    assert.deepEqual(evaluatePullRequestWatch(baseline.next, green, noRemarks).changes, []);

    const pending = evaluatePullRequestWatch(
      baseline.next,
      detail({ checks: [{ ...check("test", "pending"), required }] }),
      noRemarks,
    );
    assert.deepEqual(pending.changes, []);
    const failed = evaluatePullRequestWatch(
      pending.next,
      detail({ checks: [{ ...check("test", "failure"), required }] }),
      noRemarks,
    );
    assert.equal(failed.changes[0]?.kind, "checks-failed");
    const passed = evaluatePullRequestWatch(failed.next, green, noRemarks);
    assert.deepEqual(passed.changes, [{ kind: "checks-passed", count: 1, required }]);
    assert.deepEqual(
      evaluatePullRequestWatch(passed.next, { ...green, headSha: "bbbbbbbbbb" }, noRemarks).changes,
      [{ kind: "checks-passed", count: 1, required }],
    );
  });

  it.each([true, false])(
    "reports CI that passes during registration once (required: %s)",
    (required) => {
      const green = detail({ checks: [{ ...check("test", "success"), required }] });
      for (const awaitingBaseline of ["all", "checks"] as const) {
        const first = evaluatePullRequestWatch(
          watch({ awaitingBaseline, checksPending: true }),
          green,
          noRemarks,
        );
        assert.deepEqual(first.changes, [{ kind: "checks-passed", count: 1, required }]);
        assert.isFalse(first.next.checksPending);
        assert.deepEqual(evaluatePullRequestWatch(first.next, green, noRemarks).changes, []);
      }
    },
  );

  it("baselines existing failures but reports an existing conflict once", () => {
    const broken = detail({
      checks: [check("lint", "failure"), check("test", "pending")],
      mergeability: "conflicting",
    });
    const baseline = evaluatePullRequestWatch(
      watch({ awaitingBaseline: "all" }),
      broken,
      noRemarks,
    );
    assert.deepEqual(baseline.changes, [{ kind: "conflicting" }]);
    assert.deepEqual(baseline.next.failedChecks, ["lint"]);
    assert.isFalse(baseline.next.passed);
    assert.isTrue(baseline.next.conflicting);
    assert.deepEqual(evaluatePullRequestWatch(baseline.next, broken, noRemarks).changes, []);

    const failed = evaluatePullRequestWatch(
      baseline.next,
      { ...broken, checks: [check("lint", "failure"), check("test", "failure")] },
      noRemarks,
    );
    assert.deepEqual(failed.changes, [
      { kind: "checks-failed", failed: [check("test", "failure")] },
      {
        kind: "checks-finished",
        passed: 0,
        failing: [check("test", "failure"), check("lint", "failure")],
      },
    ]);
    const clean = evaluatePullRequestWatch(failed.next, detail(), noRemarks);
    assert.deepEqual(clean.changes, []);
    assert.deepEqual(evaluatePullRequestWatch(clean.next, broken, noRemarks).changes, [
      { kind: "checks-failed", failed: [check("lint", "failure")] },
      { kind: "conflicting" },
    ]);
  });

  it("reports failures on the first read only when CI was pending at the start", () => {
    const red = detail({ checks: [check("lint", "failure"), check("test", "pending")] });
    const pending = evaluatePullRequestWatch(
      watch({ awaitingBaseline: "all", checksPending: true }),
      red,
      noRemarks,
    );
    assert.deepEqual(pending.changes, [
      { kind: "checks-failed", failed: [check("lint", "failure")] },
    ]);
    assert.deepEqual(
      evaluatePullRequestWatch(
        pending.next,
        detail({ checks: [check("lint", "failure"), check("test", "success")] }),
        noRemarks,
      ).changes,
      [{ kind: "checks-finished", passed: 1, failing: [check("lint", "failure")] }],
    );
    assert.deepEqual(
      evaluatePullRequestWatch(
        watch({ awaitingBaseline: "all", checksPending: false }),
        red,
        noRemarks,
      ).changes,
      [],
    );

    // A read the host could not finish keeps the baseline and must keep the seed with it.
    const placeholder = { ...check("Workflow approval status", "pending"), placeholder: true };
    const incomplete = evaluatePullRequestWatch(
      watch({ awaitingBaseline: "all", checksPending: true }),
      detail({ checks: [check("lint", "success"), placeholder] }),
      noRemarks,
    );
    assert.deepEqual(incomplete.changes, []);
    assert.deepEqual(
      evaluatePullRequestWatch(
        incomplete.next,
        detail({ checks: [check("lint", "success"), check("gated", "failure")] }),
        noRemarks,
      ).changes,
      [
        { kind: "checks-failed", failed: [check("gated", "failure")] },
        { kind: "checks-finished", passed: 1, failing: [check("gated", "failure")] },
      ],
    );
  });

  it("reports a conflict and new remarks on the first read while baselining checks", () => {
    const green = detail({
      checks: [check("test", "success")],
      mergeability: "conflicting",
    });
    const comments = [
      remark("reviewer", "2026-10-02T11:00:00Z"),
      remark("reviewer", "2026-10-02T12:06:00Z"),
    ];
    const baseline = evaluatePullRequestWatch(watch({ awaitingBaseline: "all" }), green, comments);
    assert.deepEqual(baseline.changes, [
      { kind: "remarks", remarks: [comments[1]!] },
      { kind: "conflicting" },
    ]);
    assert.isTrue(baseline.next.passed);
    assert.isTrue(baseline.next.conflicting);
    assert.equal(baseline.next.wakes, 0);
    assert.deepEqual(evaluatePullRequestWatch(baseline.next, green, comments).changes, []);
  });

  it("reports success on checks that appear after a first read without any", () => {
    const empty = evaluatePullRequestWatch(
      watch({ awaitingBaseline: "all" }),
      detail({ checks: [] }),
      noRemarks,
    );
    assert.deepEqual(empty.changes, []);
    assert.isUndefined(empty.next.awaitingBaseline);
    assert.isTrue(empty.next.checksPending);
    assert.deepEqual(
      evaluatePullRequestWatch(
        empty.next,
        detail({ checks: [check("test", "success")] }),
        noRemarks,
      ).changes,
      [{ kind: "checks-passed", count: 1, required: false }],
    );
  });

  it("reports pending advisory checks finishing after a required-check baseline", () => {
    const initial = detail({
      checks: [{ ...check("test", "success"), required: true }, check("bot", "pending")],
    });
    const baseline = evaluatePullRequestWatch(
      watch({ awaitingBaseline: "all" }),
      initial,
      noRemarks,
    );
    assert.deepEqual(baseline.changes, []);
    const settled = evaluatePullRequestWatch(
      baseline.next,
      {
        ...initial,
        checks: [initial.checks[0]!, check("bot", "success")],
      },
      noRemarks,
    );
    assert.deepEqual(settled.changes, [{ kind: "checks-passed", count: 2, required: false }]);
    assert.deepEqual(
      evaluatePullRequestWatch(
        settled.next,
        {
          ...initial,
          checks: [initial.checks[0]!, check("bot", "success")],
        },
        noRemarks,
      ).changes,
      [],
    );
  });

  it("tells of a job held for a deployment review, and once more when the other checks pass", () => {
    const deploy = { ...check("deploy", "action-required"), url: `${run(1)}/job/2` };
    const running = evaluatePullRequestWatch(
      watch(),
      detail({ checks: [check("test", "pending"), deploy] }),
      noRemarks,
    );
    assert.deepEqual(running.changes, [{ kind: "maintainer-action", checks: [deploy] }]);

    // A read that misses the hold keeps the wake owed.
    const omitted = evaluatePullRequestWatch(
      running.next,
      detail({ checks: [check("test", "success")] }),
      noRemarks,
    );
    assert.deepEqual(omitted.changes, []);
    // A queued workflow is listed under its own name until its jobs start.
    const queued = evaluatePullRequestWatch(
      watch(),
      detail({ checks: [check("CI", "pending"), deploy] }),
      noRemarks,
    );
    const started = evaluatePullRequestWatch(
      queued.next,
      detail({ checks: [check("test", "pending"), deploy] }),
      noRemarks,
    );
    assert.deepEqual(started.changes, []);
    const held = detail({ checks: [check("test", "success"), deploy] });
    for (const before of [running, omitted, started]) {
      const settled = evaluatePullRequestWatch(before.next, held, noRemarks);
      assert.deepEqual(settled.changes, [
        { kind: "checks-passed", count: 1, required: false },
        { kind: "maintainer-action", checks: [deploy] },
      ]);
      assert.isFalse(settled.next.checksPending);
      assert.deepEqual(evaluatePullRequestWatch(settled.next, held, noRemarks).changes, []);
      // A rerun during the same hold is not more news.
      const rerun = evaluatePullRequestWatch(
        settled.next,
        detail({ checks: [check("test", "pending"), deploy] }),
        noRemarks,
      );
      assert.deepEqual(evaluatePullRequestWatch(rerun.next, held, noRemarks).changes, []);
    }

    // CI that registers after the hold, or fails and is fixed during it, owes the same wake.
    const alone = evaluatePullRequestWatch(watch(), detail({ checks: [deploy] }), noRemarks);
    const failing = evaluatePullRequestWatch(
      running.next,
      detail({ checks: [check("test", "failure"), deploy] }),
      noRemarks,
    );
    const late = evaluatePullRequestWatch(
      alone.next,
      detail({ checks: [check("test", "pending"), deploy] }),
      noRemarks,
    );
    for (const before of [late, failing]) {
      assert.deepEqual(evaluatePullRequestWatch(before.next, held, noRemarks).changes, [
        { kind: "checks-passed", count: 1, required: false },
        { kind: "maintainer-action", checks: [deploy] },
      ]);
    }

    // CI can finish between reads, right after a push or as another job is held.
    const pushed = { headSha: "bbbbbbbbbb", checks: [check("test", "success"), deploy] };
    const preview = { ...check("preview", "action-required"), url: `${run(1)}/job/3` };
    const both = { checks: [check("test", "success"), deploy, preview] };
    for (const [read, holds] of [
      [pushed, [deploy]],
      [both, [deploy, preview]],
    ] as const) {
      assert.deepEqual(evaluatePullRequestWatch(alone.next, detail(read), noRemarks).changes, [
        { kind: "checks-passed", count: 1, required: false },
        { kind: "maintainer-action", checks: holds },
      ]);
    }

    // An optional hold, or its job after approval, leaves the required checks to pass alone.
    const required = { ...check("test", "success"), required: true };
    for (const status of ["action-required", "pending"] as const) {
      const optional = { checks: [required, check("lint", "pending"), { ...deploy, status }] };
      const passed = evaluatePullRequestWatch(running.next, detail(optional), noRemarks);
      assert.deepEqual(passed.changes[0], { kind: "checks-passed", count: 1, required: true });
      // The same required checks are not told twice when the owed check goes away.
      const gone = detail({ checks: [required, deploy] });
      assert.deepEqual(evaluatePullRequestWatch(passed.next, gone, noRemarks).changes, []);
      // The deploy stays owed through a read that misses it.
      const missed = evaluatePullRequestWatch(
        passed.next,
        detail({ checks: [required] }),
        noRemarks,
      );
      const deployed = detail({ checks: [required, { ...deploy, status: "success" }] });
      assert.deepEqual(missed.changes, []);
      assert.deepEqual(evaluatePullRequestWatch(missed.next, deployed, noRemarks).changes, [
        { kind: "checks-passed", count: 2, required: false },
      ]);
    }
    const gated = detail({ checks: [required, { ...deploy, required: true }] });
    const blocked = evaluatePullRequestWatch(alone.next, gated, noRemarks);
    assert.deepEqual(blocked.changes, []);
  });

  it("tells of each held job in one workflow run, and keeps a hold that a read misses", () => {
    const job = (name: string, status: PullRequestCheck["status"], id: number) => ({
      ...check(name, status),
      url: `${run(1)}/job/${id}`,
    });
    const test = job("test", "success", 1);
    const staging = job("deploy-staging", "action-required", 2);
    const first = evaluatePullRequestWatch(watch(), detail({ checks: [test, staging] }), noRemarks);
    assert.deepEqual(first.changes, [{ kind: "maintainer-action", checks: [staging] }]);

    // v0.1.17 saved the bare run URL even when the first read sent no notice.
    const legacy = evaluatePullRequestWatch(
      watch({ headSha: first.next.headSha, awaitingApproval: [run(1)] }),
      detail({ checks: [test, staging] }),
      noRemarks,
    );
    assert.deepEqual(legacy.changes, first.changes);
    assert.deepEqual(legacy.next.awaitingApproval, first.next.awaitingApproval);

    const missed = evaluatePullRequestWatch(first.next, detail({ checks: [test] }), noRemarks);
    assert.deepEqual(missed.changes, []);
    assert.isFalse(missed.next.passed);

    const deployed = job("deploy-staging", "success", 2);
    const production = job("deploy-production", "action-required", 3);
    // Approving the first hold early keeps the wake owed for the checks still running.
    const lint = (status: PullRequestCheck["status"]) => ({ ...job("lint", status, 9), url: null });
    let early = evaluatePullRequestWatch(
      watch(),
      detail({ checks: [lint("pending"), staging] }),
      noRemarks,
    );
    early = evaluatePullRequestWatch(
      early.next,
      detail({ checks: [lint("pending"), deployed] }),
      noRemarks,
    );
    assert.deepEqual(early.changes, []);
    early = evaluatePullRequestWatch(
      early.next,
      detail({ checks: [lint("success"), deployed, production] }),
      noRemarks,
    );
    assert.deepEqual(early.changes, [
      { kind: "checks-passed", count: 2, required: false },
      { kind: "maintainer-action", checks: [production] },
    ]);
    const second = detail({ checks: [test, deployed, production] });
    const next = evaluatePullRequestWatch(missed.next, second, noRemarks);
    assert.deepEqual(next.changes, [
      { kind: "checks-passed", count: 2, required: false },
      { kind: "maintainer-action", checks: [production] },
    ]);
    const done = detail({ checks: [test, deployed, { ...production, status: "success" }] });
    assert.deepEqual(evaluatePullRequestWatch(next.next, done, noRemarks).changes, [
      { kind: "checks-passed", count: 3, required: false },
    ]);
  });

  it("reports each workflow awaiting approval once, even across incomplete reads", () => {
    const bot = check("bot", "success");
    const approval = { ...check("CI", "action-required"), url: run(1) };
    const gated = detail({ checks: [bot, approval] });
    const first = evaluatePullRequestWatch(watch(), gated, noRemarks);
    assert.deepEqual(first.changes, [{ kind: "maintainer-action", checks: [approval] }]);

    const heldOnly = detail({ checks: [approval] });
    const upgraded = evaluatePullRequestWatch(
      watch({ headSha: first.next.headSha, awaitingApproval: [run(1)] }),
      heldOnly,
      noRemarks,
    );
    assert.deepEqual(upgraded.changes, first.changes);
    assert.deepEqual(evaluatePullRequestWatch(upgraded.next, heldOnly, noRemarks).changes, []);

    // GitHub's approval read can answer empty while the rest of the checks read fine.
    const missing = evaluatePullRequestWatch(first.next, detail({ checks: [bot] }), noRemarks);
    assert.deepEqual(missing.changes, []);
    assert.isFalse(missing.next.passed);
    assert.deepEqual(evaluatePullRequestWatch(missing.next, gated, noRemarks).changes, []);
    const later = { ...check("Preview", "action-required"), url: run(2) };
    const another = { ...approval, url: run(3) };
    const batch = detail({ checks: [approval, later, another, later] });
    const more = evaluatePullRequestWatch(missing.next, batch, noRemarks);
    assert.deepEqual(more.changes, [{ kind: "maintainer-action", checks: [later, another] }]);
    assert.deepEqual(evaluatePullRequestWatch(more.next, batch, noRemarks).changes, []);

    const unnamed = { ...check("Docs", "action-required"), url: null };
    const named = detail({ checks: [bot, unnamed] });
    const alone = evaluatePullRequestWatch(watch(), named, noRemarks);
    assert.deepEqual(alone.changes, [{ kind: "maintainer-action", checks: [unnamed] }]);
    const placeholder = { ...unnamed, name: "Workflow approval status", placeholder: true };
    const unlisted = evaluatePullRequestWatch(
      alone.next,
      detail({ checks: [bot, placeholder] }),
      noRemarks,
    );
    assert.deepEqual(unlisted.changes, []);
    assert.isFalse(unlisted.next.passed);
    assert.deepEqual(evaluatePullRequestWatch(unlisted.next, named, noRemarks).changes, []);
    const dropped = evaluatePullRequestWatch(alone.next, detail({ checks: [bot] }), noRemarks);
    assert.deepEqual(dropped.changes, []);
    assert.isFalse(dropped.next.passed);
    assert.deepEqual(dropped.next.awaitingApproval, [unnamed.name]);
    assert.deepEqual(evaluatePullRequestWatch(dropped.next, named, noRemarks).changes, []);
    const namedPending = evaluatePullRequestWatch(
      dropped.next,
      detail({
        checks: [
          { ...bot, required: true },
          { ...unnamed, status: "pending" },
        ],
      }),
      noRemarks,
    );
    assert.deepEqual(namedPending.changes, []);
    assert.isFalse(namedPending.next.passed);
    const namedDone = detail({ checks: [bot, { ...unnamed, status: "success" }] });
    const namedFinished = evaluatePullRequestWatch(namedPending.next, namedDone, noRemarks);
    assert.deepEqual(namedFinished.changes, [{ kind: "checks-passed", count: 2, required: false }]);
    assert.deepEqual(namedFinished.next.awaitingApproval, []);
    assert.deepEqual(
      evaluatePullRequestWatch(namedFinished.next, namedDone, noRemarks).changes,
      [],
    );
    const pushed = detail({ headSha: "bbbbbbbbbb", checks: [bot] });
    assert.deepEqual(evaluatePullRequestWatch(missing.next, pushed, noRemarks).changes, [
      { kind: "checks-passed", count: 1, required: false },
    ]);

    // Approved, the run's jobs carry their own names under the run's URL.
    const job = { ...check("lint", "success"), url: `${run(1)}/job/7` };
    const pending = { ...check("test", "pending"), url: `${run(1)}/job/8` };
    const required = { ...bot, required: true };
    const gatedRequired = detail({ checks: [required, approval] });
    const running = evaluatePullRequestWatch(
      evaluatePullRequestWatch(watch(), gatedRequired, noRemarks).next,
      detail({ checks: [required, job, pending] }),
      noRemarks,
    );
    assert.deepEqual(running.changes, []);
    assert.isFalse(running.next.passed);
    assert.deepEqual(running.next.awaitingApproval, [`${run(1)}/`]);
    const overlap = evaluatePullRequestWatch(
      running.next,
      detail({ checks: [required, job, { ...pending, url: `${run(2)}/job/9` }] }),
      noRemarks,
    );
    assert.deepEqual(overlap.changes, []);
    assert.isFalse(overlap.next.passed);
    assert.deepEqual(overlap.next.awaitingApproval, [`${run(1)}/`]);
    const unlinked = evaluatePullRequestWatch(
      overlap.next,
      detail({ checks: [required, job, { ...pending, url: null }] }),
      noRemarks,
    );
    assert.deepEqual(unlinked.changes, []);
    assert.isFalse(unlinked.next.passed);
    assert.deepEqual(unlinked.next.awaitingApproval, [`${run(1)}/`]);
    const advisory = evaluatePullRequestWatch(
      unlinked.next,
      detail({ checks: [required, job, { ...pending, url: "https://ci.example/test" }] }),
      noRemarks,
    );
    assert.deepEqual(advisory.changes, [{ kind: "checks-passed", count: 1, required: true }]);
    assert.deepEqual(advisory.next.awaitingApproval, []);
    const completed = detail({ checks: [required, job, { ...pending, status: "success" }] });
    const finished = evaluatePullRequestWatch(unlinked.next, completed, noRemarks);
    assert.deepEqual(finished.changes, [{ kind: "checks-passed", count: 1, required: true }]);
    assert.deepEqual(finished.next.awaitingApproval, []);
    assert.deepEqual(evaluatePullRequestWatch(finished.next, completed, noRemarks).changes, []);

    const done = evaluatePullRequestWatch(missing.next, detail({ checks: [bot, job] }), noRemarks);
    assert.deepEqual(done.changes, [{ kind: "checks-passed", count: 2, required: false }]);
  });

  // regression: #32276 a pending read on the same head forgot the pass already told
  it.each([false, true])(
    "checks passing again after a pending read is not news (required: %s)",
    (required) => {
      const at = (status: PullRequestCheck["status"]) =>
        detail({ checks: [{ ...check("test", status), required }] });
      const passed = evaluatePullRequestWatch(watch(), at("success"), noRemarks);
      assert.deepEqual(passed.changes, [{ kind: "checks-passed", count: 1, required }]);
      const rerun = evaluatePullRequestWatch(passed.next, at("pending"), noRemarks);
      assert.deepEqual(rerun.changes, []);
      assert.deepEqual(evaluatePullRequestWatch(rerun.next, at("success"), noRemarks).changes, []);
    },
  );

  // regression: #30530 a failure told while other checks ran left the agent waiting for them forever
  it.each([true, false])(
    "wakes once when the other checks finish after one failed (required: %s)",
    (required) => {
      const gated = (name: string, status: PullRequestCheck["status"]) => ({
        ...check(name, status),
        required,
      });
      const labels = gated("labels", "failure");
      const running = detail({
        checks: [labels, gated("test", "pending"), gated("docs", "pending")],
      });
      const failure = evaluatePullRequestWatch(watch(), running, noRemarks);
      assert.deepEqual(failure.changes, [{ kind: "checks-failed", failed: [labels] }]);
      assert.deepEqual(evaluatePullRequestWatch(failure.next, running, noRemarks).changes, []);

      const done = detail({ checks: [labels, gated("test", "success"), gated("docs", "skipped")] });
      const finished = evaluatePullRequestWatch(failure.next, done, noRemarks);
      assert.deepEqual(finished.changes, [
        { kind: "checks-finished", passed: 1, failing: [labels] },
      ]);
      assert.equal(
        pullRequestWatchMessage({
          number: 1,
          url: "https://github.com/o/r/pull/1",
          baseBranch: "main",
          headSha: finished.next.headSha,
          report: finished,
        }).notification.outcome,
        "failed",
      );
      assert.deepEqual(evaluatePullRequestWatch(finished.next, done, noRemarks).changes, []);

      // A later job running and passing is not more news.
      const botPending = detail({ checks: [...done.checks, check("bot", "pending")] });
      const churn = evaluatePullRequestWatch(finished.next, botPending, noRemarks);
      assert.deepEqual(churn.changes, []);
      const botDone = detail({ checks: [...done.checks, check("bot", "success")] });
      assert.deepEqual(evaluatePullRequestWatch(churn.next, botDone, noRemarks).changes, []);

      // A watch started after the failure is still owed the news that the rest finished.
      const late = evaluatePullRequestWatch(watch({ awaitingBaseline: "all" }), running, noRemarks);
      assert.deepEqual(late.changes, []);
      assert.deepEqual(
        evaluatePullRequestWatch(late.next, done, noRemarks).changes,
        finished.changes,
      );
    },
  );

  it("wakes when a rerun finishes while another failure still blocks the checks", () => {
    const labels = check("labels", "failure");
    const test = { ...check("test", "failure"), attemptId: "CR_7", url: `${run(1)}/job/7` };
    const both = detail({ checks: [labels, test] });
    // Nothing else ran when these failed, so their own wake is the last word.
    const failed = evaluatePullRequestWatch(watch(), both, noRemarks);
    assert.deepEqual(failed.changes, [{ kind: "checks-failed", failed: [labels, test] }]);
    assert.deepEqual(evaluatePullRequestWatch(failed.next, both, noRemarks).changes, []);

    // A retry can fail on the same head before the next read ever sees it pending.
    const legacy = watch({ headSha: failed.next.headSha, failedChecks: ["test", "test"] });
    const status = { ...check("test", "failure"), url: `${run(2)}/job/9` };
    const seeded = evaluatePullRequestWatch(legacy, detail({ checks: [status, test] }), noRemarks);
    assert.deepEqual(seeded.changes, []);
    const retry = { ...test, attemptId: "CR_8", url: `${run(1)}/job/8` };
    const red = detail({ checks: [retry, { ...status, url: `${run(2)}/job/10` }] });
    const retried = evaluatePullRequestWatch(seeded.next, red, noRemarks);
    assert.deepEqual(retried.changes, [{ kind: "checks-failed", failed: [retry] }]);
    assert.deepEqual(evaluatePullRequestWatch(retried.next, red, noRemarks).changes, []);

    const rerun = evaluatePullRequestWatch(
      failed.next,
      detail({ checks: [labels, check("test", "pending")] }),
      noRemarks,
    );
    assert.deepEqual(rerun.changes, []);
    const recovered = detail({ checks: [labels, check("test", "success")] });
    assert.deepEqual(evaluatePullRequestWatch(rerun.next, recovered, noRemarks).changes, [
      { kind: "checks-finished", passed: 1, failing: [labels] },
    ]);

    // A rerun that starts and ends between two reads is the same news.
    assert.deepEqual(evaluatePullRequestWatch(failed.next, recovered, noRemarks).changes, [
      { kind: "checks-finished", passed: 1, failing: [labels] },
    ]);

    const pushed = detail({ ...recovered, headSha: "bbbbbbbbbb" });
    assert.deepEqual(evaluatePullRequestWatch(rerun.next, pushed, noRemarks).changes, [
      { kind: "checks-failed", failed: [labels] },
      { kind: "checks-finished", passed: 1, failing: [labels] },
    ]);
  });

  it("starts the no-checks clock while a fresh watch awaits its baseline", () => {
    assert.deepEqual(
      anHourLater(watch({ awaitingBaseline: "all" }), detail({ checks: [] })).flat(),
      ["no-checks"],
    );
  });

  it.each([15, 20])(
    "does not restart the no-checks clock when the first readable head arrives at minute %i",
    (firstKnown) => {
      let current = watch({ awaitingBaseline: "all" });
      const notices: number[] = [];
      for (const minute of [0, 15, 20, 35]) {
        const read = detail({
          headSha: minute < firstKnown ? undefined : "aaaaaaaaaa",
          checks: [],
        });
        const report = evaluatePullRequestWatch(current, read, noRemarks, minute * 60_000);
        if (report.changes.some((change) => change.kind === "no-checks")) notices.push(minute);
        current = report.next;
      }
      assert.deepEqual(notices, [15]);
      assert.isFalse(current.checksPending);
    },
  );

  it("starts the missing-checks timer for a legacy watch with no known head or clock", () => {
    assert.deepEqual(anHourLater(watch(), detail({ checks: [] })).flat(), ["no-checks"]);
  });

  it("leaves a partial baseline without a clock alone when the head becomes readable", () => {
    assert.deepEqual(
      anHourLater(watch({ awaitingBaseline: "checks" }), detail({ checks: [] })).flat(),
      [],
    );
  });

  it("tells of a new head without checks on any host when checks ran on the previous one", () => {
    const host = { provider: "azure-devops" } as const;
    const running = evaluatePullRequestWatch(watch(), detail(host), noRemarks).next;
    const withoutChecks = detail({ ...host, headSha: "bbbbbbbbbb", checks: [] });
    assert.deepEqual(anHourLater(running, withoutChecks).flat(), ["no-checks"]);
    assert.deepEqual(anHourLater(watch({ headSha: "aaaaaaaaaa" }), withoutChecks).flat(), []);
  });

  it("tells an agent that holds its thread until merge that no checks reported on any host", () => {
    const host = { provider: "azure-devops" } as const;
    assert.deepEqual(
      anHourLater(
        watch({ awaitingBaseline: "all", until: "merged" }),
        detail({ ...host, checks: [] }),
      ).flat(),
      ["no-checks"],
    );
  });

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

  // A check that started and finished between reads left the agent waiting on a watch that never woke.
  it("reports passed once more for a check that shows up already passed where none is required", () => {
    const first = evaluatePullRequestWatch(
      watch(),
      detail({ checks: [check("test", "success")] }),
      noRemarks,
    );
    assert.deepEqual(first.changes, [{ kind: "checks-passed", count: 1, required: false }]);
    const both = detail({ checks: [check("test", "success"), check("e2e", "success")] });
    const second = evaluatePullRequestWatch(first.next, both, noRemarks);
    assert.deepEqual(second.changes, [{ kind: "checks-passed", count: 2, required: false }]);
    // regression: #16208 a check list that varies between reads must not wake again and again
    const flipped = evaluatePullRequestWatch(
      second.next,
      detail({ checks: [check("test", "success")] }),
      noRemarks,
    );
    assert.deepEqual(flipped.changes, []);
    assert.deepEqual(evaluatePullRequestWatch(flipped.next, both, noRemarks).changes, []);

    // Advisory names told earlier do not hide a check that later turns required.
    const required = (name: string) => ({ ...check(name, "success"), required: true });
    const promoted = evaluatePullRequestWatch(
      second.next,
      detail({ checks: [required("test"), check("e2e", "success")] }),
      noRemarks,
    );
    assert.deepEqual(promoted.changes, []);
    const gated = detail({
      checks: [required("test"), required("e2e"), check("deploy", "pending")],
    });
    assert.deepEqual(evaluatePullRequestWatch(promoted.next, gated, noRemarks).changes, [
      { kind: "checks-passed", count: 2, required: true },
    ]);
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

  it("skips routine Vercel deployments but reports actionable edits to the same table", () => {
    const updated =
      '<relative-time datetime="2026-10-02T12:05:00.000Z">Oct 2, 2026 12:05pm UTC</relative-time>';
    const deployment = (status: string, actions = "") =>
      `| [app](https://vercel.com/app) | ![${status}](https://vercel.com/static/status/icon.svg) [${status}](https://vercel.com/app) | ${actions} | ${updated} |`;
    const ready = deployment(
      "Ready",
      "[Preview](https://app.vercel.app), [v0](https://v0.app/app)",
    );
    const button =
      '<a href="https://vercel.com/vercel-agent/request-review?owner=o&repo=r&pr=1" rel="noreferrer"><picture><source media="(prefers-color-scheme: dark)" srcset="https://agents-vade-review.vercel.sh/request-review-dark.svg"><source media="(prefers-color-scheme: light)" srcset="https://agents-vade-review.vercel.sh/request-review-light.svg"><img src="https://agents-vade-review.vercel.sh/request-review-light.svg" alt="Request Review"></picture></a>';
    const summary: PullRequestComment = {
      ...remark(
        "vercel",
        "2026-10-02T12:05:00Z",
        `[vc]: #metadata
The latest updates on your projects. Learn more about [Vercel for GitHub](https://vercel.link/github-learn-more).

| Project | Deployment | Actions | Updated |
| :--- | :----- | :------ | :------ |
${ready}
${deployment("Skipped")}

${button}`,
      ),
      kind: "issue-comment",
      path: null,
    };
    const first = evaluatePullRequestWatch(watch(), detail(), [summary]);
    assert.deepEqual(first.changes, []);
    assert.equal(first.next.wakes, 0);
    assert.equal(first.next.remarksThrough, summary.createdAt);

    for (const [routine, actionable] of [
      [ready, deployment("Error")],
      [ready, deployment("Ready", "[v0](https://v0.app/app),[Inspect](https://vercel.com/error)")],
      [ready, ready.replace(updated, "Action required")],
      [button, `<a href="https://vercel.com/app">Action required</a> ${button}`],
    ] as const) {
      const edited = {
        ...summary,
        body: summary.body.replace(routine, actionable),
        editedAt: "2026-10-02T12:06:00Z",
      };
      const report = evaluatePullRequestWatch(first.next, detail(), [edited]);
      assert.deepEqual(report.changes, [{ kind: "remarks", remarks: [edited] }]);
    }
  });

  it("records Codex progress without waking the agent and reports findings and the edited result", () => {
    const codexSummary = (
      status: "running" | "completed",
      findings: boolean | null,
      heading: string,
    ): PullRequestComment => {
      const state = JSON.stringify({
        code_review: {
          commit_sha: "aaaaaaaaaa",
          has_any_findings: findings,
          has_unresolved_findings: findings,
          status,
        },
        security_review: {
          commit_sha: null,
          has_any_findings: null,
          has_unresolved_findings: null,
          status: null,
        },
      });
      return {
        ...remark(
          "chatgpt-codex-connector[bot]",
          "2026-10-02T12:05:00Z",
          `<!-- codex-pull-request-review-summary -->
<!-- codex-review-state:v1 ${state} -->

<details>
<summary><strong>Codex Review Summary</strong>: ${heading}</summary>`,
        ),
        kind: "issue-comment",
        path: null,
      };
    };
    const first = evaluatePullRequestWatch(watch(), detail(), [
      codexSummary("running", null, "🔄 Running"),
    ]);
    assert.deepEqual(first.changes, []);
    assert.equal(first.next.wakes, 0);

    const finding = codexSummary("running", true, "🔄 Running");
    assert.deepEqual(evaluatePullRequestWatch(watch(), detail(), [finding]).changes, [
      { kind: "remarks", remarks: [finding] },
    ]);

    const completed = {
      ...codexSummary("completed", false, "✅ Completed"),
      editedAt: "2026-10-02T12:06:00Z",
    };
    const result = evaluatePullRequestWatch(first.next, detail(), [completed]);
    assert.deepEqual(result.changes, [{ kind: "remarks", remarks: [completed] }]);
    assert.deepEqual(evaluatePullRequestWatch(result.next, detail(), [completed]).changes, []);
  });

  it("reports a CodeRabbit limit notice only when its failed checks are news", () => {
    const limit =
      "<!-- This is an auto-generated comment: rate limited by coderabbit.ai -->\n\n> [!WARNING]\n> ## Review limit reached\n";
    const checks = "<!-- pre_merge_checks_walkthrough_start -->\n";
    const docs = `${checks}Failed checks (1 warning)\n| Docstring Coverage |`;
    const title = `${checks}Failed checks: 1 warning\n| Title check |`;
    let watching = watch();
    const wakes = [
      docs,
      limit + docs,
      limit + title,
      limit + title,
      "All passed",
      limit + title,
    ].map((body, minute) => {
      const report = evaluatePullRequestWatch(watching, detail(), [
        {
          ...remark("coderabbitai[bot]", "2026-10-02T12:05:00Z", body),
          id: "summary",
          kind: "issue-comment",
          editedAt: `2026-10-02T12:1${minute}:00Z`,
        },
      ]);
      watching = report.next;
      return report.changes.length;
    });
    assert.deepEqual(wakes, [1, 0, 1, 0, 1, 1]);
  });

  it("skips a CodeRabbit limit notice when only its walkthrough mentions failed checks", () => {
    const notice = {
      ...remark(
        "coderabbitai[bot]",
        "2026-10-02T12:05:00Z",
        `<!-- This is an auto-generated comment: rate limited by coderabbit.ai -->

> [!WARNING]
> ## Review limit reached
>

<!-- walkthrough_start -->
The guide gains a section called Failed checks.
<!-- walkthrough_end -->
<!-- pre_merge_checks_walkthrough_start -->
| Title check | Passed | The title names the Failed checks section. |
<!-- pre_merge_checks_walkthrough_end -->`,
      ),
      kind: "issue-comment" as const,
    };
    assert.deepEqual(evaluatePullRequestWatch(watch(), detail(), [notice]).changes, []);
  });

  it("keeps other replies and outcomes actionable beside CodeRabbit progress and limit notices", () => {
    const limitMarker = "<!-- This is an auto-generated comment: rate limited by coderabbit.ai -->";
    const limitNotice = `${limitMarker}\n\n> [!WARNING]\n> ## Review limit reached\n> \n> Wait.`;
    const bodies = [
      codeRabbitReply("Full review triggered.", "Actions performed"),
      limitNotice,
      `${limitNotice.padEnd(2_500)}\n<!-- pre_merge_checks_walkthrough_start -->\n<summary>❌ Failed checks (1 warning)</summary>`,
      `${limitMarker}\n\n> [!IMPORTANT]\n> ## Review skipped\n> \n> Too many files!`,
      codeRabbitReply("Unable to review.", "Action not completed"),
      codeRabbitReply("Here is the answer to your question."),
      "Review triggered.",
      codeRabbitReply("Review triggered.").replace(
        "<!-- This is an auto-generated reply by CodeRabbit -->",
        "",
      ),
    ];
    const comments = [
      ...bodies.map((body, index) => ({
        ...remark("coderabbitai[bot]", "2026-10-02T12:06:00Z", body),
        id: `coderabbit-${index}`,
      })),
      remark("other-bot[bot]", "2026-10-02T12:06:00Z", bodies[0]),
      remark("reviewer", "2026-10-02T12:06:00Z", bodies[0]),
    ];
    const report = evaluatePullRequestWatch(watch(), detail(), comments);
    assert.deepEqual(report.changes, [{ kind: "remarks", remarks: comments.slice(2) }]);
    assert.deepEqual(evaluatePullRequestWatch(report.next, detail(), comments).changes, []);
  });

  it.each([
    [
      "a bot's leading badge",
      '<a href="https://app.coderabbit.ai/change-stack/o/r/pull/1?cs_source=review_comment"><picture><source media="(prefers-color-scheme: dark)" srcset="https://coderabbit.ai/badge-dark.svg"><img alt="Severity > `Minor`" src="https://coderabbit.ai/badge.svg"></picture></a>\r\n\r\n_⚠️ Potential issue_ | _🟠 Major_\r\n\r\n**Guard the empty list.**',
      "_⚠️ Potential issue_ | _🟠 Major_ **Guard the empty list.**",
    ],
  ])("quotes a remark's text without its HTML tags: %s", (_name, body, quoted) => {
    const report = evaluatePullRequestWatch(watch(), detail(), [
      remark("reviewer", "2026-10-02T12:06:00Z", body),
    ]);
    const { text } = pullRequestWatchMessage({
      number: 1,
      url: "https://github.com/o/r/pull/1",
      baseBranch: "main",
      headSha: null,
      report,
    });
    assert.include(text, `: "${quoted}" `);
  });

  it("reports a conflict once, until the branch is clean again", () => {
    const conflicting = detail({ mergeability: "conflicting" });
    const first = evaluatePullRequestWatch(watch(), conflicting, noRemarks);
    assert.deepEqual(first.changes, [{ kind: "conflicting" }]);
    const { headSha: _unreadHead, ...headUnread } = conflicting;
    const unread = evaluatePullRequestWatch(first.next, headUnread, noRemarks);
    assert.deepEqual(unread.changes, []);
    assert.deepEqual(evaluatePullRequestWatch(unread.next, conflicting, noRemarks).changes, []);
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
    const pushed = { headSha: "bbbbbbbbbb" };
    const recomputed = evaluatePullRequestWatch(
      first.next,
      detail({ ...pushed, mergeability: "unknown" }),
      noRemarks,
    );
    assert.deepEqual(
      evaluatePullRequestWatch(
        recomputed.next,
        detail({ ...pushed, mergeability: "conflicting" }),
        noRemarks,
      ).changes,
      [{ kind: "conflicting" }],
    );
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

describe("watch delivery", () => {
  const stamp = {
    host: "github.com",
    repository: "o/r",
    number: 1,
    watchStartedAt: STARTED,
    headSha: "aaaaaaaaaa",
  };
  const link = {
    ...stamp,
    url: "https://github.com/o/r/pull/1",
    linkedAt: STARTED,
    source: "manual" as const,
    snapshot: null,
    stack: null,
  };
  const notice = (checks: readonly PullRequestCheck[], pullRequest = stamp) => {
    const wake = pullRequestWatchMessage({
      ...link,
      baseBranch: "main",
      report: evaluatePullRequestWatch(watch(), detail({ checks }), noRemarks),
    });
    if (wake.notification.source.kind !== "monitor") throw new Error("Expected a monitor wake");
    return {
      text: wake.text,
      notification: {
        ...wake.notification,
        source: { ...wake.notification.source, pullRequest },
      },
    };
  };
  const queued = (first: ReturnType<typeof notice>) => {
    const id = MessageId.make("message-1");
    const now = DateTime.makeUnsafe(STARTED);
    return {
      thread: { pullRequests: [link] },
      runs: [{ userMessageId: id, status: "queued" as const }],
      messages: [
        {
          ...first,
          id,
          threadId: ThreadId.make("thread-1"),
          runId: null,
          nodeId: null,
          role: "user" as const,
          createdBy: "system" as const,
          creationSource: "server" as const,
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
    };
  };

  it("adds approvals for a queued watch, bounding the visible list and preserving the count", () => {
    const previous = queued(notice([check("first", "action-required")]));
    const incoming = notice(
      Array.from({ length: 11 }, (_, i) => check("run-" + i, "action-required")),
    );
    const combined = combineQueuedCheckNotice(previous, incoming);
    assert.equal(combined?.id, previous.messages[0]?.id);
    assert.include(combined?.text ?? "", "first");
    assert.include(combined?.text ?? "", "run-8");
    assert.notInclude(combined?.text ?? "", "run-9");
    assert.include(combined?.text ?? "", "and 2 more");
    assert.isUndefined(combineQueuedCheckNotice({ ...previous, runs: [] }, incoming));
  });

  it("replaces a queued failure snapshot only for this registration, PR and commit", () => {
    const previous = queued(notice([check("previous", "failure")]));
    const checks = [check("retry", "failure")];
    const incoming = notice(checks);
    assert.equal(combineQueuedCheckNotice(previous, incoming)?.text, incoming.text);
    for (const changed of [
      { repository: "o/other" },
      { headSha: "cccccccccc" },
      { watchStartedAt: "2026-10-02T13:00:00.000Z" },
    ]) {
      assert.isUndefined(
        combineQueuedCheckNotice(previous, notice(checks, { ...stamp, ...changed })),
      );
    }
  });

  it("reports each PR once and includes terminal and active instructions only once", () => {
    const ended = pullRequestWatchEndMessage({
      number: 2,
      url: "https://github.com/o/r/pull/2",
      detail: {
        state: "merged",
        baseBranch: "main",
        mergedBy: "alex",
        mergeCommitSha: "abcdef123",
      },
    });
    const combined = combinePullRequestWatchWakes([
      notice([check("test", "failure")]),
      ended,
      pullRequestWatchEndMessage({
        number: 3,
        url: "https://github.com/o/r/pull/3",
        detail: { state: "closed", baseBranch: "main" },
      }),
    ]);
    assert.equal(combined.notification.outcome, "failed");
    assert.include(combined.text, "merged into main by alex as abcdef1");
    assert.include(combined.text, "closed without merging");
    assert.equal(combined.text.split(PULL_REQUEST_ENDED_CLOSING).length, 2);
    assert.equal(combined.text.split("call unwatch_pull_request").length, 2);
  });

  it("keeps a renewal through a read and distinguishes running checks from a guaranteed wake", () => {
    const requestedAt = "2026-10-02T12:50:00.000Z";
    const running = evaluatePullRequestWatch(watch({ requestedAt }), detail(), noRemarks).next;
    assert.equal(running.requestedAt, requestedAt);
    assert.isTrue(pullRequestWatchWillWake({ ...link, watch: running }));
    assert.isFalse(pullRequestWatchWillWake({ ...link, watch: { ...running, passed: true } }));
    assert.isTrue(pullRequestWatchWillWake({ ...link, watch: watch({ until: "merged" }) }));
    assert.isFalse(
      pullRequestWatchWillWake({ ...link, watch: running, source: "stack-dismissed" }),
    );
  });
});
