import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";

export function hasPrivateToolDetails(toolName: string | undefined | null) {
  // Older clients also persisted unrecognized provider prefixes.
  const name = resolveT3McpToolId(toolName) ?? toolName;
  return /(?:request_secret|preview_type_secret|t3_mcp_server_update)$/u.test(name ?? "");
}

/** Separate provider input and one-use results from durable activity. Also used
 * on reads of events produced before these tools were recognized. */
export function protectPrivateToolActivity(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type !== "dynamic_tool" || !hasPrivateToolDetails(item.toolName)) return item;
  const { output, ...details } = item;
  const failed = compactDynamicToolOutput(output)?.isError;
  return {
    ...details,
    title: null,
    input: { withheld: true },
    ...(failed ? { output: { isError: true } } : {}),
  };
}
