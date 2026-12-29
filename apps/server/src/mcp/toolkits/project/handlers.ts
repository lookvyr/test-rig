import * as Access from "../../McpToolAccess.ts";
import { outputRequestProblem } from "../../../orchestration-v2/runOutput.ts";
import { provideDispatchModeLimit } from "../../../orchestration-v2/DispatchModeLimit.ts";
import { withDispatchModeLimit } from "../../dispatchAccess.ts";
import {
  MessageId,
  ThreadId,
  OrchestratorMcpFailure,
  ProjectId,
  type ProjectScript,
} from "@t3tools/contracts";
import { parseChangeRequestUrl } from "@t3tools/shared/changeRequestUrl";
import { isGitHubTarget, requireGitHubEnabled } from "../github/access.ts";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { makeKeyedSerialExecutor } from "../../../orchestration-v2/KeyedSerialExecutor.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as Claims from "../../../orchestration-v2/AttachmentClaims.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as Repositories from "../../../sourceControl/SourceControlRepositoryService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as OrchestrationMcp from "../../OrchestratorMcpService.ts";
import { newCommandId, readCaller, runsUnattended, unavailable } from "../../threadAccess.ts";
import { groupSpawnedThread } from "../../spawnGroup.ts";
import { ProjectToolkit } from "./tools.ts";
import { resolveLaunchWorkspace } from "./workspace.ts";
import { notifyWhenLaunchEnds } from "./launchNotice.ts";
import { firstLineTitle } from "../../firstLineTitle.ts";
import { requestCommandId } from "../../McpRequestId.ts";
import { assertPendingUploadOwnership } from "../attachment/handlers.ts";
import * as WorkspaceFolders from "../../../workspace/WorkspaceFolders.ts";

function projectFailure(error: Project.ProjectServiceError) {
  if (error._tag === "ProjectOperationError") return unavailable();
  const message =
    error._tag === "ProjectInvalidError"
      ? error.message
      : error._tag === "ProjectNotFoundError"
        ? "The project was not found."
        : error._tag === "ProjectConflictError"
          ? "The workspace is already registered to a project."
          : "The project is not empty; force=true is required to delete it.";
  return new OrchestratorMcpFailure({ code: "invalid_request", message });
}

const access = Effect.gen(function* () {
  yield* readCaller();
  return yield* Project.ProjectService;
});
/** Saves an agent's action list as the project's settings override, where the app reads it. */
const saveProjectScripts = (projectId: ProjectId, scripts: ReadonlyArray<ProjectScript>) =>
  Effect.gen(function* () {
    const settings = yield* Settings.ServerSettingsService;
    yield* settings
      .updateSettings({ projectScriptOverrides: { [projectId]: scripts } })
      .pipe(Effect.mapError(unavailable));
  });

/** Reports the actions the app actually uses for the project. */
const withResolvedScripts = <
  P extends { readonly id: ProjectId; readonly scripts: ReadonlyArray<ProjectScript> },
>(
  project: P,
) =>
  Effect.gen(function* () {
    const settings = yield* Settings.ServerSettingsService;
    const current = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    return current === null
      ? project
      : { ...project, scripts: resolveProjectScripts(current, project) };
  });

const projectHandlers = {
  t3_thread_launch: Access.writesEnvironment(
    "Project launches",
    (input, { caller, scope, threads }) =>
      Effect.gen(function* () {
        const interactionMode = yield* OrchestrationMcp.resolveInteractionMode(
          caller.interactionMode,
          input.interactionMode,
        );
        if (input.reviewPullRequest !== undefined) {
          if (!scope.capabilities.has("pull-requests"))
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "A review thread requires pull request access.",
            });
          yield* requireGitHubEnabled;
        }
        const commandId =
          input.clientRequestId === undefined
            ? yield* newCommandId()
            : yield* requestCommandId(scope.threadId, "launch", input.clientRequestId);
        const threadId = ThreadId.make(commandId);
        const messageId = MessageId.make(commandId);
        const schemaProblem =
          input.outputSchema === undefined
            ? null
            : outputRequestProblem(input.outputSchema, {
                text: input.message ?? "",
                attachments: input.attachments,
              });
        if (schemaProblem !== null || (input.outputSchema !== undefined && !input.message?.trim()))
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: schemaProblem ?? "outputSchema needs a message that asks for the result.",
          });
        const requested = input.attachments ?? [];
        if (input.generateTitle === true && !input.message?.trim() && requested.length === 0)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Title generation requires a message or attachments.",
          });
        if (requested.some((attachment) => !Claims.attachmentIsPendingUpload(attachment)))
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "A new thread accepts only pending attachment uploads.",
          });

        if (
          input.scratch === true &&
          (input.projectId !== undefined || input.workspaceStrategy !== undefined)
        )
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "scratch:true picks its own project and folder; omit projectId and workspaceStrategy.",
          });
        // The durable launch and initial-message receipts share stable ids. A retry
        // must not change the original project or depend on the original upload.
        const launched =
          input.clientRequestId === undefined
            ? null
            : yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
        const replaying = launched !== null;
        const target =
          launched === null
            ? yield* OrchestrationMcp.resolveLaunchTarget(
                caller.modelSelection,
                input.modelSelection,
              )
            : { modelSelection: launched.modelSelection, supportedRuntimeModes: undefined };
        const { modelSelection } = target;
        const runtimeMode = yield* OrchestrationMcp.resolveSpawnRuntimeMode(
          caller.runtimeMode,
          input.runtimeMode,
          target,
        );
        const projectId =
          input.scratch === true
            ? (yield* ManagedProjectFolders.ManagedProjectFolders.pipe(
                Effect.flatMap((folders) => folders.ensureScratchProject),
                Effect.mapError(
                  (error) =>
                    new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message: error.message,
                    }),
                ),
              )).projectId
            : (input.projectId ?? caller.projectId);
        if (launched !== null && (launched.projectId !== projectId || launched.deletedAt !== null))
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "A launch retry requires the original thread and project. Use a fresh key for a new thread.",
          });
        const hasPrompt = Boolean(input.message?.trim()) || requested.length > 0;
        if (launched !== null && hasPrompt) {
          yield* OrchestrationMcp.resolveRuntimeMode(runtimeMode, launched.runtimeMode);
          yield* OrchestrationMcp.resolveInteractionMode(interactionMode, launched.interactionMode);
        }
        const previous =
          replaying && hasPrompt
            ? yield* threads
                .getProjectThreadRecords({ projectId, threadId }, ["messages"], {
                  messageIds: [messageId],
                })
                .pipe(
                  Effect.map((records) =>
                    records.messages.find((message) => message.id === messageId),
                  ),
                  Effect.mapError(unavailable),
                )
            : undefined;
        // A create receipt alone does not mean the initial message was
        // accepted. A first message still needs full checkout validation.
        const replayingWorkspace = replaying && (!hasPrompt || previous !== undefined);
        const projects = yield* Project.ProjectService;
        const project =
          replayingWorkspace &&
          input.reviewPullRequest === undefined &&
          input.workspaceStrategy?.type !== "existing_worktree"
            ? undefined
            : yield* projects.getById(projectId).pipe(
                Effect.mapError(unavailable),
                Effect.flatMap(
                  Option.match({
                    onNone: () =>
                      Effect.fail(
                        new OrchestratorMcpFailure({
                          code: "invalid_request",
                          message: "The project was not found.",
                        }),
                      ),
                    onSome: Effect.succeed,
                  }),
                ),
              );
        let reviewPullRequest;
        if (input.reviewPullRequest !== undefined) {
          const parsed = parseChangeRequestUrl(input.reviewPullRequest);
          if (
            parsed === null ||
            !isGitHubTarget({ ...parsed, url: input.reviewPullRequest }, project)
          )
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "Pass a GitHub pull request URL for github.com or the project's GitHub host.",
            });
          // Persist the identity and canonical URL, never tokens or other query parameters.
          const { host, repository, number } = parsed;
          reviewPullRequest = {
            host,
            repository,
            number,
            url: `https://${host}/${repository}/pull/${number}`,
          };
        }
        if (previous === undefined) yield* assertPendingUploadOwnership(requested, scope.threadId);
        const attachments = previous?.attachments ?? requested;
        const workspace = yield* resolveLaunchWorkspace(
          replayingWorkspace && input.workspaceStrategy?.type !== "existing_worktree"
            ? undefined
            : project,
          input.workspaceStrategy,
        );
        const result = yield* ThreadMessageIntake.launchThread({
          commandId,
          threadId,
          projectId,
          ...(reviewPullRequest === undefined ? {} : { reviewPullRequest }),
          title: firstLineTitle(input.title) ?? input.title,
          ...(input.generateTitle === undefined ? {} : { generateTitle: input.generateTitle }),
          modelSelection,
          ...(caller.toolOverrides ? { toolOverrides: caller.toolOverrides } : {}),
          runtimeMode,
          interactionMode,
          runSetupScript:
            runsUnattended(caller.runtimeMode) &&
            caller.interactionMode === "default" &&
            runsUnattended(runtimeMode) &&
            interactionMode === "default",
          ...workspace,
          ...(!input.message?.trim() && attachments.length === 0
            ? {}
            : {
                initialMessage: {
                  messageId,
                  senderThreadId: scope.threadId,
                  text: input.message ?? "",
                  ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
                  attachments,
                },
              }),
          createdBy: "agent",
          creationSource: "mcp",
        }).pipe(
          Effect.mapError((error) =>
            error._tag === "AttachmentClaimError"
              ? new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message })
              : unavailable(),
          ),
          withDispatchModeLimit(scope, { runtimeMode, interactionMode }),
        );
        const thread = result.projection.thread;
        const run = result.projection.runs.find((run) => run.userMessageId === messageId);
        if (!replaying && !result.resumed)
          yield* groupSpawnedThread(scope, threads, thread.id).pipe(
            provideDispatchModeLimit(scope, caller),
          );
        const link = OrchestrationMcp.threadLinkFor(scope, thread.id, thread.title);
        const requestedByRunId = caller.activeRunId ?? caller.latestRunId;
        if (input.notifyOnCompletion === true && run !== undefined && requestedByRunId != null)
          yield* notifyWhenLaunchEnds(threads, {
            requestedByRunId,
            callerId: caller.id,
            callerProjectId: caller.projectId,
            threadId: thread.id,
            projectId: thread.projectId,
            runId: run.id,
            link,
          }).pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach);
        return {
          threadId: thread.id,
          link,
          projectId: thread.projectId,
          modelSelection: thread.modelSelection,
          runId: run?.id ?? null,
          status: run?.status ?? null,
        };
      }),
  ),
  t3_project_list: Access.reads((input) =>
    Effect.gen(function* () {
      const projects = yield* access;
      const snapshot = yield* projects.snapshot.pipe(Effect.mapError(unavailable));
      const rows = snapshot.projects.filter((project) => project.deletedAt === null);
      const start = input.cursor ?? 0,
        end = start + (input.limit ?? 20);
      return { projects: rows.slice(start, end), nextCursor: end < rows.length ? end : null };
    }),
  ),
  t3_project_read: Access.reads((input) =>
    Effect.gen(function* () {
      const projects = yield* access;
      const result = yield* projects.getById(input.projectId).pipe(Effect.mapError(unavailable));
      if (Option.isNone(result))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The project was not found.",
        });
      const project = yield* withResolvedScripts(result.value);
      // Read from disk each time: a repository cloned into the folder belongs to it at once.
      const folders = yield* WorkspaceFolders.WorkspaceFolders.pipe(
        Effect.flatMap((service) => service.list({ projectId: input.projectId })),
        Effect.map((listing) => listing.folders),
        Effect.orElseSucceed(() => undefined),
      );
      return folders === undefined || folders.length === 0 ? project : { ...project, folders };
    }),
  ),
  t3_project_create: Access.writesEnvironment("Project changes", ({ workspaceRoot, ...input }) =>
    Effect.gen(function* () {
      const projects = yield* Project.ProjectService;
      if (input.defaultModelSelection != null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Set defaultModelSelection after creation with t3_project_update.",
        });
      }
      if (workspaceRoot === undefined) {
        if (input.scripts !== undefined || input.createWorkspaceRootIfMissing !== undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "A project started from its title accepts a title and optional trackedFolders. Set scripts or defaultModelSelection afterwards with t3_project_update.",
          });
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const created = yield* folders
          .createNamedProject({
            name: input.title,
            ...(input.trackedFolders === undefined ? {} : { trackedFolders: input.trackedFolders }),
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
            ),
          );
        const project = yield* projects
          .getById(created.projectId)
          .pipe(
            Effect.mapError(unavailable),
            Effect.flatMap(
              Option.match({ onNone: () => Effect.fail(unavailable()), onSome: Effect.succeed }),
            ),
          );
        return {
          ...project,
          ...(created.commitError === undefined ? {} : { commitError: created.commitError }),
        };
      }
      const commandId = yield* newCommandId();
      const { scripts, ...createInput } = input;
      const created = yield* projects
        .create({
          ...createInput,
          workspaceRoot,
          commandId,
          projectId: ProjectId.make(commandId),
        })
        .pipe(Effect.mapError(projectFailure));
      if (scripts !== undefined) yield* saveProjectScripts(created.id, scripts);
      return yield* withResolvedScripts(created);
    }),
  ),
  t3_project_update: Access.writesEnvironment("Project changes", ({ scripts, ...input }) =>
    Effect.gen(function* () {
      const projects = yield* Project.ProjectService;
      const updated = yield* projects
        .update({ ...input, commandId: yield* newCommandId() })
        .pipe(Effect.mapError(projectFailure));
      // Invalid folder changes must not alter action settings.
      if (scripts !== undefined) yield* saveProjectScripts(input.projectId, scripts);
      return yield* withResolvedScripts(updated);
    }),
  ),
  t3_project_delete: Access.writesEnvironment("Project changes", (input) =>
    Effect.gen(function* () {
      const projects = yield* Project.ProjectService;
      const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
      if (yield* folders.isScratchProject(input.projectId).pipe(Effect.mapError(unavailable))) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Scratch is a built-in project. It cannot be deleted through MCP.",
        });
      }
      return yield* projects
        .delete({ ...input, commandId: yield* newCommandId() })
        .pipe(Effect.mapError(projectFailure));
    }),
  ),
  t3_project_clone: Access.writesEnvironment("Project changes", (input) =>
    Effect.gen(function* () {
      const repositories = yield* Repositories.SourceControlRepositoryService;
      return yield* repositories.cloneRepository(input).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: error.detail,
            }),
        ),
      );
    }),
  ),
} satisfies Access.Handlers<typeof ProjectToolkit.tools>;

export const ProjectHandlersLive = Access.toLayer(
  ProjectToolkit,
  Effect.gen(function* () {
    const launches = yield* makeKeyedSerialExecutor<string>();
    return {
      ...projectHandlers,
      t3_thread_launch: Access.around(projectHandlers.t3_thread_launch, (input, launch) =>
        Effect.gen(function* () {
          const key = input.clientRequestId;
          if (key === undefined) return yield* launch;
          const scope = yield* McpInvocationContext;
          // Keep preflight, upload claims and grouping inside the same lock. Two
          // calls can otherwise both read a missing durable launch receipt before
          // either has bound its checkout. Different callers and keys run freely.
          return yield* launches.withLock(
            `${scope.threadId.length}:${scope.threadId}${key}`,
            launch,
          );
        }),
      ),
    } satisfies Access.Handlers<typeof ProjectToolkit.tools>;
  }),
);
