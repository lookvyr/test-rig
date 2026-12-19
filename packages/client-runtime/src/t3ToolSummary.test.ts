import { describe, expect, it } from "vite-plus/test";
import { resolveT3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import { summarizeT3ToolCalls } from "./t3ToolSummary.ts";

describe("Test Rig orchestration activity", () => {
  it.each([
    ["request_secret", "Requested private input"],
    ["preview_type_secret", "Entered private browser input"],
    ["t3_mcp_server_update", "Updated MCP server settings"],
    ["t3_submit_output", "Submitted a structured result"],
    ["t3_theme_set", "Updated appearance settings"],
    ["write_pull_request_guides", "Started review guides"],
    ["pull_request_review", "Reviewed a pull request"],
    ["create_issue", "Filed an issue"],
    ["ci_rerun", "Requested a CI rerun"],
  ])("describes %s without arguments, credentials or results", (name, label) => {
    const definition = resolveT3McpToolDefinition("mcp__test_rig__" + name)!;
    const call = {
      input: { value: "private-value", secretRef: "one-use", url: "https://private.example" },
      output: { structuredContent: { secretRef: "one-use", text: "internal" } },
      outcome: "completed" as const,
    };
    expect(summarizeT3ToolCalls(definition.summaryAction, [call])).toEqual({
      label,
      failedCount: 0,
    });
    const failed = summarizeT3ToolCalls(definition.summaryAction, [
      { ...call, output: { ...call.output, isError: true } },
    ]);
    expect(failed.failedCount).toBe(1);
    expect(failed.label).toMatch(/^Tried to /u);
    expect(failed.label).not.toMatch(/one-use|internal|private-value|private\.example/u);
  });
});
