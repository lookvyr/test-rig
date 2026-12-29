import * as Digest from "effect/crypto/Digest";
import { McpAttachmentInput } from "../attachment/input.ts";
import {
  NonNegativeInt,
  ModelSelection,
  TrimmedNonEmptyString,
  ThreadId,
  RunId,
  OrchestrationV2RunStatus,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  OfferedRuntimeMode,
  ProviderInteractionMode,
  Project,
  ProjectCreatePayload,
  ProjectUpdatePayload,
  ProjectId,
  OrchestratorMcpFailure,
  OrchestratorMcpClientRequestId,
  OrchestratorMcpModelSelection,
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  WorkspaceFolder,
} from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import * as ServerConfig from "../../../config.ts";
import * as ProviderRegistry from "../../../provider/Services/ProviderRegistry.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SourceControlRepositoryService from "../../../sourceControl/SourceControlRepositoryService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as Settings from "../../../serverSettings.ts";
import * as WorkspaceFolders from "../../../workspace/WorkspaceFolders.ts";

const shared = {
  success: Project,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    SecureRandom.SecureRandom,
    Digest.Digest,
    Settings.ServerSettingsService,
  ],
};
const ProjectListTool = Tool.make("t3_project_list", {
  ...shared,
  description: "List projects. Pages can shift.",
  parameters: Schema.Struct({
    cursor: Schema.optional(NonNegativeInt),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  success: Schema.Struct({
    projects: Schema.Array(Project),
    nextCursor: Schema.NullOr(NonNegativeInt),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const ProjectReadTool = Tool.make("t3_project_read", {
  ...shared,
  description:
    "Read one project: workspace, the actions it uses, and the repositories and folders it covers.",
  parameters: Schema.Struct({ projectId: ProjectId }),
  success: Schema.Struct({
    ...Project.fields,
    folders: Schema.optional(
      Schema.Array(WorkspaceFolder).annotate({
        description:
          "Repositories inside the project folder and folders added to it. A worktree thread can take a repository's path in workspaceStrategy.repositories.",
      }),
    ),
  }),
  dependencies: [...shared.dependencies, WorkspaceFolders.WorkspaceFolders],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const ProjectCreateTool = Tool.make("t3_project_create", {
  ...shared,
  description:
    "Register a project folder. `createWorkspaceRootIfMissing` creates it; a registered folder is rejected. No `workspaceRoot`: makes a git repo from `title` with README, icon, first commit (`commitError` on failure; project still exists). Clone first with `t3_project_clone` if needed.",
  parameters: Schema.Struct({
    ...ProjectCreatePayload.fields,
    defaultModelSelection: Schema.optional(Schema.NullOr(OrchestratorMcpModelSelection)),
    workspaceRoot: Schema.optional(ProjectCreatePayload.fields.workspaceRoot),
  }),
  success: Schema.Struct({ ...Project.fields, commitError: Schema.optional(Schema.String) }),
  dependencies: [...shared.dependencies, ManagedProjectFolders.ManagedProjectFolders],
}).annotate(Tool.Destructive, true);
const ProjectUpdateTool = Tool.make("t3_project_update", {
  ...shared,
  description:
    "Update one project's settings, pin or archive it, or change its extra folders. Omitted fields are unchanged.",
  parameters: Schema.Struct({
    projectId: ProjectId,
    ...ProjectUpdatePayload.fields,
    defaultModelSelection: Schema.optional(Schema.NullOr(OrchestratorMcpModelSelection)),
  }),
}).annotate(Tool.Destructive, true);
const ProjectDeleteTool = Tool.make("t3_project_delete", {
  ...shared,
  description:
    "Delete a project only on explicit user request. Nonempty projects need `force: true`. Files stay on disk. Scratch cannot be deleted here.",
  dependencies: [...shared.dependencies, ManagedProjectFolders.ManagedProjectFolders],
  parameters: Schema.Struct({ projectId: ProjectId, force: Schema.optionalKey(Schema.Boolean) }),
}).annotate(Tool.Destructive, true);
const ProjectCloneTool = Tool.make("t3_project_clone", {
  ...shared,
  description:
    "Clone a repository (`destinationPath` new or empty). Register after with `t3_project_create`.",
  parameters: SourceControlCloneRepositoryInput,
  success: SourceControlCloneRepositoryResult,
  dependencies: [
    ...shared.dependencies,
    SourceControlRepositoryService.SourceControlRepositoryService,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);
// Only the tool can omit a base. Resolve it before a launch enters the queue.
const [rootWorkspace, existingWorktree, newWorktree] =
  OrchestrationV2ThreadLaunchWorkspaceStrategy.members;
export const LaunchWorkspace = Schema.Union([
  rootWorkspace,
  existingWorktree,
  Schema.Struct({ ...newWorktree.fields, baseRef: Schema.optional(TrimmedNonEmptyString) }),
]);

const ThreadLaunchTool = Tool.make("t3_thread_launch", {
  ...shared,
  description:
    'Create an independent top-level thread. For a child use delegate_task. Omit projectId, modelSelection and modes to inherit them. Omit workspaceStrategy to run at the project root. Set scratch:true for a separate Scratch folder. To stack on a local commit use workspaceStrategy:{type:"worktree",baseRef:"parent-branch",branch:"new-branch",startFromOrigin:false}. To reuse a checkout use {type:"existing_worktree",worktreePath:"/absolute/path"}. Use this binding instead of creating a worktree in the shell. Put the task in message, with optional pending uploads. Keep the same clientRequestId to retry a lost reply, or find it via t3_thread_list (include allProjects:true for Scratch or another project). A fresh key or no key starts another thread. Use t3_thread_read or t3_thread_wait to follow progress. Requires an auto or full-access caller outside Plan mode. Omit runtimeMode to inherit yours, and set full-access only when the user asks.',
  parameters: Schema.Struct({
    clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
    notifyOnCompletion: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Queue a status message to this caller when the first run and its delegates finish. Best effort for 24 hours. A restart can drop the notice.",
      }),
    ),
    reviewPullRequest: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description:
          "Dedicated review of this GitHub pull request URL. The thread can settle when that PR merges. Include the review instructions in message.",
      }),
    ),
    generateTitle: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Generate a title from the initial message or attachments. The first line of title is the fallback.",
      }),
    ),
    projectId: Schema.optional(ProjectId),
    scratch: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "No project: a new Scratch folder. Not with `projectId` or `workspaceStrategy`.",
      }),
    ),
    title: TrimmedNonEmptyString,
    modelSelection: Schema.optional(
      OrchestratorMcpModelSelection.annotate({
        description:
          "Use an instanceId, model and optional options from orchestrator_capabilities. Fast mode requires explicit opt-in for each thread.",
      }),
    ),
    runtimeMode: Schema.optional(OfferedRuntimeMode),
    interactionMode: Schema.optional(ProviderInteractionMode),
    workspaceStrategy: Schema.optional(
      LaunchWorkspace.annotate({
        description:
          "Choose where this thread runs before starting its agent: worktree creates a checkout from baseRef (default remote default branch, then local HEAD). Omit startFromOrigin to follow project settings. existing_worktree requires a registered absolute Git worktree path. root uses the project checkout. Omitted means root, not the caller's worktree. For a PR stack use the parent branch as baseRef and startFromOrigin:false. Uncommitted changes are not copied.",
      }),
    ),
    outputSchema: Schema.optional(
      Schema.Record(Schema.String, Schema.Json).annotate({
        description: "As in `t3_thread_send`. Needs `message`.",
      }),
    ),
    message: Schema.optional(
      Schema.String.check(Schema.isMaxLength(120000)).annotate({
        description: "First prompt. Omit it and `attachments` for idle.",
      }),
    ),
    attachments: Schema.optional(Schema.Array(McpAttachmentInput).check(Schema.isMaxLength(8))),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    link: Schema.String,
    projectId: ProjectId,
    modelSelection: ModelSelection,
    runId: Schema.NullOr(RunId),
    status: Schema.NullOr(OrchestrationV2RunStatus),
  }),
  dependencies: [
    ...shared.dependencies,
    ThreadLaunchService.ThreadLaunchService,
    ProviderRegistry.ProviderRegistry,
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    ManagedProjectFolders.ManagedProjectFolders,
    FileSystem.FileSystem,
    Path.Path,
    TaskFolders.TaskFolders,
    GitVcsDriver.GitVcsDriver,
    ServerConfig.ServerConfig,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

export const ProjectToolkit = Toolkit.make(
  ThreadLaunchTool,
  ProjectListTool,
  ProjectReadTool,
  ProjectCreateTool,
  ProjectUpdateTool,
  ProjectDeleteTool,
  ProjectCloneTool,
);
