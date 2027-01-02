import {
  CommandId,
  canManageIssueLinks,
  JiraAccount,
  JiraBinding,
  type JiraCatalog,
  type JiraCatalogInput,
  type JiraConfiguration,
  type JiraConfigureInput,
  type JiraCreateInput,
  type JiraLinkInput,
  type JiraListInput,
  type JiraOptionsInput,
  type JiraProject,
  type JiraReadInput,
  type JiraUpdateInput,
  type ProjectId,
  type ThreadIssueLink,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient } from "effect/http";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { fail, fieldFormat, makeApi, siteHost, type JiraApi } from "./JiraApi.ts";
import { makeIssues, recentWrites } from "./JiraIssues.ts";

// Replace credentials and bindings atomically. Only the public projection is cached,
// and neither tokens nor email addresses are part of settings or thread history.
const secret = "jira-cloud";
const StoredAccount = Schema.Struct({
  ...JiraAccount.fields,
  email: Schema.String,
  token: Schema.String,
  atlassianId: Schema.String,
});
const Stored = Schema.Struct({
  accounts: Schema.Array(StoredAccount),
  bindings: Schema.Array(JiraBinding),
});
type Stored = typeof Stored.Type;
const decode = Schema.decodeEffect(Schema.fromJsonString(Stored));
const encode = Schema.encodeEffect(Schema.fromJsonString(Stored));
function publicConfiguration(state: Stored): JiraConfiguration {
  return {
    accounts: state.accounts.map(({ id, host, name }) => ({ id, host, name })),
    bindings: state.bindings,
  };
}

const stale = () => fail("stale", "The Jira connection changed. Reopen this issue and try again.");
const storageError = () =>
  fail("unavailable", "Test Rig could not access its saved Jira settings.");

const discover = Effect.fn("JiraService.discover")(function* (
  api: JiraApi,
  query?: string,
  keys?: readonly string[],
) {
  const [page, fields] = yield* Effect.all([api.projects(query, keys), api.fields], {
    concurrency: 2,
  });
  const projects = page.values.map(({ key, name }) => ({ key, name }));
  const catalog: JiraCatalog = {
    projects,
    truncated: page.truncated,
    fields: fields.flatMap((field) => {
      const format = fieldFormat(field.schema);
      if (!format || !/^customfield_\d+$/u.test(field.id)) return [];
      const id = field.scope?.project?.id;
      const projectKey = id ? page.values.find((p) => p.id === id)?.key : undefined;
      if (id && !projectKey) return [];
      return [{ id: field.id, name: field.name, format, projectKey }];
    }),
  };
  return catalog;
});

export const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore;
  const settings = yield* ServerSettingsService;
  const client = yield* HttpClient.HttpClient;
  const projects = yield* ProjectService;
  const threads = yield* ThreadManagementService;
  const crypto = yield* SecureRandom.SecureRandom;
  const uuid = crypto.uuidV4().pipe(Effect.mapError(storageError));
  const lock = yield* Semaphore.make(1);
  const network = yield* Semaphore.make(6);
  const recent = recentWrites();
  const metadata = yield* SubscriptionRef.make<JiraConfiguration | null>(null);
  const ensureEnabled = settings.getSettings.pipe(
    Effect.mapError(storageError),
    Effect.flatMap((s) =>
      s.jiraEnabled
        ? Effect.void
        : Effect.fail(fail("disabled", "Jira is disabled in Test Rig settings.")),
    ),
  );
  const load = Effect.gen(function* () {
    yield* ensureEnabled;
    const bytes = yield* store.get(secret).pipe(Effect.mapError(storageError));
    if (Option.isNone(bytes)) return { accounts: [], bindings: [] } satisfies Stored;
    return yield* decode(new TextDecoder().decode(bytes.value)).pipe(Effect.mapError(storageError));
  });
  const configuration = Effect.gen(function* () {
    yield* ensureEnabled;
    const cached = yield* SubscriptionRef.get(metadata);
    if (cached) return cached;
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const value = publicConfiguration(yield* load);
        yield* SubscriptionRef.set(metadata, value);
        return value;
      }),
    );
  });
  const changes = Stream.unwrap(
    configuration.pipe(
      Effect.as(
        SubscriptionRef.changes(metadata).pipe(
          Stream.filter((value): value is JiraConfiguration => value !== null),
        ),
      ),
    ),
  );
  const requireProject = Effect.fn("JiraService.requireProject")(function* (id: ProjectId) {
    const project = yield* projects.getShell(id).pipe(Effect.mapError(storageError));
    if (Option.isNone(project))
      return yield* fail("not-found", "Select an active Test Rig project.");
    return project.value;
  });
  const accountApi = Effect.fn("JiraService.accountApi")(function* (state: Stored, id: string) {
    const account = state.accounts.find((a) => a.id === id);
    if (!account) return yield* stale();
    return makeApi(client, account, ensureEnabled);
  });
  const catalog = Effect.fn("JiraService.catalog")(function* (input: typeof JiraCatalogInput.Type) {
    const api = yield* accountApi(yield* load, input.accountId);
    return yield* discover(api, input.query);
  });
  const configure = Effect.fn("JiraService.configure")(function* (input: JiraConfigureInput) {
    const state = yield* load;
    let next: Stored;
    switch (input.action) {
      case "connect": {
        const host = siteHost(input.site);
        if (!host)
          return yield* fail("invalid", "Enter a Jira Cloud site such as yourteam.atlassian.net.");
        if (!/^[^\s:@]+@[^\s:@]+$/u.test(input.email))
          return yield* fail("invalid", "Enter the email of the Atlassian account.");
        const { email, token } = input;
        const api = makeApi(client, { host, email, token }, ensureEnabled);
        const [user] = yield* Effect.all([api.myself, api.projects()], { concurrency: 2 });
        const saved = state.accounts.find(
          (a) => a.host === host && a.atlassianId === user.accountId,
        );
        const account = {
          host,
          email,
          token,
          atlassianId: user.accountId,
          name: user.displayName?.trim() || user.accountId,
          id: saved?.id ?? (yield* uuid),
        };
        next = {
          accounts: [...state.accounts.filter((a) => a.id !== account.id), account],
          bindings: yield* Effect.forEach(state.bindings, (b) =>
            b.accountId === account.id
              ? Effect.map(uuid, (id) => ({ ...b, id }))
              : Effect.succeed(b),
          ),
        };
        break;
      }
      case "disconnect":
        next = {
          accounts: state.accounts.filter((a) => a.id !== input.accountId),
          bindings: state.bindings.filter((b) => b.accountId !== input.accountId),
        };
        break;
      case "unbind":
        next = {
          ...state,
          bindings: state.bindings.filter((b) => b.projectId !== input.projectId),
        };
        break;
      case "bind": {
        yield* requireProject(input.projectId);
        const api = yield* accountApi(state, input.accountId);
        const keys = input.projects.map((p) => p.key);
        if (!keys.length || new Set(keys).size !== keys.length)
          return yield* fail("invalid", "Choose one or more distinct Jira projects.");
        const available = yield* discover(api, undefined, keys);
        const scopes: JiraProject[] = [];
        for (const selected of input.projects) {
          const project = available.projects.find((p) => p.key === selected.key);
          if (!project)
            return yield* fail("invalid", `This account cannot access ${selected.key}.`);
          const field = available.fields.find(
            (f) =>
              f.id === selected.acceptanceCriteriaId &&
              (!f.projectKey || f.projectKey === project.key),
          );
          if (selected.acceptanceCriteriaId && !field)
            return yield* fail("invalid", "Choose an available paragraph or short text field.");
          scopes.push({
            ...project,
            acceptanceCriteria: field
              ? { id: field.id, format: field.format, name: field.name }
              : null,
          });
        }
        const binding = {
          id: yield* uuid,
          projectId: input.projectId,
          accountId: input.accountId,
          projects: scopes,
          agentTools: input.agentTools,
        };
        next = {
          ...state,
          bindings: [...state.bindings.filter((b) => b.projectId !== input.projectId), binding],
        };
        break;
      }
    }
    yield* ensureEnabled;
    const json = yield* encode(next).pipe(Effect.mapError(storageError));
    const result = publicConfiguration(next);
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* (
          next.accounts.length
            ? store.set(secret, new TextEncoder().encode(json))
            : store.remove(secret)
        ).pipe(Effect.mapError(storageError));
        yield* SubscriptionRef.set(metadata, result);
      }),
    );
    return result;
  }, lock.withPermits(1));

  const forProject = Effect.fn("JiraService.forProject")(function* (projectId: ProjectId) {
    const config = yield* configuration;
    return config.bindings.find((b) => b.projectId === projectId);
  });
  const resolve = Effect.fn("JiraService.resolve")(function* (
    target: { bindingId: string } | { projectId: ProjectId; agent: "links" | "full" },
  ) {
    const state = yield* load;
    const binding =
      "bindingId" in target
        ? state.bindings.find((b) => b.id === target.bindingId)
        : state.bindings.find((b) => b.projectId === target.projectId);
    if (!binding) return yield* fail("denied", "Check this project's Jira connection in Settings.");
    if ("agent" in target && target.agent === "full" && !binding.agentTools) {
      return yield* fail(
        "denied",
        "Native Jira agent tools are off for this project. Only thread links are available.",
      );
    }
    const account = state.accounts.find((a) => a.id === binding.accountId);
    if (!account) return yield* stale();
    const project = yield* requireProject(binding.projectId);
    const guard = Effect.gen(function* () {
      const current = yield* forProject(binding.projectId);
      if (current?.id !== binding.id) return yield* stale();
    });
    const { host, id, name } = account;
    const identity = { host, id, name };
    const api = makeApi(client, account, guard);
    return {
      account: identity,
      binding,
      workspaceRoot: project.workspaceRoot,
      issues: makeIssues(api, identity, binding, recent),
      guard,
    };
  });
  const link = Effect.fn("JiraService.link")(function* (input: JiraLinkInput) {
    yield* ensureEnabled;
    const thread = yield* threads
      .getThreadShell(input.threadId)
      .pipe(Effect.mapError(storageError));
    const parentId =
      thread?.lineage.relationshipToParent === "subagent" ? thread.lineage.parentThreadId : null;
    const parent =
      parentId === null
        ? null
        : yield* threads.getThreadShell(parentId).pipe(Effect.mapError(storageError));
    if (!thread || thread.deletedAt !== null || !canManageIssueLinks(thread, parent))
      return yield* fail("denied", "Choose a writable thread.");
    let issue: ThreadIssueLink | undefined;
    if (input.linked) {
      const ctx = yield* resolve(input);
      if (ctx.binding.projectId !== thread.projectId)
        return yield* fail("denied", "Select a thread in the connected project.");
      issue = yield* ctx.issues.link(input.key, "user");
      yield* ctx.guard;
    } else {
      issue = thread.issues?.find((i) => i.tracker === "jira" && i.url === input.url);
      if (!issue) return;
    }
    yield* threads
      .dispatch({
        type: "thread.issue.set",
        commandId: CommandId.make(yield* uuid),
        threadId: thread.id,
        linked: input.linked,
        issue,
      })
      .pipe(
        Effect.mapError(() =>
          fail(
            "unavailable",
            "Could not update the thread. A thread can have up to 100 linked issues.",
          ),
        ),
      );
  });
  return {
    configuration,
    changes,
    configure,
    catalog,
    forProject,
    resolve,
    link,
    list: (input: JiraListInput) =>
      resolve(input).pipe(
        Effect.flatMap((c) => c.issues.list(input)),
        network.withPermits(1),
      ),
    read: (input: JiraReadInput) =>
      resolve(input).pipe(
        Effect.flatMap((c) => c.issues.read(input)),
        network.withPermits(1),
      ),
    options: (input: JiraOptionsInput) =>
      resolve(input).pipe(
        Effect.flatMap((c) => c.issues.options(input)),
        network.withPermits(1),
      ),
    create: (input: JiraCreateInput) =>
      resolve(input).pipe(Effect.flatMap((c) => c.issues.create(input))),
    update: (input: JiraUpdateInput) =>
      resolve(input).pipe(Effect.flatMap((c) => c.issues.update(input))),
  };
});
export class JiraService extends Context.Service<JiraService, Effect.Success<typeof make>>()(
  "t3/jira/JiraService",
) {}
export const layer = Layer.effect(JiraService, make);
