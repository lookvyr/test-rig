import {
  type ThreadId,
  type OrchestrationV2TurnItem,
  ThreadPullRequestKey,
} from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { threadPullRequestKeysEqual } from "@t3tools/shared/threadPullRequests";
import { readDynamicToolResult } from "@t3tools/shared/toolOutput";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

/** A merge or close command an agent ran, with the pull requests it names. */
export interface AgentPullRequestEnd {
  readonly named: ReadonlySet<number> | "any";
  readonly succeeded: boolean;
  readonly target?: ThreadPullRequestKey;
  readonly state?: "merged" | "closed";
}

/**
 * Each thread's merge and close commands, by item. One stays while it runs and, if it succeeded,
 * until the read at its end is done. That read ends the watch without a wake, so a goal must not
 * pause for the watch meanwhile.
 */
export class AgentPullRequestEnds extends Context.Service<
  AgentPullRequestEnds,
  { readonly byThread: Map<ThreadId, Map<string, AgentPullRequestEnd>> }
>()("t3/orchestration-v2/AgentPullRequestEnds") {}

export const layer = Layer.sync(AgentPullRequestEnds, () => ({ byThread: new Map() }));

export const endsPullRequest = (
  { named, target }: AgentPullRequestEnd,
  key: ThreadPullRequestKey,
) => (target ? threadPullRequestKeysEqual(target, key) : named === "any" || named.has(key.number));

const isPullRequest = Schema.is(ThreadPullRequestKey);

export function endByTool(
  item: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>,
): AgentPullRequestEnd | undefined {
  const tool = resolveT3McpToolId(item.toolName);
  if (tool !== "pull_request_merge" && tool !== "pull_request_update") return undefined;
  const input = item.input;
  const fields = Predicate.isObject(input)
    ? Predicate.isObject(input.args)
      ? input.args
      : input
    : undefined;
  if (tool === "pull_request_update" ? fields?.state !== "closed" : fields?.auto === true)
    return undefined;
  const { data, failed } = readDynamicToolResult(item.output);
  // The resolved identity also covers implicit branch PRs. A stack merge can end lower layers.
  const stack = tool === "pull_request_merge" && fields?.stack === true;
  const target = !stack && isPullRequest(data) ? data : undefined;
  return {
    named: typeof fields?.number === "number" && !stack ? new Set([fields.number]) : "any",
    ...(target && { target }),
    state: tool === "pull_request_merge" ? "merged" : "closed",
    succeeded: item.status === "completed" && !failed,
  };
}
