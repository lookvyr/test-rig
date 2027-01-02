import { expect, it, describe } from "@effect/vitest";
import {
  ProjectId,
  ThreadId,
  type JiraUpdateInput,
  type ThreadIssueLink,
  parseJiraReference,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";
import { FetchHttpClient } from "effect/http";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { caller, dependencies, projectId, type Options } from "../mcp/toolkits/github/testkit.ts";
import { IssuesHandlersLive } from "../mcp/toolkits/issues/handlers.ts";
import { IssuesToolkit } from "../mcp/toolkits/issues/tools.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { WorkflowForge } from "../workflows/WorkflowForge.ts";
import * as WorkflowForgeLive from "../workflows/WorkflowForgeLive.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { markdownToAdf } from "./adf.ts";
import { siteHost } from "./JiraApi.ts";
import { searchJql } from "./JiraIssues.ts";
import { JiraService, layer } from "./JiraService.ts";

const connect = {
  action: "connect",
  site: "acme",
  email: "developer@example.test",
  token: "test-token",
} as const;
const key = "APP-12";
const url = "https://acme.atlassian.net/browse/APP-12";
const user = { accountId: "alice", displayName: "Alice" };
const status = { name: "To do", statusCategory: { key: "new" } };
const to = { name: "In progress", statusCategory: { key: "indeterminate" } };
const custom = {
  type: "string",
  custom: "com.atlassian.jira.plugin.system.customfieldtypes:textarea",
};
const field = "customfield_10500";
const now = "2026-04-03T08:30:00.000-0400";
const reference = { summary: "Offline routes", status, issuetype: { name: "Story" } };
const issue = () => ({
  id: "123",
  key,
  fields: {
    ...reference,
    project: { key: "APP", projectTypeKey: "software" },
    assignee: user,
    reporter: user,
    description: markdownToAdf("Go offline"),
    [field]: markdownToAdf("- Map opens"),
    created: now,
    updated: now,
    labels: ["maps"],
    parent: { key: "APP-1", fields: { ...reference, issuetype: { name: "Epic" } } },
    issuelinks: [
      {
        type: { inward: "is blocked by", outward: "blocks" },
        inwardIssue: { key: "APP-2", fields: reference },
      },
    ],
  },
  editmeta: {
    fields: { summary: {}, description: {}, assignee: {}, labels: {}, [field]: { schema: custom } },
  },
  transitions: [{ id: "21", name: "Start", to }],
});

const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function fixture(
  options: Options & { captainId?: ThreadId } = {},
  shortText = false,
  writeFailure?: number,
) {
  const github = dependencies(options);
  const data = issue();
  const fieldSchema = shortText
    ? { ...custom, custom: custom.custom.replace("textarea", "textfield") }
    : custom;
  if (shortText) {
    Object.assign(data.fields, { [field]: "View offline" });
    data.editmeta.fields[field]!.schema = fieldSchema;
  }
  const calls: string[] = [];
  const searches: unknown[] = [];
  const writes: { path: string; body: unknown }[] = [];
  const secrets = new Map<string, Uint8Array>();
  const fetchMock = (async (input: URL, init: RequestInit) => {
    const path = input.pathname.replace("/rest/api/3/", "");
    const body = init.body
      ? decodeJson(new TextDecoder().decode(init.body as Uint8Array))
      : undefined;
    calls.push(path);
    expect(init.redirect).toBe("manual");
    expect(input.origin).toBe("https://acme.atlassian.net");
    const auth = new Headers(init.headers).get("authorization");
    if (auth !== "Basic " + Buffer.from(connect.email + ":" + connect.token).toString("base64"))
      return new Response("secret rejected", { status: 401 });
    if (init.method !== "GET" && path !== "search/jql") {
      writes.push({ path, body });
      if (writeFailure !== undefined) return new Response(null, { status: writeFailure });
      return path === "issue"
        ? Response.json({ key: "APP-13", id: "124" })
        : new Response(null, { status: 204 });
    }
    switch (path) {
      case "myself":
        return Response.json(user);
      case "project/search": {
        const keys = input.searchParams.getAll("keys");
        return Response.json({
          values: [
            { id: "1", key: "APP", name: "App" },
            { id: "2", key: "WEB", name: "Web" },
          ].filter((p) => !keys.length || keys.includes(p.key)),
          isLast: true,
        });
      }
      case "field":
        return Response.json([
          {
            id: field,
            name: "Acceptance criteria",
            schema: fieldSchema,
            scope: { project: { id: "1" } },
          },
          {
            id: "customfield_20",
            name: "Status",
            schema: { type: "string", custom: "custom:select" },
          },
        ]);
      case "issue/APP-12":
        return Response.json(data);
      case "issue/123/comment":
        return Response.json({
          comments: [{ id: "5", created: now, body: markdownToAdf("Great"), author: user }],
          total: 1,
        });
      case "mypermissions":
        return Response.json({
          permissions: Object.fromEntries(
            ["TRANSITION_ISSUES", "ADD_COMMENTS", "EDIT_ISSUES", "ASSIGN_ISSUES"].map((k) => [
              k,
              { havePermission: true },
            ]),
          ),
        });
      case "issue/createmeta/APP/issuetypes":
        return Response.json({
          issueTypes: [
            { id: "1", name: "Subtask", subtask: true },
            { id: "2", name: "Task" },
          ],
        });
      case "search/jql":
        searches.push(body);
        return Response.json({ issues: [data], nextPageToken: "page-2" });
      case "user/assignable/search":
        return Response.json([user]);
      case "label":
        return Response.json({ values: ["maps"] });
      default:
        return new Response(null, { status: 404 });
    }
  }) as typeof fetch;
  const services = layer.pipe(
    Layer.provide(
      Layer.mock(ThreadManagementService)({
        getThreadShell: (id) =>
          Effect.succeed({
            ...(options.caller ?? caller),
            ...(id === options.captainId ? { captain: { promotedAt: now } } : {}),
            id,
            issues: options.issues,
            projectId: id === caller.id ? caller.projectId : ProjectId.make("wrong"),
          }),
        dispatch: (command) =>
          Effect.sync(() => {
            github.commands.push(command);
            return { sequence: 1, storedEvents: [] };
          }),
      }),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        github.layer,
        Layer.mock(ServerSecretStore)({
          get: (key) => Effect.sync(() => Option.fromUndefinedOr(secrets.get(key))),
          set: (key, value) =>
            Effect.sync(() => {
              secrets.set(key, value);
            }),
          remove: (key) =>
            Effect.sync(() => {
              secrets.delete(key);
            }),
        }),
        FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchMock))),
      ),
    ),
  );
  const run = Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    const jira = yield* JiraService;
    const toolkit = yield* IssuesToolkit.pipe(Effect.provide(IssuesHandlersLive.layer));
    const call = <K extends keyof typeof IssuesToolkit.tools>(
      name: K,
      params: Parameters<typeof toolkit.handle<K>>[1],
    ) =>
      toolkit.handle(name, params).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map(
          (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof IssuesToolkit.tools)[K]>,
        ),
      );
    const bind = Effect.fn(function* (agentTools = false) {
      yield* settings.updateSettings({ jiraEnabled: true });
      const { accounts } = yield* jira.configure(connect);
      const accountId = accounts[0]!.id;
      const { bindings } = yield* jira.configure({
        action: "bind",
        accountId,
        agentTools,
        projectId,
        projects: [
          { key: "APP", acceptanceCriteriaId: field },
          { key: "WEB", acceptanceCriteriaId: null },
        ],
      });
      return bindings[0]!;
    });
    return { settings, jira, call, bind };
  });
  return { ...github, calls, writes, searches, secrets, data, services, run };
}

describe("Jira Cloud", () => {
  it("only sends credentials to a Jira Cloud tenant and parses explicit issue URLs", () => {
    expect(siteHost("MyTeam")).toBe("myteam.atlassian.net");
    expect(siteHost("https://Acme.atlassian.net/jira/board?x")).toBe("acme.atlassian.net");
    for (const bad of [
      "http://acme.atlassian.net",
      "https://acme.atlassian.net.foo.test",
      "foo.example",
      "https://user@acme.atlassian.net",
      "a.atlassian.net:8443",
      "https://127.0.0.1",
    ])
      expect(siteHost(bad)).toBeNull();
    expect(parseJiraReference(url + "?focusedCommentId=3")).toEqual({
      host: "acme.atlassian.net",
      key,
      project: "APP",
    });
    expect(parseJiraReference("app-12")?.key).toBe(key);
    const board = "https://acme.atlassian.net/jira/software/projects/APP/boards/4";
    expect(parseJiraReference(board + "?selectedIssue=APP-12")).toEqual(parseJiraReference(url));
    expect(parseJiraReference(board + "?selectedIssue=APP-12&selectedIssue=APP-13")).toBeNull();
    expect(parseJiraReference("https://acme.atlassian.net/?selectedIssue=APP-12")).toBeNull();
    expect(parseJiraReference("https://not-atlassian.net/browse/APP-12")).toBeNull();
    expect(parseJiraReference("APP-2 or project = HIDDEN")).toBeNull();
  });
  it("scopes literal search, filters, sorting and status batches", () => {
    expect(
      searchJql(["APP"], {
        bindingId: "b",
        query: 'a" OR project = "WEB',
        labels: ["maps"],
        involvement: "assigned",
      }),
    ).toBe(
      'project IN ("APP") AND statusCategory != Done AND assignee = currentUser() AND labels = "maps" AND text ~ "a\\" OR project = \\"WEB" ORDER BY updated DESC, key DESC',
    );
    expect(searchJql(["APP", "WEB"], { bindingId: "b", keys: [key] })).toBe(
      'project IN ("APP", "WEB") AND key IN ("APP-12")',
    );
    expect(searchJql(["APP"], { bindingId: "b", query: "app-12" })).toContain('key = "APP-12"');
    expect(searchJql(["APP"], { bindingId: "b", query: "UTF-8" })).toContain('text ~ "UTF-8"');
  });
  it.effect("searches key-shaped text without following an unconnected ticket or URL", () => {
    const h = fixture();
    return Effect.gen(function* () {
      const { call, bind } = yield* h.run;
      yield* bind(true);
      yield* call("list_issues", { tracker: "jira", query: "SHA-256" });
      expect(h.searches).toMatchObject([{ jql: expect.stringContaining('text ~ "SHA-256"') }]);
      const count = h.calls.length;
      for (const query of [
        "https://acme.atlassian.net/browse/SHA-256",
        "https://other.atlassian.net/browse/APP-12",
      ])
        yield* call("list_issues", { tracker: "jira", query }).pipe(Effect.flip);
      yield* call("read_issue", { key: "SHA-256" }).pipe(Effect.flip);
      yield* call("link_issue", { key: "SHA-256" }).pipe(Effect.flip);
      expect(h.calls).toHaveLength(count);
    }).pipe(Effect.provide(h.services));
  });
  it.effect(
    "validates credentials before persisting, gates traffic and keeps secrets out of client state",
    () => {
      const h = fixture();
      return Effect.gen(function* () {
        const { jira, settings, bind } = yield* h.run;
        expect((yield* jira.configure(connect).pipe(Effect.flip)).reason).toBe("disabled");
        expect(h.calls).toEqual([]);
        yield* settings.updateSettings({ jiraEnabled: true });
        expect((yield* jira.configure({ ...connect, token: "bad" }).pipe(Effect.flip)).reason).toBe(
          "unauthenticated",
        );
        expect(h.secrets.size).toBe(0);
        const b = yield* bind();
        expect(b.projects.map((p) => p.key)).toEqual(["APP", "WEB"]);
        const config = yield* jira.configuration;
        expect(encodeJson(config)).not.toContain(connect.email);
        expect(encodeJson(config)).not.toContain(connect.token);
        expect((yield* jira.catalog({ accountId: b.accountId })).fields).toMatchObject([
          { id: field, projectKey: "APP", format: "paragraph" },
        ]);
        yield* jira
          .configure({
            action: "bind",
            accountId: b.accountId,
            projectId,
            agentTools: false,
            projects: [{ key: "WEB", acceptanceCriteriaId: field }],
          })
          .pipe(Effect.flip);
        const ctx = yield* jira.resolve({ bindingId: b.id });
        yield* settings.updateSettings({ jiraEnabled: false });
        const count = h.calls.length;
        yield* ctx.issues.link(key, "agent").pipe(Effect.flip);
        yield* jira.read({ bindingId: b.id, key }).pipe(Effect.flip);
        expect(h.calls).toHaveLength(count);
        yield* settings.updateSettings({ jiraEnabled: true });
        expect(yield* jira.configuration).toEqual(config);
        const renewed = yield* jira.configure(connect);
        expect(renewed.bindings[0]?.id).not.toBe(b.id);
        yield* ctx.guard.pipe(Effect.flip);
        yield* jira.read({ bindingId: b.id, key }).pipe(Effect.flip);
        expect(yield* jira.configure({ action: "disconnect", accountId: b.accountId })).toEqual({
          accounts: [],
          bindings: [],
        });
        expect(h.secrets.size).toBe(0);
      }).pipe(Effect.provide(h.services));
    },
  );
  for (const isCaptain of [false, true]) {
    it.effect("allows direct worker Jira links only under a captain (" + isCaptain + ")", () => {
      const parent = ThreadId.make("captain");
      const h = fixture({
        ...(isCaptain ? { captainId: parent } : {}),
        caller: {
          ...caller,
          creationSource: "mcp",
          lineage: {
            rootThreadId: parent,
            parentThreadId: parent,
            relationshipToParent: "subagent",
          },
        },
      });
      return Effect.gen(function* () {
        const { jira, bind } = yield* h.run;
        const binding = yield* bind();
        const link = jira.link({ bindingId: binding.id, key, threadId: caller.id, linked: true });
        if (isCaptain) {
          yield* link;
          expect(h.commands[0]).toMatchObject({
            type: "thread.issue.set",
            threadId: caller.id,
            linked: true,
            issue: { projectId, tracker: "jira" },
          });
        } else {
          yield* Effect.flip(link);
          expect(h.commands).toHaveLength(0);
        }
      }).pipe(Effect.provide(h.services));
    });
  }
  it.effect(
    "validates a manual link in the thread's project and removes it while disconnected",
    () => {
      const links: ThreadIssueLink[] = [];
      const h = fixture({ issues: links });
      return Effect.gen(function* () {
        const { jira, bind } = yield* h.run;
        const binding = yield* bind();
        const input = { bindingId: binding.id, key, threadId: caller.id, linked: true } as const;
        const before = h.calls.length;
        yield* jira.link({ ...input, threadId: ThreadId.make("wrong") }).pipe(Effect.flip);
        yield* jira.link({ ...input, key: "OTHER-1" }).pipe(Effect.flip);
        expect(h.calls).toHaveLength(before);
        yield* jira.link(input);
        expect(h.calls.slice(before)).toEqual(["issue/APP-12"]);
        const command = h.commands[0];
        expect(command).toMatchObject({
          type: "thread.issue.set",
          linked: true,
          issue: { projectId, tracker: "jira", source: "user", url },
        });
        expect(h.writes).toEqual([]);
        if (command?.type !== "thread.issue.set") return;
        links.push(command.issue);
        yield* jira.configure({ action: "disconnect", accountId: binding.accountId });
        const count = h.calls.length;
        yield* jira.link({ threadId: caller.id, linked: false, url });
        expect(h.commands[1]).toMatchObject({ issue: command.issue, linked: false });
        expect(h.calls).toHaveLength(count);
      }).pipe(Effect.provide(h.services));
    },
  );
  it.effect("still opens the issue if Jira omits the display value of a history change", () => {
    const h = fixture();
    Object.assign(h.data, {
      changelog: {
        histories: [
          {
            id: "1",
            created: now,
            items: [
              { field: "description" },
              { field: "labels", toString: null },
              { field: "status", toString: "In Progress" },
            ],
          },
        ],
      },
    });
    return Effect.gen(function* () {
      const { jira, bind } = yield* h.run;
      const binding = yield* bind();
      const ticket = yield* jira.read({ bindingId: binding.id, key });
      expect(ticket.changes.map((c) => c.description)).toEqual([
        "updated the description",
        "cleared labels",
        "changed status to In Progress",
      ]);
    }).pipe(Effect.provide(h.services));
  });
  it.effect("round-trips short acceptance criteria without sending a paragraph document", () => {
    const h = fixture({}, true);
    return Effect.gen(function* () {
      const { jira, bind } = yield* h.run;
      const { id: bindingId } = yield* bind();
      const current = yield* jira.read({ bindingId, key });
      expect(current.acceptanceCriteria).toMatchObject({
        format: "text",
        value: "View offline",
        editable: true,
      });
      const edit = (value: string) =>
        jira.update({
          bindingId,
          key,
          issueId: current.id,
          updatedAt: current.updatedAt,
          change: { kind: "acceptanceCriteria", value },
        });
      yield* edit("Invalid\nsecond line").pipe(Effect.flip);
      yield* edit("x".repeat(256)).pipe(Effect.flip);
      yield* edit("Show a timestamp");
      yield* edit("");
      expect(h.writes.map((w) => w.body)).toEqual([
        { fields: { [field]: "Show a timestamp" } },
        { fields: { [field]: null } },
      ]);
      expect(h.calls.filter((p) => p.endsWith("/comment"))).toHaveLength(1);
    }).pipe(Effect.provide(h.services));
  });
  it.effect("refuses a full-field rewrite if even an untouched paragraph would change", () => {
    const h = fixture();
    return Effect.gen(function* () {
      const { jira, bind } = yield* h.run;
      const target = { bindingId: (yield* bind()).id, key };
      const current = yield* jira.read(target);
      const original = {
        type: "doc",
        version: 1,
        content: [
          { type: "paragraph", content: [{ type: "text", text: "    literal indentation" }] },
          { type: "paragraph", content: [{ type: "text", text: "Old" }] },
        ],
      } as const;
      h.data.fields.description = original;
      h.data.fields[field] = original;
      const detail = yield* jira.read(target);
      expect(detail.permissions.editDescription).toBe(false);
      expect(detail.acceptanceCriteria?.editable).toBe(false);
      for (const kind of ["description", "acceptanceCriteria"] as const) {
        const result = yield* jira
          .update({
            ...target,
            issueId: current.id,
            updatedAt: current.updatedAt,
            change: { kind, value: "    literal indentation\n\nNew" },
          })
          .pipe(Effect.flip);
        expect(result.reason).toBe("denied");
      }
      expect(h.writes).toEqual([]);
    }).pipe(Effect.provide(h.services));
  });
  it.effect(
    "protects rich text and stale editors, including empty or out-of-context acceptance criteria",
    () => {
      const h = fixture();
      return Effect.gen(function* () {
        const { jira, bind } = yield* h.run;
        const b = yield* bind();
        const target = { bindingId: b.id, key };
        const current = yield* jira.read(target);
        expect(current).toMatchObject({
          parent: { key: "APP-1", type: "Epic" },
          related: [{ key: "APP-2", relationship: "is blocked by" }],
          acceptanceCriteria: { value: "- Map opens", editable: true },
          permissions: { editDescription: true },
          commentCount: 1,
        });
        const edit = (change: JiraUpdateInput["change"]) =>
          jira.update({ ...target, issueId: current.id, updatedAt: current.updatedAt, change });
        yield* edit({ kind: "acceptanceCriteria", value: "**Ready**" });
        yield* edit({ kind: "assignee", value: null });
        yield* edit({ kind: "labels", value: ["mobile", "mobile"] });
        yield* edit({ kind: "transition", transitionId: "21" });
        expect(h.writes.map((w) => w.body)).toEqual([
          { fields: { [field]: markdownToAdf("**Ready**") } },
          { fields: { assignee: null } },
          { fields: { labels: ["mobile"] } },
          { transition: { id: "21" } },
        ]);
        yield* edit({ kind: "labels", value: ["two words"] }).pipe(Effect.flip);
        yield* edit({ kind: "transition", transitionId: "no" }).pipe(Effect.flip);
        h.data.fields[field] = { type: "doc", version: 1, content: [{ type: "mediaSingle" }] };
        expect((yield* jira.read(target)).acceptanceCriteria?.editable).toBe(false);
        yield* edit({ kind: "acceptanceCriteria", value: "lost" }).pipe(Effect.flip);
        Object.assign(h.data.fields, { [field]: null });
        expect((yield* jira.read(target)).acceptanceCriteria?.editable).toBe(true);
        Reflect.deleteProperty(h.data.editmeta.fields, field);
        expect((yield* jira.read(target)).acceptanceCriteria).toBeNull();
        h.data.fields.updated = "2026-04-04T12:00:00Z";
        expect((yield* edit({ kind: "title", value: "Wrong" }).pipe(Effect.flip)).reason).toBe(
          "stale",
        );
        expect(h.writes).toHaveLength(4);
      }).pipe(Effect.provide(h.services));
    },
  );
  it.effect(
    "limits agents to verified local links until this project's five additional tools are enabled",
    () => {
      const h = fixture({ disabled: true });
      return Effect.gen(function* () {
        const { call, bind } = yield* h.run;
        yield* bind();
        const count = h.calls.length;
        yield* call("list_issues", { tracker: "jira" }).pipe(Effect.flip);
        yield* call("read_issue", { key }).pipe(Effect.flip);
        yield* call("create_issue", { tracker: "jira", title: "Should fail" }).pipe(Effect.flip);
        yield* call("comment_on_issue", { url, body: "Should fail" }).pipe(Effect.flip);
        yield* call("set_issue_state", { key, state: "In progress" }).pipe(Effect.flip);
        yield* call("link_issue", { key, url: "https://other.atlassian.net/browse/APP-12" }).pipe(
          Effect.flip,
        );
        yield* call("link_issue", { key: "NEW-5" }).pipe(Effect.flip);
        expect(h.calls).toHaveLength(count);
        expect(h.approvals).toEqual([]);
        expect(yield* call("link_issue", { key, url })).toMatchObject({
          tracker: "jira",
          key,
          alreadyLinked: false,
        });
        expect(h.commands).toMatchObject([
          {
            threadId: caller.id,
            linked: true,
            issue: { source: "agent", url, title: reference.summary },
          },
        ]);
        expect(h.calls.slice(count)).toEqual(["issue/APP-12"]);
        yield* bind(true);
        const page = yield* call("list_issues", { tracker: "jira" });
        expect(page.issues[0]?.key).toBe(key);
        expect(yield* call("read_issue", { url })).toMatchObject({
          acceptanceCriteria: "- Map opens",
          issueType: "Story",
          parent: { key: "APP-1" },
        });
        yield* call("read_issue", { key, projectId: ProjectId.make("another") }).pipe(Effect.flip);
        yield* call("create_issue", { tracker: "jira", title: "One task", labels: ["maps"] });
        yield* call("comment_on_issue", { key, body: "Ready" });
        yield* call("set_issue_state", { url, state: "In progress" });
        yield* call("list_issues", { tracker: "jira" });
        expect(h.searches[0]).not.toHaveProperty("reconcileIssues");
        expect(h.searches[1]).toMatchObject({ reconcileIssues: [124, 123] });
        expect(h.approvals).toHaveLength(3);
        expect(h.approvals[0]).toContain("One task");
        expect(h.approvals[1]).toContain("Ready");
        expect(h.approvals[2]).toContain("In progress");
        expect(h.writes).toMatchObject([
          { path: "issue", body: { fields: { project: { key: "APP" }, issuetype: { id: "2" } } } },
          { path: "issue/123/comment" },
          { path: "issue/123/transitions", body: { transition: { id: "21" } } },
        ]);
      }).pipe(Effect.provide(h.services));
    },
  );
  it.effect.each([403, 409, 422, 503])(
    "distinguishes Jira refusal from unknown outcome (HTTP %s)",
    (status) => {
      const h = fixture({}, false, status);
      return Effect.gen(function* () {
        const { bind } = yield* h.run;
        const { issues } = yield* WorkflowForge;
        yield* bind(true);
        const error = yield* Effect.flip(issues.comment({ project: projectId, url }, "Ready"));
        expect(h.writes).toHaveLength(1);
        expect(error.writeRejected).toBe(status < 500);
      }).pipe(Effect.provide(WorkflowForgeLive.layer.pipe(Layer.provideMerge(h.services))));
    },
  );

  it.effect(
    "workflow tracker calls honor Jira opt-in and perform explicit writes without an agent approval",
    () => {
      const h = fixture();
      return Effect.gen(function* () {
        const { bind, settings } = yield* h.run;
        const { issues } = yield* WorkflowForge;
        const query = { project: projectId, tracker: "jira" as const };
        const ticket = { project: projectId, url };
        yield* bind(false);
        yield* Effect.flip(issues.list(query));
        yield* Effect.flip(issues.comment(ticket, "No access"));
        yield* bind(true);
        expect((yield* issues.list(query))[0]).toMatchObject({
          host: "acme.atlassian.net",
          scope: "APP",
          key,
        });
        expect((yield* issues.read(ticket)).states).toContainEqual({
          name: "In progress",
          category: "open",
        });
        yield* Effect.flip(
          issues.comment({ ...ticket, url: url.replace("acme.", "another.") }, "wrong site"),
        );
        yield* Effect.flip(
          issues.comment({ ...ticket, url: url.replace("APP-", "OTHER-") }, "wrong project"),
        );
        yield* Effect.flip(issues.create({ ...query, title: "Ambiguous project" }));
        expect(h.writes).toEqual([]);
        expect(
          yield* issues.create({ ...query, title: "Status report", scope: "APP" }),
        ).toMatchObject({ key: "APP-13" });
        h.data.fields.project.projectTypeKey = "service_desk";
        yield* issues.comment(ticket, "Ready");
        yield* issues.setState(ticket, "In progress");
        h.data.transitions.push({ id: "22", name: "Other", to });
        yield* Effect.flip(issues.setState(ticket, "In progress"));
        yield* settings.updateSettings({ jiraEnabled: false });
        yield* Effect.flip(issues.listPage(query));
        yield* Effect.flip(issues.comment(ticket, "Disabled"));
        expect(h.writes).toMatchObject([
          { path: "issue", body: { fields: { project: { key: "APP" } } } },
          { path: "issue/123/comment", body: { properties: [{ value: { internal: true } }] } },
          { path: "issue/123/transitions", body: { transition: { id: "21" } } },
        ]);
        expect(h.approvals).toHaveLength(0);
      }).pipe(Effect.provide(WorkflowForgeLive.layer.pipe(Layer.provideMerge(h.services))));
    },
  );

  it.effect("removes saved links locally without Jira access after unbinding", () => {
    const link: ThreadIssueLink = {
      projectId,
      host: "acme.atlassian.net",
      key,
      url,
      tracker: "jira",
      scope: "APP",
      displayKey: key,
      title: "Saved",
      source: "user",
    };
    const h = fixture({ issues: [link] });
    return Effect.gen(function* () {
      const { call, settings } = yield* h.run;
      expect((yield* call("list_thread_issues", {})).issues).toEqual([]);
      yield* settings.updateSettings({ jiraEnabled: true });
      expect((yield* call("list_thread_issues", {})).issues).toEqual([link]);
      expect(yield* call("unlink_issue", { url })).toMatchObject({ wasLinked: true });
      expect(h.commands).toMatchObject([{ issue: link, linked: false }]);
      expect(h.calls).toEqual([]);
    }).pipe(Effect.provide(h.services));
  });
  it.effect(
    "refuses changed or ambiguous Jira actions and preserves internal comment visibility",
    () => {
      const h = fixture();
      return Effect.gen(function* () {
        const { bind, call } = yield* h.run;
        yield* bind(true);
        h.data.transitions.push({ id: "22", name: "Other", to });
        yield* call("set_issue_state", { key, state: "In progress" }).pipe(Effect.flip);
        yield* call("comment_on_issue", { key, body: "Note", audience: "internal" }).pipe(
          Effect.flip,
        );
        expect(h.approvals).toHaveLength(0);
        h.data.fields.project.projectTypeKey = "service_desk";
        yield* call("comment_on_issue", { key, body: "Note" });
        yield* call("comment_on_issue", { key, body: "Reply", audience: "public" });
        expect(h.writes.map((w) => w.body)).toMatchObject([
          { properties: [{ value: { internal: true } }] },
          { properties: [{ value: { internal: false } }] },
        ]);
        h.data.key = "HIDDEN-1";
        yield* call("read_issue", { key }).pipe(Effect.flip);
        yield* call("link_issue", { key }).pipe(Effect.flip);
        expect(h.commands).toHaveLength(0);
      }).pipe(Effect.provide(h.services));
    },
  );
  it.effect("never writes after declined approval or a change during approval", () =>
    Effect.gen(function* () {
      for (const scenario of ["refused", "changed"]) {
        const h = fixture({
          decision: scenario === "refused" ? "decline" : "accept",
          afterApproval: () => {
            h.data.fields.updated = "2026-04-05T12:00:00Z";
          },
        });
        yield* Effect.gen(function* () {
          const { bind, call } = yield* h.run;
          yield* bind(true);
          yield* call("comment_on_issue", { key, body: "Never post" }).pipe(Effect.flip);
          expect(h.approvals).toHaveLength(1);
          expect(h.writes).toHaveLength(0);
        }).pipe(Effect.provide(h.services));
      }
    }),
  );
});
