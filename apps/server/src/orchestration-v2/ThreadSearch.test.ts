import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type ThreadLinkedPullRequest,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { V2SqlitePersistenceMemory as SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadSearch from "./ThreadSearch.ts";

const TestLayer = Layer.mergeAll(
  ThreadSearch.layer,
  ProjectionStore.layer,
  ProjectStore.layer,
).pipe(Layer.provideMerge(SqlitePersistenceMemory));

const providerInstanceId = ProviderInstanceId.make("codex");
const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 8, 27, 0, minute));

const createProject = (projectId: ProjectId) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`created:${projectId}`),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: DateTime.formatIso(at(0)),
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: projectId,
        workspaceRoot: `/work/${projectId}`,
        defaultModelSelection: null,
        scripts: [],
        createdAt: DateTime.formatIso(at(0)),
        updatedAt: DateTime.formatIso(at(0)),
      },
    }),
  );

const thread = (
  threadId: ThreadId,
  projectId: ProjectId,
  overrides: {
    readonly archivedAt?: DateTime.Utc;
    readonly deletedAt?: DateTime.Utc;
    readonly settledAt?: DateTime.Utc;
    readonly title?: string;
    readonly branch?: string;
    readonly workflowStep?: boolean;
    readonly subagentOf?: ThreadId;
    readonly sideOfThreadId?: ThreadId;
    readonly linkedPullRequest?: ThreadLinkedPullRequest;
    readonly branchPullRequest?: ThreadLinkedPullRequest;
    readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink>;
  } = {},
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`created:${threadId}`),
  type: "thread.created",
  threadId,
  providerInstanceId,
  occurredAt: at(0),
  payload: {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: overrides.title ?? threadId,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: overrides.branch ?? null,
    sideOfThreadId: overrides.sideOfThreadId ?? null,
    linkedPullRequest: overrides.linkedPullRequest ?? null,
    branchPullRequest: overrides.branchPullRequest ?? null,
    pullRequests: overrides.pullRequests ?? [],
    worktreePath: null,
    activeProviderThreadId: null,
    lineage:
      overrides.subagentOf === undefined
        ? {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: threadId,
            ...(overrides.workflowStep ? { workflowStep: true } : {}),
          }
        : {
            parentThreadId: overrides.subagentOf,
            relationshipToParent: "subagent",
            rootThreadId: overrides.subagentOf,
          },
    forkedFrom: null,
    createdAt: at(0),
    updatedAt: at(0),
    archivedAt: overrides.archivedAt ?? null,
    settledOverride: overrides.settledAt === undefined ? null : "settled",
    settledAt: overrides.settledAt ?? null,
    lastVisitedAt: null,
    deletedAt: overrides.deletedAt ?? null,
  },
});

const message = (
  threadId: ThreadId,
  id: string,
  role: "user" | "assistant" | "system",
  text: string,
  options: { readonly minute?: number; readonly streaming?: boolean } = {},
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`message:${id}`),
  type: "message.updated",
  threadId,
  providerInstanceId,
  occurredAt: at(options.minute ?? 1),
  payload: {
    createdBy: role === "user" ? "user" : "agent",
    creationSource: role === "user" ? "web" : "provider",
    id: MessageId.make(id),
    threadId,
    runId: null,
    nodeId: null,
    role,
    text,
    attachments: [],
    streaming: options.streaming ?? false,
    createdAt: at(options.minute ?? 1),
    updatedAt: at(options.minute ?? 1),
  },
});

it.layer(TestLayer)("ThreadSearch", (it) => {
  it.effect("ranks sidebar matches and scopes messages before taking the agent limit", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const search = yield* ThreadSearch.ThreadSearch;
      const projectId = ProjectId.make("project:instruments");
      const other = ProjectId.make("project:instruments-other");
      yield* createProject(projectId);
      yield* createProject(other);
      const first = ThreadId.make("thread:first");
      const second = ThreadId.make("thread:second");
      const external = ThreadId.make("thread:external");
      const events = [
        thread(first, projectId, { title: "Aubergine", branch: "fix/zucchini" }),
        thread(second, projectId, { title: "Sample" }),
        thread(external, other, { title: "Sample" }),
        // Old side chats can have only the parent link, without lineage.sideChat.
        thread(ThreadId.make("thread:side-by-parent"), projectId, {
          title: "Aubergine",
          sideOfThreadId: first,
        }),
        thread(ThreadId.make("thread:archived-aubergine"), projectId, {
          title: "Aubergine",
          archivedAt: at(2),
        }),
        thread(ThreadId.make("thread:child-aubergine"), projectId, {
          title: "Aubergine",
          subagentOf: first,
        }),
        thread(ThreadId.make("thread:workflow"), projectId, {
          title: "Aubergine",
          workflowStep: true,
        }),
        message(ThreadId.make("thread:workflow"), "workflow-1", "user", "aubergine"),
        message(first, "first-1", "assistant", "aubergine"),
        message(second, "second-1", "user", "aubergine and eggplant"),
        message(external, "external-1", "user", "eggplant", { minute: 18 }),
      ];
      for (const event of events) yield* projections.apply(event);
      const results = yield* search.searchThreads({ projectId, query: "aubergine" });
      assert.deepStrictEqual(
        results.matches.map(({ threadId, title, source }) => [threadId, title, source]),
        [
          [first, "Aubergine", "title"],
          [second, "Sample", "user"],
        ],
      );
      for (const [query, expected] of [
        ["zucchini", first],
        ["eggplant", second],
      ] as const) {
        const { matches } = yield* search.searchThreads({ projectId, query, limit: 1 });
        assert.deepStrictEqual(
          matches.map((match) => match.threadId),
          [expected],
        );
      }
      const byProject = yield* search.searchThreads({ projectId, query: "instruments" });
      assert.deepStrictEqual(
        new Set(byProject.matches.map((match) => match.threadId)),
        new Set([first, second]),
      );
    }),
  );
  it.effect("returns one finished user or assistant match per active thread", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const search = yield* ThreadSearch.ThreadSearch;
      const project = ProjectId.make("project:search");
      const deletedProject = ProjectId.make("project:search-deleted");
      yield* createProject(project);
      yield* createProject(deletedProject);
      yield* Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
        projects.apply({
          sequence: 0,
          eventId: EventId.make("deleted:project"),
          aggregateKind: "project",
          aggregateId: deletedProject,
          occurredAt: DateTime.formatIso(at(2)),
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.deleted",
          payload: { projectId: deletedProject, deletedAt: DateTime.formatIso(at(2)) },
        }),
      );

      const both = ThreadId.make("thread:both");
      const assistantOnly = ThreadId.make("thread:assistant");
      const captain = ThreadId.make("thread:captain");
      const captainCreated = thread(captain, project);
      assert(captainCreated.type === "thread.created");
      const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
        thread(both, project),
        message(both, "both-assistant", "assistant", "needle from the answer", { minute: 3 }),
        message(both, "both-user-old", "user", "older needle question", { minute: 1 }),
        message(both, "both-user-new", "user", "newer needle question", { minute: 2 }),
        thread(assistantOnly, project),
        message(assistantOnly, "assistant-only", "assistant", "needle in an answer"),
        message(assistantOnly, "assistant-streaming", "user", "needle still typing", {
          streaming: true,
        }),
        message(assistantOnly, "assistant-system", "system", "needle system prompt"),
        thread(ThreadId.make("thread:archived"), project, { archivedAt: at(1) }),
        message(ThreadId.make("thread:archived"), "archived", "user", "needle archived"),
        thread(ThreadId.make("thread:deleted"), project, { deletedAt: at(1) }),
        message(ThreadId.make("thread:deleted"), "deleted", "user", "needle deleted"),
        // A captain's user sees only what it sent, so its other text stays out.
        {
          ...captainCreated,
          payload: {
            ...captainCreated.payload,
            captain: { promotedAt: DateTime.formatIso(at(0)) },
          },
        },
        message(captain, "captain-hidden", "assistant", "needle nobody saw", { minute: 4 }),
        {
          id: EventId.make("item:captain-sent"),
          type: "turn-item.updated",
          threadId: captain,
          occurredAt: at(3),
          payload: {
            id: TurnItemId.make("captain-sent"),
            threadId: captain,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: at(3),
            completedAt: at(3),
            updatedAt: at(3),
            type: "dynamic_tool",
            toolName: "mcp__test_rig__message_user",
            input: {},
            output: { sentMessage: "needle for the user" },
          },
        },
        thread(ThreadId.make("thread:orphaned"), deletedProject),
        message(ThreadId.make("thread:orphaned"), "orphaned", "user", "needle orphaned"),
      ];
      yield* Effect.forEach(events, projections.apply, { discard: true });

      const result = yield* search.search({ query: "NEEDLE", limit: 20 });
      assert.deepEqual(
        result.matches.map((match) => [match.threadId, match.source, match.snippet]),
        [
          [both, "user", "newer needle question"],
          [captain, "assistant", "needle for the user"],
          [assistantOnly, "assistant", "needle in an answer"],
        ],
      );
      assert.lengthOf((yield* search.search({ query: "needle", limit: 1 })).matches, 1);
      assert.equal(result.matches[0]?.hits, 3);
      assert.equal(result.matches[0]?.quality, 1);
      // LIKE wildcards in the query match literally.
      assert.deepEqual((yield* search.search({ query: "ne%le" })).matches, []);
    }),
  );

  it.effect(
    "finds words apart through the index, ranks proximity, and hides internal messages",
    () =>
      Effect.gen(function* () {
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const search = yield* ThreadSearch.ThreadSearch;
        const sql = yield* SqlClient.SqlClient;
        const project = ProjectId.make("project:search-words");
        yield* createProject(project);
        const phrase = ThreadId.make("thread:search-phrase");
        const near = ThreadId.make("thread:search-near");
        const far = ThreadId.make("thread:search-far");
        const child = ThreadId.make("thread:search-child");
        const notice = ThreadId.make("thread:search-notice");
        const childEvent = thread(child, project);
        if (childEvent.type !== "thread.created") throw new Error("Unexpected fixture");
        yield* Effect.forEach(
          [
            thread(phrase, project),
            message(phrase, "search-phrase", "user", "Database timeout"),
            thread(near, project),
            message(near, "search-near", "user", "Database connection timeout", { minute: 2 }),
            thread(far, project),
            message(far, "search-far", "user", `Database ${"details ".repeat(40)}timeout`, {
              minute: 3,
            }),
            {
              ...childEvent,
              payload: {
                ...childEvent.payload,
                lineage: {
                  rootThreadId: near,
                  parentThreadId: near,
                  relationshipToParent: "subagent" as const,
                },
              },
            },
            message(child, "search-child", "assistant", "Database timeout"),
            thread(notice, project),
            message(notice, "search-notice", "user", "Database timeout"),
          ],
          projections.apply,
          { discard: true },
        );
        yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json = json_set(payload_json, '$.createdBy', 'agent') WHERE message_id = 'search-notice'`;
        const result = yield* search.search({ query: "database timeout" });
        assert.deepEqual(
          result.matches.map((match) => match.threadId),
          [phrase, near, far],
        );
        assert.equal(result.matches[0]?.messageId, "search-phrase");
        assert.include(result.matches[1]?.snippet, "Database connection timeout");
        const plan =
          yield* sql`EXPLAIN QUERY PLAN SELECT rowid FROM orchestration_v2_message_search WHERE orchestration_v2_message_search MATCH '"database" AND "timeout"' ORDER BY rowid DESC LIMIT 2000`;
        assert.isTrue(plan.some((row) => String(row.detail).includes("VIRTUAL TABLE INDEX")));
        yield* projections.apply(message(near, "search-cjk", "assistant", "搜索完成"));
        assert.equal((yield* search.search({ query: "搜索" })).matches[0]?.messageId, "search-cjk");
        assert.equal((yield* search.search({ query: "完成" })).matches[0]?.messageId, "search-cjk");
        assert.deepEqual((yield* search.search({ query: "on" })).matches, []);
        yield* projections.apply(
          message(
            near,
            "search-link",
            "assistant",
            "[Useful label](https://example.test/invisible-needle)",
          ),
        );
        assert.deepEqual((yield* search.search({ query: "invisible-needle" })).matches, []);
        assert.equal(
          (yield* search.search({ query: "Useful label" })).matches[0]?.snippet,
          "Useful label",
        );
      }),
  );

  it.effect("reports an unreadable match as a decode failure", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const search = yield* ThreadSearch.ThreadSearch;
      const sql = yield* SqlClient.SqlClient;
      const project = ProjectId.make("project:search-corrupt");
      const threadId = ThreadId.make("thread:corrupt");
      yield* createProject(project);
      yield* Effect.forEach(
        [thread(threadId, project), message(threadId, "corrupt", "user", "20260927")],
        projections.apply,
        { discard: true },
      );
      yield* sql`
        UPDATE orchestration_v2_projection_messages
        SET payload_json = json_set(payload_json, '$.text', 20260927)
        WHERE message_id = 'corrupt'
      `;

      const error = yield* Effect.flip(search.search({ query: "0260927" }));
      assert.equal(error.operation, "decode");
    }),
  );
});

it.layer(TestLayer)("ThreadSearch.searchOlderSettled", (it) => {
  it.effect("returns older settled title matches in scope, then older message hits", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const search = yield* ThreadSearch.ThreadSearch;
      const project = ProjectId.make("project:woodland");
      const other = ProjectId.make("project:marsh");
      yield* createProject(project);
      yield* createProject(other);
      const id = (name: string) => ThreadId.make(`thread:kestrel-${name}`);
      const old = at(10);
      yield* Effect.forEach(
        [
          thread(id("old"), project, { title: "Kestrel nest", settledAt: old }),
          thread(id("recent"), project, { title: "Kestrel nest", settledAt: at(50) }),
          thread(id("open"), project, { title: "Kestrel nest" }),
          thread(id("child"), project, {
            title: "Kestrel nest",
            settledAt: old,
            subagentOf: id("old"),
          }),
          thread(id("archived"), project, {
            title: "Kestrel nest",
            settledAt: old,
            archivedAt: at(20),
          }),
          thread(id("deleted"), project, {
            title: "Kestrel nest",
            settledAt: old,
            deletedAt: at(20),
          }),
          thread(id("elsewhere"), other, { title: "Kestrel nest", settledAt: old }),
          thread(id("note"), project, { title: "Unrelated", settledAt: old }),
          thread(id("new-note"), project, { title: "Unrelated", settledAt: at(50) }),
        ],
        projections.apply,
        { discard: true },
      );
      const before = DateTime.formatIso(at(30));
      const messageThreadIds = [
        id("new-note"),
        id("note"),
        id("old"),
        id("child"),
        id("archived"),
        id("deleted"),
        id("open"),
      ];
      assert.sameMembers(
        [...(yield* search.searchOlderSettled({ query: "kestrel", before, messageThreadIds }))],
        [id("old"), id("elsewhere"), id("note")],
      );
      // Metadata follows the palette's substring matching, including short interior text.
      assert.deepEqual(
        yield* search.searchOlderSettled({
          query: "est",
          before,
          projectIds: [project],
          messageThreadIds: [],
        }),
        [id("old")],
      );
      // The scope applies to titles and message hits; message hits follow the titles in order.
      assert.deepEqual(
        yield* search.searchOlderSettled({
          query: "kestrel",
          before,
          projectIds: [project],
          messageThreadIds: [id("elsewhere"), ...messageThreadIds],
        }),
        [id("old"), id("note")],
      );
      assert.deepEqual(
        yield* search.searchOlderSettled({
          query: "kestrel",
          before,
          projectIds: [],
          messageThreadIds,
        }),
        [],
      );
      assert.sameMembers(
        [
          ...(yield* search.searchOlderSettled({
            query: "woodland",
            before,
            messageThreadIds: [],
          })),
        ],
        [id("old"), id("note")],
      );
      // A palette also matches the environment's name.
      assert.include(
        yield* search.searchOlderSettled({
          query: "laptop",
          before,
          environmentLabel: "Laptop",
          messageThreadIds: [],
        }),
        id("note"),
      );
    }),
  );

  it.effect("matches the branch and linked pull requests, like the palette", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const search = yield* ThreadSearch.ThreadSearch;
      const project = ProjectId.make("project:heron");
      yield* createProject(project);
      const pullRequest = (number: number): ThreadLinkedPullRequest => ({
        projectId: project,
        repository: "acme/heron",
        number,
        url: `https://github.com/acme/heron/pull/${number}`,
      });
      const branch = ThreadId.make("thread:heron-branch");
      const linked = ThreadId.make("thread:heron-linked");
      const modern = ThreadId.make("thread:heron-modern");
      const branchName = ThreadId.make("thread:heron-branch-name");
      yield* Effect.forEach(
        [
          thread(branch, project, {
            title: "Heron",
            settledAt: at(10),
            branchPullRequest: pullRequest(4101),
          }),
          thread(branchName, project, {
            title: "Unrelated",
            settledAt: at(10),
            branch: "codex/kingfisher-fix",
          }),
          thread(modern, project, {
            title: "Unrelated",
            settledAt: at(10),
            pullRequests: [
              {
                host: "github.com",
                repository: "acme/heron",
                number: 4303,
                url: "https://github.com/acme/heron/pull/4303",
                source: "agent",
                linkedAt: DateTime.formatIso(at(1)),
                snapshot: null,
                stack: null,
              },
            ],
          }),
          thread(linked, project, {
            title: "Heron",
            settledAt: at(10),
            linkedPullRequest: pullRequest(4202),
          }),
        ],
        projections.apply,
        { discard: true },
      );
      const find = (query: string) =>
        search.searchOlderSettled({
          query,
          before: DateTime.formatIso(at(30)),
          messageThreadIds: [],
        });
      assert.deepEqual(yield* find("kingfisher-fix"), [branchName]);
      assert.deepEqual(yield* find("heron kingfisher"), [branchName]);
      assert.deepEqual(yield* find("PR 4303"), [modern]);
      assert.deepEqual(yield* find("acme/heron#4303"), [modern]);
      assert.deepEqual(yield* find("#4101"), [branch]);
      assert.deepEqual(yield* find("acme/heron#4202"), [linked]);
    }),
  );
});

it.layer(TestLayer)("ThreadSearch.searchThreadsWithOlderSettledRows", (it) => {
  it.effect("scopes messages before ranking and returns all matching older shells", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const search = yield* ThreadSearch.ThreadSearch;
      const sql = yield* SqlClient.SqlClient;
      const selected = [ProjectId.make("project:sand"), ProjectId.make("project:sea")];
      const other = ProjectId.make("project:valley");
      yield* Effect.forEach([...selected, other], createProject, { discard: true });
      const ids = Array.from({ length: 8 }, (_, index) => ThreadId.make(`thread:beach-${index}`));
      const outside = ThreadId.make("thread:elsewhere");
      yield* Effect.forEach(
        [
          ...ids.flatMap((id, index) => [
            thread(id, selected[index % selected.length]!, { settledAt: at(1) }),
            message(id, `beach-${index}`, "assistant", "sandpiper", { minute: index + 1 }),
          ]),
          thread(outside, other),
          message(outside, "valley", "user", "sandpiper", { minute: 20 }),
        ],
        projections.apply,
        { discard: true },
      );

      const results = yield* ThreadSearch.searchThreadsWithOlderSettledRows({
        request: {
          query: "sandpiper",
          projectIds: selected,
          olderSettledBefore: DateTime.formatIso(at(30)),
          limit: 8,
        },
        search: search.search,
        searchOlderSettled: search.searchOlderSettled,
        sql,
        readThreads: (threadIds) =>
          projections.readShellSnapshot({ location: "active", threadIds }),
        latestSequence: Effect.succeed(7),
      });
      assert.deepEqual(
        results.matches.map((match) => match.threadId),
        ids.toReversed(),
      );
      assert.equal(results.matches[7]?.messageId, MessageId.make("beach-0"));
      assert.sameMembers(results.threads?.map((row) => row.id) ?? [], ids);
      assert.deepEqual((yield* search.search({ query: "sandpiper", projectIds: [] })).matches, []);
      const live = yield* search.search({ query: "sandpiper", projectIds: [other], limit: 1 });
      assert.deepEqual(
        live.matches.map((match) => match.threadId),
        [outside],
      );
    }),
  );

  it.effect("adds older settled rows to message hits, or alone for titles only", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const search = yield* ThreadSearch.ThreadSearch;
      const sql = yield* SqlClient.SqlClient;
      const project = ProjectId.make("project:seaside");
      yield* createProject(project);
      const old = ThreadId.make("thread:plover-old");
      const recent = ThreadId.make("thread:plover-recent");
      const messageOnly = ThreadId.make("thread:plover-message-only");
      yield* Effect.forEach(
        [
          thread(old, project, { title: "Plover nest", settledAt: at(10) }),
          thread(recent, project, { title: "Plover nest", settledAt: at(50) }),
          thread(messageOnly, project, { title: "Unrelated", settledAt: at(10) }),
          message(messageOnly, "plover-message-only", "assistant", "plover distant note", {
            minute: 1,
          }),
          message(recent, "plover-note", "user", "a plover note", { minute: 2 }),
        ],
        projections.apply,
        { discard: true },
      );
      const run = (request: { readonly titlesOnly?: boolean }) =>
        ThreadSearch.searchThreadsWithOlderSettledRows({
          request: { query: "plover", olderSettledBefore: DateTime.formatIso(at(30)), ...request },
          search: search.search,
          searchOlderSettled: search.searchOlderSettled,
          sql,
          readThreads: (threadIds) =>
            projections.readShellSnapshot({ location: "active", threadIds }),
          latestSequence: Effect.succeed(7),
        });
      const withMessages = yield* run({});
      assert.deepEqual(
        withMessages.matches.map((match) => match.threadId),
        [recent, messageOnly],
      );
      assert.equal(withMessages.snapshotSequence, 7);
      assert.deepEqual(
        withMessages.threads?.map((row) => row.id),
        [old, messageOnly],
      );
      const titles = yield* run({ titlesOnly: true });
      assert.deepEqual(titles.matches, []);
      assert.deepEqual(
        titles.threads?.map((row) => row.id),
        [old],
      );
      // Without the cut it is the plain message search.
      assert.isUndefined(
        (yield* ThreadSearch.searchThreadsWithOlderSettledRows({
          request: { query: "plover" },
          search: search.search,
          searchOlderSettled: search.searchOlderSettled,
          sql,
          readThreads: (threadIds) =>
            projections.readShellSnapshot({ location: "active", threadIds }),
          latestSequence: Effect.succeed(7),
        })).threads,
      );
    }),
  );
});

it.effect(
  "finds only successful visible sends, respecting scope, rollback and subsequent updates",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const search = yield* ThreadSearch.ThreadSearch;
      const project = ProjectId.make("project:send");
      const other = ProjectId.make("project:other");
      yield* createProject(project);
      yield* createProject(other);
      const active = ThreadId.make("ordinary");
      const elsewhere = ThreadId.make("elsewhere");
      const rolled = ThreadId.make("rolled");
      const send = (
        threadId: ThreadId,
        name: string,
        options: {
          status?: "failed" | "completed";
          toolName?: string;
          error?: boolean;
          text?: string;
        } = {},
      ) =>
        store.apply({
          id: EventId.make(`event:${name}:${options.status ?? "completed"}`),
          type: "turn-item.updated",
          threadId,
          occurredAt: at(2),
          payload: {
            id: TurnItemId.make(name),
            threadId,
            runId: threadId === rolled ? RunId.make("old") : null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: options.status ?? "completed",
            title: null,
            startedAt: at(1),
            completedAt: at(2),
            updatedAt: at(2),
            type: "dynamic_tool",
            toolName: options.toolName ?? "mcp__test_rig__send_to_user",
            input: { message: "secret-arguments" },
            output: {
              isError: options.error ?? false,
              structuredContent: {
                sentMessage: options.text ?? "Release candidate ready",
                debug: "secret-result",
              },
            },
          },
        });
      for (const event of [
        thread(active, project),
        thread(elsewhere, other),
        thread(rolled, project),
        thread(ThreadId.make("side"), project, { sideOfThreadId: active }),
        thread(ThreadId.make("child"), project, { subagentOf: active }),
        thread(ThreadId.make("archived"), project, { archivedAt: at(3) }),
        thread(ThreadId.make("deleted"), project, { deletedAt: at(3) }),
      ]) {
        yield* store.apply(event);
        yield* send(event.threadId, "answer-" + event.threadId);
      }
      yield* store.apply({
        id: EventId.make("rollback"),
        type: "run.updated",
        threadId: rolled,
        occurredAt: at(3),
        payload: {
          id: RunId.make("old"),
          threadId: rolled,
          ordinal: 1,
          providerInstanceId,
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
          providerThreadId: null,
          userMessageId: MessageId.make("rolled-user"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "rolled_back",
          requestedAt: at(0),
          startedAt: at(1),
          completedAt: at(2),
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* send(active, "failed", { status: "failed" });
      yield* send(active, "error", { error: true });
      yield* send(active, "foreign", { toolName: "mcp__other__send_to_user" });
      const query = "release candidate";
      const scoped = (yield* search.search({ query, projectIds: [project] })).matches;
      assert.lengthOf(scoped, 1);
      assert.equal(scoped[0]?.source, "assistant");
      assert.equal(scoped[0]?.hits, 1);
      assert.equal(scoped[0]?.messageId, "answer-ordinary");
      assert.equal(scoped[0]?.snippet, "Release candidate ready");
      assert.sameMembers(
        (yield* search.search({ query })).matches.map((match) => match.threadId),
        [active, elsewhere],
      );
      assert.isEmpty((yield* search.search({ query: "secret" })).matches);
      assert.deepEqual(
        (yield* search.searchThreads({ projectId: project, query })).matches.map(
          (match) => match.threadId,
        ),
        [active],
      );
      yield* send(active, "answer-ordinary", { status: "failed" });
      assert.isEmpty((yield* search.search({ query, projectIds: [project] })).matches);
      yield* send(active, "answer-ordinary", { text: "Release candidate promoted" });
      assert.equal(
        (yield* search.search({ query: "promoted" })).matches[0]?.messageId,
        "answer-ordinary",
      );
    }).pipe(Effect.provide(TestLayer)),
);
