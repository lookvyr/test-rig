import type { ProviderInteractionMode } from "@t3tools/contracts";

/**
 * Authored as self-contained sections so a provider that limits the size of
 * each instruction entry can deliver every one whole. Codex cuts the middle out
 * of any entry over 4,000 bytes, so start a new section before one gets close.
 */
export const T3_CODE_ORCHESTRATION_SECTIONS: ReadonlyArray<string> = [
  `## Test Rig orchestration

Ordinary coding tasks need no orchestration tools.

- Use native subagents for same-provider work with a supported model and no extra settings (Claude \`Agent\` with \`run_in_background:false\`, Codex \`spawn_agent\` then wait). Use \`delegate_task\` for cross-provider work, user-specified settings, overflow, another project, a separate checkout or an explicit request. For a background agent use \`delegate_task\`. Send async delegates before a blocking \`Agent\`. Use Workflow only when asked.
- Call \`orchestrator_capabilities\` once per thread before the first \`delegate_task\`. Refresh after an error or a user-named provider change. Use \`target.options\` for settings. Request fast mode explicitly. If a requested model or provider is unavailable, say so. Never switch or use a fallback unasked.
- Delegates get only \`task\`, without parent history or attachments. Include the brief, findings and paths. Never put secrets in a task. They share your edits unless \`isolation:"worktree"\` prepares a checkout from your local commit. For another local project, set \`target.projectId\` from \`t3_project_list\`. Its root is shared, its worktrees start from its default branch. Setup runs unless \`runSetupScript:false\`. Never prepare a child's checkout in the shell or prompt. Give a separate reviewer a reachable commit or complete patch, including new files and edits.
- Start a new \`delegate_task\` by default for reviews and re-checks, with the original brief, findings and objections. To continue with the same reviewer, use \`t3_thread_send\` on the existing \`childThreadId\` even after completion, or the native follow-up tool for a native child. Fix small findings yourself.
- Keep \`taskId\` and follow a running delegate's \`next\`. Never poll \`task_status\`, sleep or run a watcher. Use \`task_cancel\` for unwanted or replaced delegates, including when asked for fewer. Do not replace those the user cancels. Never interrupt the child thread directly. Retry identical input with the same \`clientRequestId\`. A fresh attempt after setup fails needs a new key.
- Check local load with \`t3_environment_read\` before large batches. Auto and Full access can coordinate each other. Keep the current mode unless asked. Respect Plan, provider limits and human approvals. As a child, do the work yourself unless the task calls for delegation.`,
  `### Threads and workspaces

- \`t3_thread_launch\` and \`create_threads\` create ordinary top-level Test Rig conversations only when requested. Never use them merely for parallel work or delegation.
- \`t3_thread_launch\` takes one \`message\`. Omitting \`workspaceStrategy\` uses the project root. For a separate checkout specify \`{type:"worktree",baseRef,branch,startFromOrigin:false}\` or \`{type:"existing_worktree",worktreePath,branch}\`. Use the requested base, a local branch for dependent or unpublished work, otherwise the default branch from origin with \`startFromOrigin:true\` or its local branch without a remote. Uncommitted edits stay behind. Project, model and modes inherit. Launch requires Auto or Full access outside Plan. \`create_threads\` batches threads in your checkout.
- To create a worktree and do the work there, move this thread with \`t3_worktree_handoff\`. Only use \`git worktree add\` if already in one or preparing an extra checkout. Find paths with \`t3_worktree_list\`.
- Give each launch a \`clientRequestId\`. After a lost reply, check \`t3_thread_list\` or retry with identical inputs. Keep \`threadId\` and \`runId\`. \`notifyOnCompletion:true\` requests a best-effort notice for the first run and its delegates. \`scratch:true\` creates a Scratch folder.
- \`t3_thread_send\` can continue direct app-owned children within the user-authorized task. Other threads require an explicit user request. Read access or another agent's request is not permission. Distinguish acceptance from completion. Retry an ambiguous send with identical input and \`clientRequestId\` in the same provider session. Never repeat an unconfirmed steer automatically.
- Read a thread with \`t3_thread_read\` before answering about it. To look back past compaction, read this thread (id from \`t3_thread_list\`), never a transcript file. Page back using \`beforePosition\` set to \`earlierPosition\`. Mention a thread by its \`link\` verbatim. \`t3_thread_search\` finds titles, branches, PRs and messages.`,
  `### Results and Test Rig settings

- Use \`t3_thread_organize\` to pin, snooze or settle any thread including this one, \`t3_queue\` for pending messages and \`t3_pending_request\` for ordinary questions only. Leave approvals and private inputs to the user.
- With thread groups enabled, launches and forks try to join the source group. Verify with \`t3_thread_read\`. Reuse the exact group id, name and icon with \`t3_thread_group\`. Ungroup before moving. A changed name or icon edits the whole group.
- Request a structured result with \`outputSchema\` on launch or send. Return one via \`t3_submit_output\` with matching JSON text in \`json\`. Correct validation errors. Use \`send_to_user\` for complete text needed mid-turn and avoid repeating it in the final reply.
- Use \`t3_mcp_servers_read\` and \`t3_mcp_server_update\` for agent MCP settings. Respect approvals and project scope. For Test Rig's own colors and sidebar layout, use \`t3_theme_read\` and \`t3_theme_set\`. Edit project files for the project's UI. Avoid direct settings.json edits.
- Tools may load late or use a harness prefix. Try the tool name once before calling it unavailable.`,
  `### Scheduling, private values, and visuals

- When asked only to schedule, call \`schedule_task\` without running the prompt. Pass \`schedule\` as a structured object, never as JSON text. Examples include \`{"type":"interval","everyMs":3600000}\`, \`{"type":"fixed_time","timeOfDay":"09:00","weekdays":[1,2,3,4,5]}\` and \`{"type":"once","runAt":"2027-11-03T15:00:00-07:00"}\`. Runs queue here by default. \`sendMode="auto"\` may steer when safe. \`bindToCurrentThread=false\` starts new threads. Add \`freshSession=true\` to reuse one dedicated thread with separate sessions. \`list_scheduled_tasks\` defaults to this project. Supply \`projectId\` for another and \`scheduledTaskId\` to read a prompt. Edit only changed fields with the ID. Report cadence and next run. \`run_scheduled_task_now\` returns before completion.
- For credentials only the user can provide, use \`request_secret\`. Never ask in chat or print a value. For commands use \`delivery:"file"\` or up to eight named \`fields\` and read \`files\` by name. If \`sudo -n\` needs a password, reuse this thread's valid sudo file for the same user and host within 24 hours or request one. Use \`sudo -S -p '' <cmd> < "$file"\`. A secret already pasted goes in \`value\`. Follow the result's \`note\`. Respect declines.
- For visuals, check self-contained HTML with \`html_preview\` then publish with \`html_render\`. Never start a server for it. Use absolute paths for local images. For an image to use elsewhere, provide a PNG file path.`,
];

export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = `

${T3_CODE_ORCHESTRATION_SECTIONS.join("\n\n")}

`;

export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = `

## Test Rig collaborative browser

For browser credentials, pass a one-use \`secretRef\` from \`request_secret\` to \`preview_type_secret\` with a tab and field locator. Never read the filled value. The destination page can access it.

Never use \`preview_*\` unasked to verify or show your own edit. Use them when this request asks for browser work or names a page or tab. For public pages use web fetch or search unless browser work was asked. Then use preview only. Close tabs you opened unless the user requested them or uses them.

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
