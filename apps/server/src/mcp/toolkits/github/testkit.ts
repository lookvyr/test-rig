import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationProjectShell,
  type ThreadIssueLink,
  type OrchestrationV2ThreadShell,
  type PullRequestDetail,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { ProviderInstanceRegistry } from "../../../provider/Services/ProviderInstanceRegistry.ts";
import type { WriteReviewGuide } from "../../../textGeneration/ReviewGuide.ts";
import { ReviewGuideStore } from "./guideStore.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { GitVcsDriver } from "../../../vcs/GitVcsDriver.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";

import { EventSinkV2 } from "../../../orchestration-v2/EventSink.ts";
import { OrchestratorV2 } from "../../../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { PullRequestSyncReactor } from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../../project/ProjectService.ts";
import { PullRequestService } from "../../../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import {
  GitHubApi,
  type GitHubRestInput,
  type GitHubGraphQlInput,
} from "../../../sourceControl/GitHubApi.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import { GitHubHandlersLive } from "./handlers.ts";
import { GitHubToolkit } from "./tools.ts";

const encodeFixture = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const head = "a".repeat(40);
export const projectId = ProjectId.make("github-project");
const project: OrchestrationProjectShell = {
  id: projectId,
  title: "GitHub",
  workspaceRoot: "/workspace/demo",
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity: {
    provider: "github",
    canonicalKey: "github.com/acme/demo",
    displayName: "acme/demo",
    owner: "acme",
    name: "demo",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:acme/demo.git",
    },
  },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-02T00:00:00.000Z",
};
export const caller = {
  id: ThreadId.make("github-caller"),
  modelSelection: createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4-mini"),
  projectId,
  providerInstanceId: ProviderInstanceId.make("codex"),
  activeRunId: RunId.make("github-run"),
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: "feature",
  worktreePath: null,
  archivedAt: null,
  deletedAt: null,
  lineage: {
    rootThreadId: ThreadId.make("github-caller"),
    relationshipToParent: null,
    parentThreadId: null,
  },
} as OrchestrationV2ThreadShell;

export const detail: PullRequestDetail = {
  projectTitle: project.title,
  workspaceRoot: project.workspaceRoot,
  additions: 3,
  deletions: 1,
  changedFiles: 1,
  createdAt: project.createdAt,
  updatedAt: project.updatedAt,
  closedAt: null,
  mergedAt: null,
  reviewers: [],
  labels: [],
  number: 7,
  projectId,
  provider: "github",
  repository: "acme/demo",
  title: "Test the build",
  state: "open",
  headSha: head,
  baseBranch: "main",
  headBranch: "feature",
  body: "Verify the current head.",
  url: "https://github.com/acme/demo/pull/7",
  viewer: "reviewer",
  author: { login: "author", avatarUrl: null, name: null },
  mergeability: "mergeable",
  isDraft: false,
  checks: [
    {
      name: "test",
      status: "failure",
      description: null,
      url: "https://github.com/acme/demo/actions/runs/17/job/23",
    },
    { name: "lint", status: "success", description: null, url: null },
  ],
  capabilities: {
    diff: true,
    edit: { changeRequest: true, comment: true },
    labels: true,
    stacks: true,
    stackActions: true,
    comment: true,
    actions: ["merge", "ready", "draft", "close", "reopen", "enable-auto-merge"],
    mergeMethods: ["merge", "squash", "rebase"],
    search: true,
    review: {
      inlineComment: true,
      reply: true,
      resolve: true,
      verdicts: ["approve", "comment", "request-changes"],
    },
    reviewers: { request: true, listCandidates: true },
  },
  viewerPermissions: {
    actions: ["merge", "ready", "draft", "close", "reopen", "enable-auto-merge"],
    comment: true,
    resolve: true,
    verdicts: ["approve", "comment", "request-changes"],
    requestReviewers: true,
    labels: true,
  },
  mergeCapabilities: { merge: true, squash: true, rebase: true },
};

export interface Options {
  readonly store?: ReviewGuideStore["Service"];
  readonly generate?: WriteReviewGuide;
  readonly stopGuide?: boolean;
  readonly stopDuringGuide?: Effect.Effect<void>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly issues?: ReadonlyArray<ThreadIssueLink>;
  readonly git?: (args: ReadonlyArray<string>) => string;
  readonly disabled?: boolean;
  readonly caller?: OrchestrationV2ThreadShell;
  readonly decision?: "accept" | "decline" | "acceptForSession" | "cancel";
  readonly approvalCommitted?: boolean;
  readonly noCapability?: boolean;
  readonly rotateCredential?: boolean;
  readonly afterApproval?: () => void;
  readonly detail?: (number: number) => PullRequestDetail;
  readonly api?: (input: GitHubRestInput) => unknown;
  readonly rest?: GitHubApi["Service"]["rest"];
  readonly graph?: (input: GitHubGraphQlInput) => unknown;
  readonly service?: Partial<PullRequestService["Service"]>;
}

export function dependencies(options: Options = {}) {
  const requests: GitHubRestInput[] = [];
  const queries: GitHubGraphQlInput[] = [];
  const approvals: string[] = [];
  const commands: OrchestrationV2ServerCommand[] = [];
  const sequence: number[] = [];
  const reopened: number[] = [];
  const reads: number[] = [];
  let events: ReadonlyArray<OrchestrationV2DomainEvent> = [];
  const current = options.caller ?? caller;
  const attemptId = RunAttemptId.make("github-attempt");
  const providerThreadId = ProviderThreadId.make("github-provider");
  const layer = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    options.store
      ? Layer.succeed(ReviewGuideStore, options.store)
      : Layer.mock(ReviewGuideStore)({ running: () => false }),
    Layer.mock(ProviderInstanceRegistry)({
      getInstance: (instanceId) =>
        Effect.succeed({
          instanceId,
          enabled: true,
          driverKind: "codex",
          textGeneration: { generateReviewGuide: options.generate },
        } as never),
    }),
    Layer.mock(GitVcsDriver)({
      execute: (input) =>
        Effect.sync(
          () =>
            ({
              exitCode: 0,
              stdout: options.git?.(input.args) ?? "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            }) as never,
        ),
    }),
    ServerSettings.layerTest({ sourceControlProviders: { github: !options.disabled } }),
    Layer.succeed(McpInvocationContext, {
      environmentId: EnvironmentId.make("env"),
      threadId: current.id,
      providerSessionId: "test",
      providerInstanceId: current.providerInstanceId,
      issuedAt: 0,
      capabilities: options.noCapability
        ? new Set(["orchestration"] as const)
        : new Set(["pull-requests", "orchestration"] as const),
    }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed({ ...current, id, issues: options.issues }),
      getProjectThreadRecords: ({ threadId }) =>
        Effect.succeed({ thread: { ...current, id: threadId, issues: options.issues } } as never),
    }),
    Layer.mock(ProjectService)({ getShell: () => Effect.succeed(Option.some(project)) }),
    Layer.mock(OrchestratorV2)({
      dispatch: (command) =>
        Effect.sync(() => {
          commands.push(command);
          return { sequence: 1, storedEvents: [] };
        }),
    }),
    Layer.mock(ProjectionStoreV2)({
      getThreadRecords: () =>
        Effect.succeed({
          turnItems: options.stopGuide
            ? [{ type: "run_interrupt_request", runId: current.activeRunId }]
            : [],
        } as never),
      getRunningTurnContext: () =>
        Effect.succeed({
          run: {
            id: current.activeRunId,
            providerInstanceId: current.providerInstanceId,
            activeAttemptId: attemptId,
            providerThreadId,
            rootNodeId: NodeId.make("root"),
            status: "running",
          },
          providerThread: {
            id: providerThreadId,
            providerSessionId: ProviderSessionId.make("github-session"),
          },
          providerTurn: { id: ProviderTurnId.make("github-turn"), runAttemptId: attemptId },
        } as never),
      getNextTurnItemOrdinal: () => Effect.succeed(4),
    }),
    Layer.mock(EventSinkV2)({
      latestSequence: () => Effect.succeed(333),
      writeIfRunCurrent: (input) =>
        Effect.sync(() => {
          events = input.events;
          for (const event of events) {
            if (event.type === "turn-item.updated" && event.payload.type === "approval_request")
              approvals.push(event.payload.prompt ?? "");
          }
          return {
            committed: options.approvalCommitted ?? true,
            storedEvents: events.map((event, index) => ({
              sequence: index + 1,
              event,
              commandId: null,
            })),
          };
        }),
      stream: (input) => {
        if (input?.afterSequence === 333) {
          if (!options.stopDuringGuide) return Stream.never;
          return Stream.fromEffect(
            options.stopDuringGuide.pipe(
              Effect.as({
                sequence: 334,
                commandId: null,
                event: {
                  type: "turn-item.updated",
                  payload: { type: "run_interrupt_request", runId: current.activeRunId },
                } as OrchestrationV2DomainEvent,
              }),
            ),
          );
        }
        sequence.push(input?.afterSequence ?? -1);
        const pending = events.find((event) => event.type === "runtime-request.updated");
        if (!pending || pending.type !== "runtime-request.updated")
          return Stream.die("missing approval");
        options.afterApproval?.();
        return Stream.succeed({
          sequence: 4,
          commandId: null,
          event: {
            ...pending,
            payload: {
              ...pending.payload,
              status: "resolved" as const,
              decision: options.decision ?? "accept",
            },
          },
        });
      },
    }),
    Layer.mock(PullRequestSyncReactor)({
      requestSync: () => Effect.void,
      reopenChecks: (_threadId, _id, key) =>
        Effect.sync(() => {
          reopened.push(key?.number ?? 0);
        }),
    }),
    Layer.mock(PullRequestService)({
      invalidate: () => Effect.void,
      detail: (input) =>
        Effect.sync(() => {
          reads.push(input.number);
          return options.detail?.(input.number) ?? { ...detail, number: input.number };
        }),
      activity: () =>
        Effect.succeed({
          comments: [],
          commentCount: 0,
          commentsTruncated: false,
          reviewThreads: [],
          commits: [],
        }),
      diff: () =>
        Effect.succeed({ patch: "@@ -1 +1 @@\n-old\n+new", truncated: false, nextCursor: null }),
      ...options.service,
    }),
    Layer.mock(GitHubApi)({
      credential: () =>
        Effect.sync(() => ({
          token: Redacted.make("test-only"),
          fingerprint: options.rotateCredential && approvals.length ? "new" : "stable",
        })),
      rest:
        options.rest ??
        ((input) =>
          Effect.sync(() => {
            requests.push(input);
            const value = options.api?.(input) ?? {};
            return {
              status: 200,
              headers: options.headers ?? {},
              body: typeof value === "string" ? value : encodeFixture(value),
              invalidUtf8: false,
              truncated: false,
            };
          })),
      graphql: (input) =>
        Effect.sync(() => {
          queries.push(input);
          return encodeFixture(options.graph?.(input) ?? {});
        }),
    }),
  );
  return { layer, requests, queries, approvals, commands, sequence, reopened, reads };
}

export const harness = Effect.fn("GitHubTools.harness")(function* (options: Options = {}) {
  const fixture = dependencies(options);
  const toolkit = yield* GitHubToolkit.pipe(
    Effect.provide(GitHubHandlersLive.layer.pipe(Layer.provide(fixture.layer))),
  );
  const call = <Name extends keyof typeof GitHubToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof GitHubToolkit.tools)[Name]>,
      ),
      Effect.provide(fixture.layer),
    );
  return { ...fixture, call };
});
