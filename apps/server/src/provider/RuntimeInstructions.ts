import type { McpProviderSessionConfig } from "../mcp/McpProviderSession.ts";
import type { ProviderAdapterV2RuntimePolicy } from "../orchestration-v2/ProviderAdapter.ts";

/** Keep provider credentials and external tool configuration out of model context. */
export interface RuntimeToolScope {
  readonly subagent?: boolean;
  readonly githubEnabled?: boolean;
  readonly jiraEnabled?: boolean;
  readonly browser?: boolean;
  readonly backgroundWait?: boolean;
}

export function runtimeToolScope(
  session: McpProviderSessionConfig | undefined,
): RuntimeToolScope | undefined {
  if (!session) return undefined;
  return {
    subagent: session.subagent === true,
    githubEnabled: session.githubEnabled === true,
    jiraEnabled: session.jiraEnabled === true,
    browser: session.browserToolsAvailable,
    backgroundWait: session.capabilities?.has("background-wait") === true,
  };
}

const PR_LINKING =
  "Use listed pull_request_* tools, ci_logs and ci_rerun unless the user asks for a CLI. Respect approvals and distinguish drafting from posting a review. Link each PR you create, take over or push to, even via CLI. Call link_pull_request with the full URL for every stack layer. pull_request_create links for you. Report link failures. Skip read-only reviews, lookups and background references.";
const PR_OPT_OUT =
  "If asked for no PR links, skip linking and unlink_pull_request each PR you open, even via CLI. To keep this thread open, pass settleThread:false on pull_request_merge or use t3_thread_organize to unsettle before a CLI merge.";
const PR_WATCH =
  'Call watch_pull_request when asked to monitor or babysit, or when work waits on checks or reviews, even after an earlier unwatch. If asked for no PR links, watch only if explicitly asked. Update and push first, handle existing comments, then watch and end your turn. Default until:"checks" keeps the thread Working through checks. Use until:"merged" when responsible for merging or waiting for merge. Both keep monitoring until merge, close or unwatch. Verify the latest head, reviews, comments and checks before any authorized merge. A wake grants no approval. Before handback, unwatch_pull_request any you watch. A child watches only if the tool is available. After PR work, a child\'s last line is PR <full URL>, head <SHA>, checks and reviews <state>.';
const PR_WORKER =
  "You are a delegated child. Never watch a PR, even if asked. Your parent owns the wait. Finish PR work with this last line\nPR <full URL>, head <SHA>, checks and reviews <state>";

function linkingInstructions(tools: RuntimeToolScope | undefined): string {
  if (!tools) return "";
  const lines: string[] = [];
  if (tools.githubEnabled) {
    lines.push(
      PR_LINKING,
      PR_OPT_OUT,
      "For PR waits, never poll, sleep, use a CLI watcher, Monitor or ScheduleWakeup.",
    );
    if (!tools.subagent) lines.push(PR_WATCH);
  }
  if (tools.githubEnabled || tools.jiraEnabled) {
    lines.push(
      "When available, call link_issue with the full URL of each issue you take on or file, including via CLI. Skip issues you only read." +
        (tools.jiraEnabled
          ? " Jira tools depend on this project's connection and agent access."
          : ""),
    );
  }
  if (tools.subagent) lines.push(PR_WORKER);
  return lines.length === 0
    ? ""
    : ["<pull_request_linking>", ...lines, "</pull_request_linking>"].join("\n");
}

/**
 * Shared runtime context; omit model and effort when the harness manages them dynamically.
 * `modelName` is the display name users see in the model picker; `model` is the slug.
 */
export function buildRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly tools?: RuntimeToolScope | undefined;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  /** Adds the folder list of a multi-folder thread. */
  readonly runtimePolicy?: Pick<ProviderAdapterV2RuntimePolicy, "cwd" | "workspace"> | undefined;
}): string {
  const harness = toSingleLine(runtime.harness);
  const model = toSingleLine(runtime.model ?? "");
  const modelName = toSingleLine(runtime.modelName ?? "");
  const effort = toSingleLine(runtime.reasoningEffort ?? "");
  const modelLabel =
    modelName && modelName !== model ? `${modelName} (model slug: ${model})` : model;
  const modelInfo = model && !isUnnamedSetting(model) ? `, as ${modelLabel}` : "";
  const effortInfo = effort && !isUnnamedSetting(effort) ? ` with ${effort} reasoning effort` : "";
  const workspace =
    runtime.runtimePolicy === undefined ? "" : buildWorkspaceInstructions(runtime.runtimePolicy);
  const linking = linkingInstructions(runtime.tools);
  return [
    `<runtime_info>In case you're asked, you are running in Test Rig through the ${harness} harness${modelInfo}${effortInfo}. No need to mention this otherwise. Embed images and videos using Markdown image syntax with absolute paths. Link every other file you cite or produce by absolute path, as in [http.ts:42](/abs/path/http.ts:42), so the user can open it in Test Rig.</runtime_info>`,
    ...(linking === "" ? [] : [linking]),
    ...(workspace === "" ? [] : [workspace]),
  ].join("\n\n");
}

// Codex truncates context entries over 4,000 bytes, and this block can be sent as its own entry.
const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const FOLDER_NAME_MAX_LENGTH = 64;
// Control characters and Unicode line separators would let a name or path add lines.
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const textEncoder = new TextEncoder();

const byteLength = (value: string) => textEncoder.encode(value).length;

/** Names come from users and disk; keep each one a short label that cannot close the block. */
function folderLabel(name: string): string {
  const label = Array.from(
    name.replaceAll(LINE_BREAKING, " ").replaceAll(/[<>`]/g, " ").replaceAll(/\s+/g, " ").trim(),
  );
  if (label.length === 0) return "folder";
  return label.length > FOLDER_NAME_MAX_LENGTH
    ? `${label.slice(0, FOLDER_NAME_MAX_LENGTH - 1).join("")}…`
    : label.join("");
}

const folderPath = (value: string) =>
  value.replaceAll(LINE_BREAKING, "?").replaceAll("<", "‹").replaceAll(">", "›");

/** Lists a multi-folder thread's folders. Empty for single-folder threads, so their text is unchanged. */
export function buildWorkspaceInstructions(
  runtimePolicy: Pick<ProviderAdapterV2RuntimePolicy, "cwd" | "workspace">,
): string {
  const workspace = runtimePolicy.workspace;
  if (workspace === undefined || workspace.folders.length === 0) return "";
  const head = [
    "<workspace_folders>",
    "This project spans several folders. Each Git repository has its own history and branches: run Git commands inside the repository you change, and commit each one separately.",
    ...(runtimePolicy.cwd === null
      ? []
      : [`- Your working directory: ${folderPath(runtimePolicy.cwd)}`]),
  ];
  const tail = ["</workspace_folders>"];
  const entries = workspace.folders.map(
    (folder) =>
      `- ${folderLabel(folder.name)} (${folder.isGitRepository ? "Git repository" : "folder"}): ${folderPath(folder.path)}`,
  );
  // Reserve room for the line that counts folders left out.
  let budget = WORKSPACE_INSTRUCTIONS_MAX_BYTES - byteLength([...head, ...tail].join("\n")) - 32;
  const shown: Array<string> = [];
  for (const entry of entries) {
    budget -= byteLength(entry) + 1;
    if (budget < 0) break;
    shown.push(entry);
  }
  const hidden = entries.length - shown.length;
  return [...head, ...shown, ...(hidden > 0 ? [`- Not listed: ${hidden} more`] : []), ...tail].join(
    "\n",
  );
}

const isUnnamedSetting = (value: string) => /^(auto|default)$/i.test(value);

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}
