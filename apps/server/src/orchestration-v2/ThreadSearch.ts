import { loadOlderSettledThreadsPage } from "./ShellStream.ts";
import {
  IsoDateTime,
  MessageId,
  OrchestrationThreadSearchSource,
  type OrchestrationV2SearchThreadsInput,
  type OrchestrationV2SearchThreadsResult,
  type OrchestrationV2ThreadShellSnapshot,
  type OrchestrationSearchThreadsInput,
  type OrchestrationThreadSearchMatch,
  type OrchestrationSearchThreadsResult,
  OrchestrationV2ThreadOpens,
  ProjectId,
  ThreadId,
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import {
  foldSearchQuery,
  rankSearchItems,
  scoreSidebarThreadSearch,
} from "@t3tools/shared/paletteSearch";
import { threadSearchPullRequests } from "@t3tools/shared/threadPullRequests";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { indexedMessageCondition } from "./messageSearchIndex.ts";
import { buildSearchSnippet, matchMessage, messageSearchTokens } from "./messageSearch.ts";

/** Carries no query text: search input is user content. */
export class ThreadSearchError extends Schema.TaggedError<ThreadSearchError>()(
  "ThreadSearchError",
  {
    operation: Schema.Literals(["query", "decode"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Thread search ${this.operation} failed.`;
  }
}

const SearchRequest = Schema.Struct({
  match: Schema.NullOr(Schema.String),
  substrings: Schema.fromJsonString(Schema.Array(Schema.String)),
  projectIds: Schema.NullOr(Schema.fromJsonString(Schema.Array(ProjectId))),
});
const SearchRow = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  messageId: MessageId,
  source: OrchestrationThreadSearchSource,
  matchText: Schema.String,
  messageCreatedAt: Schema.NullOr(IsoDateTime),
});

// A send is a tool item, outside the ordinary message indexes. Read a bounded
// recent set from the sparse index and score it together with ordinary replies.
const SENT_MESSAGE_LIMIT = 1_000;

const TitleRow = Schema.Struct({
  projectId: ProjectId,
  id: ThreadId,
  title: Schema.String,
  branch: Schema.NullOr(Schema.String),
  projectTitle: Schema.String,
  pullRequests: Schema.NullOr(Schema.fromJsonString(Schema.Array(ThreadPullRequestLink))),
  linkedPullRequest: Schema.NullOr(Schema.fromJsonString(ThreadLinkedPullRequest)),
  branchPullRequest: Schema.NullOr(Schema.fromJsonString(ThreadLinkedPullRequest)),
  opens: Schema.NullOr(Schema.fromJsonString(OrchestrationV2ThreadOpens)).pipe(
    Schema.catchDecoding(() => Effect.succeedSome(null)),
  ),
  updatedAt: IsoDateTime,
});

export type ThreadSearchHit =
  | (OrchestrationThreadSearchMatch & { readonly title: string })
  | {
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly title: string;
      readonly source: "title";
    };

function rankTitles(
  rows: ReadonlyArray<typeof TitleRow.Type>,
  query: string,
  now: number,
  environmentLabel?: string,
) {
  const normalizedQuery = foldSearchQuery(query);
  return rankSearchItems(rows, (row, options) =>
    scoreSidebarThreadSearch(
      normalizedQuery,
      {
        id: row.id,
        title: row.title,
        branch: row.branch,
        projectTitle: row.projectTitle,
        environmentLabel: environmentLabel ?? null,
        pullRequests: threadSearchPullRequests({
          pullRequests: row.pullRequests ?? undefined,
          linkedPullRequest: row.linkedPullRequest,
          branchPullRequest: row.branchPullRequest,
        }),
        activityAt: DateTime.toEpochMillis(DateTime.makeUnsafe(row.updatedAt)),
        opens: row.opens,
      },
      now,
      options,
    ),
  );
}

/**
 * Searches the finished user and assistant messages of active V2 threads in
 * active projects. Legacy V1 transcripts that have not been imported yet are
 * not searched.
 */
export class ThreadSearch extends Context.Service<
  ThreadSearch,
  {
    /** Agent search uses the sidebar's metadata matches as well as message text. */
    readonly searchThreads: (
      input: OrchestrationSearchThreadsInput & { readonly projectId: ProjectId },
    ) => Effect.Effect<{ readonly matches: ReadonlyArray<ThreadSearchHit> }, ThreadSearchError>;
    readonly searchOlderSettled: (input: {
      readonly query: string;
      readonly before: string;
      readonly projectIds?: ReadonlyArray<ProjectId> | undefined;
      readonly environmentLabel?: string | undefined;
      readonly messageThreadIds: ReadonlyArray<ThreadId>;
    }) => Effect.Effect<ReadonlyArray<ThreadId>, ThreadSearchError>;
    readonly search: (
      input: OrchestrationSearchThreadsInput &
        Pick<OrchestrationV2SearchThreadsInput, "projectIds">,
    ) => Effect.Effect<OrchestrationSearchThreadsResult, ThreadSearchError>;
  }
>()("t3/orchestration-v2/ThreadSearch") {}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // A nullable OR on project_id makes SQLite scan every project's thread JSON.
  // Omit the predicate only for unscoped searches so the project index can be used.
  const titleCandidates = SqlSchema.findAll({
    Request: Schema.Struct({
      before: Schema.NullOr(Schema.String),
      projectIds: Schema.NullOr(Schema.fromJsonString(Schema.Array(ProjectId))),
    }),
    Result: TitleRow,
    execute: ({ before, projectIds }) => sql`
      SELECT threads.thread_id AS id, threads.project_id AS "projectId",
        json_extract(threads.payload_json, '$.title') AS title,
        json_extract(threads.payload_json, '$.branch') AS branch,
        projects.title AS "projectTitle", threads.updated_at AS "updatedAt",
        json_extract(threads.payload_json, '$.pullRequests') AS "pullRequests",
        json_extract(threads.payload_json, '$.linkedPullRequest') AS "linkedPullRequest",
        json_extract(threads.payload_json, '$.branchPullRequest') AS "branchPullRequest",
        json_extract(threads.payload_json, '$.opens') AS opens
      FROM orchestration_v2_projection_threads AS threads
      INNER JOIN projection_projects AS projects ON projects.project_id = threads.project_id
      WHERE threads.deleted_at IS NULL AND threads.archived_at IS NULL
        AND projects.deleted_at IS NULL
        ${projectIds === null ? sql`` : sql`AND threads.project_id IN (SELECT value FROM json_each(${projectIds}))`}
        AND json_extract(threads.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
        AND json_extract(threads.payload_json, '$.lineage.sideChat') IS NOT 1
        AND json_extract(threads.payload_json, '$.lineage.workflowStep') IS NOT 1
        AND json_extract(threads.payload_json, '$.sideOfThreadId') IS NULL
        AND (${before} IS NULL OR (json_extract(threads.payload_json, '$.settledOverride') = 'settled'
          AND json_extract(threads.payload_json, '$.settledAt') < ${before}))
    `,
  });

  const index =
    yield* sql`SELECT 1 FROM sqlite_master WHERE name = 'orchestration_v2_message_search'`;
  const hasIndex = index.length > 0;
  const sentMessageRows = SqlSchema.findAll({
    Request: Schema.Struct({
      projectIds: Schema.NullOr(Schema.fromJsonString(Schema.Array(ProjectId))),
      excludedThreadIds: Schema.fromJsonString(Schema.Array(ThreadId)),
    }),
    Result: Schema.Struct({
      threadId: ThreadId,
      projectId: ProjectId,
      messageId: MessageId,
      messageCreatedAt: IsoDateTime,
      call: Schema.fromJsonString(Schema.Tuple([Schema.NullOr(Schema.String), Schema.Unknown])),
    }),
    execute: ({ projectIds, excludedThreadIds }) => sql`
      SELECT item.thread_id AS "threadId", threads.project_id AS "projectId",
        item.turn_item_id AS "messageId", item.updated_at AS "messageCreatedAt",
        json_extract(item.payload_json, '$.toolName', '$.output') AS call
      FROM orchestration_v2_projection_turn_items AS item
        INDEXED BY orchestration_v2_projection_turn_items_sent_message_idx
      CROSS JOIN orchestration_v2_projection_threads AS threads ON threads.thread_id = item.thread_id
      CROSS JOIN projection_projects AS projects ON projects.project_id = threads.project_id
      LEFT JOIN orchestration_v2_projection_runs AS runs ON runs.run_id = item.run_id
      WHERE item.has_sent_message = 1 AND item.type = 'dynamic_tool' AND item.status = 'completed'
        AND runs.status IS NOT 'rolled_back'
        AND threads.deleted_at IS NULL AND threads.archived_at IS NULL AND projects.deleted_at IS NULL
        ${projectIds === null ? sql`` : sql`AND threads.project_id IN (SELECT value FROM json_each(${projectIds}))`}
        AND item.thread_id NOT IN (SELECT value FROM json_each(${excludedThreadIds}))
        AND json_extract(threads.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
        AND json_extract(threads.payload_json, '$.lineage.sideChat') IS NOT 1
        AND json_extract(threads.payload_json, '$.lineage.workflowStep') IS NOT 1
        AND json_extract(threads.payload_json, '$.sideOfThreadId') IS NULL
      ORDER BY item.updated_at DESC, item.turn_item_id
      LIMIT ${SENT_MESSAGE_LIMIT}
    `,
  });
  const searchRows = SqlSchema.findAll({
    Request: SearchRequest,
    Result: SearchRow,
    execute: ({ match, substrings, projectIds }) => sql`
      SELECT messages.thread_id AS "threadId", threads.project_id AS "projectId",
        messages.message_id AS "messageId", messages.role AS source,
        json_extract(messages.payload_json, '$.text') AS "matchText",
        messages.created_at AS "messageCreatedAt"
      FROM ${
        match === null
          ? sql`orchestration_v2_projection_messages AS messages`
          : sql`
        orchestration_v2_message_search
        INNER JOIN orchestration_v2_projection_messages AS messages
          ON messages.rowid = orchestration_v2_message_search.rowid
      `
      }
      INNER JOIN orchestration_v2_projection_threads AS threads ON threads.thread_id = messages.thread_id
      INNER JOIN projection_projects AS projects ON projects.project_id = threads.project_id
      WHERE threads.deleted_at IS NULL AND threads.archived_at IS NULL AND projects.deleted_at IS NULL
        AND (${projectIds} IS NULL OR threads.project_id IN (SELECT value FROM json_each(${projectIds})))
        AND json_extract(threads.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
        AND json_extract(threads.payload_json, '$.lineage.sideChat') IS NOT 1
        AND json_extract(threads.payload_json, '$.lineage.workflowStep') IS NOT 1
        AND json_extract(threads.payload_json, '$.sideOfThreadId') IS NULL
        AND ${indexedMessageCondition(sql)}
        AND NOT (messages.role = 'assistant'
          AND json_extract(threads.payload_json, '$.captain.promotedAt') IS NOT NULL
          AND messages.created_at >= json_extract(threads.payload_json, '$.captain.promotedAt'))
        AND NOT EXISTS (SELECT 1 FROM json_each(${substrings}) AS token
          WHERE instr(lower(replace(replace(json_extract(messages.payload_json, '$.text'), '’', ''''), '‘', '''')), token.value) = 0)
        AND ${
          match === null
            ? sql`messages.rowid > (SELECT coalesce(max(rowid), 0) FROM orchestration_v2_projection_messages) - 20000`
            : sql`
          orchestration_v2_message_search MATCH ${match}
          AND orchestration_v2_message_search.rowid >= coalesce((
            SELECT rowid FROM orchestration_v2_message_search
            WHERE orchestration_v2_message_search MATCH ${match}
            ORDER BY rowid DESC LIMIT 1 OFFSET 9999
          ), 0)
        `
        }
      ORDER BY ${match === null ? sql`messages.rowid` : sql`orchestration_v2_message_search.rowid`} DESC
      LIMIT 2000
    `,
  });

  const search = Effect.fn("ThreadSearch.search")(function* (
    input: Parameters<ThreadSearch["Service"]["search"]>[0],
    excluded?: ReadonlySet<ThreadId>,
  ) {
    const { tokens, long } = messageSearchTokens(input.query);
    if (long.length === 0) return { matches: [] };
    const indexed = hasIndex && long.every((token) => Array.from(token).length >= 3);
    const projectIds = input.projectIds ?? null;
    const [rows, sent] = yield* Effect.all([
      searchRows({
        projectIds,
        substrings: indexed ? tokens.filter((token) => !long.includes(token)) : tokens,
        match: indexed
          ? long.map((token) => `"${token.replaceAll('"', '""')}"`).join(" AND ")
          : null,
      }),
      sentMessageRows({ projectIds, excludedThreadIds: [...(excluded ?? [])] }),
    ]).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadSearchError({
            operation: Schema.isSchemaError(cause) ? "decode" : "query",
            cause,
          }),
      ),
    );
    const replies = sent.flatMap(({ call: [toolName, output], ...row }) => {
      const matchText = sentMessageFromToolItem({ toolName, output });
      return matchText === undefined ? [] : [{ ...row, matchText, source: "assistant" as const }];
    });
    const candidates = [...rows, ...replies]
      .flatMap((row) => {
        // Link addresses are hidden by Markdown; find can only reveal their displayed labels.
        const matchText = row.matchText.replace(/!?\[([^\]\n]*)\]\([^)\s]*\)/g, "$1");
        const match = matchMessage(matchText, tokens);
        return match === null ? [] : [{ ...row, matchText, ...match }];
      })
      .sort(
        (left, right) =>
          right.quality - left.quality ||
          Number(left.source !== "user") - Number(right.source !== "user") ||
          (right.messageCreatedAt ?? "").localeCompare(left.messageCreatedAt ?? "") ||
          left.messageId.localeCompare(right.messageId),
      );
    const hitCounts = new Map<ThreadId, number>();
    for (const { threadId } of candidates) {
      hitCounts.set(threadId, (hitCounts.get(threadId) ?? 0) + 1);
    }
    const seen = new Set<string>(excluded);
    return {
      matches: candidates
        .filter((row) => {
          if (seen.has(row.threadId)) return false;
          seen.add(row.threadId);
          return true;
        })
        .slice(0, input.limit ?? 50)
        .map((row) => ({
          threadId: row.threadId,
          projectId: row.projectId,
          messageId: row.messageId,
          source: row.source,
          quality: row.quality,
          hits: hitCounts.get(row.threadId)!,
          snippet: buildSearchSnippet(row.matchText, row.offset),
          messageCreatedAt: row.messageCreatedAt,
        })),
    };
  });

  const searchOlderSettled: ThreadSearch["Service"]["searchOlderSettled"] = Effect.fn(
    "ThreadSearch.searchOlderSettled",
  )(function* ({ query, before, projectIds, environmentLabel, messageThreadIds }) {
    const rows = yield* titleCandidates({ before, projectIds: projectIds ?? null }).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadSearchError({
            operation: Schema.isSchemaError(cause) ? "decode" : "query",
            cause,
          }),
      ),
    );
    // Rank the omitted tail with the same fields and typo fallback as mounted rows. A
    // substring pre-filter here would lose branch + project queries, PR links and typos.
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const titleIds = rankTitles(rows, query, now, environmentLabel)
      .slice(0, 15)
      .map(({ item }) => item.id);
    const shown = new Set(titleIds);
    const older = new Set(rows.map((row) => row.id));
    return [
      ...titleIds,
      // Message search already limits the response to 50. Mount every returned hit so a
      // message in the omitted tail can be opened just like one in the live shell.
      ...[...new Set(messageThreadIds)].filter((id) => !shown.has(id) && older.has(id)),
    ];
  });
  const searchThreads: ThreadSearch["Service"]["searchThreads"] = Effect.fn(
    "ThreadSearch.searchThreads",
  )(function* ({ query, projectId, limit = 50 }) {
    // Apply the project constraint before either source fills its result window.
    const projectIds = [projectId];
    const rows = yield* titleCandidates({ before: null, projectIds }).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadSearchError({
            operation: Schema.isSchemaError(cause) ? "decode" : "query",
            cause,
          }),
      ),
    );
    const titleById = new Map(rows.map(({ id, title }) => [id, title]));
    const ranked = rankTitles(rows, query, DateTime.toEpochMillis(yield* DateTime.now));
    const titles = ranked.slice(0, limit).map(({ item }) => ({
      threadId: item.id,
      projectId: item.projectId,
      title: item.title,
      source: "title" as const,
    }));
    // Keep a fifth of the page for threads found only in messages.
    if (titles.length === limit && limit < 5) return { matches: titles };
    const excluded = new Set(ranked.map(({ item }) => item.id));
    const { matches } = yield* search({ query, projectIds, limit }, excluded);
    const messages = matches.flatMap((match) => {
      const title = titleById.get(match.threadId);
      return title === undefined ? [] : [{ ...match, title }];
    });
    const slots = Math.min(messages.length, Math.floor(limit / 5));
    return { matches: [...titles.slice(0, limit - slots), ...messages].slice(0, limit) };
  });
  return ThreadSearch.of({ search, searchThreads, searchOlderSettled });
});

export const layer = Layer.effect(ThreadSearch, make);

/**
 * The client search: message hits, and with `olderSettledBefore`, the rows of the best older
 * settled matches, which shells that omit them do not hold.
 */
export const searchThreadsWithOlderSettledRows = Effect.fn(
  "ThreadSearch.searchThreadsWithOlderSettledRows",
)(function* <E1, E2, E3, E4, E5>(input: {
  readonly request: OrchestrationV2SearchThreadsInput;
  readonly search: (
    input: Parameters<ThreadSearch["Service"]["search"]>[0],
  ) => Effect.Effect<OrchestrationSearchThreadsResult, E1>;
  readonly searchOlderSettled: (
    input: Parameters<ThreadSearch["Service"]["searchOlderSettled"]>[0],
  ) => Effect.Effect<ReadonlyArray<ThreadId>, E2>;
  readonly sql: SqlClient.SqlClient;
  readonly readThreads: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<Effect.Effect<OrchestrationV2ThreadShellSnapshot, E4>, E3>;
  readonly latestSequence: Effect.Effect<number, E5>;
}) {
  const { olderSettledBefore, environmentLabel, titlesOnly, ...request } = input.request;
  const messages: OrchestrationV2SearchThreadsResult =
    titlesOnly === true ? { matches: [] } : yield* input.search(request);
  if (olderSettledBefore === undefined) return messages;
  // Ranked before the rows' transaction, so scoring never holds the shared reader.
  const threadIds = yield* input.searchOlderSettled({
    query: request.query,
    before: olderSettledBefore,
    projectIds: request.projectIds,
    environmentLabel,
    messageThreadIds: messages.matches.map((match) => match.threadId),
  });
  const older = yield* loadOlderSettledThreadsPage({
    sql: input.sql,
    listThreads: Effect.succeed({ threadIds, counts: [] }),
    readThreads: input.readThreads,
    latestSequence: input.latestSequence,
  });
  return { ...messages, snapshotSequence: older.snapshotSequence, threads: older.threads };
});
