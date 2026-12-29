import { JiraService } from "./jira/JiraService.ts";
import { readDatabaseStorage } from "./persistence/DatabaseMaintenance.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import { resolveDoctorCommand } from "./cli/invocation.ts";
import * as SecretRequests from "./secrets/SecretRequests.ts";
import * as WorktreeSetupTracker from "./project/WorktreeSetupTracker.ts";
import { WorkflowRequestError } from "@t3tools/contracts/workflow";
import * as Workflows from "./workflows/Workflows.ts";
import * as WorkflowRuntime from "./workflows/WorkflowRuntime.ts";
import * as ScheduledTasks from "./scheduledTasks/ScheduledTaskService.ts";
import * as SkillLibrary from "./skills/SkillLibrary.ts";
import * as ToolsProjectScopes from "./skills/ToolsProjectScopes.ts";
import * as ProviderMcpRuntime from "./mcp/ProviderMcpRuntime.ts";
import * as McpToolHistory from "./mcp/McpToolHistory.ts";
import * as AppMcpAuth from "./mcp/AppMcpAuth.ts";
import { AppMcpOAuth } from "./mcp/AppMcpOAuth.ts";
import { SkillLibraryError, type SkillLibrarySourceReadInput } from "@t3tools/contracts";
import { persistChatAttachments } from "./orchestration-v2/AttachmentUpload.ts";
import { makeThreadFind } from "./orchestration-v2/ThreadFind.ts";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as OrchestrationV2Rpc from "./orchestration-v2/Rpc.ts";
import * as ThreadManagementV2 from "./orchestration-v2/ThreadManagementService.ts";
import * as ProjectServiceV2 from "./project/ProjectService.ts";
import { makeNamedProjectFolders } from "./project/NamedProjectFolders.ts";
import { makePrepareScratchWorkspace } from "./orchestration/ScratchWorkspace.ts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as DefectReporter from "./observability/DefectReporter.ts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL,
  AuthAccessStreamError,
  type AuthAccessStreamEvent,
  type AuthEnvironmentScope,
  AuthTerminalOperateScope,
  AuthSessionId,
  CommandId,
  type DiscoveredLocalServerList,
  type GitActionProgressEvent,
  type GitManagerServiceError,
  OrchestrationDispatchCommandError,
  type OrchestrationEvent,
  OrchestrationGetSnapshotError,
  ORCHESTRATION_WS_METHODS,
  ProjectId,
  type ProjectEntriesFailure,
  type ProjectFileFailure,
  type ProjectFileOperation,
  ProjectListEntriesError,
  ProjectReadFileError,
  ProjectSearchContentsError,
  ProjectSearchEntriesError,
  ProjectWriteFileError,
  type FilesystemBrowseFailure,
  FilesystemBrowseError,
  TaskFolderError,
  GitCommandError,
  AssetWorkspaceContextNotFoundError,
  AssetWorkspaceContextResolutionError,
  RpcClientId,
  EnvironmentAuthorizationError,
  ThreadId,
  type TerminalAttachStreamEvent,
  type TerminalError,
  type TerminalEvent,
  type TerminalMetadataStreamEvent,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import { HttpRouter, HttpServerRequest, HttpServerRespondable } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import * as ServerConfig from "./config.ts";
import * as Keybindings from "./keybindings.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import {
  observeRpcEffect as instrumentRpcEffect,
  observeRpcStream as instrumentRpcStream,
  observeRpcStreamEffect as instrumentRpcStreamEffect,
} from "./observability/RpcInstrumentation.ts";
import * as ProviderRegistry from "./provider/Services/ProviderRegistry.ts";
import { ProviderInstanceRegistry } from "./provider/Services/ProviderInstanceRegistry.ts";
import { readProviderWorkspaceCatalog } from "./provider/WorkspaceCatalog.ts";
import * as ProviderMaintenanceRunner from "./provider/providerMaintenanceRunner.ts";
import * as ServerLifecycleEvents from "./serverLifecycleEvents.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import * as ServerBrowser from "./preview/ServerBrowser.ts";
import * as PreviewManager from "./preview/Manager.ts";
import { issueAssetUrl } from "./assets/AssetAccess.ts";
import { issueAttachmentUploadUrl } from "./assets/AttachmentUpload.ts";
import * as PortScanner from "./preview/PortScanner.ts";
import * as WorkspaceEntries from "./workspace/WorkspaceEntries.ts";
import * as WorkspaceFolders from "./workspace/WorkspaceFolders.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import * as WorkspaceFileSystem from "./workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import * as VcsStatusBroadcaster from "./vcs/VcsStatusBroadcaster.ts";
import * as VcsProvisioningService from "./vcs/VcsProvisioningService.ts";
import * as GitHubPullRequestWorkspace from "./sourceControl/GitHubPullRequestWorkspace.ts";
import * as PullRequestSyncReactor from "./orchestration-v2/PullRequestSyncReactor.ts";
import * as PullRequestService from "./pullRequest/PullRequestService.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as ReviewService from "./review/ReviewService.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as BackgroundPolicy from "./background/BackgroundPolicy.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import { requiredScopeForRpcMethod } from "./auth/RpcAuthorization.ts";
import * as ProcessDiagnostics from "./diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "./diagnostics/ProcessResourceMonitor.ts";
import * as ResourceTelemetry from "./resourceTelemetry/ResourceTelemetry.ts";
import * as TraceDiagnostics from "./diagnostics/TraceDiagnostics.ts";
import * as SourceControlDiscovery from "./sourceControl/SourceControlDiscovery.ts";
import * as SourceControlRepositoryService from "./sourceControl/SourceControlRepositoryService.ts";
import * as GitHubCli from "./sourceControl/GitHubCli.ts";
import * as SourceControlProviderRegistry from "./sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "./vcs/VcsProjectConfig.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import * as PairingGrantStore from "./auth/PairingGrantStore.ts";
import * as SessionStore from "./auth/SessionStore.ts";
import { failEnvironmentAuthInvalid, failEnvironmentInternal } from "./auth/http.ts";
const isOrchestrationDispatchCommandError = Schema.is(OrchestrationDispatchCommandError);
const EDITOR_DISCOVERY_TIMEOUT = Duration.seconds(5);

export const resolveAvailableEditorsForConfig = <A, E, R>(
  discovery: Effect.Effect<ReadonlyArray<A>, E, R>,
) =>
  discovery.pipe(
    Effect.timeoutOption(EDITOR_DISCOVERY_TIMEOUT),
    Effect.map(Option.getOrElse(() => [])),
  );

function unexpectedCompatibilityError(error: never): never {
  throw new Error(`Unhandled compatibility error: ${String(error)}`);
}

function projectEntriesFailureContext(error: WorkspaceEntries.WorkspaceEntriesError): {
  readonly failure: ProjectEntriesFailure;
  readonly normalizedCwd?: string;
  readonly timeout?: string;
  readonly detail?: string;
} {
  switch (error._tag) {
    case "WorkspaceEntriesReadDirectoryError":
      return {
        failure: "directory_list_failed",
        ...(error.cwd ? { normalizedCwd: error.cwd } : {}),
        detail: error.parentPath,
      };
    case "WorkspaceRootNotExistsError":
      return {
        failure: "workspace_root_not_found",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootCreateFailedError":
      return {
        failure: "workspace_root_create_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootStatFailedError":
      return {
        failure: "workspace_root_stat_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
        detail: error.phase,
      };
    case "WorkspaceRootNotDirectoryError":
      return {
        failure: "workspace_root_not_directory",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceSearchIndexCreateFailed":
      return {
        failure: "search_index_create_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    case "WorkspaceSearchIndexScanTimedOut":
      return {
        failure: "search_index_scan_timed_out",
        normalizedCwd: error.cwd,
        timeout: error.timeout,
      };
    case "WorkspaceSearchIndexSearchFailed":
      return {
        failure: "search_index_search_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function filesystemBrowseFailureContext(error: WorkspaceEntries.WorkspaceEntriesBrowseError): {
  readonly failure: FilesystemBrowseFailure;
  readonly parentPath?: string;
  readonly platform?: string;
} {
  switch (error._tag) {
    case "WorkspaceEntriesWindowsPathUnsupportedError":
      return { failure: "windows_path_unsupported", platform: error.platform };
    case "WorkspaceEntriesCurrentProjectRequiredError":
      return { failure: "current_project_required" };
    case "WorkspaceEntriesReadDirectoryError":
      return { failure: "read_directory_failed", parentPath: error.parentPath };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function projectFileFailureContext(
  error:
    | WorkspaceFileSystem.WorkspaceFileSystemError
    | WorkspacePaths.WorkspacePathOutsideRootError,
): {
  readonly failure: ProjectFileFailure;
  readonly resolvedPath?: string;
  readonly resolvedWorkspaceRoot?: string;
  readonly operation?: ProjectFileOperation;
  readonly operationPath?: string;
} {
  switch (error._tag) {
    case "WorkspacePathOutsideRootError":
      return { failure: "workspace_path_outside_root" };
    case "WorkspaceFileSystemOperationError":
      return {
        failure: "operation_failed",
        resolvedPath: error.resolvedPath,
        operation: error.operation,
        operationPath: error.operationPath,
      };
    case "WorkspacePathNotFileError":
      return { failure: "path_not_file", resolvedPath: error.resolvedPath };
    case "WorkspaceBinaryFileError":
      return { failure: "binary_file", resolvedPath: error.resolvedPath };
    default:
      return unexpectedCompatibilityError(error);
  }
}

export function isThreadDetailEvent(event: OrchestrationEvent): event is Extract<
  OrchestrationEvent,
  {
    type:
      | "thread.message-sent"
      | "thread.proposed-plan-upserted"
      | "thread.activity-appended"
      | "thread.turn-diff-completed"
      | "thread.reverted"
      | "thread.session-set";
  }
> {
  return (
    event.type === "thread.message-sent" ||
    event.type === "thread.proposed-plan-upserted" ||
    event.type === "thread.activity-appended" ||
    event.type === "thread.turn-diff-completed" ||
    event.type === "thread.reverted" ||
    event.type === "thread.session-set"
  );
}

const PROVIDER_STATUS_DEBOUNCE_MS = 200;

function toAuthAccessStreamEvent(
  change: PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange,
  revision: number,
  currentSessionId: AuthSessionId,
): AuthAccessStreamEvent {
  switch (change.type) {
    case "pairingLinkUpserted":
      return {
        version: 1,
        revision,
        type: "pairingLinkUpserted",
        payload: change.pairingLink,
      };
    case "pairingLinkRemoved":
      return {
        version: 1,
        revision,
        type: "pairingLinkRemoved",
        payload: { id: change.id },
      };
    case "clientUpserted":
      return {
        version: 1,
        revision,
        type: "clientUpserted",
        payload: {
          ...change.clientSession,
          current: change.clientSession.sessionId === currentSessionId,
        },
      };
    case "clientRemoved":
      return {
        version: 1,
        revision,
        type: "clientRemoved",
        payload: { sessionId: change.sessionId },
      };
  }
}

const makeWsRpcLayer = (
  currentSession: EnvironmentAuth.AuthenticatedSession,
  serverBrowser: ServerBrowser.ServerBrowser["Service"],
  reportProfiles: ServerBrowser.ProfileReporter,
  reportShownTabs: ServerBrowser.ShownTabsReporter,
) =>
  WsRpcGroup.toLayer(
    Effect.gen(function* () {
      const currentSessionId = currentSession.sessionId;
      const crypto = yield* SecureRandom.SecureRandom;
      const threadFind = yield* makeThreadFind;
      const threadManagementV2 = yield* ThreadManagementV2.ThreadManagementService;
      const projectService = yield* ProjectServiceV2.ProjectService;
      const keybindings = yield* Keybindings.Keybindings;
      const externalLauncher = yield* ExternalLauncher.ExternalLauncher;
      const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
      const pullRequestWorkspace = yield* GitHubPullRequestWorkspace.GitHubPullRequestWorkspace;
      const pullRequests = yield* PullRequestService.PullRequestService;
      const pullRequestSync = yield* PullRequestSyncReactor.PullRequestSyncReactor;
      const review = yield* ReviewService.ReviewService;
      const vcsProvisioning = yield* VcsProvisioningService.VcsProvisioningService;
      const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const worktreeSetupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const terminalManager = yield* TerminalManager.TerminalManager;
      const previewManager = yield* PreviewManager.PreviewManager;
      const portDiscovery = yield* PortScanner.PortDiscovery;
      const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
      const providerInstances = yield* ProviderInstanceRegistry;
      const providerMaintenanceRunner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
      const config = yield* ServerConfig.ServerConfig;
      const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
      const secretRequests = yield* SecretRequests.SecretRequests;
      const workflows = yield* Workflows.Workflows;
      const workflowDefinitions = yield* WorkflowRuntime.WorkflowDefinitions;
      // The service's messages are built from its own attributes, so they are safe to send.
      const toWorkflowRequestError = (error: Workflows.WorkflowError) =>
        new WorkflowRequestError({ message: error.message });
      const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;
      const skillLibrary = yield* SkillLibrary.SkillLibraryService;
      const toolsProjectScopes = yield* ToolsProjectScopes.ToolsProjectScopesService;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const jira = yield* JiraService;
      const storageCleanup = yield* StorageCleanup.StorageCleanup;
      const appMcpOAuth = yield* AppMcpOAuth;
      const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
      const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
      const taskFolders = yield* TaskFolders.TaskFolders;
      const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
      const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
      const rpcClientIds = yield* Ref.make(new Set<RpcClientId>());
      const discoveredSkillSource = Effect.fn("ws.discoveredSkillSource")(function* (
        input: SkillLibrarySourceReadInput,
      ) {
        const catalog = yield* readProviderWorkspaceCatalog(input, providerInstances.getInstance);
        const source = catalog.skills.find((skill) => skill.path === input.sourcePath);
        if (!source) {
          return yield* new SkillLibraryError({
            operation: "read-source",
            message:
              "This skill is no longer in the provider's workspace catalogue. Refresh and try again.",
          });
        }
        return source;
      });
      yield* Effect.addFinalizer(() =>
        Ref.get(rpcClientIds).pipe(
          Effect.flatMap((clientIds) =>
            Effect.forEach(
              clientIds,
              (clientId) => backgroundPolicy.removeRpcClient(currentSessionId, clientId),
              {
                discard: true,
              },
            ),
          ),
          Effect.ignore,
        ),
      );
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sourceControlDiscovery = yield* SourceControlDiscovery.SourceControlDiscovery;
      const automaticGitFetchInterval = serverSettings.getSettings.pipe(
        Effect.map(
          (settings) => resolveServerBackgroundActivitySettings(settings).automaticGitFetchInterval,
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Failed to read automatic Git fetch interval setting", {
            detail: cause.message,
          }).pipe(Effect.as(DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL)),
        ),
      );
      const sourceControlRepositories =
        yield* SourceControlRepositoryService.SourceControlRepositoryService;
      const bootstrapCredentials = yield* PairingGrantStore.PairingGrantStore;
      const sessions = yield* SessionStore.SessionStore;
      const processDiagnostics = yield* ProcessDiagnostics.ProcessDiagnostics;
      const processResourceMonitor = yield* ProcessResourceMonitor.ProcessResourceMonitor;
      const resourceTelemetry = yield* ResourceTelemetry.ResourceTelemetry;
      const authorizationError = (requiredScope: AuthEnvironmentScope) =>
        new EnvironmentAuthorizationError({
          message: `The authenticated token is missing required scope: ${requiredScope}.`,
          requiredScope,
        });
      const authorizeEffect = <A, E, R>(
        requiredScope: AuthEnvironmentScope,
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E | EnvironmentAuthorizationError, R> =>
        currentSession.scopes.includes(requiredScope)
          ? effect
          : Effect.fail(authorizationError(requiredScope));
      const authorizeStream = <A, E, R>(
        requiredScope: AuthEnvironmentScope,
        stream: Stream.Stream<A, E, R>,
      ): Stream.Stream<A, E | EnvironmentAuthorizationError, R> =>
        currentSession.scopes.includes(requiredScope)
          ? stream
          : Stream.fail(authorizationError(requiredScope));
      const observeRpcEffect = <A, E, R>(
        method: string,
        effect: Effect.Effect<A, E, R>,
        traceAttributes?: Readonly<Record<string, unknown>>,
      ) =>
        instrumentRpcEffect(
          method,
          authorizeEffect(requiredScopeForRpcMethod(method), effect),
          traceAttributes,
        );
      const observeRpcStream = <A, E, R>(
        method: string,
        stream: Stream.Stream<A, E, R>,
        traceAttributes?: Readonly<Record<string, unknown>>,
      ) =>
        instrumentRpcStream(
          method,
          authorizeStream(requiredScopeForRpcMethod(method), stream),
          traceAttributes,
        );
      const observeRpcStreamEffect = <A, StreamError, StreamContext, EffectError, EffectContext>(
        method: string,
        effect: Effect.Effect<
          Stream.Stream<A, StreamError, StreamContext>,
          EffectError,
          EffectContext
        >,
        traceAttributes?: Readonly<Record<string, unknown>>,
      ) =>
        instrumentRpcStreamEffect(
          method,
          authorizeEffect(requiredScopeForRpcMethod(method), effect),
          traceAttributes,
        );
      const toDispatchCommandError = (cause: unknown, fallbackMessage: string) =>
        isOrchestrationDispatchCommandError(cause)
          ? cause
          : new OrchestrationDispatchCommandError({
              message: cause instanceof Error ? cause.message : fallbackMessage,
              cause,
            });
      const randomUUID = crypto
        .uuidV4()
        .pipe(
          Effect.mapError((cause) =>
            toDispatchCommandError(cause, "Failed to generate orchestration command identifier."),
          ),
        );
      const serverCommandId = (tag: string) =>
        randomUUID.pipe(Effect.map((uuid) => CommandId.make(`server:${tag}:${uuid}`)));

      const loadAuthAccessSnapshot = () =>
        Effect.all({
          pairingLinks: serverAuth.listPairingLinks(),
          clientSessions: serverAuth.listClientSessions(currentSessionId),
        }).pipe(
          Effect.mapError(
            (error) =>
              new AuthAccessStreamError({
                message: error.message,
              }),
          ),
        );

      const path = yield* Path.Path;
      const vcsRegistry = yield* VcsDriverRegistry.VcsDriverRegistry;
      // Scratch threads run in a plain folder under the data dir. Inside a
      // checkout (a dev worktree's .test-rig, a dotfiles home) that folder would
      // inherit the repo's git status and checkpoints, so it is only offered
      // when the data dir is outside any work tree. Detection failures and
      // defects fail closed and hide the folder, never the config.
      // Probed once per connection: a negative VCS detection is not cached.
      // An interrupt stays an interrupt, so a config load cancelled mid-probe
      // invalidates the cache and the next load probes again.
      const [cachedScratchWorkspaceRoot, invalidateScratchWorkspaceRoot] =
        yield* Effect.cachedInvalidateWithTTL(
          vcsRegistry.get("git").pipe(
            Effect.flatMap((driver) => driver.isInsideWorkTree(config.baseDir)),
            Effect.map((isRepository) =>
              isRepository ? undefined : path.resolve(config.baseDir, "scratch"),
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.void,
            ),
          ),
          Duration.infinity,
        );
      const resolveScratchWorkspaceRoot = cachedScratchWorkspaceRoot.pipe(
        Effect.onInterrupt(() => invalidateScratchWorkspaceRoot),
      );

      const fileSystem = yield* FileSystem.FileSystem;
      // Concurrent first requests share one read of the saved MCP tool history.
      const loadMcpToolHistory = yield* Effect.cached(
        McpToolHistory.loadMcpToolHistory(config.stateDir).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      );
      const namedProjectFolders = yield* makeNamedProjectFolders;
      const prepareScratchWorkspace = yield* makePrepareScratchWorkspace;
      // Resolve early for drafts and bootstrap setup; engine dispatch also prepares
      // direct creates from HTTP and internal callers using the same policy.
      const scratchThreadFolder = (input: {
        readonly threadId: ThreadId;
        readonly projectId: ProjectId;
        readonly worktreePath: string | null;
      }): Effect.Effect<string | null, OrchestrationDispatchCommandError> =>
        Effect.gen(function* () {
          if (input.worktreePath !== null) return null;
          const scratchRoot = yield* resolveScratchWorkspaceRoot;
          if (scratchRoot === undefined) return null;
          const project = yield* projectService.getShell(input.projectId).pipe(
            Effect.mapError(
              (cause) =>
                new OrchestrationDispatchCommandError({
                  message: "Failed to look up the thread's project.",
                  cause,
                }),
            ),
          );
          if (Option.isNone(project)) return null;
          return yield* prepareScratchWorkspace({
            ...input,
            workspaceRoot: project.value.workspaceRoot,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new OrchestrationDispatchCommandError({
                  message: "Failed to create the thread's folder.",
                  cause,
                }),
            ),
          );
        });
      // One Scratch project per environment, created the first time a client
      // asks. Two clients racing the create both reach dispatch; the loser's
      // duplicate-root rejection resolves to the project the winner made.
      // The folder is (re)made on every call so a deleted Scratch still runs.
      const ensureScratchProject = Effect.gen(function* () {
        const workspaceRoot = yield* resolveScratchWorkspaceRoot;
        if (workspaceRoot === undefined) {
          return yield* new OrchestrationDispatchCommandError({
            message: "Threads without a project are not available on this environment.",
          });
        }
        yield* fileSystem.makeDirectory(workspaceRoot, { recursive: true }).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationDispatchCommandError({
                message: "Failed to create the folder for threads without a project.",
                cause,
              }),
          ),
        );
        const result = yield* projectService
          .bootstrap({
            commandId: yield* serverCommandId("scratch-project-create"),
            projectId: ProjectId.make(yield* randomUUID),
            title: "No project",
            workspaceRoot,
          })
          .pipe(
            Effect.mapError(
              (cause) => new OrchestrationDispatchCommandError({ message: cause.message, cause }),
            ),
          );
        return { projectId: result.project.id };
      });

      const loadServerConfig = Effect.gen(function* () {
        const keybindingsConfig = yield* keybindings.loadConfigState;
        const providers = yield* providerRegistry.getProviders;
        const settings = ServerSettings.redactServerSettingsForClient(
          yield* serverSettings.getSettings,
        );
        const environment = yield* serverEnvironment.getDescriptor;
        const auth = yield* serverAuth.getDescriptor();
        const scratchWorkspaceRoot = yield* resolveScratchWorkspaceRoot;

        return {
          environment,
          auth,
          cwd: config.cwd,
          newProjectsRoot: namedProjectFolders.namedProjectsRoot,
          ...(scratchWorkspaceRoot === undefined ? {} : { scratchWorkspaceRoot }),
          keybindingsConfigPath: config.keybindingsConfigPath,
          keybindings: keybindingsConfig.keybindings,
          issues: keybindingsConfig.issues,
          providers,
          availableEditors: yield* resolveAvailableEditorsForConfig(
            externalLauncher.resolveAvailableEditors(),
          ),
          observability: {
            logsDirectoryPath: config.logsDir,
            localTracingEnabled: true,
            otlpTracesEnabled: false,
            otlpMetricsEnabled: false,
          },
          settings,
          shellResumeCompletionMarker: true,
          shellThreadFamilies: true,
          shellOlderSettled: true,
          compactShellV1: true,
          threadResumeCompletionMarker: true,
          threadTextDeltasV1: true,
          threadSnapshotPagination: true,
        };
      });

      const refreshGitStatus = (cwd: string) =>
        vcsStatusBroadcaster
          .refreshStatus(cwd)
          .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid);

      const orchestrationV2Handlers = yield* OrchestrationV2Rpc.makeHandlers({
        effect: observeRpcEffect,
        streamEffect: observeRpcStreamEffect,
      });
      return WsRpcGroup.of({
        ...orchestrationV2Handlers,
        [ORCHESTRATION_WS_METHODS.getThreadSearchContext]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getThreadSearchContext,
            threadFind.getContext(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetSnapshotError({
                    message: "Failed to load thread search context",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.searchThreadMessages]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.searchThreadMessages,
            threadFind.search(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetSnapshotError({
                    message: "Failed to load thread search history",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [WS_METHODS.secretsAnswerRequest]: (input) => secretRequests.answer(input),
        [WS_METHODS.toolsProjectScopesList]: (input) =>
          observeRpcEffect(
            WS_METHODS.toolsProjectScopesList,
            toolsProjectScopes.list(input.projectIds),
          ),
        [WS_METHODS.skillLibraryList]: () =>
          observeRpcEffect(WS_METHODS.skillLibraryList, skillLibrary.list),
        [WS_METHODS.skillLibraryRead]: (input) =>
          observeRpcEffect(WS_METHODS.skillLibraryRead, skillLibrary.read(input)),
        [WS_METHODS.skillLibraryReadSource]: (input) =>
          observeRpcEffect(
            WS_METHODS.skillLibraryReadSource,
            discoveredSkillSource(input).pipe(
              Effect.flatMap((source) => skillLibrary.readSource(input, source)),
            ),
          ),
        [WS_METHODS.skillLibraryUpsert]: (input) =>
          observeRpcEffect(WS_METHODS.skillLibraryUpsert, skillLibrary.upsert(input)),
        [WS_METHODS.skillLibraryDelete]: (input) =>
          observeRpcEffect(WS_METHODS.skillLibraryDelete, skillLibrary.delete(input)),
        [WS_METHODS.skillLibraryImport]: (input) =>
          observeRpcEffect(
            WS_METHODS.skillLibraryImport,
            discoveredSkillSource(input).pipe(
              Effect.flatMap((source) => skillLibrary.importSkill(input, source)),
            ),
          ),
        [WS_METHODS.mcpOAuthList]: (input) =>
          observeRpcEffect(
            WS_METHODS.mcpOAuthList,
            AppMcpAuth.list(input).pipe(
              Effect.provideService(AppMcpOAuth, appMcpOAuth),
              Effect.provideService(ServerSettings.ServerSettingsService, serverSettings),
              Effect.provideService(
                ToolsProjectScopes.ToolsProjectScopesService,
                toolsProjectScopes,
              ),
            ),
          ),
        [WS_METHODS.mcpOAuthBegin]: (input) =>
          observeRpcEffect(
            WS_METHODS.mcpOAuthBegin,
            AppMcpAuth.begin(input).pipe(
              Effect.provideService(AppMcpOAuth, appMcpOAuth),
              Effect.provideService(ServerSettings.ServerSettingsService, serverSettings),
              Effect.provideService(
                ToolsProjectScopes.ToolsProjectScopesService,
                toolsProjectScopes,
              ),
            ),
          ),
        [WS_METHODS.mcpOAuthComplete]: (input) =>
          observeRpcEffect(
            WS_METHODS.mcpOAuthComplete,
            AppMcpAuth.complete(input).pipe(
              Effect.provideService(AppMcpOAuth, appMcpOAuth),
              Effect.provideService(ServerSettings.ServerSettingsService, serverSettings),
              Effect.provideService(
                ToolsProjectScopes.ToolsProjectScopesService,
                toolsProjectScopes,
              ),
            ),
          ),
        [WS_METHODS.mcpOAuthSignOut]: (input) =>
          observeRpcEffect(
            WS_METHODS.mcpOAuthSignOut,
            AppMcpAuth.signOut(input).pipe(
              Effect.provideService(AppMcpOAuth, appMcpOAuth),
              Effect.provideService(ServerSettings.ServerSettingsService, serverSettings),
              Effect.provideService(
                ToolsProjectScopes.ToolsProjectScopesService,
                toolsProjectScopes,
              ),
            ),
          ),
        [WS_METHODS.mcpRuntimeList]: (input) =>
          observeRpcEffect(
            WS_METHODS.mcpRuntimeList,
            Effect.gen(function* () {
              yield* loadMcpToolHistory;
              const statuses = yield* ProviderMcpRuntime.listMcpRuntimeStatuses(input).pipe(
                Effect.provideService(AppMcpOAuth, appMcpOAuth),
              );
              // The tool history is best effort; statuses still return without it.
              const servers = yield* serverSettings.getSettings.pipe(
                Effect.map((settings) => settings.mcpServers),
                Effect.orElseSucceed(() => null),
              );
              if (servers === null) return { statuses };
              const serverTools = McpToolHistory.rememberedMcpTools(servers, input.serverName);
              yield* McpToolHistory.saveMcpToolHistory(config.stateDir);
              return { statuses, serverTools };
            }).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
            ),
          ),
        [WS_METHODS.mcpRuntimeReconnect]: (input) =>
          observeRpcEffect(
            WS_METHODS.mcpRuntimeReconnect,
            ProviderMcpRuntime.reconnectMcpServer(input).pipe(
              Effect.provideService(AppMcpOAuth, appMcpOAuth),
            ),
          ),
        [WS_METHODS.mcpRuntimeAuthenticate]: (input) =>
          observeRpcEffect(
            WS_METHODS.mcpRuntimeAuthenticate,
            ProviderMcpRuntime.authenticateMcpServer(input),
          ),
        [WS_METHODS.workflowsSubscribe]: (input) =>
          observeRpcStream(
            WS_METHODS.workflowsSubscribe,
            input.changes === true ? workflows.watch : Workflows.wholeLists(workflows.watch),
            { "rpc.aggregate": "workflows" },
          ),
        [WS_METHODS.workflowsCounts]: (_input) =>
          observeRpcStream(WS_METHODS.workflowsCounts, workflows.counts, {
            "rpc.aggregate": "workflows",
          }),
        [WS_METHODS.workflowsGet]: (input) =>
          observeRpcEffect(
            WS_METHODS.workflowsGet,
            workflows.get(input.runId).pipe(Effect.mapError(toWorkflowRequestError)),
            { "rpc.aggregate": "workflows" },
          ),
        [WS_METHODS.workflowsAbout]: (input) =>
          observeRpcEffect(
            WS_METHODS.workflowsAbout,
            workflows.about(input).pipe(Effect.mapError(toWorkflowRequestError)),
            { "rpc.aggregate": "workflows" },
          ),
        [WS_METHODS.workflowsAnswer]: (input) =>
          observeRpcEffect(
            WS_METHODS.workflowsAnswer,
            workflows
              .answer(
                input.runId,
                input.name,
                {
                  choice: input.choice,
                  ...(input.reason === undefined ? {} : { reason: input.reason }),
                },
                serverAuth.listClientSessions(currentSessionId).pipe(
                  Effect.map((sessions) =>
                    EnvironmentAuth.clientSessionLabel(
                      sessions.find((session) => session.current)?.client,
                    ),
                  ),
                  Effect.orElseSucceed(() => EnvironmentAuth.clientSessionLabel(undefined)),
                  // The label names it to others; the session tells its own client the answer is its own.
                  Effect.map((label) => ({ label, sessionId: currentSessionId })),
                ),
              )
              .pipe(Effect.mapError(toWorkflowRequestError)),
            { "rpc.aggregate": "workflows" },
          ),
        [WS_METHODS.workflowsResume]: (input) =>
          observeRpcEffect(
            WS_METHODS.workflowsResume,
            workflows.resume(input.runId).pipe(Effect.mapError(toWorkflowRequestError)),
            { "rpc.aggregate": "workflows" },
          ),
        [WS_METHODS.workflowsCancel]: (input) =>
          observeRpcEffect(
            WS_METHODS.workflowsCancel,
            workflows
              .cancel(input.runId, input.reason)
              .pipe(Effect.mapError(toWorkflowRequestError)),
            { "rpc.aggregate": "workflows" },
          ),
        [WS_METHODS.workflowsGetDefinition]: (_input) =>
          observeRpcEffect(WS_METHODS.workflowsGetDefinition, workflowDefinitions.read, {
            "rpc.aggregate": "workflows",
          }),
        [WS_METHODS.workflowsSaveDefinition]: (input) =>
          observeRpcEffect(
            WS_METHODS.workflowsSaveDefinition,
            workflowDefinitions.save(input.name, input.source),
            { "rpc.aggregate": "workflows" },
          ),
        [WS_METHODS.workflowsDeleteDefinition]: (input) =>
          observeRpcEffect(
            WS_METHODS.workflowsDeleteDefinition,
            workflowDefinitions.remove(input.name),
            { "rpc.aggregate": "workflows" },
          ),
        [WS_METHODS.scheduledTasksList]: (_input) =>
          observeRpcEffect(WS_METHODS.scheduledTasksList, scheduledTasks.list(), {
            "rpc.aggregate": "scheduledTasks",
          }),
        [WS_METHODS.scheduledTasksSubscribe]: (_input) =>
          observeRpcStream(WS_METHODS.scheduledTasksSubscribe, scheduledTasks.subscribeList(), {
            "rpc.aggregate": "scheduledTasks",
          }),
        [WS_METHODS.scheduledTasksUpsert]: (input) =>
          observeRpcEffect(
            WS_METHODS.scheduledTasksUpsert,
            input.gateScript === undefined
              ? scheduledTasks.upsert(input)
              : authorizeEffect(AuthTerminalOperateScope, scheduledTasks.upsert(input)),
            {
              "rpc.aggregate": "scheduledTasks",
            },
          ),
        [WS_METHODS.scheduledTasksSetEnabled]: (input) =>
          observeRpcEffect(WS_METHODS.scheduledTasksSetEnabled, scheduledTasks.setEnabled(input), {
            "rpc.aggregate": "scheduledTasks",
            "scheduled_task.id": input.id,
          }),
        [WS_METHODS.scheduledTasksDelete]: (input) =>
          observeRpcEffect(WS_METHODS.scheduledTasksDelete, scheduledTasks.delete(input), {
            "rpc.aggregate": "scheduledTasks",
            "scheduled_task.id": input.id,
          }),
        [WS_METHODS.scheduledTasksRunNow]: (input) =>
          observeRpcEffect(WS_METHODS.scheduledTasksRunNow, scheduledTasks.runNow(input), {
            "rpc.aggregate": "scheduledTasks",
            "scheduled_task.id": input.id,
          }),
        [WS_METHODS.serverProbe]: (_input) =>
          observeRpcEffect(WS_METHODS.serverProbe, Effect.succeed({}), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverGetConfig]: (_input) =>
          observeRpcEffect(WS_METHODS.serverGetConfig, loadServerConfig, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverGetProviderWorkspaceCatalog]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverGetProviderWorkspaceCatalog,
            readProviderWorkspaceCatalog(input, providerInstances.getInstance),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverRefreshProviders]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverRefreshProviders,
            (input.instanceId !== undefined
              ? providerRegistry.refreshInstance(input.instanceId)
              : providerRegistry.refresh()
            ).pipe(Effect.map((providers) => ({ providers }))),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverUpdateProvider]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverUpdateProvider,
            providerMaintenanceRunner.updateProvider(input),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverUpsertKeybinding]: (rule) =>
          observeRpcEffect(
            WS_METHODS.serverUpsertKeybinding,
            Effect.gen(function* () {
              const keybindingsConfig = yield* keybindings.upsertKeybindingRule(rule);
              return { keybindings: keybindingsConfig, issues: [] };
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverRemoveKeybinding]: (rule) =>
          observeRpcEffect(
            WS_METHODS.serverRemoveKeybinding,
            Effect.gen(function* () {
              const keybindingsConfig = yield* keybindings.removeKeybindingRule(rule);
              return { keybindings: keybindingsConfig, issues: [] };
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverGetDatabaseStorage]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverGetDatabaseStorage,
            Effect.gen(function* () {
              return yield* readDatabaseStorage(
                config.dbPath,
                yield* resolveDoctorCommand(config.dbPath),
              );
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverRunStorageCleanup]: (_input) =>
          observeRpcEffect(WS_METHODS.serverRunStorageCleanup, storageCleanup.runNow, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverGetStorageCleanupReport]: (_input) =>
          observeRpcStream(WS_METHODS.serverGetStorageCleanupReport, storageCleanup.reports, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverGetSettings]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverGetSettings,
            serverSettings.getSettings.pipe(
              Effect.map(ServerSettings.redactServerSettingsForClient),
            ),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverUpdateSettings]: ({ patch }) =>
          observeRpcEffect(
            WS_METHODS.serverUpdateSettings,
            (patch.workflowsEnabled === true
              ? authorizeEffect(AuthTerminalOperateScope, serverSettings.updateSettings(patch))
              : serverSettings.updateSettings(patch)
            ).pipe(Effect.map(ServerSettings.redactServerSettingsForClient)),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverDiscoverSourceControl]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverDiscoverSourceControl,
            sourceControlDiscovery.discover,
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverGetTraceDiagnostics]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverGetTraceDiagnostics,
            TraceDiagnostics.readTraceDiagnostics({
              traceFilePath: config.serverTracePath,
              maxFiles: config.traceMaxFiles,
            }),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverGetProcessDiagnostics]: (_input) =>
          observeRpcEffect(WS_METHODS.serverGetProcessDiagnostics, processDiagnostics.read, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverGetProcessResourceHistory]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverGetProcessResourceHistory,
            processResourceMonitor.readHistory(input),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverGetResourceTelemetryHistory]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverGetResourceTelemetryHistory,
            resourceTelemetry.readHistory(input),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverRetryResourceTelemetry]: (_input) =>
          observeRpcEffect(WS_METHODS.serverRetryResourceTelemetry, resourceTelemetry.retry, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverSignalProcess]: (input) =>
          observeRpcEffect(WS_METHODS.serverSignalProcess, processDiagnostics.signal(input), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverReportClientActivity]: (input, metadata) =>
          Ref.update(rpcClientIds, (clientIds) => {
            const next = new Set(clientIds);
            next.add(RpcClientId.make(metadata.client.id));
            return next;
          }).pipe(
            Effect.andThen(
              observeRpcEffect(
                WS_METHODS.serverReportClientActivity,
                backgroundPolicy.reportClientActivity(
                  currentSessionId,
                  RpcClientId.make(metadata.client.id),
                  input,
                ),
                { "rpc.aggregate": "server" },
              ),
            ),
          ),
        [WS_METHODS.serverReportHostPowerState]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverReportHostPowerState,
            backgroundPolicy.reportHostPowerState(input),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverGetBackgroundPolicy]: (_input) =>
          observeRpcEffect(WS_METHODS.serverGetBackgroundPolicy, backgroundPolicy.snapshot, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.sourceControlLookupRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlLookupRepository,
            sourceControlRepositories.lookupRepository(input),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.sourceControlCloneRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlCloneRepository,
            sourceControlRepositories.cloneRepository(input),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.sourceControlPublishRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlPublishRepository,
            sourceControlRepositories
              .publishRepository(input)
              .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.projectsSearchEntries]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsSearchEntries,
            workspaceEntries.search(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectSearchEntriesError({
                    cwd: input.cwd,
                    queryLength: input.query.length,
                    limit: input.limit,
                    ...projectEntriesFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsSearchContents]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsSearchContents,
            workspaceEntries.searchContents(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectSearchContentsError({
                    cwd: input.cwd,
                    queryLength: input.query.length,
                    limit: input.limit,
                    ...projectEntriesFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsListEntries]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsListEntries,
            workspaceEntries.list(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectListEntriesError({
                    ...input,
                    ...projectEntriesFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsReadFile]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsReadFile,
            workspaceFileSystem.readFile(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectReadFileError({
                    ...input,
                    ...projectFileFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsCreateNew]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsCreateNew,
            namedProjectFolders
              .createNamedProject(input)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationDispatchCommandError({ message: cause.message, cause }),
                ),
              ),
            { "rpc.aggregate": "orchestration" },
          ),
        [WS_METHODS.projectsEnsureScratch]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsEnsureScratch,
            Effect.gen(function* () {
              const project = yield* ensureScratchProject;
              if (input.threadId === undefined) return project;
              const worktreePath = yield* scratchThreadFolder({
                projectId: project.projectId,
                threadId: input.threadId,
                worktreePath: null,
              });
              return { ...project, ...(worktreePath === null ? {} : { worktreePath }) };
            }),
            { "rpc.aggregate": "orchestration" },
          ),
        [WS_METHODS.projectsWriteFile]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsWriteFile,
            workspaceFileSystem.writeFile(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectWriteFileError({
                    cwd: input.cwd,
                    relativePath: input.relativePath,
                    ...projectFileFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.shellOpenInEditor]: (input) =>
          observeRpcEffect(WS_METHODS.shellOpenInEditor, externalLauncher.launchEditor(input), {
            "rpc.aggregate": "workspace",
          }),
        [WS_METHODS.workspaceListFolders]: (input) =>
          observeRpcEffect(WS_METHODS.workspaceListFolders, workspaceFolders.list(input), {
            "rpc.aggregate": "workspace",
          }),
        [WS_METHODS.workspaceAddTaskFolderRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.workspaceAddTaskFolderRepository,
            threadManagementV2.getThreadShell(input.threadId).pipe(
              Effect.mapError(
                (cause) =>
                  new TaskFolderError({
                    operation: "add-repository",
                    detail: "Could not read the thread.",
                    cause,
                  }),
              ),
              Effect.flatMap((thread) =>
                thread === null || thread.worktreePath === null || thread.branch === null
                  ? Effect.fail(
                      new TaskFolderError({
                        operation: "add-repository",
                        detail: "This thread has no worktree of its own.",
                      }),
                    )
                  : taskFolders.addRepository({
                      worktreePath: thread.worktreePath,
                      branch: thread.branch,
                      repositoryPath: input.repositoryPath,
                    }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.filesystemBrowse]: (input) =>
          observeRpcEffect(
            WS_METHODS.filesystemBrowse,
            workspaceEntries.browse(input).pipe(
              Effect.mapError(
                (cause) =>
                  new FilesystemBrowseError({
                    ...input,
                    ...filesystemBrowseFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.assetsPersistChatAttachments]: (input) =>
          observeRpcEffect(WS_METHODS.assetsPersistChatAttachments, persistChatAttachments(input)),
        [WS_METHODS.assetsCreateAttachmentUploadUrl]: (input) =>
          observeRpcEffect(
            WS_METHODS.assetsCreateAttachmentUploadUrl,
            Effect.gen(function* () {
              const thread = yield* threadManagementV2.getThreadShell(input.threadId);
              if (thread === null) {
                return yield* new OrchestrationDispatchCommandError({
                  message: `Thread '${input.threadId}' was not found.`,
                });
              }
              return yield* issueAttachmentUploadUrl(input.upload, input.threadId);
            }).pipe(
              Effect.mapError((cause) =>
                toDispatchCommandError(cause, "Failed to prepare attachment upload."),
              ),
            ),
          ),
        [WS_METHODS.assetsCreateUrl]: (input) =>
          observeRpcEffect(
            WS_METHODS.assetsCreateUrl,
            Effect.gen(function* () {
              if (input.resource._tag !== "workspace-file") {
                return yield* issueAssetUrl({ resource: input.resource });
              }
              const thread = yield* threadManagementV2
                .getThreadShell(input.resource.threadId)
                .pipe(Effect.map((value) => (value === null ? Option.none() : Option.some(value))))
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new AssetWorkspaceContextResolutionError({
                        resource: input.resource,
                        cause,
                      }),
                  ),
                );
              if (Option.isNone(thread)) {
                return yield* new AssetWorkspaceContextNotFoundError({
                  resource: input.resource,
                });
              }
              const project = yield* projectService.getShell(thread.value.projectId).pipe(
                Effect.mapError(
                  (cause) =>
                    new AssetWorkspaceContextResolutionError({
                      resource: input.resource,
                      cause,
                    }),
                ),
              );
              if (Option.isNone(project)) {
                return yield* new AssetWorkspaceContextNotFoundError({
                  resource: input.resource,
                });
              }
              return yield* issueAssetUrl({
                resource: input.resource,
                workspaceRoot: thread.value.worktreePath ?? project.value.workspaceRoot,
              });
            }),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.subscribeVcsStatus]: (input) =>
          observeRpcStream(
            WS_METHODS.subscribeVcsStatus,
            vcsStatusBroadcaster.streamStatus(input, {
              automaticRemoteRefreshInterval: automaticGitFetchInterval,
            }),
            {
              "rpc.aggregate": "vcs",
            },
          ),
        [WS_METHODS.subscribeWorktreeSetup]: (input) =>
          observeRpcStream(
            WS_METHODS.subscribeWorktreeSetup,
            worktreeSetupTracker.stream(input.threadId),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.worktreeSetupCancel]: (input) =>
          observeRpcEffect(
            WS_METHODS.worktreeSetupCancel,
            worktreeSetupTracker
              .cancel(input.threadId)
              .pipe(Effect.map((cancelled) => ({ cancelled }))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsRefreshStatus]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsRefreshStatus,
            vcsStatusBroadcaster.refreshStatus(input.cwd),
            {
              "rpc.aggregate": "vcs",
            },
          ),
        [WS_METHODS.vcsPull]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsPull,
            gitWorkflow.pullCurrentBranch(input.cwd).pipe(
              Effect.matchCauseEffect({
                onFailure: (cause) => Effect.failCause(cause),
                onSuccess: (result) =>
                  refreshGitStatus(input.cwd).pipe(Effect.ignore({ log: true }), Effect.as(result)),
              }),
            ),
            { "rpc.aggregate": "git" },
          ),
        [WS_METHODS.gitRunStackedAction]: (input) =>
          observeRpcStream(
            WS_METHODS.gitRunStackedAction,
            Stream.callback<GitActionProgressEvent, GitManagerServiceError>((queue) =>
              gitWorkflow
                .runStackedAction(input, {
                  actionId: input.actionId,
                  progressReporter: {
                    publish: (event) => Queue.offer(queue, event).pipe(Effect.asVoid),
                  },
                })
                .pipe(
                  Effect.matchCauseEffect({
                    onFailure: (cause) => Queue.failCause(queue, cause),
                    onSuccess: () =>
                      refreshGitStatus(input.cwd).pipe(
                        Effect.andThen(Queue.end(queue).pipe(Effect.asVoid)),
                      ),
                  }),
                ),
            ),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.gitGetPullRequestStats]: (input) =>
          observeRpcEffect(
            WS_METHODS.gitGetPullRequestStats,
            pullRequestWorkspace.getPullRequestStats(input),
            { "rpc.aggregate": "git" },
          ),
        [WS_METHODS.jiraConfiguration]: () =>
          observeRpcStream(WS_METHODS.jiraConfiguration, jira.changes, { "rpc.aggregate": "jira" }),
        [WS_METHODS.jiraConfigure]: (input) =>
          observeRpcEffect(WS_METHODS.jiraConfigure, jira.configure(input), {
            "rpc.aggregate": "jira",
          }),
        [WS_METHODS.jiraCatalog]: (input) =>
          observeRpcEffect(WS_METHODS.jiraCatalog, jira.catalog(input), {
            "rpc.aggregate": "jira",
          }),
        [WS_METHODS.jiraList]: (input) =>
          observeRpcEffect(WS_METHODS.jiraList, jira.list(input), { "rpc.aggregate": "jira" }),
        [WS_METHODS.jiraRead]: (input) =>
          observeRpcEffect(WS_METHODS.jiraRead, jira.read(input), { "rpc.aggregate": "jira" }),
        [WS_METHODS.jiraOptions]: (input) =>
          observeRpcEffect(WS_METHODS.jiraOptions, jira.options(input), {
            "rpc.aggregate": "jira",
          }),
        [WS_METHODS.jiraCreate]: (input) =>
          observeRpcEffect(WS_METHODS.jiraCreate, jira.create(input), { "rpc.aggregate": "jira" }),
        [WS_METHODS.jiraUpdate]: (input) =>
          observeRpcEffect(WS_METHODS.jiraUpdate, jira.update(input), { "rpc.aggregate": "jira" }),
        [WS_METHODS.jiraLink]: (input) =>
          observeRpcEffect(WS_METHODS.jiraLink, jira.link(input), { "rpc.aggregate": "jira" }),
        [WS_METHODS.gitListPullRequests]: (input) =>
          observeRpcEffect(
            WS_METHODS.gitListPullRequests,
            pullRequestWorkspace.listPullRequests(input),
            { "rpc.aggregate": "git" },
          ),
        [WS_METHODS.pullRequestSubscribeRefreshes]: () => pullRequests.subscribeRefreshes,
        [WS_METHODS.pullRequestThreadComments]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestThreadComments,
            pullRequests.withRoutingCredential(input, pullRequests.threadComments(input)),
          ),
        [WS_METHODS.pullRequestDiffFileContents]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestDiffFileContents,
            pullRequests.withRoutingCredential(input, pullRequests.diffFileContents(input)),
          ),
        [WS_METHODS.pullRequestChecks]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestChecks,
            pullRequests.withRoutingCredential(input, pullRequests.checks(input)),
          ),
        [WS_METHODS.pullRequestStack]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestStack,
            pullRequests.withRoutingCredential(
              input,
              pullRequests.stack(input, { includeDetails: true }),
            ),
          ),
        [WS_METHODS.pullRequestRunAction]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestRunAction,
            pullRequests
              .withRoutingCredential(input, pullRequests.runAction(input))
              .pipe(
                Effect.tap(() =>
                  pullRequestSync.requestSync({ ...input, host: input.host ?? "github.com" }),
                ),
              ),
          ),
        [WS_METHODS.pullRequestUpdate]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestUpdate,
            pullRequests.withRoutingCredential(input, pullRequests.update(input)),
          ),
        [WS_METHODS.pullRequestComment]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestComment,
            pullRequests.withRoutingCredential(input, pullRequests.comment(input)),
          ),
        [WS_METHODS.pullRequestUpdateComment]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestUpdateComment,
            pullRequests.withRoutingCredential(input, pullRequests.updateComment(input)),
          ),
        [WS_METHODS.pullRequestSubmitReview]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestSubmitReview,
            pullRequests.withRoutingCredential(input, pullRequests.submitReview(input)),
          ),
        [WS_METHODS.pullRequestReplyToThread]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestReplyToThread,
            pullRequests.withRoutingCredential(input, pullRequests.replyToThread(input)),
          ),
        [WS_METHODS.pullRequestSetThreadResolution]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestSetThreadResolution,
            pullRequests.withRoutingCredential(input, pullRequests.setThreadResolution(input)),
          ),
        [WS_METHODS.pullRequestSetReaction]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestSetReaction,
            pullRequests.withRoutingCredential(input, pullRequests.setReaction(input)),
          ),
        [WS_METHODS.pullRequestCompletions]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestCompletions,
            pullRequests.withRoutingCredential(input, pullRequests.completions(input)),
          ),
        [WS_METHODS.pullRequestReviewerCandidates]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestReviewerCandidates,
            pullRequests.withRoutingCredential(input, pullRequests.reviewerCandidates(input)),
          ),
        [WS_METHODS.pullRequestRequestReviewers]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestRequestReviewers,
            pullRequests.withRoutingCredential(input, pullRequests.requestReviewers(input)),
          ),
        [WS_METHODS.pullRequestLabelCandidates]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestLabelCandidates,
            pullRequests.withRoutingCredential(input, pullRequests.labelCandidates(input)),
          ),
        [WS_METHODS.pullRequestSetLabels]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestSetLabels,
            pullRequests.withRoutingCredential(input, pullRequests.setLabels(input)),
          ),
        [WS_METHODS.pullRequestFilesViewed]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestFilesViewed,
            pullRequests.withRoutingCredential(input, pullRequests.filesViewed(input)),
          ),
        [WS_METHODS.pullRequestSetFilesViewed]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestSetFilesViewed,
            pullRequests.withRoutingCredential(input, pullRequests.setFilesViewed(input)),
          ),
        [WS_METHODS.pullRequestDetail]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestDetail,
            pullRequests.withRoutingCredential(input, pullRequests.detail(input)),
          ),
        [WS_METHODS.pullRequestDiff]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestDiff,
            pullRequests.withRoutingCredential(input, pullRequests.diff(input)),
          ),
        [WS_METHODS.pullRequestActivity]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestActivity,
            pullRequests.withRoutingCredential(input, pullRequests.activity(input)),
          ),
        [WS_METHODS.pullRequestInvalidate]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestInvalidate,
            pullRequests.invalidate(input, { notifyReaders: true }).pipe(
              Effect.tap(() =>
                input.reference
                  ? pullRequestSync.requestSync({
                      ...input.reference,
                      host: input.reference.host ?? "github.com",
                    })
                  : Effect.void,
              ),
            ),
          ),
        [WS_METHODS.gitGetPullRequestDetails]: (input) =>
          observeRpcEffect(
            WS_METHODS.gitGetPullRequestDetails,
            pullRequestWorkspace.getPullRequestDetails(input),
            { "rpc.aggregate": "git" },
          ),
        [WS_METHODS.gitResolvePullRequest]: (input) =>
          observeRpcEffect(
            WS_METHODS.gitResolvePullRequest,
            gitWorkflow.resolvePullRequest(input),
            {
              "rpc.aggregate": "git",
            },
          ),
        [WS_METHODS.gitPreparePullRequestThread]: (input) =>
          observeRpcEffect(
            WS_METHODS.gitPreparePullRequestThread,
            gitWorkflow.preparePullRequestThread(input).pipe(
              Effect.tap(
                Effect.fn(function* (result) {
                  yield* refreshGitStatus(input.cwd);
                  if (result.worktreePath !== null && result.worktreePath !== input.cwd) {
                    yield* refreshGitStatus(result.worktreePath);
                  }
                }),
              ),
            ),
            { "rpc.aggregate": "git" },
          ),
        [WS_METHODS.vcsListRefs]: (input) =>
          observeRpcEffect(WS_METHODS.vcsListRefs, gitWorkflow.listRefs(input), {
            "rpc.aggregate": "vcs",
          }),
        [WS_METHODS.vcsCreateWorktree]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsCreateWorktree,
            gitWorkflow.createWorktree(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsRemoveWorktree]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsRemoveWorktree,
            TaskFolders.removeUnsharedCheckout(taskFolders, gitWorkflow, input).pipe(
              Effect.mapError((cause) =>
                cause._tag === "GitCommandError"
                  ? cause
                  : new GitCommandError({
                      operation: "TaskFolders.remove",
                      command: "git worktree remove",
                      cwd: input.cwd,
                      detail: cause.detail,
                    }),
              ),
              Effect.tap(() => refreshGitStatus(input.cwd)),
            ),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsCreateRef]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsCreateRef,
            gitWorkflow.createRef(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsSwitchRef]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsSwitchRef,
            gitWorkflow.switchRef(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsInit]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsInit,
            vcsProvisioning
              .initRepository(input)
              .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.reviewGetDiffPreview]: (input) =>
          observeRpcEffect(WS_METHODS.reviewGetDiffPreview, review.getDiffPreview(input), {
            "rpc.aggregate": "review",
          }),
        [WS_METHODS.reviewGetDiffFileContents]: (input) =>
          observeRpcEffect(
            WS_METHODS.reviewGetDiffFileContents,
            review.getDiffFileContents(input),
            { "rpc.aggregate": "review" },
          ),
        [WS_METHODS.reviewSetFilesStaged]: (input) =>
          observeRpcEffect(
            WS_METHODS.reviewSetFilesStaged,
            review.setFilesStaged(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "review" },
          ),
        [WS_METHODS.terminalOpen]: (input) =>
          observeRpcEffect(WS_METHODS.terminalOpen, terminalManager.open(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalAttach]: (input) =>
          observeRpcStream(
            WS_METHODS.terminalAttach,
            Stream.callback<TerminalAttachStreamEvent, TerminalError>((queue) =>
              Effect.acquireRelease(
                terminalManager.attachStream(input, (event) => Queue.offer(queue, event)),
                (unsubscribe) => Effect.sync(unsubscribe),
              ),
            ),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.terminalWrite]: (input) =>
          observeRpcEffect(WS_METHODS.terminalWrite, terminalManager.write(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalResize]: (input) =>
          observeRpcEffect(WS_METHODS.terminalResize, terminalManager.resize(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalClear]: (input) =>
          observeRpcEffect(WS_METHODS.terminalClear, terminalManager.clear(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalRestart]: (input) =>
          observeRpcEffect(WS_METHODS.terminalRestart, terminalManager.restart(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalClose]: (input) =>
          observeRpcEffect(WS_METHODS.terminalClose, terminalManager.close(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalCloseSelected]: (input) =>
          observeRpcEffect(WS_METHODS.terminalCloseSelected, terminalManager.closeSelected(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.subscribeTerminalEvents]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeTerminalEvents,
            Stream.callback<TerminalEvent>((queue) =>
              Effect.acquireRelease(
                terminalManager.subscribe((event) => Queue.offer(queue, event)),
                (unsubscribe) => Effect.sync(unsubscribe),
              ),
            ),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.subscribeTerminalMetadata]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeTerminalMetadata,
            Stream.callback<TerminalMetadataStreamEvent>((queue) =>
              Effect.acquireRelease(
                terminalManager.subscribeMetadata((event) => Queue.offer(queue, event)),
                (unsubscribe) => Effect.sync(unsubscribe),
              ),
            ),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.previewOpen]: (input) =>
          observeRpcEffect(WS_METHODS.previewOpen, previewManager.open(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewResize]: (input) =>
          observeRpcEffect(WS_METHODS.previewResize, previewManager.resize(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewAdjust]: (input) =>
          observeRpcEffect(WS_METHODS.previewAdjust, previewManager.adjust(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewClose]: (input) =>
          observeRpcEffect(WS_METHODS.previewClose, previewManager.close(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewList]: (input) =>
          observeRpcEffect(WS_METHODS.previewList, previewManager.list(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewReportStatus]: (input) =>
          observeRpcEffect(WS_METHODS.previewReportStatus, previewManager.reportStatus(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewClearProfile]: (input) =>
          observeRpcEffect(
            WS_METHODS.previewClearProfile,
            serverBrowser.clearProfile(input.profileId),
            { "rpc.aggregate": "preview" },
          ),
        [WS_METHODS.previewReportProfiles]: (input) =>
          observeRpcEffect(WS_METHODS.previewReportProfiles, reportProfiles(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewReportShownTabs]: (input) =>
          observeRpcEffect(WS_METHODS.previewReportShownTabs, reportShownTabs(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.subscribePreviewEvents]: (_input) =>
          observeRpcStream(WS_METHODS.subscribePreviewEvents, previewManager.events, {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewStopLocalServer]: (input) =>
          observeRpcEffect(WS_METHODS.previewStopLocalServer, portDiscovery.stopServer(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.subscribeDiscoveredLocalServers]: (input) =>
          observeRpcStream(
            WS_METHODS.subscribeDiscoveredLocalServers,
            Stream.callback<DiscoveredLocalServerList>((queue) =>
              Effect.gen(function* () {
                const configuredUrls = input.configuredUrls ?? [];
                yield* portDiscovery.retain;
                const initial = yield* portDiscovery.scan(configuredUrls);
                const initialScannedAt = DateTime.formatIso(yield* DateTime.now);
                yield* Queue.offer(queue, {
                  servers: initial,
                  scannedAt: initialScannedAt,
                  configuredUrlProbing: true,
                });
                yield* portDiscovery.subscribe(
                  { configuredUrls, initialSnapshot: initial },
                  (servers) =>
                    Effect.gen(function* () {
                      const scannedAt = DateTime.formatIso(yield* DateTime.now);
                      yield* Queue.offer(queue, { servers, scannedAt, configuredUrlProbing: true });
                    }),
                );
              }),
            ),
            { "rpc.aggregate": "preview" },
          ),
        [WS_METHODS.subscribeServerConfig]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeServerConfig,
            Effect.gen(function* () {
              const keybindingsUpdates = keybindings.streamChanges.pipe(
                Stream.map((event) => ({
                  version: 1 as const,
                  type: "keybindingsUpdated" as const,
                  payload: {
                    keybindings: event.keybindings,
                    issues: event.issues,
                  },
                })),
              );
              const providerStatuses = providerRegistry.streamChanges.pipe(
                Stream.map((providers) => ({
                  version: 1 as const,
                  type: "providerStatuses" as const,
                  payload: { providers },
                })),
                Stream.debounce(Duration.millis(PROVIDER_STATUS_DEBOUNCE_MS)),
              );
              const settingsUpdates = serverSettings.streamChanges.pipe(
                Stream.map((settings) => ServerSettings.redactServerSettingsForClient(settings)),
                Stream.map((settings) => ({
                  version: 1 as const,
                  type: "settingsUpdated" as const,
                  payload: { settings },
                })),
              );

              yield* providerRegistry
                .refresh()
                .pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped);

              const liveUpdates = Stream.merge(
                keybindingsUpdates,
                Stream.merge(providerStatuses, settingsUpdates),
              );

              return Stream.concat(
                Stream.make({
                  version: 1 as const,
                  type: "snapshot" as const,
                  config: yield* loadServerConfig,
                }),
                liveUpdates,
              );
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.subscribeServerLifecycle]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeServerLifecycle,
            Effect.gen(function* () {
              const snapshot = yield* lifecycleEvents.snapshot;
              const snapshotEvents = Array.from(snapshot.events).toSorted(
                (left, right) => left.sequence - right.sequence,
              );
              const liveEvents = lifecycleEvents.stream.pipe(
                Stream.filter((event) => event.sequence > snapshot.sequence),
              );
              return Stream.concat(Stream.fromIterable(snapshotEvents), liveEvents);
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.subscribeAuthAccess]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeAuthAccess,
            Effect.gen(function* () {
              const initialSnapshot = yield* loadAuthAccessSnapshot();
              const revisionRef = yield* Ref.make(1);
              const accessChanges: Stream.Stream<
                PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange
              > = Stream.merge(bootstrapCredentials.streamChanges, sessions.streamChanges);

              const liveEvents: Stream.Stream<AuthAccessStreamEvent> = accessChanges.pipe(
                Stream.mapEffect((change) =>
                  Ref.updateAndGet(revisionRef, (revision) => revision + 1).pipe(
                    Effect.map((revision) =>
                      toAuthAccessStreamEvent(change, revision, currentSessionId),
                    ),
                  ),
                ),
              );

              return Stream.concat(
                Stream.make({
                  version: 1 as const,
                  revision: 1,
                  type: "snapshot" as const,
                  payload: initialSnapshot,
                }),
                liveEvents,
              );
            }),
            { "rpc.aggregate": "auth" },
          ),
        [WS_METHODS.subscribeBackgroundPolicy]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeBackgroundPolicy,
            Stream.unwrap(
              Effect.map(backgroundPolicy.subscribe, ({ latest, changes }) =>
                Stream.concat(Stream.make(latest), changes),
              ),
            ),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.subscribeResourceTelemetry]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeResourceTelemetry,
            Stream.unwrap(
              Effect.map(resourceTelemetry.subscribe, ({ latest, changes }) =>
                Stream.concat(Stream.make(latest), changes),
              ),
            ),
            { "rpc.aggregate": "server" },
          ),
      });
    }),
  );

/** Contain handler defects to their request instead of ending sibling subscriptions. */
export const WS_RPC_SERVER_OPTIONS = {
  disableTracing: true,
  disableFatalDefects: true,
} as const;

export const websocketRpcRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const serverBrowser = yield* ServerBrowser.ServerBrowser;
    const jira = yield* JiraService;
    const appMcpOAuth = yield* AppMcpOAuth;
    return HttpRouter.add(
      "GET",
      "/ws",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const requestUrl = HttpServerRequest.toURL(request);
        if (
          Option.isNone(requestUrl) ||
          requestUrl.value.searchParams.get(ORCHESTRATION_PROTOCOL_QUERY_PARAM) !==
            ORCHESTRATION_PROTOCOL_VERSION_TEXT
        ) {
          return HttpServerResponse.jsonUnsafe(
            {
              code: "orchestration_protocol_incompatible",
              message: `Update this client to one that supports orchestration protocol ${ORCHESTRATION_PROTOCOL_VERSION}.`,
              orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
            },
            { status: 426 },
          );
        }
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const session = yield* serverAuth.authenticateWebSocketUpgrade(request).pipe(
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(EnvironmentAuth.serverAuthCredentialReason(error)),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("internal_error", error),
          ),
        );
        const reportProfiles = yield* serverBrowser.profileReporter;
        const reportShownTabs = yield* serverBrowser.shownTabsReporter;
        const rpcWebSocketHttpEffect = yield* RpcServer.toHttpEffectWebsocket(
          WsRpcGroup,
          WS_RPC_SERVER_OPTIONS,
        ).pipe(
          Effect.provide(
            Layer.mergeAll(
              DefectReporter.layer,
              makeWsRpcLayer(session, serverBrowser, reportProfiles, reportShownTabs).pipe(
                Layer.provideMerge(RpcSerialization.layerJson),
                Layer.provide(ProviderMaintenanceRunner.layer),
                Layer.provide(
                  SourceControlDiscovery.layer.pipe(
                    Layer.provide(
                      SourceControlProviderRegistry.layer.pipe(
                        Layer.provide(GitHubCli.layer),
                        Layer.provideMerge(GitVcsDriver.layer),
                        Layer.provide(
                          VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer)),
                        ),
                      ),
                    ),
                    Layer.provide(VcsProcess.layer),
                  ),
                ),
              ),
            ),
          ),
        );
        return yield* Effect.acquireUseRelease(
          sessions.markConnected(session.sessionId),
          () => rpcWebSocketHttpEffect,
          () => sessions.markDisconnected(session.sessionId),
        );
      }).pipe(
        Effect.provideService(AppMcpOAuth, appMcpOAuth),
        Effect.provideService(JiraService, jira),
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
        }),
      ),
    );
  }),
);
