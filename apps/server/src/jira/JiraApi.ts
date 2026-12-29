// Adapted from upstream's issue-tracker-jira. The site and credentials are scoped
// to one request, so concurrent projects can use different Atlassian accounts.
import { JiraError, JiraKey, type JiraTextField } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  type HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

export const fail = (reason: JiraError["reason"], message: string) =>
  new JiraError({ reason, message });

/** Accept the shorthand, host or a copied Jira URL. Credentials only go to a canonical tenant. */
export function siteHost(input: string): string | null {
  const site = input.trim();
  const url = URL.parse(
    /^[a-z0-9-]+$/iu.test(site)
      ? `https://${site}.atlassian.net`
      : site.includes("://")
        ? site
        : `https://${site}`,
  );
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/u.test(url.hostname)
  )
    return null;
  return url.hostname;
}

const nullableText = Schema.optional(Schema.NullOr(Schema.String));
const User = Schema.Struct({
  accountId: Schema.String,
  displayName: nullableText,
  accountType: nullableText,
  active: Schema.optional(Schema.Boolean),
});
export type User = typeof User.Type;
const Status = Schema.Struct({
  name: Schema.String,
  statusCategory: Schema.optional(Schema.NullOr(Schema.Struct({ key: Schema.String }))),
});
export type Status = typeof Status.Type;
const Type = Schema.Struct({ name: Schema.String });
const reference = { summary: Schema.String, status: Status, issuetype: Schema.optional(Type) };
const Related = Schema.Struct({ key: JiraKey, fields: Schema.Struct(reference) });
export type Related = typeof Related.Type;
const IssueLink = Schema.Struct({
  type: Schema.Struct({ inward: Schema.String, outward: Schema.String }),
  inwardIssue: Schema.optional(Related),
  outwardIssue: Schema.optional(Related),
});
const History = Schema.Struct({
  id: Schema.String,
  author: Schema.optional(Schema.NullOr(User)),
  created: Schema.String,
  items: Schema.Array(
    Schema.Struct({
      field: Schema.String,
      fieldId: nullableText,
      fromString: nullableText,
      // An omitted display value can resolve to Object.prototype.toString.
      toString: Schema.NullOr(Schema.String).pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(null)),
      ),
    }),
  ),
});
const customSchema = Schema.Struct({ type: Schema.String, custom: Schema.optional(Schema.String) });
const EditableField = Schema.Struct({
  schema: Schema.optional(customSchema),
  operations: Schema.optional(Schema.Array(Schema.String)),
});
const Issue = Schema.Struct({
  id: Schema.String,
  key: JiraKey,
  fields: Schema.StructWithRest(
    Schema.Struct({
      ...reference,
      project: Schema.Struct({
        key: Schema.String,
        projectTypeKey: Schema.optional(Schema.String),
      }),
      reporter: Schema.optional(Schema.NullOr(User)),
      assignee: Schema.optional(Schema.NullOr(User)),
      labels: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
      created: Schema.String,
      updated: Schema.String,
      resolutiondate: nullableText,
      description: Schema.optional(Schema.Unknown),
      parent: Schema.optional(Schema.NullOr(Related)),
      subtasks: Schema.optional(Schema.Array(Related)),
      issuelinks: Schema.optional(Schema.Array(IssueLink)),
    }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  ),
  transitions: Schema.optional(
    Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, to: Status })),
  ),
  changelog: Schema.optional(Schema.Struct({ histories: Schema.Array(History) })),
  editmeta: Schema.optional(Schema.Struct({ fields: Schema.Record(Schema.String, EditableField) })),
});
export type Issue = typeof Issue.Type;
const Comment = Schema.Struct({
  id: Schema.String,
  author: Schema.optional(Schema.NullOr(User)),
  body: Schema.optional(Schema.Unknown),
  created: Schema.String,
  jsdPublic: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
const Fields = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    schema: Schema.optional(customSchema),
    scope: Schema.optional(
      Schema.Struct({ project: Schema.optional(Schema.Struct({ id: Schema.String })) }),
    ),
  }),
);
const project = Schema.Struct({ id: Schema.String, key: Schema.String, name: Schema.String });
const Projects = Schema.Struct({
  values: Schema.Array(project),
  isLast: Schema.optional(Schema.Boolean),
});
const issueFields = [
  "summary",
  "issuetype",
  "status",
  "project",
  "reporter",
  "assignee",
  "labels",
  "created",
  "updated",
  "resolutiondate",
];
const responseError = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      errorMessages: Schema.optional(Schema.Array(Schema.String)),
      errors: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
);

export function fieldFormat(
  schema: typeof customSchema.Type | undefined,
): JiraTextField["format"] | null {
  if (schema?.type !== "string") return null;
  switch (schema.custom) {
    case "com.atlassian.jira.plugin.system.customfieldtypes:textarea":
      return "paragraph";
    case "com.atlassian.jira.plugin.system.customfieldtypes:textfield":
      return "text";
    default:
      return null;
  }
}

export interface Credential {
  readonly host: string;
  readonly email: string;
  readonly token: string;
}

export function makeApi(
  client: HttpClient.HttpClient,
  credential: Credential,
  guard: Effect.Effect<void, JiraError>,
) {
  const { host, email, token } = credential;
  const send = Effect.fn("JiraApi.send")(function* <S extends Schema.Top>(
    schema: S,
    path: string,
    options: {
      method?: "GET" | "POST" | "PUT";
      query?: Readonly<Record<string, string | number | readonly string[] | undefined>>;
      body?: unknown;
    } = {},
  ): Effect.fn.Return<S["Type"], JiraError, S["DecodingServices"]> {
    yield* guard;
    if (siteHost(host) !== host) return yield* fail("invalid", "Invalid Jira Cloud site.");
    const base = HttpClientRequest.make(options.method ?? "GET")(
      `https://${host}/rest/api/3/${path}`,
      {
        urlParams: Object.entries(options.query ?? {}).flatMap(([k, v]) =>
          v === undefined
            ? []
            : (Array.isArray(v) ? v : [v]).map((value) => [k, String(value)] as const),
        ),
      },
    ).pipe(HttpClientRequest.acceptJson, HttpClientRequest.basicAuth(email, token));
    const request =
      options.body === undefined ? base : base.pipe(HttpClientRequest.bodyJsonUnsafe(options.body));
    const unavailable = () =>
      fail(
        "unavailable",
        options.method && options.method !== "GET"
          ? "Jira did not confirm the request. Refresh before retrying."
          : "Could not reach Jira. Try again.",
      );
    // Never forward the Basic header or propagate a raw HTTP error into a trace, RPC or tool result.
    return yield* Effect.gen(function* () {
      const response = yield* client
        .execute(request)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
          Effect.mapError(unavailable),
        );
      if (response.status < 200 || response.status >= 300) {
        const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
        switch (response.status) {
          case 401:
            return yield* fail(
              "unauthenticated",
              "Jira rejected the email or token. Reconnect with an unscoped API token.",
            );
          case 403:
            return yield* fail("denied", "This Jira account does not have permission to do that.");
          case 404:
            return yield* fail(
              "not-found",
              "Jira could not find this item or the account cannot access it.",
            );
          case 429:
            return yield* fail("rate-limited", "Jira's rate limit was reached. Try again later.");
        }
        if (response.status === 400 || response.status === 409 || response.status === 422) {
          const error = Option.getOrUndefined(responseError(body));
          const message = error?.errorMessages?.[0] ?? Object.values(error?.errors ?? {})[0];
          if (
            message &&
            !message.includes(token) &&
            !message.includes(Buffer.from(email + ":" + token).toString("base64"))
          ) {
            return yield* fail("invalid", message.slice(0, 500));
          }
        }
        return yield* fail(
          [400, 405, 409, 410, 412, 413, 415, 422].includes(response.status)
            ? "invalid"
            : "unavailable",
          `Jira returned HTTP ${response.status}. Check the site and try again.`,
        );
      }
      if (Object.is(schema, Schema.Void)) return undefined as S["Type"];
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError(() => fail("unavailable", "Jira returned an unexpected response.")),
      );
    }).pipe(
      Effect.timeoutOrElse({ duration: "30 seconds", orElse: () => Effect.fail(unavailable()) }),
    );
  });
  const path = (id: string) => `issue/${encodeURIComponent(id)}`;
  const projects = Effect.fn("JiraApi.projects")(function* (
    query?: string,
    keys?: readonly string[],
  ) {
    const values: (typeof project.Type)[] = [];
    for (let i = 0; i < 5; i++) {
      const page = yield* send(Projects, "project/search", {
        query: { startAt: values.length, maxResults: 100, orderBy: "name", query, keys },
      });
      values.push(...page.values);
      if (
        page.isLast ||
        !page.values.length ||
        (page.isLast === undefined && page.values.length < 100)
      )
        return { values, truncated: false };
    }
    return { values, truncated: true };
  });
  return {
    myself: send(User, "myself"),
    projects,
    fields: send(Fields, "field"),
    search: (jql: string, limit: number, cursor?: string, recent?: readonly number[]) =>
      send(
        Schema.Struct({
          issues: Schema.Array(Issue),
          nextPageToken: nullableText,
        }),
        "search/jql",
        {
          method: "POST",
          body: {
            jql,
            maxResults: limit,
            fields: issueFields,
            nextPageToken: cursor,
            reconcileIssues: recent?.length ? recent : undefined,
          },
        },
      ),
    get: (key: string, detail = false, field?: string, history = true) =>
      send(Issue, path(key), {
        query: {
          fields: [
            ...issueFields,
            ...(detail ? ["description", "parent", "issuelinks", "subtasks"] : []),
            ...(field ? [field] : []),
          ].join(","),
          expand: detail
            ? history
              ? "transitions,editmeta,changelog"
              : "transitions,editmeta"
            : undefined,
        },
      }),
    comments: (id: string, startAt: number) =>
      send(
        Schema.Struct({ comments: Schema.Array(Comment), total: Schema.Int }),
        path(id) + "/comment",
        { query: { startAt, maxResults: 50, orderBy: "-created" } },
      ),
    permissions: (issueKey: string) =>
      send(
        Schema.Struct({
          permissions: Schema.Record(
            Schema.String,
            Schema.Struct({ havePermission: Schema.Boolean }),
          ),
        }),
        "mypermissions",
        {
          query: {
            issueKey,
            permissions: "TRANSITION_ISSUES,ADD_COMMENTS,EDIT_ISSUES,ASSIGN_ISSUES",
          },
        },
      ),
    types: (key: string) =>
      send(
        Schema.Struct({
          issueTypes: Schema.Array(
            Schema.Struct({
              id: Schema.String,
              name: Schema.String,
              subtask: Schema.optional(Schema.Boolean),
            }),
          ),
        }),
        `issue/createmeta/${encodeURIComponent(key)}/issuetypes`,
        { query: { maxResults: 100 } },
      ).pipe(
        Effect.map(({ issueTypes }) =>
          issueTypes.filter((t) => !t.subtask).map(({ id, name }) => ({ id, name })),
        ),
      ),
    labels: send(Schema.Struct({ values: Schema.Array(Schema.String) }), "label", {
      query: { maxResults: 100 },
    }),
    users: (project: string, query?: string) =>
      send(Schema.Array(User), "user/assignable/search", {
        query: { project, query, maxResults: 100 },
      }),
    create: (fields: Record<string, unknown>) =>
      send(Schema.Struct({ id: Schema.String, key: JiraKey }), "issue", {
        method: "POST",
        body: { fields },
      }),
    edit: (id: string, fields: Record<string, unknown>) =>
      send(Schema.Void, path(id), { method: "PUT", body: { fields } }),
    transition: (id: string, transitionId: string) =>
      send(Schema.Void, path(id) + "/transitions", {
        method: "POST",
        body: { transition: { id: transitionId } },
      }),
    comment: (id: string, body: unknown, internal?: boolean) =>
      send(Schema.Void, path(id) + "/comment", {
        method: "POST",
        body: {
          body,
          ...(internal === undefined
            ? {}
            : { properties: [{ key: "sd.public.comment", value: { internal } }] }),
        },
      }),
  };
}
export type JiraApi = ReturnType<typeof makeApi>;
