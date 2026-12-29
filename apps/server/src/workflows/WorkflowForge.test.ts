import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { RejectedPullRequestWrite } from "../pullRequest/PullRequestService.ts";
import { GitHubApiResponseError } from "../sourceControl/GitHubApi.ts";
import { JiraService } from "../jira/JiraService.ts";
import { dependencies, detail, projectId, type Options } from "../mcp/toolkits/github/testkit.ts";
import { WorkflowForge } from "./WorkflowForge.ts";
import * as WorkflowForgeLive from "./WorkflowForgeLive.ts";

const project = projectId;
const url = "https://github.com/acme/demo/issues/42";
const pull = { project, url: "https://github.com/acme/demo/pull/7" };
const row = {
  id: "I_42",
  number: 42,
  url,
  title: "Search",
  state: "OPEN",
  stateReason: null,
  createdAt: "2026-08-01T00:00:00Z",
  updatedAt: "2026-08-03T00:00:00Z",
  closedAt: null,
  author: { login: "author" },
  labels: { nodes: [{ name: "UX" }] },
  assignees: { nodes: [] },
  comments: { totalCount: 0 },
};
const harness = (options: Options = {}) => {
  const fixture = dependencies({
    graph: ({ operation }) =>
      operation === "listIssues"
        ? { data: { search: { nodes: [row], pageInfo: { hasNextPage: false, endCursor: null } } } }
        : { data: { repository: { issue: row } } },
    ...options,
  });
  const layer = WorkflowForgeLive.layer.pipe(
    Layer.provide(fixture.layer),
    Layer.provide(Layer.mock(JiraService)({})),
  );
  return { ...fixture, layer };
};

it.effect(
  "polls GitHub by creation date, validates issue targets and writes without borrowing agent approval",
  () => {
    const response = {
      number: 42,
      node_id: row.id,
      html_url: url,
      state: "open",
      state_reason: null,
    };
    const h = harness({
      api: ({ operation }) =>
        operation === "createIssue"
          ? response
          : operation === "commentOnIssue"
            ? { html_url: url + "#issuecomment-42" }
            : { ...response, state: "closed", state_reason: "completed" },
    });
    return Effect.gen(function* () {
      const { issues } = yield* WorkflowForge;
      const page = yield* issues.listPage({
        project,
        tracker: "github",
        state: "all",
        sort: "created",
        labels: ["UX"],
        limit: 100,
      });
      const issue = page.entries[0]!;
      expect(issue).toMatchObject({
        createdAt: row.createdAt,
        host: "github.com",
        key: "42",
        scope: "acme/demo",
      });
      expect(h.queries[0]?.variables).toMatchObject({
        query: 'repo:acme/demo is:issue label:"UX" sort:created-desc',
        limit: 100,
      });
      yield* Effect.flip(issues.comment({ ...issue, scope: "acme/private" }, "wrong target"));
      yield* Effect.flip(
        issues.comment({ project, url: url.replace("acme", "other") }, "wrong target"),
      );
      yield* Effect.flip(issues.comment(pull, "not an issue"));
      yield* Effect.flip(
        issues.create({ project, scope: "acme/private", title: "wrong repository" }),
      );
      expect(h.requests).toHaveLength(0);
      expect(yield* issues.create({ project, title: "Search" })).toEqual({
        key: "42",
        displayKey: "#42",
        url,
      });
      yield* issues.comment(issue, "Confirmed.");
      yield* issues.setState({ project, url }, "Completed");
      expect(h.requests).toMatchObject([
        { method: "POST", path: "repos/acme/demo/issues", body: { title: "Search" } },
        {
          method: "POST",
          path: "repos/acme/demo/issues/42/comments",
          body: { body: "Confirmed." },
        },
        {
          method: "PATCH",
          path: "repos/acme/demo/issues/42",
          body: { state: "closed", state_reason: "completed" },
        },
      ]);
      expect(h.approvals).toEqual([]);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect.each([403, 409, 422, 500, 502])(
  "classifies GitHub write responses (HTTP %s)",
  (status) => {
    const h = harness({
      rest: () =>
        Effect.fail(
          new GitHubApiResponseError({ host: "github.com", operation: "createIssue", status }),
        ),
    });
    return Effect.gen(function* () {
      const { issues } = yield* WorkflowForge;
      const error = yield* Effect.flip(issues.create({ project, title: "Demo" }));
      expect(error.writeRejected).toBe(status < 500);
      expect(error.message).toContain(`HTTP ${status}`);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect("preserves PR refusals but leaves unexpected issue creation replies unconfirmed", () => {
  const h = harness({
    service: {
      runAction: () =>
        Effect.fail(
          new RejectedPullRequestWrite({ operation: "runAction", detail: "No merge access" }),
        ),
    },
    api: () => ({ bad: "Unexpected successful response" }),
  });
  return Effect.gen(function* () {
    const { issues, pullRequests } = yield* WorkflowForge;
    const refused = yield* Effect.flip(pullRequests.act(pull, "merge"));
    expect(refused.writeRejected).toBe(true);
    expect(refused.reason).toContain("No merge access");
    const unknown = yield* Effect.flip(issues.create({ project, title: "Demo" }));
    expect(unknown.writeRejected).toBe(false);
  }).pipe(Effect.provide(h.layer));
});

it.effect("rechecks hosting settings for each poll, read and write", () => {
  const h = harness({ disabled: true });
  return Effect.gen(function* () {
    const { issues, pullRequests } = yield* WorkflowForge;
    yield* Effect.flip(issues.listPage({ project }));
    yield* Effect.flip(issues.comment({ project, url }, "Disabled"));
    yield* Effect.flip(pullRequests.listPage({ project }));
    yield* Effect.flip(pullRequests.read(pull));
    yield* Effect.flip(pullRequests.act(pull, "close"));
    expect([...h.queries, ...h.requests, ...h.reads]).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect(
  "reads uncached PR state and confines comments and actions to the selected GitHub project",
  () => {
    const calls: unknown[] = [];
    const h = harness({
      service: {
        detail: (ref, options) =>
          Effect.sync(() => {
            calls.push({ ref, options });
            return detail;
          }),
        comment: (input) =>
          Effect.sync(() => {
            calls.push(input);
          }),
        runAction: (input) =>
          Effect.sync(() => {
            calls.push(input);
          }),
      },
    });
    return Effect.gen(function* () {
      const { pullRequests } = yield* WorkflowForge;
      yield* Effect.flip(
        pullRequests.comment({ ...pull, url: pull.url.replace("demo", "private") }, "ignored"),
      );
      yield* Effect.flip(
        pullRequests.act(
          { ...pull, url: pull.url.replace("github.com", "github.example") },
          "ready",
        ),
      );
      const item = yield* pullRequests.read(pull);
      yield* pullRequests.comment(item, "Looks good.");
      yield* pullRequests.act(item, "merge", { mergeMethod: "squash" });
      const ref = { projectId, host: "github.com", repository: "acme/demo", number: 7 };
      expect(calls).toEqual([
        { ref, options: { bypassCache: true } },
        { ...ref, body: "Looks good." },
        { ...ref, action: "merge", mergeMethod: "squash" },
      ]);
      expect(h.approvals).toEqual([]);
    }).pipe(Effect.provide(h.layer));
  },
);
