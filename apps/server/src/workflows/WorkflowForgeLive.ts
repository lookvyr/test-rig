import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestListCursors, PullRequestRef } from "@t3tools/contracts/pullRequest";
import { parseChangeRequestUrl } from "@t3tools/shared/changeRequestUrl";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { isGitHubTarget } from "../mcp/toolkits/github/access.ts";
import { readRepository } from "../mcp/toolkits/github/client.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { PullRequestService, type PullRequestError } from "../pullRequest/PullRequestService.ts";
import { isProjectPath } from "./WorkflowAgents.ts";
import { noteReference } from "./runReferences.ts";
import {
  answersPullRequestQuery,
  pullRequestReferenceOf,
  WorkflowForge,
  WorkflowForgeError,
  type PullRequestAddress,
  type PullRequestQuery,
} from "./WorkflowForge.ts";
import { writeOnce } from "./WorkflowWrites.ts";
import { makeWorkflowIssues } from "./WorkflowIssues.ts";

const writeFailure =
  (reason: string, singleWrite = true) =>
  (cause: PullRequestError) => {
    const writeRejected =
      ("writeRejected" in cause && cause.writeRejected === true) ||
      (singleWrite && cause._tag === "PullRequestUnavailableError");
    return new WorkflowForgeError({
      reason: writeRejected ? cause.message : reason,
      cause,
      writeRejected,
    });
  };

export const layer = Layer.effect(
  WorkflowForge,
  Effect.gen(function* () {
    const pullRequests = yield* PullRequestService;
    const projects = yield* ProjectService;

    const projectIdOf = Effect.fn("WorkflowForge.projectIdOf")(function* (project: string) {
      if (!isProjectPath(project)) return ProjectId.make(project);
      const found = yield* projects
        .getByWorkspaceRoot(project)
        .pipe(
          Effect.mapError(
            (cause) => new WorkflowForgeError({ reason: "Could not read the project", cause }),
          ),
        );
      if (Option.isNone(found)) {
        return yield* new WorkflowForgeError({ reason: `No project is registered at ${project}.` });
      }
      return found.value.id;
    });

    const repository = Effect.fn("WorkflowForge.repository")(
      function* (project: string) {
        return yield* readRepository(yield* projectIdOf(project)).pipe(
          Effect.mapError((cause) => new WorkflowForgeError({ reason: cause.message, cause })),
        );
      },
      Effect.provide(yield* Effect.context<Effect.Services<ReturnType<typeof readRepository>>>()),
    );

    const issues = yield* makeWorkflowIssues(projectIdOf);
    const pullRequestRef = Effect.fn("WorkflowForge.pullRequestRef")(function* (
      address: PullRequestAddress,
    ) {
      const repo = yield* repository("project" in address ? address.project : address.projectId);
      const ref = "host" in address ? address : parseChangeRequestUrl(address.url);
      if (
        !ref ||
        ref.host !== repo.host ||
        ref.repository.toLowerCase() !== repo.repository ||
        !Number.isSafeInteger(ref.number) ||
        ref.number <= 0 ||
        ("url" in address && !isGitHubTarget({ ...ref, url: address.url }, repo.project)) ||
        ("number" in address &&
          (address.number !== ref.number || address.repository.toLowerCase() !== repo.repository))
      ) {
        return yield* new WorkflowForgeError({
          reason: "Choose a GitHub pull request in this project.",
        });
      }
      return {
        projectId: repo.projectId,
        host: repo.host,
        repository: repo.repository,
        number: ref.number,
      } satisfies PullRequestRef;
    });
    const seenOf = (address: object) => ({
      ...("title" in address && typeof address.title === "string" ? { title: address.title } : {}),
      ...("url" in address && typeof address.url === "string" ? { url: address.url } : {}),
    });
    const pullRequestTouched = (
      ref: PullRequestRef,
      seen: Parameters<typeof pullRequestReferenceOf>[1],
    ) => noteReference(pullRequestReferenceOf(ref, seen));

    const listPullRequestPage = Effect.fn("WorkflowForge.pullRequests.listPage")(function* (
      query: PullRequestQuery & { readonly cursors?: PullRequestListCursors | undefined },
      purpose: "list" | "poll",
    ) {
      const result = yield* pullRequests
        .list({
          projectId: (yield* repository(query.project)).projectId,
          state: query.state ?? "open",
          ...(query.query === undefined ? {} : { query: query.query }),
          ...(query.limit === undefined ? {} : { limit: query.limit }),
          ...(query.cursors === undefined ? {} : { cursors: query.cursors }),
        })
        .pipe(
          Effect.mapError(
            (cause) => new WorkflowForgeError({ reason: "Could not list pull requests", cause }),
          ),
        );
      const localSearchHosts = new Set(
        result.providers.filter((provider) => !provider.searchesOnHost).map(({ host }) => host),
      );
      const entries =
        purpose === "poll"
          ? result.entries
          : result.entries.filter(answersPullRequestQuery(localSearchHosts, query.query));
      const problem = result.errors[0];
      if (entries.length === 0 && problem !== undefined) {
        return yield* new WorkflowForgeError({
          reason: "Could not list pull requests",
          cause: problem,
        });
      }
      return {
        entries,
        localSearchHosts,
        cursors: Object.keys(result.nextCursors).length === 0 ? undefined : result.nextCursors,
        incomplete: result.errors.length > 0,
      };
    });

    return WorkflowForge.of({
      issues,
      pullRequests: {
        list: (query) => Effect.map(listPullRequestPage(query, "list"), (page) => page.entries),
        listPage: (query) => listPullRequestPage(query, "poll"),
        read: Effect.fn("WorkflowForge.pullRequests.read")(function* (pullRequest) {
          const ref = yield* pullRequestRef(pullRequest);
          // Fresh, not a held copy: checks that passed before a push must not end a wait after it.
          const detail = yield* pullRequests
            .detail(ref, { bypassCache: true })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new WorkflowForgeError({ reason: "Could not read the pull request", cause }),
              ),
            );
          yield* pullRequestTouched(ref, detail);
          return detail;
        }),
        comment: Effect.fn("WorkflowForge.pullRequests.comment")(function* (pullRequest, body) {
          const ref = yield* pullRequestRef(pullRequest);
          yield* writeOnce(
            "pull request comment",
            [ref, body],
            pullRequests
              .comment({ ...ref, body })
              .pipe(Effect.mapError(writeFailure("Could not comment on the pull request"))),
          );
          yield* pullRequestTouched(ref, seenOf(pullRequest));
        }),
        act: Effect.fn("WorkflowForge.pullRequests.act")(function* (pullRequest, action, options) {
          const ref = yield* pullRequestRef(pullRequest);
          const input = {
            ...ref,
            action,
            ...(options?.mergeMethod === undefined ? {} : { mergeMethod: options.mergeMethod }),
          };
          yield* writeOnce(
            `pull request action ${action}`,
            input,
            pullRequests
              .runAction(input)
              .pipe(
                Effect.mapError(
                  writeFailure(
                    `Could not ${action} the pull request`,
                    action !== "approve-workflows",
                  ),
                ),
              ),
          );
          yield* pullRequestTouched(ref, seenOf(pullRequest));
        }),
      },
    });
  }),
);
