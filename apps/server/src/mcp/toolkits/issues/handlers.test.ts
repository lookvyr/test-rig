import { JiraService } from "../../../jira/JiraService.ts";
import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId, type ThreadIssueLink } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { type Tool } from "effect/unstable/ai";
import { caller, dependencies, projectId, type Options } from "../github/testkit.ts";
import { IssuesHandlersLive } from "./handlers.ts";
import { IssuesToolkit } from "./tools.ts";

const url = "https://github.com/acme/demo/issues/42";
const issue = {
  id: "I_42",
  number: 42,
  url,
  title: "Keyboard shortcuts",
  state: "OPEN",
  stateReason: null,
  updatedAt: "2026-06-01T00:00:00Z",
};
const entry = {
  ...issue,
  author: { login: "author" },
  labels: { nodes: [{ name: "UX" }] },
  assignees: { nodes: [] },
  comments: { totalCount: 39 },
};
const pull = { url: "https://github.com/acme/demo/pull/55", title: "Add shortcuts", state: "OPEN" };
const link: ThreadIssueLink = {
  projectId,
  host: "github.com",
  scope: "acme/demo",
  key: "42",
  url,
  tracker: "github",
  source: "agent",
  displayKey: "#42",
  title: issue.title,
};
const response = { number: 42, html_url: url, node_id: "I_42", state: "open", state_reason: null };
const withIssue = (value: unknown) => ({ data: { repository: { issue: value } } });
const harness = Effect.fn("Issues.test")(function* (options: Options = {}) {
  const fixture = dependencies({ graph: () => withIssue(issue), ...options });
  const layer = Layer.merge(fixture.layer, Layer.mock(JiraService)({}));
  const toolkit = yield* IssuesToolkit.pipe(
    Effect.provide(IssuesHandlersLive.layer.pipe(Layer.provide(layer))),
  );
  const call = <Name extends keyof typeof IssuesToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof IssuesToolkit.tools)[Name]>,
      ),
      Effect.provide(layer),
    );
  return { ...fixture, call };
});

it.effect("pages issues in the selected GitHub repository with a scoped literal search", () =>
  Effect.gen(function* () {
    const h = yield* harness({
      graph: () => ({
        data: { search: { nodes: [entry], pageInfo: { hasNextPage: true, endCursor: "page-2" } } },
      }),
    });
    const result = yield* h.call("list_issues", {
      query: "keyboard shortcuts",
      limit: 15,
      cursors: { "github.com/acme/demo": "page-1" },
    });
    expect(result).toMatchObject({
      issues: [
        {
          url,
          author: "author",
          labels: ["UX"],
          commentCount: 39,
          state: { category: "open", name: "Open" },
        },
      ],
      nextCursors: { "github.com/acme/demo": "page-2" },
    });
    expect(h.queries[0]?.variables).toEqual({
      query: 'repo:acme/demo is:issue is:open "keyboard shortcuts" sort:updated-desc',
      after: "page-1",
      limit: 15,
    });
    yield* h.call("list_issues", { query: 'a" repo:other/private' }).pipe(Effect.flip);
    expect(h.queries).toHaveLength(1);
  }),
);

it.effect("reads recent comments and deduplicates closing pull requests", () =>
  Effect.gen(function* () {
    const h = yield* harness({
      graph: () =>
        withIssue({
          ...entry,
          createdAt: issue.updatedAt,
          closedAt: null,
          body: "Use Cmd+P",
          comments: {
            totalCount: 39,
            nodes: [
              { id: "IC_1", body: "Test the menu", author: null, createdAt: issue.updatedAt },
            ],
          },
          closedByPullRequestsReferences: { nodes: [pull], pageInfo: { hasNextPage: false } },
          timelineItems: {
            nodes: [{ source: { __typename: "PullRequest", ...pull } }],
            pageInfo: { hasPreviousPage: true },
          },
        }),
    });
    const result = yield* h.call("read_issue", { key: "#42", url: url + "#issuecomment-7" });
    expect(result).toMatchObject({
      writable: true,
      body: "Use Cmd+P",
      comments: [{ body: "Test the menu" }],
      commentsTruncated: true,
      linkedPullRequests: [{ url: pull.url, closesIssue: true }],
      linkedPullRequestsTruncated: true,
    });
    expect(h.queries[0]?.variables).toEqual({ owner: "acme", name: "demo", number: 42 });
  }),
);

it.effect("rejects substituted projects, URLs, keys, GitHub PRs and disabled connections", () =>
  Effect.gen(function* () {
    const h = yield* harness({ graph: () => withIssue(null) });
    for (const input of [
      { key: "42", projectId: ProjectId.make("another") },
      { url: url.replace("github.com", "example.com") },
      { url: url.replace("acme", "foreign") },
      { url: pull.url },
      { url, key: "43" },
      { key: "42/../1" },
      { url: url.replace("github.com", "login@github.com") },
    ])
      yield* h.call("read_issue", input).pipe(Effect.flip);
    expect(h.queries).toHaveLength(0);
    yield* h.call("comment_on_issue", { key: "42", body: "Never post on a PR" }).pipe(Effect.flip);
    expect(h.approvals).toEqual([]);
    expect(h.requests).toEqual([]);
    for (const options of [{ disabled: true }, { noCapability: true }]) {
      const denied = yield* harness(options);
      yield* denied.call("list_issues", {}).pipe(Effect.flip);
      yield* denied.call("link_issue", { url }).pipe(Effect.flip);
      expect(denied.queries).toHaveLength(0);
    }
  }),
);

it.effect("links validated issue metadata to another thread and permits offline removal", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("issue-review");
    const h = yield* harness();
    expect(yield* h.call("link_issue", { threadId, key: "42" })).toMatchObject({
      url,
      alreadyLinked: false,
    });
    expect(h.commands).toMatchObject([
      { type: "thread.issue.set", issue: link, threadId, linked: true },
    ]);
    const again = yield* harness({ issues: [link] });
    expect(yield* again.call("link_issue", { threadId, url })).toMatchObject({
      alreadyLinked: true,
    });
    expect(again.commands).toEqual([]);
    const offline = yield* harness({ disabled: true, issues: [link] });
    expect(yield* offline.call("list_thread_issues", { threadId })).toEqual({ issues: [link] });
    expect(yield* offline.call("unlink_issue", { threadId, url })).toMatchObject({
      wasLinked: true,
    });
    expect(offline.commands).toMatchObject([
      { type: "thread.issue.set", issue: link, threadId, linked: false },
    ]);
    expect(offline.queries).toEqual([]);
    expect(offline.requests).toEqual([]);
  }),
);

it.effect(
  "uses separate one-time approvals to create, post a visible comment and change state",
  () =>
    Effect.gen(function* () {
      const h = yield* harness({
        api: ({ operation }) =>
          operation === "createIssue"
            ? response
            : operation === "commentOnIssue"
              ? { html_url: url + "#issuecomment-70" }
              : { ...response, state: "closed", state_reason: "not_planned" },
      });
      expect(
        yield* h.call("create_issue", {
          scope: "acme/demo",
          title: issue.title,
          body: "Menu access",
          labels: ["UX"],
          assignees: ["qa"],
        }),
      ).toMatchObject({ displayKey: "#42", url });
      yield* h.call("comment_on_issue", { url, body: "I reproduced the issue." });
      yield* h.call("set_issue_state", { key: "#42", state: "Not planned" });
      expect(h.requests).toMatchObject([
        {
          method: "POST",
          path: "repos/acme/demo/issues",
          body: { title: issue.title, body: "Menu access", labels: ["UX"], assignees: ["qa"] },
        },
        {
          method: "POST",
          path: "repos/acme/demo/issues/42/comments",
          body: { body: "I reproduced the issue." },
        },
        {
          method: "PATCH",
          path: "repos/acme/demo/issues/42",
          body: { state: "closed", state_reason: "not_planned" },
        },
      ]);
      expect(h.approvals).toHaveLength(3);
      expect(h.approvals[0]).toContain("Menu access");
      expect(h.approvals[1]).toContain("I reproduced the issue.");
      expect(h.approvals[2]).toContain("not_planned");
    }),
);

it.effect("never posts after refusal, mode or identity mismatch, or a concurrent issue edit", () =>
  Effect.gen(function* () {
    for (const options of [
      { decision: "decline" as const },
      { rotateCredential: true },
      { caller: { ...caller, interactionMode: "plan" as const } },
      { caller: { ...caller, runtimeMode: "approval-required" as const } },
    ]) {
      const h = yield* harness(options);
      yield* h.call("create_issue", { title: "Do not create" }).pipe(Effect.flip);
      expect(h.requests).toEqual([]);
    }
    let changed = false;
    const h = yield* harness({
      graph: () => withIssue(changed ? { ...issue, title: "Replacement" } : issue),
      afterApproval: () => {
        changed = true;
      },
    });
    yield* h.call("set_issue_state", { key: "42", state: "Completed" }).pipe(Effect.flip);
    yield* h
      .call("create_issue", { scope: "acme/foreign", title: "Wrong project" })
      .pipe(Effect.flip);
    expect(h.requests).toEqual([]);
    expect(h.approvals).toHaveLength(1);
  }),
);
