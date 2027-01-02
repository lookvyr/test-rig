import {
  MESSAGE_USER_TOOL_NAME,
  USER_STATUS_UPDATE_TOOL_NAME,
  SEND_TO_USER_MAX_LENGTH,
  SEND_TO_USER_TOOL_NAME,
} from "@t3tools/shared/toolOutput";
import {
  ThreadGroup,
  ScheduledTaskId,
  ScheduledTask,
  OrchestrationSearchThreadsInput,
  OrchestrationThreadSearchMatch,
  ProjectId,
  ProviderInstanceId,
  OrchestratorMcpTargetOptions,
  OrchestrationV2ThreadForkSourcePoint,
  OrchestrationV2ContextTransfer,
  TrimmedNonEmptyString,
  ModelSelection,
  RuntimeMode,
  ProviderInteractionMode,
  RuntimeRequestId,
  ProviderUserInputAnswers,
  IsoDateTime,
  OrchestratorMcpFailure,
  OrchestrationV2DispatchCommandResult,
  ThreadId,
  RunId,
  NonNegativeInt,
  PositiveInt,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ProviderRegistry from "../../../provider/Services/ProviderRegistry.ts";
import * as ProviderAdapters from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ThreadOrganizeTool = Tool.make("t3_thread_organize", {
  description:
    "Pin, snooze, settle, archive, or mark a local thread unread. Omit threadId for this thread. For snooze, supply a future snoozedUntil or omit it to snooze indefinitely. Existing thread lifecycle rules apply. Settling this thread takes effect when your turn completes, returning settlesWhenTurnEnds=true; a turn that fails or is interrupted, or a queued message, leaves it active.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId),
    action: Schema.Literals([
      "pin",
      "unpin",
      "snooze",
      "unsnooze",
      "settle",
      "unsettle",
      "archive",
      "unarchive",
      "mark_unread",
    ]),
    snoozedUntil: Schema.optional(IsoDateTime),
  }),
  success: Schema.Union([
    OrchestrationV2DispatchCommandResult,
    Schema.Struct({ settlesWhenTurnEnds: Schema.Literal(true) }),
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Organize a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true);

const commandTool = {
  success: OrchestrationV2DispatchCommandResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
};
const ThreadGroupTool = Tool.make("t3_thread_group", {
  ...commandTool,
  description:
    "Group or ungroup a thread. Omit threadId for this thread. Use action group with the id, name and icon from t3_thread_list or t3_thread_read, or a new UUID and short topic name. A new icon can be a Lucide icon with name and color. Ungroup before moving to a different group. Updating the name or icon for an existing ID edits that group. Ordinary launches and forks already try to join their source’s group. Check membership after launch.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId),
    action: Schema.Literals(["group", "ungroup"]),
    group: Schema.optional(ThreadGroup),
  }),
})
  .annotate(Tool.Title, "Group a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileThreadGroupsOff);

const CaptainThreadTool = Tool.make("t3_captain_thread", {
  ...commandTool,
  description:
    "Take over a user thread or give back one you run. Use only when the user asks. `take_over`: move it under you with its history; no turn starts; active work goes on and wakes you when done. `give_back`: return it to the user; it goes on and stops reporting.",
  parameters: Schema.Struct({
    threadId: ThreadId,
    action: Schema.Literals(["take_over", "give_back"]),
  }),
})
  .annotate(Tool.Title, "Take over a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.captainsOnly);

const queueEntry = Schema.Struct({
  queuedRunId: RunId,
  text: Schema.String,
  truncated: Schema.Boolean,
});
const QUEUE_READ_ACTIONS = ["list", "read"] as const;
const QueueTool = Tool.make("t3_queue", {
  ...commandTool,
  description:
    "Manage queued messages. Omit `threadId` for this thread. List in send order with `cursor` and `limit`. Other actions need queuedRunId. Read up to 16,000 characters, edit `text` preserving attachments, cancel, or reorder before `beforeRunId` (null moves to end). Use promote_to_steer for the current turn or supply a specific `targetRunId`. Writes fail after the message leaves the queue.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...QUEUE_READ_ACTIONS,
      "edit",
      "cancel",
      "reorder",
      "promote_to_steer",
    ]),
    threadId: Schema.optional(ThreadId),
    queuedRunId: Schema.optional(RunId),
    text: Schema.optional(Schema.String.check(Schema.isMaxLength(100000))),
    beforeRunId: Schema.optional(Schema.NullOr(RunId)),
    targetRunId: Schema.optional(RunId),
    cursor: Schema.optional(NonNegativeInt),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  success: Schema.Union([
    Schema.Struct({ items: Schema.Array(queueEntry), nextCursor: Schema.NullOr(NonNegativeInt) }),
    queueEntry,
    Schema.Struct({ delivery: Schema.Literal("steered") }),
    OrchestrationV2DispatchCommandResult,
  ]),
}).annotate(Tool.Destructive, true);

const question = Schema.Struct({
  id: Schema.String,
  header: Schema.String,
  question: Schema.String,
  options: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      description: Schema.String,
      value: Schema.optional(Schema.String),
      preview: Schema.optional(Schema.String),
    }),
  ),
  multiSelect: Schema.optional(Schema.Boolean),
  minSelections: Schema.optional(PositiveInt),
  initialAnswer: Schema.optional(Schema.String),
  allowCustomAnswer: Schema.optional(Schema.Boolean),
  required: Schema.optional(Schema.Boolean),
});
const PendingRequestTool = Tool.make("t3_pending_request", {
  ...commandTool,
  description:
    "Pending user questions in a thread. Omit `threadId` for this thread. list: ids the agent may answer. read: one by `requestId`. respond: answer one with `answers`. Approvals and secret questions require the user.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "read", "respond"]),
    threadId: Schema.optional(ThreadId),
    requestId: Schema.optional(RuntimeRequestId),
    answers: Schema.optional(ProviderUserInputAnswers),
  }),
  success: Schema.Union([
    Schema.Struct({ requestIds: Schema.Array(RuntimeRequestId) }),
    Schema.Struct({ requestId: RuntimeRequestId, questions: Schema.Array(question) }),
    OrchestrationV2DispatchCommandResult,
  ]),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const threadConfiguration = Schema.Struct({
  threadId: ThreadId,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
});
const ThreadConfigureTool = Tool.make("t3_thread_configure", {
  ...commandTool,
  description:
    "Read a thread's provider, model, and modes, or set its provider, model, and options with `modelSelection`. Omit `threadId` for this thread. Permission modes stay. Values from `orchestrator_capabilities`.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId),
    modelSelection: Schema.optional(
      Schema.Struct({
        instanceId: ProviderInstanceId,
        model: TrimmedNonEmptyString,
        options: Schema.optionalKey(OrchestratorMcpTargetOptions),
      }),
    ),
  }),
  success: Schema.Union([threadConfiguration, OrchestrationV2DispatchCommandResult]),
  dependencies: [
    ...commandTool.dependencies,
    ProviderRegistry.ProviderRegistry,
    ProviderAdapters.ProviderAdapterRegistryV2,
  ],
}).annotate(Tool.Destructive, true);

const ThreadTransferTool = Tool.make("t3_thread_transfer", {
  ...commandTool,
  description:
    "Move context between threads. Omit `threadId` for this thread. fork: copy it from `sourcePoint` (default latest stable run) into a new thread with the same setup; no turn runs yet. merge_back: merge it from `sourcePoint` into a related `targetThreadId` in the same project. status: its context transfers.",
  parameters: Schema.Struct({
    action: Schema.Literals(["fork", "merge_back", "status"]),
    threadId: Schema.optional(ThreadId),
    sourcePoint: Schema.optional(OrchestrationV2ThreadForkSourcePoint),
    targetThreadId: Schema.optional(ThreadId),
    title: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Union([
    Schema.Struct({ sequence: NonNegativeInt, targetThreadId: ThreadId }),
    Schema.Struct({
      transfers: Schema.Array(
        Schema.Struct({
          id: OrchestrationV2ContextTransfer.fields.id,
          sourceThreadId: OrchestrationV2ContextTransfer.fields.sourceThreadId,
          targetThreadId: OrchestrationV2ContextTransfer.fields.targetThreadId,
          status: OrchestrationV2ContextTransfer.fields.status,
        }),
      ),
    }),
  ]),
}).annotate(Tool.Destructive, true);

const ThreadSearchTool = Tool.make("t3_thread_search", {
  ...commandTool,
  description:
    "Search active threads by title, branch, PR, project, then message text. Skips subagent threads. Defaults to your project. Pass another projectId to search that project. Results are bounded.",
  parameters: Schema.Struct({
    ...OrchestrationSearchThreadsInput.fields,
    projectId: Schema.optional(ProjectId),
  }),
  success: Schema.Struct({
    currentThreadId: ThreadId,
    matches: Schema.Array(
      Schema.Struct({
        messageId: OrchestrationThreadSearchMatch.fields.messageId,
        quality: OrchestrationThreadSearchMatch.fields.quality,
        hits: OrchestrationThreadSearchMatch.fields.hits,
        threadId: OrchestrationThreadSearchMatch.fields.threadId,
        projectId: OrchestrationThreadSearchMatch.fields.projectId,
        title: Schema.String,
        link: Schema.String,
        source: Schema.Literals(["title", "user", "assistant"]),
        snippet: Schema.optional(OrchestrationThreadSearchMatch.fields.snippet),
        messageCreatedAt: Schema.optional(OrchestrationThreadSearchMatch.fields.messageCreatedAt),
      }),
    ),
  }),
  dependencies: [...commandTool.dependencies, ThreadSearch.ThreadSearch],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ScheduledTaskRunTool = Tool.make("run_scheduled_task_now", {
  ...commandTool,
  description:
    "Run one local scheduled task now, bypassing any timed gate. Requires Auto or Full access outside Plan. Returns the receiving thread, or null if dispatch failed. The turn can still be queued or running.",
  parameters: Schema.Struct({ taskId: ScheduledTaskId }),
  success: Schema.Struct({
    taskId: ScheduledTaskId,
    threadId: ScheduledTask.fields.threadId,
    link: Schema.optional(Schema.String),
    lastRunStatus: ScheduledTask.fields.lastRunStatus,
    lastRunQueued: ScheduledTask.fields.lastRunQueued,
    lastRunError: ScheduledTask.fields.lastRunError,
    runCount: NonNegativeInt,
    nextRunAt: ScheduledTask.fields.nextRunAt,
  }),
  dependencies: [...commandTool.dependencies, ScheduledTaskService.ScheduledTaskService],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

// Claude 5.1+ returns text written before a tool call only as a short summary; tool input arrives intact.
// It affects only the caller's thread, so read-only sandboxes and plan mode may use it.
const SendToUserTool = Tool.make(SEND_TO_USER_TOOL_NAME, {
  description:
    "Show the user a Markdown message in this thread, exactly as written, before your turn ends. Use it for content the user must read in full mid-turn, such as a draft, a code block, or what a question you are about to ask refers to. Don't repeat it in your reply.",
  parameters: Schema.Struct({
    message: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isPattern(/\S/u),
      Schema.isMaxLength(SEND_TO_USER_MAX_LENGTH),
    ).annotate({ description: "Markdown, shown verbatim." }),
  }),
  success: Schema.Struct({
    sentMessage: Schema.String,
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Send a message to the user")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  // Claude Code defers MCP tools behind ToolSearch; Anthropic says to declare this from the first request.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const SubmitOutputTool = Tool.make("t3_submit_output", {
  ...commandTool,
  description:
    "Return this turn's result as data, when the message asked for one. `json`: JSON text matching the schema it gave. A rejection says what did not fit; fix it and call again.",
  // Stored on the run, which every client of the thread holds.
  parameters: Schema.Struct({ json: Schema.String.check(Schema.isMaxLength(200000)) }),
  success: Schema.Struct({ runId: RunId }),
})
  // It writes only the caller's own run, so a read-only or plan-mode agent can still answer.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const MessageUserTool = Tool.make(MESSAGE_USER_TOOL_NAME, {
  description:
    "Send a Markdown message to the user, shown verbatim; all other text, tool calls, and thread reports are hidden. Use for user replies, combined results, urgent findings, or blocking questions, not per-step updates. Put any question in `question`; `message` takes brief context or results, not a repeat of it. If the user wrote meanwhile, this fails and returns their message; account for it and call again.",
  parameters: Schema.Struct({
    ...SendToUserTool.parametersSchema.fields,
    question: Schema.optional(
      Schema.Struct({
        text: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(500)).annotate({
          description:
            "Must stand alone for someone who forgot everything above: name the thing in plain words, why it matters, and what happens for each choice.",
        }),
        choices: Schema.optional(
          Schema.Array(Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(120)))
            .check(Schema.isMaxLength(6))
            .annotate({
              description:
                "Up to 6 short options, your recommendation first. The user can always type their own answer. Omit for open-ended questions.",
            }),
        ),
      }),
    ).annotate({
      description:
        "Ask the user without pausing your turn. Shows an alert card; their answer arrives as a message, and anything else they write closes it. Put related open questions in one message when you can.",
    }),
  }),
  success: SendToUserTool.successSchema,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Message the user")
  // Plan mode and read-only sandboxes must not silence a captain.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.captainsOnly)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const UserStatusUpdateTool = Tool.make(USER_STATUS_UPDATE_TOOL_NAME, {
  description: `Set the one-line status under this captain's title on its sidebar card as work moves on. Each call replaces the last and stays when idle, so never leave it claiming work that ended. The user may see only the latest one hours later, so each status must stand alone: name the work in words they know and where it stands, never thread counts or tool names (the card shows working state and thread count). Sends no message and does not answer the user: put anything they must know in \`${MESSAGE_USER_TOOL_NAME}\`, and call that one first when they write.`,
  parameters: Schema.Struct({
    status: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(80)).annotate({
      description:
        'One-line plain text, no Markdown, 35 characters or fewer (cuts off near 36; max 80). Name the work and state, not thread counts or tool names. Good: "PR triage: 2 fixes in review", "Login PR merged". Bad: "Final review", "CI queued".',
    }),
  }),
  success: Schema.Struct({ message: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Update sidebar status")
  // Like `message_user`, it changes nothing but what the user reads.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.captainsOnly)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

export const ThreadToolkit = Toolkit.make(
  ScheduledTaskRunTool,
  ThreadSearchTool,
  ThreadTransferTool,
  ThreadConfigureTool,
  PendingRequestTool,
  ThreadOrganizeTool,
  SendToUserTool,
  MessageUserTool,
  UserStatusUpdateTool,
  CaptainThreadTool,
  SubmitOutputTool,
  ThreadGroupTool,
  QueueTool,
);
