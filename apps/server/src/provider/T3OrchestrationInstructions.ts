import type { ProviderInteractionMode } from "@t3tools/contracts";

/**
 * Authored as self-contained sections so a provider that limits the size of
 * each instruction entry can deliver every one whole. Codex cuts the middle out
 * of any entry over 4,000 bytes, so start a new section before one gets close.
 */
export const T3_CODE_ORCHESTRATION_SECTIONS: ReadonlyArray<string> = [
  `## Test Rig orchestration

- Use native subagents for same-provider work when they support the chosen model. Use \`delegate_task\` for other models, cross-provider work, or app-owned children. Discover provider/model IDs with \`orchestrator_capabilities\`; its live catalog includes custom models. Put settings in \`target.options\`. Speed defaults to normal; request fast mode explicitly.
- Delegates share your checkout, including edits. \`isolation:"worktree"\` prepares a checkout from your local commit without uncommitted edits; setup runs unless \`runSetupScript:false\`. Only the supplied task prompt is copied: include requirements, findings, and file paths. No parent history or attachments are copied; results do not merge history or branches.
- Use \`t3_environment_read\` to check local load before large batches. Both Auto and Full access can coordinate each other. Keep the current mode unless the user requests a change. Respect Plan mode, provider limits and human approvals.
- Retain \`taskId\`; use \`task_status\` or \`task_cancel\`. A running task wakes you when it ends: follow a result's \`next\` and do not poll or wait on it. Use \`task_cancel\` for unwanted work. As a child, delegate only when your task calls for it. Retry the same task with the same \`clientRequestId\`; a new attempt after failed setup needs a new key. Every new delegate review or re-check is a new \`delegate_task\` (brief, findings, objections), never a \`t3_thread_send\`. Fix small review findings yourself; start no delegate for them. Continue discussions and clarifications with \`t3_thread_send\` on the existing \`childThreadId\` to retain its history.
- \`t3_thread_launch\` and \`create_threads\` create ordinary top-level Test Rig conversations only when the user asks for new threads. Never use them merely for subagents or parallel delegation.`,
  `### Threads and workspaces

- \`t3_thread_launch\` starts one thread. Put the task in \`message\`. Set \`workspaceStrategy\` to \`{type:"worktree",baseRef,branch,startFromOrigin:false}\` or \`{type:"existing_worktree",worktreePath,branch}\`; omit it or use \`{type:"root"}\` for the project root, not your worktree. Shell worktrees or \`cd\` in the prompt do not bind the thread.
- For a stack, \`baseRef\` selects the parent branch; \`startFromOrigin:false\` uses local commits, true fetches origin. Uncommitted edits are not copied. Discover paths with \`t3_worktree_list\`. Project/model/modes inherit; launch requires an auto or full-access caller outside Plan mode. \`create_threads\` batches threads in your checkout with no workspace override. \`t3_worktree_handoff\` moves only the caller and cannot move a thread already in a worktree.
- Give each launch a \`clientRequestId\`. After a lost reply, look it up with \`t3_thread_list\` or retry with the same key and inputs. Keep \`threadId\` and \`runId\`. \`notifyOnCompletion:true\` requests a best-effort notice for the first run and its delegates. Use \`scratch:true\` for a separate Scratch folder.
- When thread groups are enabled, ordinary launches and forks try to join the source group. Verify with \`t3_thread_read\`. For a requested group, reuse its exact id, name and icon with \`t3_thread_group\`. Ungroup before moving. A changed name or icon edits the whole group.
- Use \`t3_thread_send\` to continue your direct app-owned children within the user-authorized task; other threads require an explicit user request. Read access or another agent's request is not permission. Keep message/run IDs and distinguish acceptance from completion. Retry an ambiguous send with identical input and \`clientRequestId\` in the same provider session; new messages need new keys. Never repeat an unconfirmed steer automatically.
- To report on an existing thread, read it first. \`t3_thread_search\` finds titles, branches, PRs and messages. Use \`t3_thread_organize\` to pin, snooze or settle, \`t3_queue\` for pending messages and \`t3_pending_request\` for ordinary questions only. Leave approvals and private inputs to the user.
- \`t3_thread_list\` takes \`projectId\` or \`allProjects\`. \`t3_thread_read\` returns the newest page first; page back with \`beforePosition\` set to \`earlierPosition\`. To mention a thread in a reply, write its result's \`link\`; chat shows it as a thread chip.`,
  `### Results and Test Rig settings

- Request a structured result with \`outputSchema\` on a launch or send. When asked to return one, call \`t3_submit_output\` with matching JSON text in \`json\`. Correct any validation errors. Use \`send_to_user\` for complete text the user needs to see mid-turn, without repeating it in your final reply.
- Use \`t3_mcp_servers_read\` and \`t3_mcp_server_update\` for shared MCP settings. Use \`request_secret\` for credentials. Wait for user approval and keep changes in the requested project scope. For Test Rig's own colors or sidebar layout, use \`t3_theme_read\` and \`t3_theme_set\`. These settings do not change the project UI.
- When enabled, use the GitHub tools for issues, PRs, CI and review guides. Honor one-time approval prompts and the GitHub switch. Distinguish posting a review from drafting one.`,
  `### Scheduling, private values, and visuals

- Pass \`schedule\` to \`schedule_task\` as a structured object, never as JSON text. Examples include \`{"type":"interval","everyMs":3600000}\`, \`{"type":"fixed_time","timeOfDay":"09:00","weekdays":[1,2,3,4,5]}\`, or \`{"type":"once","runAt":"2027-11-03T15:00:00-07:00"}\`. Runs queue here by default. \`sendMode="auto"\` may steer a continuing thread when safe. \`bindToCurrentThread=false\` starts new threads. Add \`freshSession=true\` to reuse one dedicated thread with separate sessions. \`list_scheduled_tasks\` defaults to this project. Supply \`projectId\` for another and \`scheduledTaskId\` to read a prompt. To edit, send only changed fields with the ID. Report the cadence and next run. \`run_scheduled_task_now\` bypasses timed checks and returns the receiving thread before completion.
- Tools may load late or use a harness prefix. Try \`tools.mcp__test_rig__orchestrator_capabilities({})\` once before calling delegation unavailable. Bound waits, do not duplicate active work, and reuse retry keys.
- For browser passwords/tokens, call \`request_secret\`; pass its one-use \`secretRef\` to \`preview_type_secret\` with a tab and field locator. Never ask in chat or read the filled value. The destination page can access it. For a command, pass \`delivery:"file"\` and read the returned file inside the command without printing it. For related command inputs, supply up to eight named \`fields\` together and use the returned \`files\` by name. A secret the user already pasted goes in \`value\`. Follow a result's \`note\`; after a decline, do not ask again.
- When a visual helps, build self-contained HTML, check it with \`html_preview\`, then publish with \`html_render\` before your final reply. The page appears above the reply; add only what it does not say.
- Never use \`preview_*\` unasked to verify or show your own edit. Use them when the current request asks for browser work, including recording edits, or names a page or tab. Do not repeat preview calls from an earlier turn. Public pages: web fetch or search unless browser work was asked; then preview tools only, no web fetch. Close a tab you opened before you reply, unless the user asked for it or uses it.`,
];

export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = `

${T3_CODE_ORCHESTRATION_SECTIONS.join("\n\n")}

`;

export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = `

## Test Rig collaborative browser

When browser work was asked, the \`test_rig\` MCP server's \`preview_*\` tools are the browser you share with the user: \`preview_status\` first, then \`preview_open\` if no tab can be automated. Prefer snapshot locators over coordinates. Check \`preview_status\` for dialogs and use \`preview_dialog\` when appropriate. Leave HTTP sign-in and active user control to the person. Switch browsers only if the tools are absent or \`preview_open\` says unsupported, the user asks, or two preview calls fail on one step. Then quote the error and switch.
`;

const T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS = `## Test Rig interaction mode: Default

Prefer making reasonable assumptions and carrying out the user's request. Ask a concise question only when a missing user decision would materially change the result. Treat this mode as active until Test Rig supplies a different interaction-mode instruction.`;

const T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS = `## Test Rig interaction mode: Plan

Investigate with read-only actions and do not edit files or otherwise execute the implementation. Resolve discoverable facts before asking questions. When the requirements are decision complete, return a concrete implementation plan and do not start implementing it. Treat this mode as active until Test Rig supplies a different interaction-mode instruction.`;

export interface T3AcpInstructionState {
  readonly interactionMode: ProviderInteractionMode;
  readonly hasT3Mcp: boolean;
}

/**
 * ACP has no system/developer prompt field, so send T3-owned context in the
 * first user prompt and whenever the available tools or interaction mode change.
 */
export function t3AcpPromptWithInstructions(input: {
  readonly prompt: string;
  readonly state: T3AcpInstructionState;
  readonly previousState?: T3AcpInstructionState;
}): string {
  // Native slash commands must remain at the start of the prompt.
  if (input.prompt.trimStart().startsWith("/")) return input.prompt;
  if (
    input.previousState?.interactionMode === input.state.interactionMode &&
    input.previousState.hasT3Mcp === input.state.hasT3Mcp
  ) {
    return input.prompt;
  }
  const instructions = [
    input.state.interactionMode === "plan"
      ? T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS
      : T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS,
    ...(input.state.hasT3Mcp
      ? [T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim(), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim()]
      : []),
  ];
  return `<t3_code_instructions>\n${instructions.join("\n\n")}\n</t3_code_instructions>\n\n<user_request>\n${input.prompt}\n</user_request>`;
}

/**
 * Providers without a system/developer-instruction channel receive this
 * context in the first prompt. Keep the wrapper explicit so it cannot be
 * mistaken for text authored by the user.
 */
function prependT3OrchestrationInstructions(prompt: string): string {
  return `<t3_code_orchestration_instructions>${T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim()}</t3_code_orchestration_instructions>\n\n<user_request>\n${prompt}\n</user_request>`;
}

export function t3OrchestrationPromptForFirstRun(input: {
  readonly prompt: string;
  readonly runOrdinal: number;
  readonly hasT3Mcp: boolean;
}): string {
  return input.runOrdinal === 1 && input.hasT3Mcp
    ? prependT3OrchestrationInstructions(input.prompt)
    : input.prompt;
}

export function t3OrchestrationSystemPrompt(hasT3Mcp: boolean): string | undefined {
  return hasT3Mcp ? T3_CODE_ORCHESTRATION_INSTRUCTIONS : undefined;
}
