import * as Jira from "./jira.ts";
import {
  PullRequestActionInput,
  PullRequestChecks,
  PullRequestCommentInput,
  PullRequestCommentUpdateInput,
  PullRequestDiffFileContentsInput,
  PullRequestDiffFileContentsResult,
  PullRequestLabelCandidateList,
  PullRequestLabelChangeInput,
  PullRequestReactionInput,
  PullRequestCompletionInput,
  PullRequestCompletions,
  PullRequestReviewerCandidateList,
  PullRequestReviewerRequestInput,
  PullRequestStack,
  PullRequestSubmitReviewInput,
  PullRequestThreadCommentsInput,
  PullRequestThreadCommentsResult,
  PullRequestThreadReplyInput,
  PullRequestThreadResolutionInput,
  PullRequestUpdateInput,
} from "./pullRequest.ts";
import {
  ToolsProjectScopesInput,
  ToolsProjectScopesResult,
  ToolsScopeError,
} from "./toolsScope.ts";
import { SecretRequestAnswerInput, SecretRequestError } from "./secretRequest.ts";
import {
  ListMcpRuntimeStatusesInput,
  ListMcpRuntimeStatusesResult,
  McpRuntimeAuthenticateResult,
  McpRuntimeError,
  McpRuntimeOperationInput,
  McpOAuthServerInput,
  McpOAuthBeginInput,
  ListMcpOAuthStatusesResult,
  McpOAuthBeginResult,
  McpOAuthCompleteInput,
} from "./mcpRuntime.ts";
import {
  SkillLibraryDetail,
  SkillLibraryError,
  SkillLibraryImportInput,
  SkillLibraryListResult,
  SkillLibraryReadInput,
  SkillLibrarySourceDetail,
  SkillLibrarySourceReadInput,
  SkillLibraryUpsertInput,
} from "./skillLibrary.ts";
import {
  WorktreeSetupSubscribeInput,
  WorktreeSetupStreamEvent,
  WorktreeSetupCancelInput,
  WorktreeSetupCancelResult,
} from "./worktreeSetup.ts";
import {
  WorkflowAnswerInput,
  WorkflowRequestError,
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionDeleteInput,
  WorkflowDefinitionFiles,
  WorkflowDefinitionGetInput,
  WorkflowDefinitionSaveInput,
  WorkflowRunCancelInput,
  WorkflowRunDetail,
  WorkflowRunGetInput,
  WorkflowRunResumeInput,
  WorkflowRunsAbout,
  WorkflowRunsAboutInput,
  WorkflowCounts,
  WorkflowRunsUpdate,
  WorkflowRunsSubscribeInput,
} from "./workflow.ts";
import {
  ScheduledTaskDeleteInput,
  ScheduledTaskDeleteResult,
  ScheduledTaskError,
  ScheduledTaskListInput,
  ScheduledTaskListResult,
  ScheduledTaskRunNowInput,
  ScheduledTaskRunNowResult,
  ScheduledTaskSetEnabledInput,
  ScheduledTaskUpsertInput,
  ScheduledTaskMutationResult,
} from "./scheduledTask.ts";
import {
  ChatAttachment,
  UploadChatAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
} from "./orchestration.ts";
import {
  OrchestrationV2SearchThreadMessagesInput,
  OrchestrationV2SearchThreadMessagesResult,
  OrchestrationV2GetThreadSearchContextInput,
  OrchestrationV2ThreadBoundedSnapshot,
  ThreadToolOverrides,
} from "./orchestrationV2.ts";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2SearchThreadsInput,
  OrchestrationV2SearchThreadsResult,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2GetThreadProjectionError,
  OrchestrationV2CommandOutputError,
  OrchestrationV2RpcSchemas,
  OrchestrationV2ThreadLaunchError,
  OrchestrationV2StopWorkflowError,
  OrchestrationGetWorkflowScriptError,
} from "./orchestrationV2.ts";
import { OrchestrationDispatchCommandError } from "./orchestrationDispatch.ts";
import {
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetTurnDiffError,
} from "./checkpointDiff.ts";
import { OrchestrationSearchThreadsError } from "./threadSearch.ts";
import { Project, ProjectMutation, ProjectMutationError } from "./project.ts";
import { ThreadId, MessageId } from "./baseSchemas.ts";
import {
  PullRequestRef,
  PullRequestFilesViewedResult,
  PullRequestSetFilesViewedInput,
  PullRequestUnavailableError,
  PullRequestOperationError,
  PullRequestActivity,
  PullRequestDetail,
  PullRequestDiffInput,
  PullRequestDiffResult,
  PullRequestInvalidateInput,
} from "./pullRequest.ts";
import {
  GitGetPullRequestStatsInput,
  GitGetPullRequestStatsResult,
  GitListPullRequestsInput,
  GitListPullRequestsResult,
  GitGetPullRequestDetailsInput,
  GitGetPullRequestDetailsResult,
  GitPullRequestWorkspaceError,
} from "./pullRequests.ts";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { ExternalLauncherError, LaunchEditorInput } from "./editor.ts";
import {
  AuthAccessStreamError,
  AuthAccessStreamEvent,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import {
  BackgroundPolicySnapshot,
  ClientActivityReportInput,
  HostPowerSnapshot,
} from "./background.ts";
import {
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemBrowseError,
} from "./filesystem.ts";
import {
  AssetAccessError,
  AssetCreateUrlInput,
  AssetCreateUrlResult,
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
} from "./assets.ts";
import {
  GitActionProgressEvent,
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  GitCommandError,
  VcsCreateRefInput,
  VcsCreateRefResult,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  GitManagerServiceError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  VcsPullInput,
  GitPullRequestRefInput,
  VcsPullResult,
  VcsRemoveWorktreeInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  VcsStatusInput,
  VcsStatusSubscriptionInput,
  VcsStatusResult,
  VcsStatusStreamEvent,
} from "./git.ts";
import {
  ReviewDiffFileContentsInput,
  ReviewDiffFileContentsResult,
  ReviewDiffPreviewError,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewResult,
  ReviewSetFilesStagedInput,
} from "./review.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import {
  TaskFolder,
  TaskFolderError,
  WorkspaceAddTaskFolderRepositoryInput,
  WorkspaceFoldersError,
  WorkspaceListFoldersInput,
  WorkspaceListFoldersResult,
} from "./workspaceFolders.ts";
import { ORCHESTRATION_WS_METHODS, OrchestrationGetSnapshotError } from "./orchestration.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  ProjectEnsureScratchResult,
  ProjectCreateNewInput,
  ProjectCreateNewResult,
  ProjectListEntriesError,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
  ProjectReadFileError,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectSearchContentsError,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";
import {
  TerminalAttachInput,
  TerminalAttachStreamEvent,
  TerminalClearInput,
  TerminalCloseInput,
  TerminalCloseSelectedInput,
  TerminalCloseSelectedResult,
  TerminalError,
  TerminalEvent,
  TerminalMetadataStreamEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalRestartInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal.ts";
import {
  DiscoveredLocalServerList,
  PreviewCloseInput,
  PreviewError,
  PreviewEvent,
  PreviewListInput,
  PreviewListResult,
  PreviewClearProfileError,
  PreviewClearProfileInput,
  PreviewReportProfilesInput,
  PreviewReportShownTabsInput,
  PreviewStopLocalServerError,
  PreviewStopLocalServerInput,
  ConfiguredLocalServerUrls,
  PreviewOpenInput,
  PreviewReportStatusInput,
  PreviewResizeInput,
  PreviewAdjustInput,
  PreviewSessionSnapshot,
} from "./preview.ts";
import {
  ServerConfigStreamEvent,
  ServerConfig,
  ServerProviderUpdateError,
  ServerProviderUpdateInput,
  ServerLifecycleStreamEvent,
  ServerRemoveKeybindingInput,
  ServerRemoveKeybindingResult,
  ServerProviderUpdatedPayload,
  ServerProviderWorkspaceCatalog,
  ServerTraceDiagnosticsResult,
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryInput,
  ServerProcessResourceHistoryResult,
  ServerSignalProcessInput,
  ServerSignalProcessResult,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import {
  ResourceTelemetryHistory,
  ResourceTelemetryHistoryInput,
  ResourceTelemetryRetryResult,
  ResourceTelemetrySnapshot,
} from "./resourceTelemetry.ts";
import {
  DatabaseStorageStatus,
  DatabaseStorageError,
  StorageCleanupReport,
  ServerSettings,
  ServerSettingsError,
  ServerSettingsPatch,
} from "./settings.ts";
import {
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  SourceControlDiscoveryResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryError,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
} from "./sourceControl.ts";
import { VcsError } from "./vcs.ts";

export const WS_METHODS = {
  // Project registry methods
  projectsList: "projects.list",
  projectsAdd: "projects.add",
  projectsRemove: "projects.remove",
  projectsListEntries: "projects.listEntries",
  projectsReadFile: "projects.readFile",
  projectsSearchContents: "projects.searchContents",
  projectsSearchEntries: "projects.searchEntries",
  projectsWriteFile: "projects.writeFile",
  projectsEnsureScratch: "projects.ensureScratch",
  projectsCreateNew: "projects.createNew",

  // Shell methods
  shellOpenInEditor: "shell.openInEditor",

  // Filesystem methods
  filesystemBrowse: "filesystem.browse",
  workspaceListFolders: "workspace.listFolders",
  workspaceAddTaskFolderRepository: "workspace.addTaskFolderRepository",
  assetsCreateUrl: "assets.createUrl",
  assetsCreateAttachmentUploadUrl: "assets.createAttachmentUploadUrl",
  assetsPersistChatAttachments: "assets.persistChatAttachments",
  projectsMutate: "projects.mutate",

  // VCS methods
  vcsPull: "vcs.pull",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsListRefs: "vcs.listRefs",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsCreateRef: "vcs.createRef",
  vcsSwitchRef: "vcs.switchRef",
  vcsInit: "vcs.init",

  // Git workflow methods
  gitRunStackedAction: "git.runStackedAction",
  gitGetPullRequestStats: "git.getPullRequestStats",
  jiraConfiguration: "jira.configuration",
  jiraConfigure: "jira.configure",
  jiraCatalog: "jira.catalog",
  jiraList: "jira.list",
  jiraRead: "jira.read",
  jiraOptions: "jira.options",
  jiraCreate: "jira.create",
  jiraUpdate: "jira.update",
  jiraLink: "jira.link",
  gitListPullRequests: "git.listPullRequests",
  gitGetPullRequestDetails: "git.getPullRequestDetails",
  pullRequestSubscribeRefreshes: "pullRequest.subscribeRefreshes",
  pullRequestThreadComments: "pullRequest.threadComments",
  pullRequestDiffFileContents: "pullRequest.diffFileContents",
  pullRequestChecks: "pullRequest.checks",
  pullRequestStack: "pullRequest.stack",
  pullRequestRunAction: "pullRequest.runAction",
  pullRequestUpdate: "pullRequest.update",
  pullRequestComment: "pullRequest.comment",
  pullRequestUpdateComment: "pullRequest.updateComment",
  pullRequestSubmitReview: "pullRequest.submitReview",
  pullRequestReplyToThread: "pullRequest.replyToThread",
  pullRequestSetThreadResolution: "pullRequest.setThreadResolution",
  pullRequestSetReaction: "pullRequest.setReaction",
  pullRequestCompletions: "pullRequest.completions",
  pullRequestReviewerCandidates: "pullRequest.reviewerCandidates",
  pullRequestRequestReviewers: "pullRequest.requestReviewers",
  pullRequestLabelCandidates: "pullRequest.labelCandidates",
  pullRequestSetLabels: "pullRequest.setLabels",
  pullRequestFilesViewed: "pullRequest.filesViewed",
  pullRequestSetFilesViewed: "pullRequest.setFilesViewed",
  pullRequestActivity: "pullRequest.activity",
  pullRequestDetail: "pullRequest.detail",
  pullRequestDiff: "pullRequest.diff",
  pullRequestInvalidate: "pullRequest.invalidate",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",

  // Review methods
  reviewGetDiffPreview: "review.getDiffPreview",
  reviewGetDiffFileContents: "review.getDiffFileContents",
  reviewSetFilesStaged: "review.setFilesStaged",

  // Terminal methods
  terminalOpen: "terminal.open",
  terminalAttach: "terminal.attach",
  terminalWrite: "terminal.write",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalRestart: "terminal.restart",
  terminalClose: "terminal.close",
  terminalCloseSelected: "terminal.closeSelected",

  // Preview methods
  previewOpen: "preview.open",
  previewResize: "preview.resize",
  previewAdjust: "preview.adjust",
  previewClose: "preview.close",
  previewList: "preview.list",
  previewClearProfile: "preview.clearProfile",
  previewReportProfiles: "preview.reportProfiles",
  previewReportShownTabs: "preview.reportShownTabs",
  previewReportStatus: "preview.reportStatus",
  previewStopLocalServer: "preview.stopLocalServer",

  secretsAnswerRequest: "secrets.answerRequest",
  toolsProjectScopesList: "toolsProjectScopes.list",
  skillLibraryList: "skillLibrary.list",
  skillLibraryRead: "skillLibrary.read",
  skillLibraryReadSource: "skillLibrary.readSource",
  skillLibraryUpsert: "skillLibrary.upsert",
  skillLibraryDelete: "skillLibrary.delete",
  skillLibraryImport: "skillLibrary.import",
  mcpRuntimeList: "mcpRuntime.list",
  mcpRuntimeReconnect: "mcpRuntime.reconnect",
  mcpRuntimeAuthenticate: "mcpRuntime.authenticate",
  mcpOAuthList: "mcpOAuth.list",
  mcpOAuthBegin: "mcpOAuth.begin",
  mcpOAuthComplete: "mcpOAuth.complete",
  mcpOAuthSignOut: "mcpOAuth.signOut",
  workflowsSubscribe: "workflows.subscribe",
  workflowsCounts: "workflows.counts",
  workflowsGet: "workflows.get",
  workflowsAbout: "workflows.about",
  workflowsAnswer: "workflows.answer",
  workflowsResume: "workflows.resume",
  workflowsCancel: "workflows.cancel",
  workflowsGetDefinition: "workflows.getDefinition",
  workflowsSaveDefinition: "workflows.saveDefinition",
  workflowsDeleteDefinition: "workflows.deleteDefinition",
  scheduledTasksList: "scheduledTasks.list",
  scheduledTasksSubscribe: "scheduledTasks.subscribe",
  scheduledTasksUpsert: "scheduledTasks.upsert",
  scheduledTasksSetEnabled: "scheduledTasks.setEnabled",
  scheduledTasksDelete: "scheduledTasks.delete",
  scheduledTasksRunNow: "scheduledTasks.runNow",

  // Server meta
  serverProbe: "server.probe",
  serverGetConfig: "server.getConfig",
  serverRefreshProviders: "server.refreshProviders",
  serverGetProviderWorkspaceCatalog: "server.getProviderWorkspaceCatalog",
  serverUpdateProvider: "server.updateProvider",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverRemoveKeybinding: "server.removeKeybinding",
  serverGetSettings: "server.getSettings",
  serverGetDatabaseStorage: "server.getDatabaseStorage",
  serverRunStorageCleanup: "server.runStorageCleanup",
  serverGetStorageCleanupReport: "server.getStorageCleanupReport",
  serverUpdateSettings: "server.updateSettings",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  serverGetTraceDiagnostics: "server.getTraceDiagnostics",
  serverGetProcessDiagnostics: "server.getProcessDiagnostics",
  serverGetProcessResourceHistory: "server.getProcessResourceHistory",
  serverGetResourceTelemetryHistory: "server.getResourceTelemetryHistory",
  serverRetryResourceTelemetry: "server.retryResourceTelemetry",
  serverSignalProcess: "server.signalProcess",
  serverReportClientActivity: "server.reportClientActivity",
  serverReportHostPowerState: "server.reportHostPowerState",
  serverGetBackgroundPolicy: "server.getBackgroundPolicy",

  // Source control methods
  sourceControlLookupRepository: "sourceControl.lookupRepository",
  sourceControlCloneRepository: "sourceControl.cloneRepository",
  sourceControlPublishRepository: "sourceControl.publishRepository",

  // Streaming subscriptions
  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeWorktreeSetup: "subscribeWorktreeSetup",
  worktreeSetupCancel: "worktreeSetup.cancel",
  subscribeTerminalEvents: "subscribeTerminalEvents",
  subscribeTerminalMetadata: "subscribeTerminalMetadata",
  subscribePreviewEvents: "subscribePreviewEvents",
  subscribeDiscoveredLocalServers: "subscribeDiscoveredLocalServers",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeAuthAccess: "subscribeAuthAccess",
  subscribeBackgroundPolicy: "subscribeBackgroundPolicy",
  subscribeResourceTelemetry: "subscribeResourceTelemetry",
} as const;

export const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

export const WsServerRemoveKeybindingRpc = Rpc.make(WS_METHODS.serverRemoveKeybinding, {
  payload: ServerRemoveKeybindingInput,
  success: ServerRemoveKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

export const WsServerProbeRpc = Rpc.make(WS_METHODS.serverProbe, {
  payload: Schema.Struct({}),
  success: Schema.Struct({}),
  error: EnvironmentAuthorizationError,
});

export const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfig,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsServerGetProviderWorkspaceCatalogRpc = Rpc.make(
  WS_METHODS.serverGetProviderWorkspaceCatalog,
  {
    payload: Schema.Struct({
      instanceId: ProviderInstanceId,
      cwd: Schema.String,
      // Account-scoped workspace models expire when the CLI reports a new catalog.
      providerCheckedAt: Schema.optionalKey(Schema.String),
      // The read-only composer's query key includes the visible selection.
      // Provider sessions resolve the persisted thread independently.
      skillOverrides: ThreadToolOverrides.fields.skills,
    }),
    success: ServerProviderWorkspaceCatalog,
    error: EnvironmentAuthorizationError,
  },
);

export const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    /**
     * When supplied, only refresh this specific provider instance. When
     * omitted, refresh all configured instances — the legacy `refresh()`
     * behaviour retained for transports that still dispatch untargeted
     * refreshes.
     */
    instanceId: Schema.optional(ProviderInstanceId),
  }),
  success: ServerProviderUpdatedPayload,
  error: EnvironmentAuthorizationError,
});

export const WsServerUpdateProviderRpc = Rpc.make(WS_METHODS.serverUpdateProvider, {
  payload: ServerProviderUpdateInput,
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([ServerProviderUpdateError, EnvironmentAuthorizationError]),
});

export const WsServerGetDatabaseStorageRpc = Rpc.make(WS_METHODS.serverGetDatabaseStorage, {
  payload: Schema.Struct({}),
  success: DatabaseStorageStatus,
  error: Schema.Union([DatabaseStorageError, EnvironmentAuthorizationError]),
});

export const WsServerRunStorageCleanupRpc = Rpc.make(WS_METHODS.serverRunStorageCleanup, {
  payload: Schema.Struct({}),
  success: StorageCleanupReport,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

/** Streams the latest cleanup report, then each new one. Null until the first sweep finishes. */
export const WsServerGetStorageCleanupReportRpc = Rpc.make(
  WS_METHODS.serverGetStorageCleanupReport,
  {
    payload: Schema.Struct({}),
    success: Schema.NullOr(StorageCleanupReport),
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

export const WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {
  payload: Schema.Struct({}),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: Schema.Struct({ patch: ServerSettingsPatch }),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsServerDiscoverSourceControlRpc = Rpc.make(WS_METHODS.serverDiscoverSourceControl, {
  payload: Schema.Struct({}),
  success: SourceControlDiscoveryResult,
  error: EnvironmentAuthorizationError,
});

export const WsServerGetTraceDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetTraceDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerTraceDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

export const WsServerGetProcessDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetProcessDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerProcessDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

export const WsServerGetProcessResourceHistoryRpc = Rpc.make(
  WS_METHODS.serverGetProcessResourceHistory,
  {
    payload: ServerProcessResourceHistoryInput,
    success: ServerProcessResourceHistoryResult,
    error: EnvironmentAuthorizationError,
  },
);

export const WsServerGetResourceTelemetryHistoryRpc = Rpc.make(
  WS_METHODS.serverGetResourceTelemetryHistory,
  {
    payload: ResourceTelemetryHistoryInput,
    success: ResourceTelemetryHistory,
    error: EnvironmentAuthorizationError,
  },
);

export const WsServerRetryResourceTelemetryRpc = Rpc.make(WS_METHODS.serverRetryResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetryRetryResult,
  error: EnvironmentAuthorizationError,
});

export const WsServerSignalProcessRpc = Rpc.make(WS_METHODS.serverSignalProcess, {
  payload: ServerSignalProcessInput,
  success: ServerSignalProcessResult,
  error: EnvironmentAuthorizationError,
});

export const WsServerReportClientActivityRpc = Rpc.make(WS_METHODS.serverReportClientActivity, {
  payload: ClientActivityReportInput,
  error: EnvironmentAuthorizationError,
});

export const WsServerReportHostPowerStateRpc = Rpc.make(WS_METHODS.serverReportHostPowerState, {
  payload: HostPowerSnapshot,
  error: EnvironmentAuthorizationError,
});

export const WsServerGetBackgroundPolicyRpc = Rpc.make(WS_METHODS.serverGetBackgroundPolicy, {
  payload: Schema.Struct({}),
  success: BackgroundPolicySnapshot,
  error: EnvironmentAuthorizationError,
});

export const WsSourceControlLookupRepositoryRpc = Rpc.make(
  WS_METHODS.sourceControlLookupRepository,
  {
    payload: SourceControlRepositoryLookupInput,
    success: SourceControlRepositoryInfo,
    error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
  },
);

export const WsSourceControlCloneRepositoryRpc = Rpc.make(WS_METHODS.sourceControlCloneRepository, {
  payload: SourceControlCloneRepositoryInput,
  success: SourceControlCloneRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

export const WsSourceControlPublishRepositoryRpc = Rpc.make(
  WS_METHODS.sourceControlPublishRepository,
  {
    payload: SourceControlPublishRepositoryInput,
    success: SourceControlPublishRepositoryResult,
    error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
  },
);

export const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: Schema.Union([ProjectSearchEntriesError, EnvironmentAuthorizationError]),
});

export const WsProjectsSearchContentsRpc = Rpc.make(WS_METHODS.projectsSearchContents, {
  payload: ProjectSearchContentsInput,
  success: ProjectSearchContentsResult,
  error: Schema.Union([ProjectSearchContentsError, EnvironmentAuthorizationError]),
});

export const WsProjectsListEntriesRpc = Rpc.make(WS_METHODS.projectsListEntries, {
  payload: ProjectListEntriesInput,
  success: ProjectListEntriesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

export const WsProjectsReadFileRpc = Rpc.make(WS_METHODS.projectsReadFile, {
  payload: ProjectReadFileInput,
  success: ProjectReadFileResult,
  error: Schema.Union([ProjectReadFileError, EnvironmentAuthorizationError]),
});

export const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: Schema.Union([ProjectWriteFileError, EnvironmentAuthorizationError]),
});

export const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: LaunchEditorInput,
  error: Schema.Union([ExternalLauncherError, EnvironmentAuthorizationError]),
});

export const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: Schema.Union([FilesystemBrowseError, EnvironmentAuthorizationError]),
});

export const WsWorkspaceListFoldersRpc = Rpc.make(WS_METHODS.workspaceListFolders, {
  payload: WorkspaceListFoldersInput,
  success: WorkspaceListFoldersResult,
  error: Schema.Union([WorkspaceFoldersError, EnvironmentAuthorizationError]),
});

export const WsWorkspaceAddTaskFolderRepositoryRpc = Rpc.make(
  WS_METHODS.workspaceAddTaskFolderRepository,
  {
    payload: WorkspaceAddTaskFolderRepositoryInput,
    success: TaskFolder,
    error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
  },
);

const WsProjectsEnsureScratchRpc = Rpc.make(WS_METHODS.projectsEnsureScratch, {
  payload: Schema.Struct({ threadId: Schema.optional(ThreadId) }),
  success: ProjectEnsureScratchResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsProjectsCreateNewRpc = Rpc.make(WS_METHODS.projectsCreateNew, {
  payload: ProjectCreateNewInput,
  success: ProjectCreateNewResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

export const WsAssetsPersistChatAttachmentsRpc = Rpc.make(WS_METHODS.assetsPersistChatAttachments, {
  payload: Schema.Struct({
    threadId: ThreadId,
    messageId: MessageId,
    attachments: Schema.Array(UploadChatAttachment).check(
      Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
    ),
  }),
  success: Schema.Struct({ attachments: Schema.Array(ChatAttachment) }),
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

export const WsAssetsCreateAttachmentUploadUrlRpc = Rpc.make(
  WS_METHODS.assetsCreateAttachmentUploadUrl,
  {
    payload: Schema.Struct({
      threadId: ThreadId,
      upload: AttachmentCreateUploadUrlInput,
    }),
    success: AttachmentCreateUploadUrlResult,
    error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
  },
);

export const WsAssetsCreateUrlRpc = Rpc.make(WS_METHODS.assetsCreateUrl, {
  payload: AssetCreateUrlInput,
  success: AssetCreateUrlResult,
  error: Schema.Union([AssetAccessError, EnvironmentAuthorizationError]),
});

export const WsSubscribeVcsStatusRpc = Rpc.make(WS_METHODS.subscribeVcsStatus, {
  payload: VcsStatusSubscriptionInput,
  success: VcsStatusStreamEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsSubscribeWorktreeSetupRpc = Rpc.make(WS_METHODS.subscribeWorktreeSetup, {
  payload: WorktreeSetupSubscribeInput,
  success: WorktreeSetupStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsWorktreeSetupCancelRpc = Rpc.make(WS_METHODS.worktreeSetupCancel, {
  payload: WorktreeSetupCancelInput,
  success: WorktreeSetupCancelResult,
  error: EnvironmentAuthorizationError,
});

export const WsVcsPullRpc = Rpc.make(WS_METHODS.vcsPull, {
  payload: VcsPullInput,
  success: VcsPullResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsRefreshStatusRpc = Rpc.make(WS_METHODS.vcsRefreshStatus, {
  payload: VcsStatusInput,
  success: VcsStatusResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

export const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsGitGetPullRequestStatsRpc = Rpc.make(WS_METHODS.gitGetPullRequestStats, {
  payload: GitGetPullRequestStatsInput,
  success: GitGetPullRequestStatsResult,
  error: Schema.Union([GitPullRequestWorkspaceError, EnvironmentAuthorizationError]),
});
const jiraRpcError = Schema.Union([Jira.JiraError, EnvironmentAuthorizationError]);
export const WsJiraConfigurationRpc = Rpc.make(WS_METHODS.jiraConfiguration, {
  payload: Schema.Struct({}),
  success: Jira.JiraConfiguration,
  error: jiraRpcError,
  stream: true,
});
export const WsJiraConfigureRpc = Rpc.make(WS_METHODS.jiraConfigure, {
  payload: Jira.JiraConfigureInput,
  success: Jira.JiraConfiguration,
  error: jiraRpcError,
});
export const WsJiraCatalogRpc = Rpc.make(WS_METHODS.jiraCatalog, {
  payload: Jira.JiraCatalogInput,
  success: Jira.JiraCatalog,
  error: jiraRpcError,
});
export const WsJiraListRpc = Rpc.make(WS_METHODS.jiraList, {
  payload: Jira.JiraListInput,
  success: Jira.JiraListResult,
  error: jiraRpcError,
});
export const WsJiraReadRpc = Rpc.make(WS_METHODS.jiraRead, {
  payload: Jira.JiraReadInput,
  success: Jira.JiraDetail,
  error: jiraRpcError,
});
export const WsJiraOptionsRpc = Rpc.make(WS_METHODS.jiraOptions, {
  payload: Jira.JiraOptionsInput,
  success: Jira.JiraOptions,
  error: jiraRpcError,
});
export const WsJiraCreateRpc = Rpc.make(WS_METHODS.jiraCreate, {
  payload: Jira.JiraCreateInput,
  success: Jira.JiraCreated,
  error: jiraRpcError,
});
export const WsJiraUpdateRpc = Rpc.make(WS_METHODS.jiraUpdate, {
  payload: Jira.JiraUpdateInput,
  success: Schema.Void,
  error: jiraRpcError,
});
export const WsJiraLinkRpc = Rpc.make(WS_METHODS.jiraLink, {
  payload: Jira.JiraLinkInput,
  success: Schema.Void,
  error: jiraRpcError,
});
export const WsGitListPullRequestsRpc = Rpc.make(WS_METHODS.gitListPullRequests, {
  payload: GitListPullRequestsInput,
  success: GitListPullRequestsResult,
  error: Schema.Union([GitPullRequestWorkspaceError, EnvironmentAuthorizationError]),
});
export const WsGitGetPullRequestDetailsRpc = Rpc.make(WS_METHODS.gitGetPullRequestDetails, {
  payload: GitGetPullRequestDetailsInput,
  success: GitGetPullRequestDetailsResult,
  error: Schema.Union([GitPullRequestWorkspaceError, EnvironmentAuthorizationError]),
});
export const WsPullRequestSubscribeRefreshesRpc = Rpc.make(
  WS_METHODS.pullRequestSubscribeRefreshes,
  {
    payload: Schema.Struct({}),
    success: Schema.Number,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

export const WsPullRequestThreadCommentsRpc = Rpc.make(WS_METHODS.pullRequestThreadComments, {
  payload: PullRequestThreadCommentsInput,
  success: PullRequestThreadCommentsResult,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestDiffFileContentsRpc = Rpc.make(WS_METHODS.pullRequestDiffFileContents, {
  payload: PullRequestDiffFileContentsInput,
  success: PullRequestDiffFileContentsResult,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestChecksRpc = Rpc.make(WS_METHODS.pullRequestChecks, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestChecks),
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestStackRpc = Rpc.make(WS_METHODS.pullRequestStack, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestStack),
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestRunActionRpc = Rpc.make(WS_METHODS.pullRequestRunAction, {
  payload: PullRequestActionInput,
  success: Schema.Void,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestUpdateRpc = Rpc.make(WS_METHODS.pullRequestUpdate, {
  payload: PullRequestUpdateInput,
  success: Schema.Void,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestCommentRpc = Rpc.make(WS_METHODS.pullRequestComment, {
  payload: PullRequestCommentInput,
  success: Schema.Void,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestUpdateCommentRpc = Rpc.make(WS_METHODS.pullRequestUpdateComment, {
  payload: PullRequestCommentUpdateInput,
  success: Schema.Void,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestSubmitReviewRpc = Rpc.make(WS_METHODS.pullRequestSubmitReview, {
  payload: PullRequestSubmitReviewInput,
  success: Schema.Void,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestReplyToThreadRpc = Rpc.make(WS_METHODS.pullRequestReplyToThread, {
  payload: PullRequestThreadReplyInput,
  success: Schema.Void,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestSetThreadResolutionRpc = Rpc.make(
  WS_METHODS.pullRequestSetThreadResolution,
  {
    payload: PullRequestThreadResolutionInput,
    success: Schema.Void,
    error: Schema.Union([
      PullRequestUnavailableError,
      PullRequestOperationError,
      EnvironmentAuthorizationError,
    ]),
  },
);

export const WsPullRequestSetReactionRpc = Rpc.make(WS_METHODS.pullRequestSetReaction, {
  payload: PullRequestReactionInput,
  success: Schema.Void,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestCompletionsRpc = Rpc.make(WS_METHODS.pullRequestCompletions, {
  payload: PullRequestCompletionInput,
  success: PullRequestCompletions,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestReviewerCandidatesRpc = Rpc.make(
  WS_METHODS.pullRequestReviewerCandidates,
  {
    payload: PullRequestRef,
    success: PullRequestReviewerCandidateList,
    error: Schema.Union([
      PullRequestUnavailableError,
      PullRequestOperationError,
      EnvironmentAuthorizationError,
    ]),
  },
);

export const WsPullRequestRequestReviewersRpc = Rpc.make(WS_METHODS.pullRequestRequestReviewers, {
  payload: PullRequestReviewerRequestInput,
  success: Schema.Void,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestLabelCandidatesRpc = Rpc.make(WS_METHODS.pullRequestLabelCandidates, {
  payload: PullRequestRef,
  success: PullRequestLabelCandidateList,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestSetLabelsRpc = Rpc.make(WS_METHODS.pullRequestSetLabels, {
  payload: PullRequestLabelChangeInput,
  success: Schema.Void,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsPullRequestFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestFilesViewed, {
  payload: PullRequestRef,
  success: PullRequestFilesViewedResult,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});
export const WsPullRequestSetFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestSetFilesViewed, {
  payload: PullRequestSetFilesViewedInput,
  success: Schema.Void,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});
export const WsPullRequestActivityRpc = Rpc.make(WS_METHODS.pullRequestActivity, {
  payload: PullRequestRef,
  success: PullRequestActivity,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});
export const WsPullRequestDetailRpc = Rpc.make(WS_METHODS.pullRequestDetail, {
  payload: PullRequestRef,
  success: PullRequestDetail,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});
export const WsPullRequestDiffRpc = Rpc.make(WS_METHODS.pullRequestDiff, {
  payload: PullRequestDiffInput,
  success: PullRequestDiffResult,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});
export const WsPullRequestInvalidateRpc = Rpc.make(WS_METHODS.pullRequestInvalidate, {
  payload: PullRequestInvalidateInput,
  success: Schema.Void,
  error: Schema.Union([
    PullRequestUnavailableError,
    PullRequestOperationError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

export const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

export const WsVcsListRefsRpc = Rpc.make(WS_METHODS.vcsListRefs, {
  payload: VcsListRefsInput,
  success: VcsListRefsResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsCreateWorktreeRpc = Rpc.make(WS_METHODS.vcsCreateWorktree, {
  payload: VcsCreateWorktreeInput,
  success: VcsCreateWorktreeResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsRemoveWorktreeRpc = Rpc.make(WS_METHODS.vcsRemoveWorktree, {
  payload: VcsRemoveWorktreeInput,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsCreateRefRpc = Rpc.make(WS_METHODS.vcsCreateRef, {
  payload: VcsCreateRefInput,
  success: VcsCreateRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsSwitchRefRpc = Rpc.make(WS_METHODS.vcsSwitchRef, {
  payload: VcsSwitchRefInput,
  success: VcsSwitchRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsInitRpc = Rpc.make(WS_METHODS.vcsInit, {
  payload: VcsInitInput,
  error: Schema.Union([VcsError, EnvironmentAuthorizationError]),
});

/**
 * Ephemeral live diff preview for compact surfaces.
 * Not the persisted T3 Review model. Future review sessions should use
 * review.open* + review.getSnapshot.
 */
export const WsReviewGetDiffPreviewRpc = Rpc.make(WS_METHODS.reviewGetDiffPreview, {
  payload: ReviewDiffPreviewInput,
  success: ReviewDiffPreviewResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

export const WsReviewGetDiffFileContentsRpc = Rpc.make(WS_METHODS.reviewGetDiffFileContents, {
  payload: ReviewDiffFileContentsInput,
  success: ReviewDiffFileContentsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

export const WsReviewSetFilesStagedRpc = Rpc.make(WS_METHODS.reviewSetFilesStaged, {
  payload: ReviewSetFilesStagedInput,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

export const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsTerminalAttachRpc = Rpc.make(WS_METHODS.terminalAttach, {
  payload: TerminalAttachInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsTerminalRestartRpc = Rpc.make(WS_METHODS.terminalRestart, {
  payload: TerminalRestartInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsTerminalCloseSelectedRpc = Rpc.make(WS_METHODS.terminalCloseSelected, {
  payload: TerminalCloseSelectedInput,
  success: TerminalCloseSelectedResult,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsPreviewOpenRpc = Rpc.make(WS_METHODS.previewOpen, {
  payload: PreviewOpenInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

export const WsPreviewResizeRpc = Rpc.make(WS_METHODS.previewResize, {
  payload: PreviewResizeInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

export const WsPreviewCloseRpc = Rpc.make(WS_METHODS.previewClose, {
  payload: PreviewCloseInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

export const WsPreviewAdjustRpc = Rpc.make(WS_METHODS.previewAdjust, {
  payload: PreviewAdjustInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

export const WsPreviewClearProfileRpc = Rpc.make(WS_METHODS.previewClearProfile, {
  payload: PreviewClearProfileInput,
  error: Schema.Union([PreviewClearProfileError, EnvironmentAuthorizationError]),
});

export const WsPreviewReportProfilesRpc = Rpc.make(WS_METHODS.previewReportProfiles, {
  payload: PreviewReportProfilesInput,
  error: EnvironmentAuthorizationError,
});

export const WsPreviewReportShownTabsRpc = Rpc.make(WS_METHODS.previewReportShownTabs, {
  payload: PreviewReportShownTabsInput,
  error: EnvironmentAuthorizationError,
});

export const WsPreviewStopLocalServerRpc = Rpc.make(WS_METHODS.previewStopLocalServer, {
  payload: PreviewStopLocalServerInput,
  error: Schema.Union([PreviewStopLocalServerError, EnvironmentAuthorizationError]),
});

export const WsPreviewListRpc = Rpc.make(WS_METHODS.previewList, {
  payload: PreviewListInput,
  success: PreviewListResult,
  error: EnvironmentAuthorizationError,
});

export const WsPreviewReportStatusRpc = Rpc.make(WS_METHODS.previewReportStatus, {
  payload: PreviewReportStatusInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

export const WsSubscribePreviewEventsRpc = Rpc.make(WS_METHODS.subscribePreviewEvents, {
  payload: Schema.Struct({}),
  success: PreviewEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeDiscoveredLocalServersRpc = Rpc.make(
  WS_METHODS.subscribeDiscoveredLocalServers,
  {
    payload: Schema.Struct({
      configuredUrls: Schema.optional(ConfiguredLocalServerUrls),
    }),
    success: DiscoveredLocalServerList,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

export const WsOrchestrationV2DispatchCommandRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
  {
    payload: OrchestrationV2RpcSchemas.dispatchCommand.input,
    success: OrchestrationV2RpcSchemas.dispatchCommand.output,
    error: Schema.Union([OrchestrationV2DispatchCommandError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationV2GetTurnDiffRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnDiff, {
  payload: OrchestrationV2RpcSchemas.getTurnDiff.input,
  success: OrchestrationV2RpcSchemas.getTurnDiff.output,
  error: Schema.Union([OrchestrationGetTurnDiffError, EnvironmentAuthorizationError]),
});

export const WsOrchestrationV2GetFullThreadDiffRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
  {
    payload: OrchestrationV2RpcSchemas.getFullThreadDiff.input,
    success: OrchestrationV2RpcSchemas.getFullThreadDiff.output,
    error: Schema.Union([OrchestrationGetFullThreadDiffError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationV2SearchThreadsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.searchThreads,
  {
    payload: OrchestrationV2SearchThreadsInput,
    success: OrchestrationV2SearchThreadsResult,
    error: Schema.Union([OrchestrationSearchThreadsError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationV2GetArchivedShellSnapshotRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
  {
    payload: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.input,
    success: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationV2GetThreadFamilyRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadFamily,
  {
    payload: OrchestrationV2RpcSchemas.getThreadFamily.input,
    success: OrchestrationV2RpcSchemas.getThreadFamily.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationV2GetWorktreeThreadIdsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds,
  {
    payload: OrchestrationV2RpcSchemas.getWorktreeThreadIds.input,
    success: OrchestrationV2RpcSchemas.getWorktreeThreadIds.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationV2GetOlderSettledThreadsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
  {
    payload: OrchestrationV2RpcSchemas.getOlderSettledThreads.input,
    success: OrchestrationV2RpcSchemas.getOlderSettledThreads.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationV2GetThreadProjectionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  {
    payload: OrchestrationV2RpcSchemas.getThreadProjection.input,
    success: OrchestrationV2RpcSchemas.getThreadProjection.output,
    error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationV2GetWorkflowScriptRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorkflowScript,
  {
    payload: OrchestrationV2RpcSchemas.getWorkflowScript.input,
    success: OrchestrationV2RpcSchemas.getWorkflowScript.output,
    error: Schema.Union([OrchestrationGetWorkflowScriptError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationV2StopWorkflowRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.stopWorkflow, {
  payload: OrchestrationV2RpcSchemas.stopWorkflow.input,
  success: OrchestrationV2RpcSchemas.stopWorkflow.output,
  error: Schema.Union([OrchestrationV2StopWorkflowError, EnvironmentAuthorizationError]),
});

export const WsOrchestrationV2GetTurnItemRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnItem, {
  payload: OrchestrationV2RpcSchemas.getTurnItem.input,
  success: OrchestrationV2RpcSchemas.getTurnItem.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
});

export const WsOrchestrationV2LaunchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.launchThread, {
  payload: OrchestrationV2RpcSchemas.launchThread.input,
  success: OrchestrationV2RpcSchemas.launchThread.output,
  error: Schema.Union([OrchestrationV2ThreadLaunchError, EnvironmentAuthorizationError]),
});

export const WsOrchestrationV2SubscribeArchivedShellRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeArchivedShell,
  {
    payload: OrchestrationV2RpcSchemas.subscribeArchivedShell.input,
    success: OrchestrationV2RpcSchemas.subscribeArchivedShell.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

export const WsOrchestrationV2SubscribeShellRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeShell,
  {
    payload: OrchestrationV2RpcSchemas.subscribeShell.input,
    success: OrchestrationV2RpcSchemas.subscribeShell.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

export const WsOrchestrationV2SubscribeThreadRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeThread,
  {
    payload: OrchestrationV2RpcSchemas.subscribeThread.input,
    success: OrchestrationV2RpcSchemas.subscribeThread.output,
    error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

export const WsOrchestrationGetThreadSearchContextRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getThreadSearchContext,
  {
    payload: OrchestrationV2GetThreadSearchContextInput,
    success: OrchestrationV2ThreadBoundedSnapshot,
    error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationSearchThreadMessagesRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.searchThreadMessages,
  {
    payload: OrchestrationV2SearchThreadMessagesInput,
    success: OrchestrationV2SearchThreadMessagesResult,
    error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
  },
);

export const WsProjectsMutateRpc = Rpc.make("projects.mutate", {
  payload: ProjectMutation,
  success: Project,
  error: Schema.Union([ProjectMutationError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2SubscribeCommandOutputRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
  {
    payload: OrchestrationV2RpcSchemas.subscribeCommandOutput.input,
    success: OrchestrationV2RpcSchemas.subscribeCommandOutput.output,
    error: Schema.Union([OrchestrationV2CommandOutputError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

export const WsSubscribeTerminalEventsRpc = Rpc.make(WS_METHODS.subscribeTerminalEvents, {
  payload: Schema.Struct({}),
  success: TerminalEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeTerminalMetadataRpc = Rpc.make(WS_METHODS.subscribeTerminalMetadata, {
  payload: Schema.Struct({}),
  success: TerminalMetadataStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({}),
  success: ServerConfigStreamEvent,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeAuthAccessRpc = Rpc.make(WS_METHODS.subscribeAuthAccess, {
  payload: Schema.Struct({}),
  success: AuthAccessStreamEvent,
  error: Schema.Union([AuthAccessStreamError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsSubscribeBackgroundPolicyRpc = Rpc.make(WS_METHODS.subscribeBackgroundPolicy, {
  payload: Schema.Struct({}),
  success: BackgroundPolicySnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeResourceTelemetryRpc = Rpc.make(WS_METHODS.subscribeResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetrySnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSecretsAnswerRequestRpc = Rpc.make(WS_METHODS.secretsAnswerRequest, {
  payload: SecretRequestAnswerInput,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsSubscribeRpc = Rpc.make(WS_METHODS.workflowsSubscribe, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowRunsUpdate,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsCountsRpc = Rpc.make(WS_METHODS.workflowsCounts, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowCounts,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsGetRpc = Rpc.make(WS_METHODS.workflowsGet, {
  payload: WorkflowRunGetInput,
  success: WorkflowRunDetail,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAboutRpc = Rpc.make(WS_METHODS.workflowsAbout, {
  payload: WorkflowRunsAboutInput,
  success: WorkflowRunsAbout,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAnswerRpc = Rpc.make(WS_METHODS.workflowsAnswer, {
  payload: WorkflowAnswerInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsResumeRpc = Rpc.make(WS_METHODS.workflowsResume, {
  payload: WorkflowRunResumeInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsCancelRpc = Rpc.make(WS_METHODS.workflowsCancel, {
  payload: WorkflowRunCancelInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsGetDefinitionRpc = Rpc.make(WS_METHODS.workflowsGetDefinition, {
  payload: WorkflowDefinitionGetInput,
  success: WorkflowDefinitionFiles,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsSaveDefinitionRpc = Rpc.make(WS_METHODS.workflowsSaveDefinition, {
  payload: WorkflowDefinitionSaveInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsDeleteDefinitionRpc = Rpc.make(WS_METHODS.workflowsDeleteDefinition, {
  payload: WorkflowDefinitionDeleteInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsScheduledTasksListRpc = Rpc.make(WS_METHODS.scheduledTasksList, {
  payload: ScheduledTaskListInput,
  success: ScheduledTaskListResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsToolsProjectScopesListRpc = Rpc.make(WS_METHODS.toolsProjectScopesList, {
  payload: ToolsProjectScopesInput,
  success: ToolsProjectScopesResult,
  error: Schema.Union([ToolsScopeError, EnvironmentAuthorizationError]),
});

const WsSkillLibraryListRpc = Rpc.make(WS_METHODS.skillLibraryList, {
  payload: Schema.Struct({}),
  success: SkillLibraryListResult,
  error: Schema.Union([SkillLibraryError, EnvironmentAuthorizationError]),
});

const WsMcpRuntimeListRpc = Rpc.make(WS_METHODS.mcpRuntimeList, {
  payload: ListMcpRuntimeStatusesInput,
  success: ListMcpRuntimeStatusesResult,
  error: Schema.Union([McpRuntimeError, EnvironmentAuthorizationError]),
});

const WsMcpRuntimeReconnectRpc = Rpc.make(WS_METHODS.mcpRuntimeReconnect, {
  payload: McpRuntimeOperationInput,
  error: Schema.Union([McpRuntimeError, EnvironmentAuthorizationError]),
});

const WsMcpRuntimeAuthenticateRpc = Rpc.make(WS_METHODS.mcpRuntimeAuthenticate, {
  payload: McpRuntimeOperationInput,
  success: McpRuntimeAuthenticateResult,
  error: Schema.Union([McpRuntimeError, EnvironmentAuthorizationError]),
});

const WsMcpOAuthListRpc = Rpc.make(WS_METHODS.mcpOAuthList, {
  payload: ListMcpRuntimeStatusesInput,
  success: ListMcpOAuthStatusesResult,
  error: Schema.Union([McpRuntimeError, EnvironmentAuthorizationError]),
});

const WsMcpOAuthBeginRpc = Rpc.make(WS_METHODS.mcpOAuthBegin, {
  payload: McpOAuthBeginInput,
  success: McpOAuthBeginResult,
  error: Schema.Union([McpRuntimeError, EnvironmentAuthorizationError]),
});

const WsMcpOAuthCompleteRpc = Rpc.make(WS_METHODS.mcpOAuthComplete, {
  payload: McpOAuthCompleteInput,
  error: Schema.Union([McpRuntimeError, EnvironmentAuthorizationError]),
});

const WsMcpOAuthSignOutRpc = Rpc.make(WS_METHODS.mcpOAuthSignOut, {
  payload: McpOAuthServerInput,
  error: Schema.Union([McpRuntimeError, EnvironmentAuthorizationError]),
});

const WsSkillLibraryReadRpc = Rpc.make(WS_METHODS.skillLibraryRead, {
  payload: SkillLibraryReadInput,
  success: SkillLibraryDetail,
  error: Schema.Union([SkillLibraryError, EnvironmentAuthorizationError]),
});

const WsSkillLibraryReadSourceRpc = Rpc.make(WS_METHODS.skillLibraryReadSource, {
  payload: SkillLibrarySourceReadInput,
  success: SkillLibrarySourceDetail,
  error: Schema.Union([SkillLibraryError, EnvironmentAuthorizationError]),
});

const WsSkillLibraryUpsertRpc = Rpc.make(WS_METHODS.skillLibraryUpsert, {
  payload: SkillLibraryUpsertInput,
  success: SkillLibraryDetail,
  error: Schema.Union([SkillLibraryError, EnvironmentAuthorizationError]),
});

const WsSkillLibraryDeleteRpc = Rpc.make(WS_METHODS.skillLibraryDelete, {
  payload: SkillLibraryReadInput,
  error: Schema.Union([SkillLibraryError, EnvironmentAuthorizationError]),
});

const WsSkillLibraryImportRpc = Rpc.make(WS_METHODS.skillLibraryImport, {
  payload: SkillLibraryImportInput,
  success: SkillLibraryDetail,
  error: Schema.Union([SkillLibraryError, EnvironmentAuthorizationError]),
});

/** Streams the full scheduled-task list: one snapshot on subscribe, then a fresh list after every change. */
const WsScheduledTasksSubscribeRpc = Rpc.make(WS_METHODS.scheduledTasksSubscribe, {
  payload: ScheduledTaskListInput,
  success: ScheduledTaskListResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsScheduledTasksUpsertRpc = Rpc.make(WS_METHODS.scheduledTasksUpsert, {
  payload: ScheduledTaskUpsertInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksSetEnabledRpc = Rpc.make(WS_METHODS.scheduledTasksSetEnabled, {
  payload: ScheduledTaskSetEnabledInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksDeleteRpc = Rpc.make(WS_METHODS.scheduledTasksDelete, {
  payload: ScheduledTaskDeleteInput,
  success: ScheduledTaskDeleteResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRunNowRpc = Rpc.make(WS_METHODS.scheduledTasksRunNow, {
  payload: ScheduledTaskRunNowInput,
  success: ScheduledTaskRunNowResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

export const WsRpcGroup = RpcGroup.make(
  WsSecretsAnswerRequestRpc,
  WsMcpRuntimeListRpc,
  WsMcpRuntimeReconnectRpc,
  WsMcpRuntimeAuthenticateRpc,
  WsMcpOAuthListRpc,
  WsMcpOAuthBeginRpc,
  WsMcpOAuthCompleteRpc,
  WsMcpOAuthSignOutRpc,
  WsToolsProjectScopesListRpc,
  WsSkillLibraryListRpc,
  WsSkillLibraryReadRpc,
  WsSkillLibraryReadSourceRpc,
  WsSkillLibraryUpsertRpc,
  WsSkillLibraryDeleteRpc,
  WsSkillLibraryImportRpc,
  WsWorkflowsSubscribeRpc,
  WsWorkflowsCountsRpc,
  WsWorkflowsGetRpc,
  WsWorkflowsAboutRpc,
  WsWorkflowsAnswerRpc,
  WsWorkflowsResumeRpc,
  WsWorkflowsCancelRpc,
  WsWorkflowsGetDefinitionRpc,
  WsWorkflowsSaveDefinitionRpc,
  WsWorkflowsDeleteDefinitionRpc,
  WsScheduledTasksListRpc,
  WsScheduledTasksSubscribeRpc,
  WsScheduledTasksUpsertRpc,
  WsScheduledTasksSetEnabledRpc,
  WsScheduledTasksDeleteRpc,
  WsScheduledTasksRunNowRpc,

  WsServerProbeRpc,
  WsServerGetConfigRpc,
  WsServerRefreshProvidersRpc,
  WsServerGetProviderWorkspaceCatalogRpc,
  WsServerUpdateProviderRpc,
  WsServerUpsertKeybindingRpc,
  WsServerRemoveKeybindingRpc,
  WsServerGetSettingsRpc,
  WsServerGetDatabaseStorageRpc,
  WsServerRunStorageCleanupRpc,
  WsServerGetStorageCleanupReportRpc,
  WsServerUpdateSettingsRpc,
  WsServerDiscoverSourceControlRpc,
  WsServerGetTraceDiagnosticsRpc,
  WsServerGetProcessDiagnosticsRpc,
  WsServerGetProcessResourceHistoryRpc,
  WsServerGetResourceTelemetryHistoryRpc,
  WsServerRetryResourceTelemetryRpc,
  WsServerSignalProcessRpc,
  WsServerReportClientActivityRpc,
  WsServerReportHostPowerStateRpc,
  WsServerGetBackgroundPolicyRpc,
  WsSourceControlLookupRepositoryRpc,
  WsSourceControlCloneRepositoryRpc,
  WsSourceControlPublishRepositoryRpc,
  WsProjectsListEntriesRpc,
  WsProjectsReadFileRpc,
  WsProjectsSearchContentsRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsEnsureScratchRpc,
  WsProjectsCreateNewRpc,
  WsProjectsWriteFileRpc,
  WsShellOpenInEditorRpc,
  WsFilesystemBrowseRpc,
  WsWorkspaceListFoldersRpc,
  WsWorkspaceAddTaskFolderRepositoryRpc,
  WsAssetsCreateUrlRpc,
  WsAssetsCreateAttachmentUploadUrlRpc,
  WsAssetsPersistChatAttachmentsRpc,
  WsSubscribeVcsStatusRpc,
  WsSubscribeWorktreeSetupRpc,
  WsWorktreeSetupCancelRpc,
  WsVcsPullRpc,
  WsVcsRefreshStatusRpc,
  WsGitRunStackedActionRpc,
  WsGitGetPullRequestStatsRpc,
  WsJiraConfigurationRpc,
  WsJiraConfigureRpc,
  WsJiraCatalogRpc,
  WsJiraListRpc,
  WsJiraReadRpc,
  WsJiraOptionsRpc,
  WsJiraCreateRpc,
  WsJiraUpdateRpc,
  WsJiraLinkRpc,
  WsGitListPullRequestsRpc,
  WsGitGetPullRequestDetailsRpc,
  WsPullRequestSubscribeRefreshesRpc,
  WsPullRequestThreadCommentsRpc,
  WsPullRequestDiffFileContentsRpc,
  WsPullRequestChecksRpc,
  WsPullRequestStackRpc,
  WsPullRequestRunActionRpc,
  WsPullRequestUpdateRpc,
  WsPullRequestCommentRpc,
  WsPullRequestUpdateCommentRpc,
  WsPullRequestSubmitReviewRpc,
  WsPullRequestReplyToThreadRpc,
  WsPullRequestSetThreadResolutionRpc,
  WsPullRequestSetReactionRpc,
  WsPullRequestCompletionsRpc,
  WsPullRequestReviewerCandidatesRpc,
  WsPullRequestRequestReviewersRpc,
  WsPullRequestLabelCandidatesRpc,
  WsPullRequestSetLabelsRpc,
  WsPullRequestFilesViewedRpc,
  WsPullRequestSetFilesViewedRpc,
  WsPullRequestActivityRpc,
  WsPullRequestDetailRpc,
  WsPullRequestDiffRpc,
  WsPullRequestInvalidateRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsVcsListRefsRpc,
  WsVcsCreateWorktreeRpc,
  WsVcsRemoveWorktreeRpc,
  WsVcsCreateRefRpc,
  WsVcsSwitchRefRpc,
  WsVcsInitRpc,
  WsReviewGetDiffPreviewRpc,
  WsReviewGetDiffFileContentsRpc,
  WsReviewSetFilesStagedRpc,
  WsTerminalOpenRpc,
  WsTerminalAttachRpc,
  WsTerminalWriteRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalRestartRpc,
  WsTerminalCloseRpc,
  WsTerminalCloseSelectedRpc,
  WsSubscribeTerminalEventsRpc,
  WsSubscribeTerminalMetadataRpc,
  WsPreviewOpenRpc,
  WsPreviewResizeRpc,
  WsPreviewCloseRpc,
  WsPreviewListRpc,
  WsPreviewAdjustRpc,
  WsPreviewClearProfileRpc,
  WsPreviewReportProfilesRpc,
  WsPreviewReportShownTabsRpc,
  WsPreviewStopLocalServerRpc,
  WsPreviewReportStatusRpc,
  WsSubscribePreviewEventsRpc,
  WsSubscribeDiscoveredLocalServersRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeAuthAccessRpc,
  WsSubscribeBackgroundPolicyRpc,
  WsSubscribeResourceTelemetryRpc,
  WsOrchestrationV2DispatchCommandRpc,
  WsOrchestrationV2GetWorkflowScriptRpc,
  WsOrchestrationV2StopWorkflowRpc,
  WsOrchestrationV2GetTurnItemRpc,
  WsOrchestrationV2GetTurnDiffRpc,
  WsOrchestrationV2GetFullThreadDiffRpc,
  WsOrchestrationV2SearchThreadsRpc,
  WsOrchestrationSearchThreadMessagesRpc,
  WsOrchestrationGetThreadSearchContextRpc,
  WsOrchestrationV2GetArchivedShellSnapshotRpc,
  WsOrchestrationV2GetThreadFamilyRpc,
  WsOrchestrationV2GetWorktreeThreadIdsRpc,
  WsOrchestrationV2GetOlderSettledThreadsRpc,
  WsOrchestrationV2SubscribeShellRpc,
  WsOrchestrationV2SubscribeThreadRpc,
  WsOrchestrationV2SubscribeCommandOutputRpc,
  WsOrchestrationV2GetThreadProjectionRpc,
  WsOrchestrationV2LaunchThreadRpc,
  WsOrchestrationV2SubscribeArchivedShellRpc,
  WsProjectsMutateRpc,
);

export const OrchestrationV2RpcGroup = RpcGroup.make(
  WsOrchestrationV2DispatchCommandRpc,
  WsOrchestrationV2GetWorkflowScriptRpc,
  WsOrchestrationV2StopWorkflowRpc,
  WsOrchestrationV2GetTurnItemRpc,
  WsOrchestrationV2GetTurnDiffRpc,
  WsOrchestrationV2GetFullThreadDiffRpc,
  WsOrchestrationV2SearchThreadsRpc,
  WsOrchestrationV2GetArchivedShellSnapshotRpc,
  WsOrchestrationV2GetThreadFamilyRpc,
  WsOrchestrationV2GetWorktreeThreadIdsRpc,
  WsOrchestrationV2GetOlderSettledThreadsRpc,
  WsOrchestrationV2GetThreadProjectionRpc,
  WsOrchestrationV2LaunchThreadRpc,
  WsOrchestrationV2SubscribeArchivedShellRpc,
  WsOrchestrationV2SubscribeShellRpc,
  WsOrchestrationV2SubscribeThreadRpc,
  WsOrchestrationV2SubscribeCommandOutputRpc,
  WsProjectsMutateRpc,
);
