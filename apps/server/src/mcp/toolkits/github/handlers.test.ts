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
      { name: "test", log: "second\nthird", detail: null, truncated: true },
    ]);
    expect(h.requests).toMatchObject([
      { host: "github.com", path: "repos/acme/demo/actions/jobs/23/logs" },
    ]);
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
