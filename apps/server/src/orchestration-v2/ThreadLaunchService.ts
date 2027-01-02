import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  CommandId,
  DEFAULT_NEW_WORKTREE_BRANCH_PREFIX,
  isOfferedRuntimeMode,
  type ChatAttachment,
  type MessageId,
  type ModelSelection,
  type OrchestrationDispatchCommandError,
  type OrchestrationV2Actor,
  type OrchestrationV2WorkflowOrigin,
  type OrchestrationV2CreationSource,
  type OrchestrationV2ProviderThreadNativeMetadata,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type ProviderDriverKind,
  type ProviderInteractionMode,
  ProjectId,
  type RunId,
  type RuntimeMode,
  type ThreadToolOverrides,
  type ScheduledTaskId,
  GitCommandError,
  type GitManagerServiceError,
  type TaskFolder,
  ThreadId,
  type ThreadPullRequestKey,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {
  buildTemporaryWorktreeBranchName,
  flattenTemporaryWorktreeBranchName,
  parseTemporaryWorktreeBranchPrefix,
} from "@t3tools/shared/git";

import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import { freeBranchName } from "../workspace/TaskFolders.ts";
import { hasOtherOwner, sharedCheckoutMessage } from "../workspace/worktreeOwners.ts";
import type { WorktreeBranchClaim } from "../vcs/GitVcsDriver.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../provider/Services/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import { DispatchModeLimit } from "./DispatchModeLimit.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as IdAllocator from "./IdAllocator.ts";
import { makeProviderFailure } from "./ProviderFailure.ts";
import { randomUuidV4 } from "./RandomUuid.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export type ThreadLaunchWorkspaceStrategy = OrchestrationV2ThreadLaunchWorkspaceStrategy;

export interface ThreadLaunchInitialMessage {
  /** Ask the first run for a result as data matching this JSON Schema. */
  readonly outputSchema?: Readonly<Record<string, Schema.Json>> | undefined;
  readonly messageId?: MessageId | undefined;
  readonly scheduledTaskId?: ScheduledTaskId | undefined;
  readonly senderThreadId?: ThreadId | undefined;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly context?: import("@t3tools/contracts").OrchestrationMessageContext | undefined;
}

export interface ThreadLaunchInput {
  readonly commandId: CommandId;
  readonly threadId?: ThreadId | undefined;
  readonly reuseExistingThread?: boolean | undefined;
  readonly initialGroupId?: string | undefined;
  readonly captain?: boolean | undefined;
  readonly workflowRun?: OrchestrationV2WorkflowOrigin;
  readonly reviewPullRequest?: ThreadPullRequestKey & { readonly url: string };
  readonly projectId: ProjectId;
  readonly title: string;
  readonly generateTitle?: boolean | undefined;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly toolOverrides?: ThreadToolOverrides;
  readonly interactionMode: ProviderInteractionMode;
  readonly workspaceStrategy: ThreadLaunchWorkspaceStrategy;
  /** When the requested base exists only in a secondary repository. */
  readonly projectBaseRef?: string | undefined;
  readonly runSetupScript?: boolean | undefined;
  readonly initialMessage?: ThreadLaunchInitialMessage | undefined;
  readonly importedNativeThread?: {
    readonly ref: {
      readonly driver: ProviderDriverKind;
      readonly nativeId: string;
      readonly strength: "strong";
    };
    readonly metadata?: OrchestrationV2ProviderThreadNativeMetadata | undefined;
  };
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}

export interface ThreadLaunchPreparationInput {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

export interface ThreadLaunchResult {
  readonly threadId: ThreadId;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly resumed: boolean;
}

export class ThreadLaunchError extends Schema.TaggedError<ThreadLaunchError>()(
  "ThreadLaunchError",
  {
    operation: Schema.Literals([
      "resolve-project",
      "read-receipt",
      "generate-metadata",
      "provision-worktree",
      "run-setup-script",
      "create-thread",
      "update-thread",
      "dispatch-message",
      "release-run",
      "fail-run",
    ]),
    commandId: CommandId,
    projectId: ProjectId,
    threadId: Schema.optional(ThreadId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Thread launch ${this.commandId} failed during ${this.operation}.`;
  }
}

export class ThreadLaunchService extends Context.Service<
  ThreadLaunchService,
  {
    /** A delegate in another project uses the same clone and Scratch rules as a new thread. */
    readonly admitChild: (input: {
      readonly commandId: CommandId;
      readonly projectId: ProjectId;
      readonly text: string;
    }) => Effect.Effect<
      string | undefined,
      OrchestrationDispatchCommandError | ManagedProjectFolders.ScratchFolderError
    >;
    readonly retryPreparation: (
      input: ThreadLaunchPreparationInput,
    ) => Effect.Effect<Orchestrator.OrchestratorV2DispatchResult, Orchestrator.OrchestratorV2Error>;
    readonly prepareRun: (input: ThreadLaunchPreparationInput) => Effect.Effect<void>;
    readonly launch: (
      input: ThreadLaunchInput,
    ) => Effect.Effect<ThreadLaunchResult, ThreadLaunchError>;
  }
>()("t3/orchestration-v2/ThreadLaunchService") {}

const isThreadLaunchError = Schema.is(ThreadLaunchError);
const ROOT_BRANCH_LOOKUP_TIMEOUT = Duration.seconds(5);

function failureDetail(error: unknown): string {
  if (isThreadLaunchError(error)) {
    const cause = error.cause;
    const detail = cause instanceof Error ? cause.message : String(cause);
    return `Workspace preparation failed during ${error.operation.replaceAll("-", " ")}: ${detail}`;
  }
  return `Workspace preparation failed: ${error instanceof Error ? error.message : String(error)}`;
}

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const setupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const cloneTracker = yield* ProjectCloneTracker.ProjectCloneTracker;
  const terminals = yield* TerminalManager.TerminalManager;
  const git = yield* GitWorkflow.GitWorkflowService;
  const vcsStatus = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
  const setupScripts = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const preparationScope = yield* Scope.make("sequential");
  const scheduledLaunches = yield* Ref.make<ReadonlyMap<CommandId, ThreadId>>(new Map());
  yield* Effect.addFinalizer(() => Scope.close(preparationScope, Exit.void));

  const mapError =
    (input: ThreadLaunchInput, operation: ThreadLaunchError["operation"], threadId?: ThreadId) =>
    (cause: unknown) =>
      new ThreadLaunchError({
        operation,
        commandId: input.commandId,
        projectId: input.projectId,
        ...(threadId === undefined ? {} : { threadId }),
        cause,
      });

  const readReceipt = (input: ThreadLaunchInput, commandId: CommandId) =>
    receipts
      .getByCommandId(commandId)
      .pipe(Effect.mapError(mapError(input, "read-receipt", input.threadId)));

  const validateReusableThread = Effect.fn("ThreadLaunchService.validateReusableThread")(function* (
    input: ThreadLaunchInput,
    threadId: ThreadId,
  ) {
    const projection = yield* threads
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.mapError(mapError(input, "update-thread", threadId)));
    if (
      projection.thread.projectId !== input.projectId ||
      projection.thread.archivedAt !== null ||
      projection.thread.deletedAt !== null ||
      (yield* threads
        .getMessageCount(threadId)
        .pipe(Effect.mapError(mapError(input, "update-thread", threadId)))) > 0 ||
      projection.runs.length > 0
    ) {
      return yield* mapError(
        input,
        "update-thread",
        threadId,
      )("Only an empty active thread in the target project can change workspace during launch.");
    }
  });

  /** Renames `oldBranch` in each checkout, undoing the ones done when a later one fails. */
  const renameOtherCheckouts = (
    checkouts: ReadonlyArray<string>,
    oldBranch: string,
    newBranch: string,
  ): Effect.Effect<void, GitManagerServiceError> =>
    Effect.gen(function* () {
      const renamed: Array<string> = [];
      for (const cwd of checkouts) {
        const result = yield* git
          .renameBranch({ cwd, oldBranch, newBranch, exactName: true })
          .pipe(Effect.result);
        if (result._tag === "Failure") {
          yield* Effect.forEach(
            renamed,
            (done) =>
              git
                .renameBranch({
                  cwd: done,
                  oldBranch: newBranch,
                  newBranch: oldBranch,
                  exactName: true,
                })
                .pipe(Effect.ignore),
            { discard: true },
          );
          return yield* Effect.fail(result.failure);
        }
        renamed.push(cwd);
      }
    });

  const prepareInBackground = Effect.fn("ThreadLaunchService.prepareInBackground")(function* (
    input: ThreadLaunchInput,
    threadId: ThreadId,
    runId: RunId | null,
    previousClaim?: WorktreeBranchClaim,
  ) {
    const project = yield* projects.getById(input.projectId).pipe(
      Effect.mapError(mapError(input, "resolve-project", threadId)),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(mapError(input, "resolve-project", threadId)("Project no longer exists.")),
          onSome: Effect.succeed,
        }),
      ),
    );

    const tracked = input.workspaceStrategy.type === "worktree";
    let createdWorktreePath: string | null = null;
    let createdBranch: WorktreeBranchClaim | undefined;
    // Set when the thread's folder is a task folder: its repositories' worktrees go with it.
    let createdTaskFolder: TaskFolder | null = null;
    let setupTerminalId: string | null = null;
    let workspaceRecorded = false;
    let runReleased = false;
    let branchRenameFiber: Fiber.Fiber<unknown, unknown> | null = null;
    if (tracked) {
      yield* setupTracker.begin({
        threadId,
        branch: input.workspaceStrategy.branch ?? null,
        baseRef: input.workspaceStrategy.baseRef,
        stages: ["fetch", "checkout", "setup-script", "agent"],
        fiber: yield* Effect.fiber,
      });
    }
    yield* Effect.gen(function* () {
      const initialMessage = input.initialMessage;
      const generateBranchNameFor = (cwd: string, message: ThreadLaunchInitialMessage) =>
        Effect.gen(function* () {
          const settings = resolveProjectSettings(
            yield* serverSettings.getSettings,
            input.projectId,
          ).settings;
          const modelSelection =
            settings.sourceControlWriterModelSelection === null
              ? settings.textGenerationModelSelection
              : ServerSettings.resolveSourceControlWriterModelSelection(
                  settings,
                  yield* providerRegistry.getProviders,
                );
          return yield* textGeneration
            .generateBranchName({
              naming: {
                mode: settings.branchNamingMode,
                prefix: settings.branchNamePrefix,
                instructions: settings.branchNameInstructions,
              },
              cwd,
              message: message.text,
              attachments: message.attachments,
              ...(message.context ? { context: message.context } : {}),
              modelSelection,
            })
            .pipe(
              Effect.map((result) => ({
                branch: result.branch,
                exactName: settings.branchNamingMode === "custom",
              })),
            );
        });

      // The server owns worktree naming: without an explicit branch, provision
      // under a temporary `<prefix>/_worktree/<hash>` name so the worktree never waits on
      // name generation, then rename in the background below.
      const requestedBranch = input.workspaceStrategy.branch;
      let branch: string | null;
      if (input.workspaceStrategy.type === "worktree" && requestedBranch === undefined) {
        const uuid = yield* randomUuidV4;
        branch = buildTemporaryWorktreeBranchName(
          () => uuid.replaceAll("-", ""),
          DEFAULT_NEW_WORKTREE_BRANCH_PREFIX,
        );
      } else if (input.workspaceStrategy.type === "root" && requestedBranch === undefined) {
        // A root launch that names no branch (agent and scheduled launches, a
        // reused thread, or a send before the client's status loaded) runs on
        // whatever the project checkout has checked out, so record that.
        branch = yield* git.currentBranch(project.workspaceRoot).pipe(
          Effect.timeoutOption(ROOT_BRANCH_LOOKUP_TIMEOUT),
          Effect.map(Option.getOrNull),
          Effect.orElseSucceed(() => null),
        );
      } else {
        branch = requestedBranch ?? null;
      }
      let worktreePath =
        input.workspaceStrategy.type === "existing_worktree"
          ? input.workspaceStrategy.worktreePath
          : null;
      if (input.workspaceStrategy.type === "worktree") {
        if (runId !== null) {
          yield* threads
            .dispatch({
              type: "prepared-run.progress",
              commandId: CommandId.make(`${input.commandId}:progress:worktree`),
              threadId,
              runId,
              phase: "worktree",
            })
            .pipe(Effect.mapError(mapError(input, "update-thread", threadId)));
        }
        const projectBase = input.projectBaseRef ?? input.workspaceStrategy.baseRef;
        let startRef = projectBase;
        // A project covering other repositories gets a task folder: a worktree of each of them
        // beside the project folder's own, which a plain project folder does not have.
        const coversRepositories = yield* taskFolders.covers({
          workspaceRoot: project.workspaceRoot,
          addedFolders: project.addedFolders ?? [],
        });
        // Only a project covering other repositories can have a plain folder at its root; every
        // other worktree launch takes the single-repository path unchanged.
        const projectIsRepository =
          !coversRepositories ||
          (yield* fileSystem
            .exists(path.join(project.workspaceRoot, ".git"))
            .pipe(Effect.orElseSucceed(() => false)));
        // "Start from origin" is a stored default; repos without the requested
        // remote branch fall back to the local base branch.
        const startFromOrigin =
          projectIsRepository &&
          input.projectBaseRef === undefined &&
          input.workspaceStrategy.startFromOrigin === true &&
          (yield* git
            .remoteExists({ cwd: project.workspaceRoot, remoteName: "origin" })
            .pipe(Effect.mapError(mapError(input, "provision-worktree", threadId))));
        yield* setupTracker.stageStatus(threadId, "fetch", startFromOrigin ? "running" : "skipped");
        if (startFromOrigin) {
          yield* git
            .fetchRemote({
              cwd: project.workspaceRoot,
              remoteName: "origin",
              refName: input.workspaceStrategy.baseRef,
            })
            .pipe(Effect.mapError(mapError(input, "provision-worktree", threadId)));
          const remoteBaseExists = yield* git
            .remoteBranchExists({
              cwd: project.workspaceRoot,
              refName: input.workspaceStrategy.baseRef.replace(/^origin\//, ""),
              remoteName: "origin",
            })
            .pipe(Effect.mapError(mapError(input, "provision-worktree", threadId)));
          if (remoteBaseExists) {
            startRef = yield* git
              .resolveRemoteTrackingCommit({
                cwd: project.workspaceRoot,
                refName: input.workspaceStrategy.baseRef,
                fallbackRemoteName: "origin",
              })
              .pipe(
                Effect.map((resolved) => resolved.commitSha),
                Effect.mapError(mapError(input, "provision-worktree", threadId)),
              );
          }
        }
        if (startFromOrigin) yield* setupTracker.stageStatus(threadId, "fetch", "done");
        if (
          requestedBranch === undefined &&
          projectIsRepository &&
          (yield* Effect.forEach(
            [DEFAULT_NEW_WORKTREE_BRANCH_PREFIX, `${DEFAULT_NEW_WORKTREE_BRANCH_PREFIX}/_worktree`],
            (name) => git.hasCommit({ cwd: project.workspaceRoot, refName: `refs/heads/${name}` }),
          ).pipe(
            Effect.map((exists) => exists.some(Boolean)),
            Effect.mapError(mapError(input, "provision-worktree", threadId)),
          ))
        ) {
          branch = flattenTemporaryWorktreeBranchName(branch!);
        }
        yield* setupTracker.stageStatus(threadId, "checkout", "running");
        if (coversRepositories) {
          const taskFolder = yield* taskFolders
            .create({
              projectId: project.id,
              branch: branch!,
              baseRef: input.workspaceStrategy.baseRef,
              projectStartRef: startRef,
              repositories: input.workspaceStrategy.repositories,
              startFromOrigin: input.workspaceStrategy.startFromOrigin === true,
            })
            .pipe(Effect.mapError(mapError(input, "provision-worktree", threadId)));
          createdTaskFolder = taskFolder;
          // A repository that has the branch already gives the thread the next free name.
          branch = taskFolder.branch;
          worktreePath = taskFolder.projectPath;
          createdWorktreePath = worktreePath;
          yield* setupTracker.update(threadId, (snapshot) => ({
            ...snapshot,
            worktreePath,
            branch,
          }));
          yield* setupTracker.stageStatus(threadId, "checkout", "done");
        } else {
          if (previousClaim) {
            const owners = yield* taskFolders
              .checkoutOwners(previousClaim.path)
              .pipe(Effect.mapError(mapError(input, "provision-worktree", threadId)));
            if (hasOtherOwner(owners, [threadId])) {
              return yield* mapError(input, "provision-worktree", threadId)(sharedCheckoutMessage);
            }
          }
          const worktree = yield* git
            .createWorktree(
              {
                cwd: project.workspaceRoot,
                refName: startRef,
                newRefName: branch!,
                baseRefName: input.workspaceStrategy.baseRef,
                path: null,
              },
              {
                ...(runId !== null && requestedBranch !== undefined
                  ? {
                      branchClaim: {
                        previous: previousClaim,
                        record: (claim) =>
                          threads
                            .dispatch({
                              type: "prepared-run.claim-branch",
                              commandId: CommandId.make(`${input.commandId}:progress:branch`),
                              threadId,
                              runId,
                              branchClaim: claim,
                            })
                            .pipe(
                              Effect.mapError(
                                (cause) =>
                                  new GitCommandError({
                                    operation: "ThreadLaunchService.recordBranch",
                                    command: "git branch",
                                    cwd: project.workspaceRoot,
                                    detail: failureDetail(cause),
                                  }),
                              ),
                              Effect.map(() => {
                                createdBranch = claim;
                              }),
                            ),
                      },
                    }
                  : {}),
                progress: {
                  onWorktreeClaimed: (path) =>
                    Effect.sync(() => {
                      createdWorktreePath = path;
                      createdBranch ??= previousClaim;
                    }),
                  onCheckoutProgress: (progress) =>
                    setupTracker.stage(threadId, "checkout", { percent: progress.percent }),
                },
              },
            )
            .pipe(Effect.mapError(mapError(input, "provision-worktree", threadId)));
          worktreePath = worktree.worktree.path;
          branch = worktree.worktree.refName;
          createdWorktreePath = worktreePath;
          yield* setupTracker.update(threadId, (snapshot) => ({
            ...snapshot,
            worktreePath,
            branch,
          }));
          yield* setupTracker.stageStatus(threadId, "checkout", "done");
        }
      }

      yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`${input.commandId}:workspace`),
          threadId,
          branch,
          worktreePath,
        })
        .pipe(
          Effect.mapError(mapError(input, "update-thread", threadId)),
          Effect.tap(() =>
            Effect.sync(() => {
              workspaceRecorded = true;
            }),
          ),
          Effect.uninterruptible,
        );

      // Rename temporary branches (server-invented above, or sent by clients
      // that name worktrees themselves) in the background so generation latency
      // never delays provisioning or the provider turn. The temporary name
      // simply sticks if generation or the rename fails.
      const branchPrefix = branch === null ? null : parseTemporaryWorktreeBranchPrefix(branch);
      if (
        worktreePath !== null &&
        branch !== null &&
        initialMessage !== undefined &&
        branchPrefix !== null
      ) {
        const oldBranch = branch;
        const worktreeCwd = worktreePath;
        // Every checkout of a task folder is on the thread's branch, so each is renamed; the
        // first decides the name the rest take exactly.
        const renamedCheckouts =
          createdTaskFolder === null
            ? [worktreeCwd]
            : [
                ...(createdTaskFolder.projectIsWorktree ? [createdTaskFolder.projectPath] : []),
                ...createdTaskFolder.repositories.map((repository) => repository.worktreePath),
              ];
        const [firstCheckout, ...otherCheckouts] = renamedCheckouts;
        // A task folder takes one name no checkout has yet, so every repository can take it.
        const renameTaskFolder = (newBranch: string, exactName: boolean) =>
          Effect.forEach(renamedCheckouts, (cwd) =>
            git.listLocalBranchNames(cwd).pipe(Effect.orElseSucceed(() => [])),
          ).pipe(
            Effect.flatMap((names) => {
              const free = freeBranchName(newBranch, names, exactName);
              return free === null
                ? Effect.fail(
                    new GitCommandError({
                      operation: "ThreadLaunchService.renameTaskFolderBranch",
                      command: "git branch -m",
                      cwd: worktreeCwd,
                      detail: `No branch name based on "${newBranch}" is free in every repository.`,
                    }),
                  )
                : renameOtherCheckouts(renamedCheckouts, oldBranch, free).pipe(
                    Effect.as({ branch: free }),
                  );
            }),
          );
        branchRenameFiber = yield* generateBranchNameFor(worktreeCwd, initialMessage).pipe(
          Effect.flatMap(({ branch: newBranch, exactName }) =>
            createdTaskFolder !== null
              ? renameTaskFolder(newBranch, exactName === true)
              : firstCheckout === undefined
                ? Effect.succeed({ branch: oldBranch })
                : git
                    .renameBranch({
                      cwd: firstCheckout,
                      oldBranch,
                      newBranch,
                      ...(exactName ? { exactName: true } : {}),
                    })
                    .pipe(
                      Effect.tap((renamed) =>
                        renameOtherCheckouts(otherCheckouts, oldBranch, renamed.branch).pipe(
                          // A checkout that could not take the name puts the ones already renamed
                          // back, so the thread's checkouts never end up on different branches.
                          Effect.tapError(() =>
                            git
                              .renameBranch({
                                cwd: firstCheckout,
                                oldBranch: renamed.branch,
                                newBranch: oldBranch,
                                exactName: true,
                              })
                              .pipe(Effect.ignore),
                          ),
                        ),
                      ),
                    ),
          ),
          Effect.flatMap((renamed) =>
            threads.dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make(`${input.commandId}:branch-rename`),
              threadId,
              branch: renamed.branch,
              worktreePath: worktreeCwd,
            }),
          ),
          Effect.tap(() =>
            Effect.forEach(
              [...new Set([worktreeCwd, ...renamedCheckouts])],
              (cwd) =>
                vcsStatus.refreshLocalStatus(cwd, { onlyIfBranchChanged: true }).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Failed to refresh worktree branch after automatic rename", {
                      threadId,
                      cwd,
                      cause,
                    }),
                  ),
                ),
              { discard: true },
            ),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("Thread worktree branch rename failed", {
              commandId: input.commandId,
              threadId,
              oldBranch,
              cause,
            }),
          ),
          Effect.forkIn(preparationScope),
        );
      }

      let awaitAsyncSetup = Effect.void;
      // Checkout can outlast a user's permission change. An agent's accepted
      // launch cannot start a setup script in a newly restricted thread.
      const allowsAgentSetup = (
        modes: Pick<ThreadLaunchInput, "runtimeMode" | "interactionMode">,
      ) => isOfferedRuntimeMode(modes.runtimeMode) && modes.interactionMode === "default";
      const canRunSetup =
        tracked &&
        input.runSetupScript !== false &&
        (input.creationSource !== "mcp" ||
          (allowsAgentSetup(input) &&
            (yield* threads.getThreadShell(threadId).pipe(
              Effect.map(
                (thread) =>
                  thread !== null &&
                  thread.archivedAt === null &&
                  thread.deletedAt === null &&
                  thread.worktreePath === worktreePath &&
                  thread.activeRunId === runId &&
                  allowsAgentSetup(thread),
              ),
              Effect.orElseSucceed(() => false),
            ))));
      if (canRunSetup) {
        if (runId !== null) {
          yield* threads
            .dispatch({
              type: "prepared-run.progress",
              commandId: CommandId.make(`${input.commandId}:progress:setup`),
              threadId,
              runId,
              phase: "setup",
            })
            .pipe(Effect.mapError(mapError(input, "update-thread", threadId)));
        }
        yield* setupTracker.stageStatus(threadId, "setup-script", "running");
        // Claim the terminal name before opening it, so Stop can close it even
        // when cancellation arrives before the runner returns its result.
        setupTerminalId = `setup-${threadId}`;
        const setup = yield* setupScripts
          .runForThread({
            threadId,
            preferredTerminalId: setupTerminalId,
            projectId: input.projectId,
            projectCwd: project.workspaceRoot,
            worktreePath: worktreePath!,
            observeCompletion: {
              onOutputLine: (line: string) =>
                setupTracker.appendTail(threadId, "setup-script", line),
            },
            project: {
              id: project.id,
              workspaceRoot: project.workspaceRoot,
              scripts: project.scripts,
            },
          })
          .pipe(Effect.mapError(mapError(input, "run-setup-script", threadId)));

        if (setup.status === "started") {
          setupTerminalId = setup.terminalId;
          yield* setupTracker.update(threadId, (snapshot) => ({
            ...snapshot,
            setupScript: {
              name: setup.scriptName,
              command: setup.scriptCommand,
              terminalId: setup.terminalId,
            },
          }));
          if (setup.completion) {
            const awaitCompletion = Effect.gen(function* () {
              const completion = yield* setup.completion!;
              yield* setupTracker.stage(threadId, "setup-script", {
                status: completion.exitCode === 0 ? "done" : "failed",
                detail: `exited with ${completion.exitCode ?? "no exit code"}`,
              });
              if (completion.exitCode !== 0 && !setup.async)
                return yield* mapError(
                  input,
                  "run-setup-script",
                  threadId,
                )(`Setup script exited with ${completion.exitCode ?? "no exit code"}.`);
            });
            if (setup.async) {
              awaitAsyncSetup = awaitCompletion.pipe(
                Effect.catchCause((cause) =>
                  setupTracker.stage(threadId, "setup-script", {
                    status: "failed",
                    detail: failureDetail(Cause.squash(cause)),
                  }),
                ),
              );
            } else {
              yield* awaitCompletion;
            }
          } else {
            yield* setupTracker.stageStatus(threadId, "setup-script", "done");
          }
        } else {
          yield* setupTracker.stageStatus(threadId, "setup-script", "skipped");
        }
      } else {
        yield* setupTracker.stageStatus(threadId, "setup-script", "skipped");
      }
      yield* setupTracker.markUncancellable(threadId);
      yield* setupTracker.stageStatus(threadId, "agent", "running");
      if (runId !== null) {
        yield* threads
          .dispatch({
            type: "prepared-run.release",
            commandId: CommandId.make(`${input.commandId}:release`),
            threadId,
            runId,
          })
          .pipe(
            Effect.mapError(mapError(input, "release-run", threadId)),
            Effect.tap(() =>
              Effect.sync(() => {
                runReleased = true;
              }),
            ),
            Effect.uninterruptible,
          );
      }
      yield* setupTracker.stageStatus(threadId, "agent", "done");
      yield* awaitAsyncSetup;
      yield* setupTracker.finish(threadId, "done");
    }).pipe(
      Effect.onError((cause) =>
        Effect.gen(function* () {
          // Stop can win the dispatch lock before release and make release fail
          // before its event reaches the watcher. The durable run decides cleanup.
          const stopped =
            runId === null
              ? false
              : yield* threads.getThreadRecords(threadId, ["runs"], { runIds: [runId] }).pipe(
                  Effect.map((current) =>
                    current.runs.some(
                      (run) =>
                        run.id === runId &&
                        (run.status === "interrupted" || run.status === "cancelled"),
                    ),
                  ),
                  Effect.orElseSucceed(() => false),
                );
          const cancelled = Cause.hasInterruptsOnly(cause) || stopped;
          yield* setupTracker.finish(
            threadId,
            cancelled ? "cancelled" : "failed",
            cancelled ? null : failureDetail(Cause.squash(cause)),
          );
          if (branchRenameFiber && !runReleased) yield* Fiber.interrupt(branchRenameFiber);
          if (cancelled && setupTerminalId) {
            yield* terminals
              .close({ threadId, terminalId: setupTerminalId, deleteHistory: true })
              .pipe(Effect.ignore);
          }
          // Never remove a checkout after releasing the agent. Failed setup keeps
          // its recorded workspace for inspection; an unbound checkout is ours to remove.
          const removeCreatedBranch = () =>
            createdBranch === undefined
              ? Effect.void
              : git
                  .deleteLocalBranch({
                    cwd: project.workspaceRoot,
                    refName: createdBranch.branch,
                    expectedCommit: createdBranch.commitSha,
                  })
                  .pipe(Effect.ignore({ log: true }));
          if (!createdWorktreePath && !workspaceRecorded) yield* removeCreatedBranch();
          if (
            tracked &&
            createdWorktreePath &&
            ((cancelled && !runReleased) || !workspaceRecorded)
          ) {
            const removed = yield* TaskFolders.removeUnsharedCheckout(taskFolders, git, {
              cwd: project.workspaceRoot,
              path: createdWorktreePath,
              force: true,
              allowedThreadId: threadId,
              taskFolder: createdTaskFolder,
            }).pipe(Effect.result);
            // A concurrent workspace change wins even when removal succeeded.
            const current = yield* threads
              .getThreadShell(threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (
              current === null ||
              (current.worktreePath !== null && current.worktreePath !== createdWorktreePath)
            )
              return;
            if (removed._tag === "Success") {
              yield* removeCreatedBranch();
              if (workspaceRecorded && current.worktreePath !== createdWorktreePath) return;
              yield* threads
                .dispatch({
                  type: "thread.metadata.update",
                  commandId: CommandId.make(`${input.commandId}:cancel-workspace`),
                  threadId,
                  worktreePath: null,
                  branch: null,
                })
                .pipe(Effect.ignore);
            } else {
              if (!workspaceRecorded) {
                yield* threads
                  .dispatch({
                    type: "thread.metadata.update",
                    commandId: CommandId.make(`${input.commandId}:retain-workspace`),
                    threadId,
                    worktreePath: createdWorktreePath,
                    branch: input.workspaceStrategy.branch ?? null,
                  })
                  .pipe(Effect.ignore);
              }
              yield* setupTracker.finish(
                threadId,
                cancelled ? "cancelled" : "failed",
                `Worktree cleanup failed; the checkout remains at ${createdWorktreePath}.`,
              );
              yield* Effect.logWarning(
                "Cancelled worktree could not be removed; retaining its binding",
                {
                  threadId,
                  worktreePath: createdWorktreePath,
                  error: removed.failure,
                },
              );
            }
          }
        }),
      ),
    );
  });

  const failPreparedRun = (
    input: ThreadLaunchInput,
    threadId: ThreadId,
    runId: RunId | null,
    cause: unknown,
  ) =>
    runId === null
      ? Effect.logWarning("Thread workspace preparation failed", {
          commandId: input.commandId,
          threadId,
          cause,
        })
      : threads
          .dispatch({
            type: "prepared-run.fail",
            commandId: CommandId.make(`${input.commandId}:fail`),
            threadId,
            runId,
            failure: makeProviderFailure({
              cause,
              message: failureDetail(cause),
              class: "validation_error",
              retryable: false,
            }),
          })
          .pipe(
            Effect.mapError(mapError(input, "fail-run", threadId)),
            Effect.catchCause((persistCause) =>
              Effect.logWarning("Failed to persist thread workspace preparation failure", {
                commandId: input.commandId,
                threadId,
                cause,
                persistCause,
              }),
            ),
          );

  const reservePreparation = (commandId: CommandId, threadId: ThreadId) =>
    Ref.modify(scheduledLaunches, (scheduled) => {
      if (scheduled.has(commandId)) return [false, scheduled] as const;
      const next = new Map(scheduled);
      next.set(commandId, threadId);
      return [true, next] as const;
    });

  const releasePreparation = (commandId: CommandId) =>
    Ref.update(scheduledLaunches, (scheduled) => {
      const next = new Map(scheduled);
      next.delete(commandId);
      return next;
    });

  const schedulePreparation = Effect.fn("ThreadLaunchService.schedulePreparation")(function* (
    input: ThreadLaunchInput,
    threadId: ThreadId,
    runId: RunId | null,
  ) {
    const preparation = Effect.gen(function* () {
      if (runId === null) return yield* prepareInBackground(input, threadId, runId);
      const afterSequence = yield* threads.getThreadEventSequence(threadId);
      const projection = yield* threads.getThreadRecords(threadId, ["runs"]);
      const run = projection.runs.find((run) => run.id === runId);
      if (run?.status !== "preparing") return;
      const prepare = prepareInBackground(
        {
          ...input,
          workspaceStrategy: run.workspacePreparation ?? input.workspaceStrategy,
          projectBaseRef: run.workspacePreparationProjectBaseRef ?? input.projectBaseRef,
          runSetupScript: run.workspacePreparationRunSetupScript ?? input.runSetupScript,
        },
        threadId,
        runId,
        run.workspaceBranchClaim,
      );
      const interruption = threads
        .streamStoredEventsFrom({ threadId, afterSequence, eventType: "run.updated" })
        .pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "run.updated" &&
              stored.event.payload.id === runId &&
              (stored.event.payload.status === "interrupted" ||
                stored.event.payload.status === "cancelled"),
          ),
          Stream.runHead,
          Effect.flatMap((event) => (Option.isSome(event) ? Effect.interrupt : Effect.never)),
        );
      yield* Effect.raceFirst(prepare, interruption);
    });
    yield* preparation.pipe(
      Effect.onError((cause) =>
        failPreparedRun(
          input,
          threadId,
          runId,
          Cause.hasInterruptsOnly(cause) ? "Worktree setup cancelled." : Cause.squash(cause),
        ),
      ),
      Effect.ignoreCause,
      Effect.ensuring(releasePreparation(input.commandId)),
      // Creation and message acceptance were guarded under their dispatch
      // locks. Preparation now belongs to this thread. Its release, failure
      // and Stop cleanup must work even after the launching agent goes idle.
      Effect.provideService(DispatchModeLimit, undefined),
      Effect.forkIn(preparationScope),
    );
  });

  const launch: ThreadLaunchService["Service"]["launch"] = Effect.fn("ThreadLaunchService.launch")(
    function* (input) {
      yield* ProjectCloneTracker.rejectCommandsDuringClone(cloneTracker, {
        type: "thread.create",
        projectId: input.projectId,
      }).pipe(Effect.mapError(mapError(input, "resolve-project")));
      const project = yield* projects.getById(input.projectId).pipe(
        Effect.mapError(mapError(input, "resolve-project")),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(mapError(input, "resolve-project")("Project not found.")),
            onSome: Effect.succeed,
          }),
        ),
      );
      if (input.reuseExistingThread && input.initialGroupId !== undefined) {
        return yield* mapError(
          input,
          "update-thread",
        )("Only a new thread can specify an initial group.");
      }
      if (input.reuseExistingThread === true && input.threadId === undefined) {
        return yield* mapError(
          input,
          "update-thread",
        )("Reusing an existing thread requires a thread id.");
      }

      const launchReceipt = yield* readReceipt(input, input.commandId);
      return yield* Effect.gen(function* () {
        // A retried launch has no client-supplied id to replay against, so
        // recover the thread id its accepted create was recorded under before
        // allocating another one; a fresh id would only collide with the
        // recorded receipt.
        const reusableLaunchReceipt =
          input.threadId === undefined &&
          Option.isSome(launchReceipt) &&
          launchReceipt.value.status === "accepted" &&
          launchReceipt.value.commandType === "thread.create"
            ? launchReceipt.value
            : undefined;
        const candidateThreadId =
          input.threadId ??
          reusableLaunchReceipt?.threadId ??
          (yield* ids.allocate
            .thread({ projectId: input.projectId })
            .pipe(Effect.mapError(mapError(input, "create-thread"))));

        if (reusableLaunchReceipt !== undefined) {
          const shell = yield* threads
            .getThreadShell(candidateThreadId)
            .pipe(Effect.mapError(mapError(input, "create-thread", candidateThreadId)));
          if (shell === null) {
            return yield* mapError(input, "create-thread", candidateThreadId)("Thread not found.");
          }
          if (shell.projectId !== input.projectId) {
            return yield* mapError(
              input,
              "resolve-project",
              candidateThreadId,
            )("Project identity changed.");
          }
        }

        if (input.reuseExistingThread === true && Option.isNone(launchReceipt)) {
          yield* validateReusableThread(input, candidateThreadId);
        }

        // A Scratch thread launched at the project root runs in a folder of its
        // own. Only the first attempt claims one; a retry replays its create.
        const workspaceStrategy: ThreadLaunchWorkspaceStrategy =
          input.workspaceStrategy.type === "root" && Option.isNone(launchReceipt)
            ? Option.match(
                yield* managedFolders
                  .folderForThread({
                    projectId: input.projectId,
                    threadId: candidateThreadId,
                    text: input.initialMessage?.text ?? input.title,
                  })
                  .pipe(Effect.mapError(mapError(input, "provision-worktree", candidateThreadId))),
                {
                  onNone: () => input.workspaceStrategy,
                  onSome: (worktreePath) => ({ type: "existing_worktree", worktreePath }),
                },
              )
            : input.workspaceStrategy;
        const initialBranch = workspaceStrategy.branch ?? null;
        const initialWorktreePath =
          workspaceStrategy.type === "existing_worktree" ? workspaceStrategy.worktreePath : null;
        const claimDispatch =
          input.reuseExistingThread === true
            ? threads.dispatch({
                type: "thread.metadata.update",
                commandId: input.commandId,
                threadId: candidateThreadId,
                expectedEmpty: true,
              })
            : threads.dispatch({
                type: "thread.create",
                commandId: input.commandId,
                threadId: candidateThreadId,
                ...(input.initialGroupId === undefined
                  ? {}
                  : { initialGroupId: input.initialGroupId }),
                ...(input.workflowRun === undefined ? {} : { workflowRun: input.workflowRun }),
                ...(input.reviewPullRequest === undefined
                  ? {}
                  : { reviewPullRequest: input.reviewPullRequest }),
                projectId: input.projectId,
                title: input.title,
                modelSelection: input.modelSelection,
                runtimeMode: input.runtimeMode,
                ...(input.toolOverrides ? { toolOverrides: input.toolOverrides } : {}),
                interactionMode: input.interactionMode,
                branch: initialBranch,
                worktreePath: initialWorktreePath,
                ...(input.captain === true ? { captain: true } : {}),
                ...(input.importedNativeThread === undefined
                  ? {}
                  : { importedNativeThread: input.importedNativeThread }),
                createdBy: input.createdBy,
                creationSource: input.creationSource,
              });
        const claimed = yield* claimDispatch.pipe(
          Effect.mapError(
            mapError(
              input,
              input.reuseExistingThread === true ? "update-thread" : "create-thread",
              candidateThreadId,
            ),
          ),
        );
        const claim = claimed.storedEvents.find((stored) =>
          stored.event.type.startsWith("thread."),
        )?.event;
        const threadId = claim?.threadId ?? candidateThreadId;
        if (project.id !== input.projectId) {
          return yield* mapError(input, "resolve-project", threadId)("Project identity changed.");
        }

        // A retry can reach the first message with only a thread receipt. Record
        // its Scratch folder on the run too, so restart recovery uses the same cwd.
        const boundFolder =
          claim?.type === "thread.created" || claim?.type === "thread.metadata-updated"
            ? claim.payload.worktreePath
            : null;
        const preparationStrategy: ThreadLaunchWorkspaceStrategy =
          claimed.replayed && workspaceStrategy.type === "root" && boundFolder !== null
            ? { ...workspaceStrategy, type: "existing_worktree", worktreePath: boundFolder }
            : workspaceStrategy;

        let runId: RunId | null = null;
        let messageWasAlreadyAccepted = false;
        if (input.initialMessage !== undefined) {
          const messageCommandId = CommandId.make(`${input.commandId}:initial-message`);
          const messageReceipt = yield* readReceipt(input, messageCommandId);
          messageWasAlreadyAccepted = Option.isSome(messageReceipt);
          const messageId =
            input.initialMessage.messageId ??
            (yield* ids.allocate
              .message({ threadId, ordinal: 1 })
              .pipe(Effect.mapError(mapError(input, "dispatch-message", threadId))));
          const dispatched = yield* threads
            .dispatch({
              type: "message.dispatch",
              commandId: messageCommandId,
              threadId,
              messageId,
              text: input.initialMessage.text,
              ...(input.initialMessage.outputSchema === undefined
                ? {}
                : { outputSchema: input.initialMessage.outputSchema }),
              ...(input.initialMessage.scheduledTaskId === undefined
                ? {}
                : { scheduledTaskId: input.initialMessage.scheduledTaskId }),
              ...(input.initialMessage.senderThreadId === undefined
                ? {}
                : { senderThreadId: input.initialMessage.senderThreadId }),
              attachments: input.initialMessage.attachments,
              ...(input.initialMessage.context ? { context: input.initialMessage.context } : {}),
              ...(input.generateTitle === true ? { titleSeed: input.title } : {}),
              modelSelection: input.modelSelection,
              dispatchMode: {
                type: "defer_start",
                workspaceStrategy: preparationStrategy,
                ...(input.projectBaseRef === undefined
                  ? {}
                  : { projectBaseRef: input.projectBaseRef }),
                ...(input.runSetupScript === undefined
                  ? {}
                  : { runSetupScript: input.runSetupScript }),
              },
              createdBy: input.createdBy,
              creationSource: input.creationSource,
            })
            .pipe(Effect.mapError(mapError(input, "dispatch-message", threadId)));
          const runCreated = dispatched.storedEvents.find(
            (stored) => stored.event.type === "run.created",
          );
          runId = runCreated?.event.type === "run.created" ? runCreated.event.payload.id : null;
          if (runId === null) {
            return yield* mapError(
              input,
              "dispatch-message",
              threadId,
            )("Initial message was accepted without a durable run.");
          }
        }

        const projection = yield* threads
          .getThreadProjection(threadId)
          .pipe(Effect.mapError(mapError(input, "create-thread", threadId)));
        const runIsPreparing =
          runId !== null &&
          projection.runs.some((run) => run.id === runId && run.status === "preparing");
        const shouldSchedule = runId === null ? Option.isNone(launchReceipt) : runIsPreparing;
        if (shouldSchedule) {
          const ownsPreparation = yield* reservePreparation(input.commandId, threadId);
          if (ownsPreparation) {
            yield* Effect.gen(function* () {
              const preparationStillRequired =
                runId === null
                  ? true
                  : yield* threads.getThreadRecords(threadId, ["runs"], { runIds: [runId] }).pipe(
                      Effect.map((current) =>
                        current.runs.some((run) => run.id === runId && run.status === "preparing"),
                      ),
                      Effect.mapError(mapError(input, "update-thread", threadId)),
                    );
              if (preparationStillRequired) {
                yield* schedulePreparation(
                  { ...input, workspaceStrategy: preparationStrategy },
                  threadId,
                  runId,
                );
              } else {
                yield* releasePreparation(input.commandId);
              }
            }).pipe(Effect.onError(() => releasePreparation(input.commandId)));
          }
        }

        return {
          threadId,
          projection,
          resumed: Option.isSome(launchReceipt) || messageWasAlreadyAccepted,
        };
      });
    },
  );

  const prepareRun: ThreadLaunchService["Service"]["prepareRun"] = Effect.fn(
    "ThreadLaunchService.prepareRun",
  )(function* (input) {
    yield* Effect.gen(function* () {
      const { thread, runs } = yield* threads.getThreadRecords(input.threadId, ["runs"], {
        runIds: [input.runId],
      });
      const run = runs.find((candidate) => candidate.id === input.runId);
      if (run?.status !== "preparing" || run.workspacePreparation === undefined) return;
      const { messages } = yield* threads.getThreadRecords(input.threadId, ["messages"], {
        messageIds: [run.userMessageId],
      });
      const message = messages.find((candidate) => candidate.id === run.userMessageId);
      if (!(yield* reservePreparation(input.commandId, input.threadId))) return;
      const launchInput: ThreadLaunchInput = {
        commandId: input.commandId,
        threadId: input.threadId,
        projectId: thread.projectId,
        title: thread.title,
        modelSelection: run.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        workspaceStrategy: run.workspacePreparation,
        projectBaseRef: run.workspacePreparationProjectBaseRef,
        runSetupScript: run.workspacePreparationRunSetupScript,
        ...(message === undefined
          ? {}
          : {
              initialMessage: {
                text: message.text,
                attachments: message.attachments,
                ...(run.outputSchema === undefined ? {} : { outputSchema: run.outputSchema }),
              },
            }),
        createdBy: thread.createdBy,
        creationSource: thread.creationSource,
      };
      yield* schedulePreparation(launchInput, input.threadId, input.runId).pipe(
        Effect.onError(() => releasePreparation(input.commandId)),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        threads
          .dispatch({
            type: "prepared-run.fail",
            commandId: CommandId.make(`${input.commandId}:schedule-fail`),
            threadId: input.threadId,
            runId: input.runId,
            failure: makeProviderFailure({
              cause: Cause.squash(cause),
              message: failureDetail(Cause.squash(cause)),
              class: "validation_error",
              retryable: false,
            }),
          })
          .pipe(
            Effect.catchCause((persistCause) =>
              Effect.logWarning("Unable to fail workspace preparation", {
                cause,
                persistCause,
              }),
            ),
            Effect.asVoid,
          ),
      ),
    );
  });

  const retryPreparation: ThreadLaunchService["Service"]["retryPreparation"] = Effect.fn(
    "ThreadLaunchService.retryPreparation",
  )(function* (input) {
    // A Stop can commit before the old launch finishes removing its worktree.
    const scheduled = yield* Ref.get(scheduledLaunches);
    if (!scheduled.has(input.commandId) && [...scheduled.values()].includes(input.threadId)) {
      return yield* new Orchestrator.OrchestratorDispatchError({
        commandId: input.commandId,
        commandType: "prepared-run.retry",
        cause: "Workspace setup is still finishing. Retry once it has stopped.",
      });
    }
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const result = yield* threads.dispatch({ type: "prepared-run.retry", ...input });
        if (!result.replayed) yield* prepareRun(input);
        return result;
      }),
    );
  });

  const admitChild: ThreadLaunchService["Service"]["admitChild"] = Effect.fn(
    "ThreadLaunchService.admitChild",
  )(function* ({ commandId, projectId, text }) {
    yield* ProjectCloneTracker.rejectCommandsDuringClone(cloneTracker, {
      type: "thread.create",
      projectId,
    });
    const threadId = ids.derive.delegatedTaskThread({ commandId });
    return Option.getOrUndefined(
      yield* managedFolders.folderForThread({ projectId, threadId, text }),
    );
  });

  return ThreadLaunchService.of({ launch, prepareRun, retryPreparation, admitChild });
});

export const layer = Layer.effect(ThreadLaunchService, make);
