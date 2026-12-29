import {
  OrchestratorMcpFailure,
  type OrchestrationProjectShell,
  type ProjectId,
  type PullRequestDetail,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ProjectService } from "../../../project/ProjectService.ts";
import { PullRequestService } from "../../../pullRequest/PullRequestService.ts";
import {
  GitHubApi,
  isGitHubRequestRejected,
  PinnedGitHubCredential,
  type GitHubApiError,
  type GitHubRestInput,
} from "../../../sourceControl/GitHubApi.ts";
import { requireMcpCapability } from "../../McpInvocationContext.ts";
import {
  assertUnattendedCaller,
  readCaller,
  readMutationCaller,
  unavailable,
} from "../../threadAccess.ts";
import { denied, projectGitHub, requireGitHubEnabled } from "./access.ts";
import { requestGitHubApproval } from "./approval.ts";

export const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
export const failed = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

export const gitHubFailure = (error: GitHubApiError) => {
  switch (error._tag) {
    case "GitHubHostDisabledError":
      return denied("GitHub is disabled in Test Rig settings.");
    case "GitHubCliMissingError":
    case "GitHubNotSignedInError":
    case "GitHubCliFailedError":
    case "GitHubApiAuthenticationError":
      return failed("GitHub requires authentication for this project.");
    case "GitHubApiRateLimitError":
    case "SourceControlRateLimitPausedError":
      return failed("GitHub paused requests for this account. Try again later.");
    case "GitHubApiNotFoundError":
      return failed("GitHub could not find this resource or the account cannot access it.");
    case "GitHubApiResponseError":
      return failed(
        `GitHub declined the request (HTTP ${error.status}). Check permissions and the current state.`,
      );
    default:
      return failed(
        "The GitHub request did not complete. Check the current state before retrying a write.",
      );
  }
};

export const decode =
  <A>(schema: Schema.Codec<A, string>) =>
  (text: string) =>
    Schema.decodeUnknownEffect(schema)(text).pipe(
      Effect.mapError(() => failed("GitHub returned an unexpected response.")),
    );

export interface Repository {
  readonly host: string;
  readonly repository: string;
  readonly projectId: ProjectId;
}

export const readRepository = Effect.fn("GitHubTools.readRepository")(function* (
  projectId: ProjectId,
) {
  yield* requireGitHubEnabled;
  const projects = yield* ProjectService;
  const maybe = yield* projects
    .getShell(projectId, { waitForRepository: true })
    .pipe(Effect.mapError(unavailable));
  const project = Option.getOrUndefined(maybe);
  const identity = projectGitHub(project);
  if (!project || !identity || project.id !== projectId)
    return yield* denied("This project has no supported GitHub repository.");
  return { ...identity, projectId, project };
});

export const gitHubContext = Effect.fn("GitHubTools.context")(function* (
  write = false,
  target?: { readonly projectId?: ProjectId | undefined; readonly repository?: string | undefined },
) {
  yield* requireMcpCapability("pull-requests");
  const { caller, scope } = yield* write ? readMutationCaller() : readCaller();
  if (write) {
    yield* assertUnattendedCaller(caller, "GitHub changes");
    if (!caller.activeRunId) return yield* denied("A current turn must request GitHub approval.");
  }
  if (target?.projectId !== undefined && target.projectId !== caller.projectId)
    return yield* denied("Use the thread's own GitHub project for this operation.");
  const { project, ...repo } = yield* readRepository(caller.projectId);
  if (target?.repository !== undefined && target.repository.toLowerCase() !== repo.repository) {
    return yield* denied("The target repository must match this thread's GitHub project.");
  }
  return { caller, scope, project, repo };
});
export type GitHubContext = Effect.Success<ReturnType<typeof gitHubContext>>;

function sameProject(project: OrchestrationProjectShell, expected: OrchestrationProjectShell) {
  return (
    project.id === expected.id &&
    project.workspaceRoot === expected.workspaceRoot &&
    project.repositoryIdentity?.locator.remoteUrl ===
      expected.repositoryIdentity?.locator.remoteUrl &&
    project.repositoryIdentity?.locator.remoteName ===
      expected.repositoryIdentity?.locator.remoteName
  );
}

export const revalidate = Effect.fn("GitHubTools.revalidate")(function* (ctx: GitHubContext) {
  const current = yield* gitHubContext(true, ctx.repo);
  if (
    ctx.caller.id !== current.caller.id ||
    ctx.caller.activeRunId !== current.caller.activeRunId ||
    ctx.caller.providerInstanceId !== current.caller.providerInstanceId ||
    ctx.caller.worktreePath !== current.caller.worktreePath ||
    !sameProject(current.project, ctx.project) ||
    current.repo.host !== ctx.repo.host
  )
    return yield* denied("The caller or repository changed while GitHub approval was pending.");
});

export const requestApproval = Effect.fn("GitHubTools.approveOnce")(function* (
  ctx: GitHubContext,
  action: string,
  details: Readonly<Record<string, unknown>>,
) {
  yield* revalidate(ctx);
  const api = yield* GitHubApi;
  const before = yield* api.credential(ctx.repo.host).pipe(Effect.mapError(gitHubFailure));
  yield* requestGitHubApproval(ctx.caller, action, {
    repository: `${ctx.repo.host}/${ctx.repo.repository}`,
    ...details,
  });
  yield* revalidate(ctx);
  const after = yield* api.credential(ctx.repo.host).pipe(Effect.mapError(gitHubFailure));
  if (before.fingerprint !== after.fingerprint)
    return yield* denied("The active GitHub credential changed during approval.");
  return Effect.provideService(PinnedGitHubCredential, {
    host: ctx.repo.host,
    token: after.token,
    credentialFingerprint: after.fingerprint,
  });
});

/** Keep refusal evidence local without exposing the raw API error in MCP replies. */
class RejectedGitHubRequest extends OrchestratorMcpFailure {
  readonly writeRejected = true;
}
const rejected = ({ code, message }: OrchestratorMcpFailure) =>
  new RejectedGitHubRequest({ code, message });

export const rest = Effect.fn("GitHubTools.rest")(function* (
  repo: Repository,
  operation: string,
  path: string,
  options: Omit<GitHubRestInput, "host" | "operation" | "path"> = {},
) {
  yield* requireGitHubEnabled.pipe(Effect.mapError(rejected));
  const api = yield* GitHubApi;
  return yield* api
    .rest({
      ...options,
      host: repo.host,
      operation,
      path: `repos/${repo.repository}${path ? "/" + path : ""}`,
    })
    .pipe(
      Effect.mapError((error) => {
        const failure = gitHubFailure(error);
        return isGitHubRequestRejected(error) ? rejected(failure) : failure;
      }),
    );
});

export const json =
  <A, I>(schema: Schema.Codec<A, I>) =>
  (
    repo: Repository,
    operation: string,
    path: string,
    options?: Omit<GitHubRestInput, "host" | "operation" | "path">,
  ) =>
    rest(repo, operation, path, options).pipe(
      Effect.flatMap((response) =>
        response.truncated || response.invalidUtf8
          ? Effect.fail(failed("GitHub returned a response too large to verify."))
          : decode(Schema.fromJsonString(schema))(response.body),
      ),
    );

export const graphql =
  <A, I>(schema: Schema.Codec<A, I>) =>
  (
    repo: Repository,
    operation: string,
    query: string,
    variables: Readonly<Record<string, unknown>>,
  ) =>
    Effect.gen(function* () {
      yield* requireGitHubEnabled;
      const api = yield* GitHubApi;
      const body = yield* api
        .graphql({ host: repo.host, operation, query, variables })
        .pipe(Effect.mapError(gitHubFailure));
      return yield* decode(Schema.fromJsonString(schema))(body);
    });

export const pullPath = (repo: Repository, number: number) =>
  `https://${repo.host}/${repo.repository}/pull/${number}`;
export const identity = (repo: Repository, number: number) => ({
  host: repo.host,
  repository: repo.repository,
  number,
  url: pullPath(repo, number),
});

export const readPull = Effect.fn("GitHubTools.readPull")(function* (
  ctx: GitHubContext,
  input: { readonly number?: number | undefined; readonly expectedHeadSha?: string | undefined },
) {
  const { caller, repo } = ctx;
  let number = input.number;
  if (!number) {
    const branch = caller.branch;
    if (!branch) return yield* invalid("Specify a pull request number for this thread.");
    const params = new URLSearchParams({
      state: "open",
      head: `${repo.repository.split("/")[0]}:${branch}`,
      per_page: "2",
    });
    const found = yield* json(Schema.Array(Schema.Struct({ number: Schema.Int })))(
      repo,
      "findBranchPullRequest",
      `pulls?${params}`,
    );
    if (found.length !== 1 || !found[0])
      return yield* invalid("This branch has no unique open pull request. Specify its number.");
    number = found[0].number;
  }
  const ref = { ...repo, number, allowStale: false };
  const service = yield* PullRequestService;
  yield* service.invalidate({ reference: ref });
  const detail = yield* service
    .detail(ref)
    .pipe(Effect.mapError(() => failed("GitHub could not read this pull request.")));
  if (
    detail.provider !== "github" ||
    detail.projectId !== repo.projectId ||
    detail.number !== number ||
    detail.repository.toLowerCase() !== repo.repository
  ) {
    return yield* denied("The GitHub pull request no longer matches the selected project.");
  }
  if (input.expectedHeadSha !== undefined && detail.headSha !== input.expectedHeadSha)
    return yield* staleHead();
  return { ref, detail, service, pr: identity(repo, number) };
});
export const staleHead = () =>
  denied(
    "The GitHub head revision changed. Read the pull request again and obtain a new approval.",
  );

export const currentHead = (detail: PullRequestDetail) =>
  detail.headSha && /^[0-9a-f]{40}$/iu.test(detail.headSha)
    ? Effect.succeed(detail.headSha)
    : Effect.fail(denied("GitHub did not identify a complete head revision."));

export const afterWrite = Effect.fn("GitHubTools.afterWrite")(function* (
  repo: Repository,
  number: number,
) {
  const service = yield* PullRequestService;
  yield* service.invalidate({ reference: { ...repo, number } });
});
