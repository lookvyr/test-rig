import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { detail, harness, head } from "./testkit.ts";

it.effect("publishes only the reviewed object and asks separately before opening a PR", () =>
  Effect.gen(function* () {
    const git: string[][] = [];
    let published = false;
    const h = yield* harness({
      git: (args) => {
        git.push([...args]);
        if (args[0] === "remote") return "git@github.com:acme/demo.git";
        if (args.includes("--git-path")) return "/test-rig/fake-checkout/hooks/pre-push";
        if (args.includes("push")) {
          published = true;
          return "";
        }
        return head;
      },
      api: (input) => {
        switch (input.operation) {
          case "findOpenPullRequest":
            return [];
          case "readDefaultBranch":
            return { default_branch: "main" };
          case "readRemoteBranch":
            return published ? [{ ref: "refs/heads/feature", object: { sha: head } }] : [];
          case "openPullRequest":
            return {
              number: 9,
              head: { sha: head, ref: "feature" },
              base: { ref: "main", repo: { default_branch: "main" } },
            };
          case "applyPullRequestLabels":
            return [];
          default:
            throw new Error(input.operation);
        }
      },
    });
    const output = yield* h.call("pull_request_create", {
      title: "A useful change",
      body: "Ready to try",
      labels: ["test"],
    });
    expect(output).toMatchObject({ number: 9, created: true, headBranch: "feature" });
    expect(output.next).toContain("Already linked");
    expect(output.next).toContain("settleThread:false");
    expect(h.approvals).toHaveLength(2);
    expect(h.approvals[0]).toContain("Publish");
    expect(h.approvals[1]).toContain("A useful change");
    expect(git.find((args) => args.includes("push"))?.slice(-2)).toEqual([
      "origin",
      head + ":refs/heads/feature",
    ]);
    expect(h.requests.filter((request) => request.method === "POST")).toMatchObject([
      {
        path: "repos/acme/demo/pulls",
        body: { head: "feature", base: "main", title: "A useful change" },
      },
      { path: "repos/acme/demo/issues/9/labels", body: { labels: ["test"] } },
    ]);
    expect(h.commands).toMatchObject([
      { type: "thread.pull-request.link", source: "created", number: 9 },
    ]);
  }),
);

it.effect(
  "refuses private PRs, unsafe refs and mismatched push destinations before publication",
  () =>
    Effect.gen(function* () {
      const h = yield* harness({
        git: (args) => (args[0] === "remote" ? "git@github.com:elsewhere/demo.git" : head),
        api: (input) => (input.operation === "readDefaultBranch" ? { default_branch: "main" } : []),
      });
      for (const extra of [
        { private: true },
        { head: "--all" },
        { head: "refs/heads/x" },
        { head: "feature" },
      ]) {
        yield* h.call("pull_request_create", { title: "PR", body: "", ...extra }).pipe(Effect.flip);
      }
      expect(h.approvals).toEqual([]);
      expect(h.requests.some((request) => !!request.method)).toBe(false);
    }),
);

it.effect(
  "edits text and labels, requests reviewers and changes draft status with exact scope",
  () =>
    Effect.gen(function* () {
      const writes: unknown[] = [];
      const save = (input: unknown) =>
        Effect.sync(() => {
          writes.push(input);
        });
      const h = yield* harness({
        service: { update: save, runAction: save, setLabels: save, requestReviewers: save },
      });
      yield* h.call("pull_request_update", {
        number: 7,
        title: "Revised",
        body: "Edited",
        addLabels: ["ready"],
        requestReviewers: ["alex", "acme/team-a"],
        ready: false,
      });
      expect(writes).toMatchObject([
        { number: 7, title: "Revised", body: "Edited" },
        { action: "draft" },
        { labels: ["ready"], applied: true },
        {
          reviewers: [
            { kind: "user", id: "alex" },
            { kind: "team", id: "team-a" },
          ],
        },
      ]);
      expect(h.approvals).toHaveLength(1);
      expect(h.approvals[0]).toContain("Edited");
      yield* h
        .call("pull_request_update", { number: 7, requestReviewers: ["another-org/team"] })
        .pipe(Effect.flip);
      expect(writes).toHaveLength(4);
    }),
);

it.effect(
  "checks that a review thread belongs to the selected PR before replying or resolving",
  () =>
    Effect.gen(function* () {
      const posted: unknown[] = [];
      const save = (input: unknown) =>
        Effect.sync(() => {
          posted.push(input);
        });
      const h = yield* harness({
        service: {
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              commits: [],
              reviewThreads: [
                {
                  id: "thread-1",
                  path: "src/index.ts",
                  line: 7,
                  side: "right",
                  isResolved: false,
                  isOutdated: false,
                  comments: [],
                },
              ],
            }),
          comment: save,
          replyToThread: save,
          setThreadResolution: save,
        },
      });
      yield* h
        .call("pull_request_respond", { number: 7, reviewThreadId: "other", body: "Reply" })
        .pipe(Effect.flip);
      expect(h.approvals).toEqual([]);
      const result = yield* h.call("pull_request_respond", {
        number: 7,
        reviewThreadId: "thread-1",
        body: "Fixed",
        resolved: true,
      });
      expect(result).toMatchObject({ replied: true, resolved: true });
      expect(posted).toMatchObject([
        { threadId: "thread-1", body: "Fixed" },
        { threadId: "thread-1", resolved: true },
      ]);
    }),
);

it.effect("pins approvals and inline review comments to the exact reviewed GitHub commit", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    yield* h.call("pull_request_review", { number: 7, verdict: "approve" }).pipe(Effect.flip);
    expect(h.approvals).toEqual([]);
    yield* h.call("pull_request_review", {
      number: 7,
      verdict: "approve",
      expectedHeadSha: head,
      body: "Good",
      comments: [{ path: "src/example.ts", line: 17, side: "old", body: "Nice" }],
    });
    expect(h.requests).toMatchObject([
      {
        method: "POST",
        path: "repos/acme/demo/pulls/7/reviews",
        body: {
          commit_id: head,
          event: "APPROVE",
          body: "Good",
          comments: [{ line: 17, side: "LEFT", body: "Nice" }],
        },
      },
    ]);
  }),
);

it.effect("uses GitHub's atomic expected SHA for one-time merges and refuses later revisions", () =>
  Effect.gen(function* () {
    const h = yield* harness({ api: () => ({ merged: true, sha: "b".repeat(40) }) });
    const result = yield* h.call("pull_request_merge", {
      number: 7,
      expectedHeadSha: head,
      method: "squash",
      settleThread: false,
    });
    expect(h.commands).toContainEqual(
      expect.objectContaining({
        type: "thread.pull-request.merge-settlement",
        pullRequests: [{ host: "github.com", repository: "acme/demo", number: 7 }],
        settleThread: false,
      }),
    );
    expect(result).toMatchObject({ state: "merged", commitSha: "b".repeat(40) });
    expect(h.requests).toMatchObject([
      {
        method: "PUT",
        path: "repos/acme/demo/pulls/7/merge",
        body: { sha: head, merge_method: "squash" },
      },
    ]);
    let moved = false;
    const stale = yield* harness({
      afterApproval: () => {
        moved = true;
      },
      detail: () => ({ ...detail, headSha: moved ? "b".repeat(40) : head }),
    });
    yield* stale.call("pull_request_merge", { number: 7, expectedHeadSha: head }).pipe(Effect.flip);
    expect(stale.requests).toEqual([]);
    expect(stale.commands).toEqual([]);
  }),
);

it.effect(
  "includes every affected layer in stack approval and fails closed if a lower head changes",
  () =>
    Effect.gen(function* () {
      let changed = false;
      const actions: unknown[] = [];
      const h = yield* harness({
        afterApproval: () => {
          changed = true;
        },
        service: {
          stack: () =>
            Effect.succeed({
              id: "stack-1",
              number: 1,
              url: "https://github.com/acme/demo/stack/1",
              base: "main",
              layers: [
                {
                  number: 4,
                  state: "open",
                  headBranch: "base",
                  headSha: (changed ? "c" : "b").repeat(40),
                },
                { number: 7, state: "open", headBranch: "feature", headSha: head },
              ],
            }),
          runAction: (input) =>
            Effect.sync(() => {
              actions.push(input);
            }),
        },
      });
      yield* h
        .call("pull_request_merge", { number: 7, expectedHeadSha: head, stack: true })
        .pipe(Effect.flip);
      expect(h.approvals[0]).toContain("b".repeat(40));
      expect(actions).toEqual([]);
      yield* h.call("pull_request_merge", {
        number: 7,
        expectedHeadSha: head,
        stack: true,
        settleThread: true,
      });
      expect(h.commands).toMatchObject([
        {
          type: "thread.pull-request.merge-settlement",
          settleThread: true,
          pullRequests: [{ number: 4 }, { number: 7 }],
        },
      ]);
      expect(actions).toMatchObject([
        {
          stackNumber: 1,
          expectedStackHeads: [
            { number: 4, headSha: "c".repeat(40) },
            { number: 7, headSha: head },
          ],
        },
      ]);
    }),
);

it.effect("requests separate ongoing auto-merge consent including future pushes", () =>
  Effect.gen(function* () {
    const h = yield* harness({
      api: () => ({ node_id: "pr-7", head: { sha: head } }),
      graph: () => ({
        data: { enablePullRequestAutoMerge: { pullRequest: { number: 7, state: "OPEN" } } },
      }),
    });
    yield* h.call("pull_request_merge", {
      number: 7,
      expectedHeadSha: head,
      auto: true,
      settleThread: false,
    });
    expect(h.commands).toMatchObject([
      {
        type: "thread.pull-request.merge-settlement",
        settleThread: false,
        pullRequests: [{ number: 7 }],
      },
    ]);
    expect(h.approvals[0]).toContain("future pushes");
    expect(h.queries).toMatchObject([
      {
        operation: "enableAutoMerge",
        variables: { input: { pullRequestId: "pr-7", expectedHeadOid: head } },
      },
    ]);
    expect(h.requests.some((request) => request.method === "PUT")).toBe(false);
    yield* h
      .call("pull_request_merge", { number: 7, expectedHeadSha: head, auto: true, stack: true })
      .pipe(Effect.flip);
    expect(h.queries).toHaveLength(1);
  }),
);
