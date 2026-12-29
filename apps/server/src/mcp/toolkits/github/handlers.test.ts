import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { caller, detail, harness, head, projectId } from "./testkit.ts";

it.effect(
  "reads the branch PR including selected diff, checks and artifacts, only in the verified project",
  () =>
    Effect.gen(function* () {
      const h = yield* harness({
        api: (input) => {
          if (input.operation === "findBranchPullRequest") return [{ number: 7 }];
          if (input.operation === "getPullRequestArtifacts")
            return [
              {
                number: 3,
                name: "build",
                type: "generic",
                body: "Untrusted report",
                commit_oid: head,
                updated_at: "2026-08-01T00:00:00Z",
              },
            ];
          throw new Error(input.operation);
        },
      });
      const result = yield* h.call("pull_request_read", {
        include: ["body", "checks", "diff", "threads", "artifacts"],
      });
      expect(result).toMatchObject({
        number: 7,
        headSha: head,
        checks: { passed: 1, failed: ["test"] },
        conversation: { reviewThreads: [] },
        unresolvedThreads: 0,
        artifacts: { items: [{ number: 3, type: "generic", name: "build" }] },
        diff: { truncated: false },
      });
      expect(result.diff?.patch).toContain("+new");
      expect(result.artifacts?.items[0]).not.toHaveProperty("body");
      expect(
        h.requests.every((r) => r.host === "github.com" && r.path.startsWith("repos/acme/demo/")),
      ).toBe(true);
      expect(h.approvals).toEqual([]);
      expect(
        yield* h
          .call("pull_request_read", { number: 3, repository: "evil/demo" })
          .pipe(Effect.flip),
      ).toMatchObject({ code: "capability_denied" });
      expect(h.reads).toEqual([7]);
    }),
);

it.effect("keeps actionable runs on the first read and offers all runs on demand", () =>
  Effect.gen(function* () {
    const h = yield* harness({
      detail: () => ({
        ...detail,
        checks: [
          ...detail.checks,
          { ...detail.checks[0]!, name: "allowed", status: "neutral" },
          { ...detail.checks[0]!, name: "unused", status: "skipped" },
          { ...detail.checks[0]!, name: "deploy", status: "action-required" },
          { ...detail.checks[0]!, name: "unknown", status: "neutral", placeholder: true },
        ],
      }),
    });
    const result = yield* h.call("pull_request_read", { number: 7, include: ["checks"] });
    expect(result.checks).toEqual({
      passed: 1,
      skipped: 1,
      neutral: 1,
      failed: ["test"],
      pending: 1,
      awaitingApproval: ["deploy"],
      incomplete: true,
    });
    expect(result.checkRuns?.map((c) => c.name)).toEqual(["test", "deploy", "unknown"]);
    const all = yield* h.call("pull_request_read", {
      number: 7,
      cursor: result.passedAndSkippedRunsCursor!,
    });
    expect(all.checkRuns).toHaveLength(6);
    expect(all.passedAndSkippedRunsCursor).toBeUndefined();
  }),
);

it.effect(
  "abbreviates only automated PR status reports and recovers their exact original text",
  () =>
    Effect.gen(function* () {
      const body =
        "CI report<details><summary>Failure</summary>" + "info".repeat(300) + "</details>";
      const author = { login: "bot", isBot: true, name: null, avatarUrl: null };
      const comment = {
        id: "status",
        author,
        body,
        createdAt: "2026-08-10T00:00:00.000Z",
        kind: "issue-comment" as const,
        reviewState: null,
        path: null,
        url: null,
      };
      const h = yield* harness({
        service: {
          activity: () =>
            Effect.succeed({
              comments: [
                comment,
                { ...comment, id: "person", author: { ...author, isBot: false } },
                { ...comment, id: "review", kind: "review" as const },
                { ...comment, id: "inline", kind: "review-comment" as const },
              ],
              commentCount: 4,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        },
      });
      const result = yield* h.call("pull_request_read", { number: 7, include: ["comments"] });
      const comments = result.conversation!.comments!;
      expect(comments[0]!.body).toContain("Failure");
      expect(comments[0]!.body.length).toBeLessThan(body.length);
      expect(comments.slice(1).map((c) => c.body)).toEqual([body, body, body]);
      const full = yield* h.call("pull_request_read", {
        number: 7,
        cursor: comments[0]!.fullTextCursor!,
      });
      expect(full.conversation?.comments).toEqual([comment]);
    }),
);

it.effect(
  "paginates feedback by size, fetches inline replies, and resumes past resolved threads",
  () =>
    Effect.gen(function* () {
      const reply = {
        id: "c1",
        author: null,
        body: "start",
        createdAt: "2026-08-10T00:00:00.000Z",
        url: null,
      };
      const thread = {
        id: "r1",
        path: "app.ts",
        line: 1,
        side: "right" as const,
        isResolved: false,
        isOutdated: false,
        comments: [reply],
        nextCommentsCursor: "next",
      };
      const h = yield* harness({
        service: {
          activity: () =>
            Effect.succeed({
              comments: [
                {
                  ...reply,
                  id: "large",
                  kind: "issue-comment" as const,
                  body: "x".repeat(32001),
                  reviewState: null,
                  path: null,
                },
              ],
              commentCount: 1,
              commentsTruncated: false,
              reviewThreads: [{ ...thread, id: "old", isResolved: true }, thread],
              commits: [],
            }),
          threadComments: (input, mode) => {
            expect(input).toMatchObject({ threadId: "r1", cursor: "next" });
            expect(mode).toBe("conversation");
            return Effect.succeed({
              comments: [{ ...reply, id: "c2", body: "resolved?" }],
              nextCursor: null,
            });
          },
        },
      });
      const result = yield* h.call("pull_request_read", {
        number: 7,
        include: ["threads", "comments"],
      });
      expect(result.conversation?.reviewThreads).toMatchObject([
        { id: "r1", comments: [{ id: "c1" }, { id: "c2" }] },
      ]);
      expect(result.conversation?.reviewThreads?.[0]?.nextCommentsCursor).toBeUndefined();
      expect(result.conversation?.comments).toEqual([]);
      expect(result.conversation?.truncated).toBe(true);
      const next = yield* h.call("pull_request_read", {
        number: 7,
        cursor: result.conversation!.nextCursor!,
      });
      expect(next.conversation).toMatchObject({
        reviewThreads: [],
        comments: [{ id: "large" }],
        truncated: false,
        nextCursor: null,
      });
      expect(
        (yield* h.call("pull_request_read", {
          number: 7,
          include: ["comments"],
          cursor: "conversation:1",
        })).conversation?.comments,
      ).toEqual([]);
      yield* h
        .call("pull_request_read", { number: 7, include: ["comments"], cursor: "invalid" })
        .pipe(Effect.flip);
    }),
);

it.effect("continues legacy pages after the visible review threads already returned", () =>
  Effect.gen(function* () {
    const reviewThreads = Array.from({ length: 23 }, (_, i) => ({
      id: String(i),
      path: "test.ts",
      line: 1,
      side: "right" as const,
      isResolved: i === 0 || i === 7,
      isOutdated: false,
      comments: [],
    }));
    const h = yield* harness({
      service: {
        activity: () =>
          Effect.succeed({
            comments: [],
            commentCount: 0,
            commentsTruncated: false,
            reviewThreads,
            commits: [],
          }),
      },
    });
    const page = { number: 7, include: ["threads"] as const, cursor: "conversation:20" };
    const rest = yield* h.call("pull_request_read", page);
    expect(rest.conversation?.reviewThreads?.map((thread) => thread.id)).toEqual(["22"]);
    const all = yield* h.call("pull_request_read", { ...page, includeResolved: true });
    expect(all.conversation?.reviewThreads?.map((thread) => thread.id)).toEqual(["20", "21", "22"]);
  }),
);

it.effect("uses the per-repository list cursor, limits result fields and reports pagination", () =>
  Effect.gen(function* () {
    const h = yield* harness({
      service: {
        list: (input) =>
          Effect.sync(() => {
            expect(input).toMatchObject({
              projectId,
              host: "github.com",
              state: "open",
              cursors: { "github.com acme/demo": "page-2" },
            });
            return {
              entries: [{ ...detail, host: "github.com", updatedAt: "2026-08-01T00:00:00.000Z" }],
              errors: [],
              viewers: {},
              providers: [],
              truncated: true,
              nextCursors: { "github.com acme/demo": "page-3" },
            } as never;
          }),
      },
    });
    const result = yield* h.call("pull_request_list", { cursor: "page-2" });
    expect(result.nextCursor).toBe("page-3");
    expect(result.pullRequests[0]).toMatchObject({ title: detail.title, number: 7 });
    expect(result.pullRequests[0]).not.toHaveProperty("body");
  }),
);

it.effect("bounds a job tail and never fetches an external details URL", () =>
  Effect.gen(function* () {
    const h = yield* harness({ api: () => "first\nsecond\nthird\n" });
    const result = yield* h.call("ci_logs", { number: 7, tailLines: 2 });
    expect(result.checks).toEqual([
      {
        name: "test",
        url: detail.checks[0]!.url,
        log: "second\nthird",
        detail: null,
        truncated: true,
      },
    ]);
    expect(h.requests).toMatchObject([
      { host: "github.com", path: "repos/acme/demo/actions/jobs/23/logs" },
    ]);
    const many = yield* harness({ api: () => "entry\n".repeat(201) });
    const lines = yield* many.call("ci_logs", { number: 7 });
    expect(lines.checks[0]?.log?.split("\n")).toHaveLength(200);
    const other = yield* harness({
      detail: () => ({
        ...detail,
        checks: [
          {
            ...detail.checks[0]!,
            url: "https://github.com.evil.test/acme/demo/actions/runs/17/job/23",
          },
        ],
      }),
    });
    expect((yield* other.call("ci_logs", { number: 7 })).checks[0]?.log).toBeNull();
    expect(other.requests).toEqual([]);
  }),
);

it.effect("reruns a failed job after one-time approval only and invalidates that watch", () =>
  Effect.gen(function* () {
    const h = yield* harness({
      api: () => ({
        id: 23,
        run_id: 17,
        head_sha: head,
        status: "completed",
        conclusion: "failure",
      }),
    });
    const result = yield* h.call("ci_rerun", { number: 7, check: "test", expectedHeadSha: head });
    expect(result.checks[0]).toMatchObject({ name: "test", runId: 17, rerun: true });
    expect(h.approvals).toHaveLength(1);
    expect(h.approvals[0]).toContain(head);
    expect(h.sequence).toEqual([3]);
    expect(h.requests.at(-1)).toMatchObject({
      method: "POST",
      path: "repos/acme/demo/actions/jobs/23/rerun",
    });
    expect(h.reopened).toEqual([7]);
  }),
);

it.effect.each(["decline", "cancel", "acceptForSession"] as const)(
  "treats %s as no one-time consent",
  (decision) =>
    Effect.gen(function* () {
      const h = yield* harness({ decision });
      expect(yield* h.call("ci_rerun", { number: 7 }).pipe(Effect.flip)).toMatchObject({
        code: "capability_denied",
      });
      expect(h.requests).toEqual([]);
      expect(h.reopened).toEqual([]);
    }),
);

it.effect(
  "requires an eligible caller, a current approval, the same credential and the same revision",
  () =>
    Effect.gen(function* () {
      for (const options of [
        { disabled: true },
        { caller: { ...caller, interactionMode: "plan" as const } },
        { caller: { ...caller, runtimeMode: "approval-required" as const } },
        { approvalCommitted: false },
        { rotateCredential: true },
      ]) {
        const h = yield* harness(options);
        expect(yield* h.call("ci_rerun", { number: 7 }).pipe(Effect.flip)).toMatchObject({
          code: "capability_denied",
        });
        expect(h.requests).toEqual([]);
      }
      let moved = false;
      const stale = yield* harness({
        afterApproval: () => {
          moved = true;
        },
        detail: () => ({ ...detail, headSha: moved ? "b".repeat(40) : head }),
      });
      expect(yield* stale.call("ci_rerun", { number: 7 }).pipe(Effect.flip)).toMatchObject({
        code: "capability_denied",
      });
      expect(stale.requests).toEqual([]);
      const missing = yield* harness({ noCapability: true });
      expect(
        yield* missing.call("pull_request_read", { number: 7 }).pipe(Effect.flip),
      ).toMatchObject({ _tag: "McpCapabilityUnavailableError" });
      expect(missing.reads).toEqual([]);
    }),
);

it.effect(
  "reads the first matching PR report, bounds its body and rejects artifact cursors after a push",
  () =>
    Effect.gen(function* () {
      let sha = head;
      const h = yield* harness({
        detail: () => ({ ...detail, headSha: sha }),
        headers: { link: '<next>; rel="next"' },
        api: ({ path }) =>
          path.includes("page=2&")
            ? [
                {
                  number: 5,
                  name: "coverage",
                  type: "generic",
                  body: "x".repeat(35000),
                  commit_oid: head,
                  updated_at: "2026-08-01T00:00:00Z",
                },
              ]
            : [],
      });
      const result = yield* h.call("pull_request_read", { number: 7, artifact: "coverage" });
      const cursor = result.artifacts!.nextCursor!;
      expect(cursor).toBeTruthy();
      const next = yield* h.call("pull_request_read", { number: 7, cursor });
      expect(next.artifacts?.nextCursor).toBeNull();
      expect(next.artifacts?.items[0]?.body).toHaveLength(32000);
      expect(next.artifacts?.items[0]?.truncated).toBe(true);
      expect(h.requests.at(-1)?.path).toBe(
        "repos/acme/demo/pulls/7/artifacts?per_page=5&page=2&commit_oid=" + head,
      );
      sha = "b".repeat(40);
      yield* h.call("pull_request_read", { number: 7, cursor }).pipe(Effect.flip);
      expect(h.requests).toHaveLength(2);
    }),
);
