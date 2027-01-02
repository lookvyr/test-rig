import {
  EnvironmentId,
  type OrchestrationV2ProviderCapabilities,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { McpProviderSessionConfig } from "../mcp/McpProviderSession.ts";
import {
  ClaudeProviderCapabilitiesV2,
  makeClaudeQueryOptions,
} from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { copilotSystemMessage } from "../orchestration-v2/Adapters/copilot/adapter.ts";
import { CopilotProviderCapabilities } from "../orchestration-v2/Adapters/copilot/capabilities.ts";
import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";
import { runtimeToolScope } from "./RuntimeInstructions.ts";
import budget from "./agentContextBudget.json" with { type: "json" };

// Keep the fixture free of workspace paths, skill catalogues and user-configured servers.
const session = (
  provider: string,
  { tools }: OrchestrationV2ProviderCapabilities,
  overrides: Partial<McpProviderSessionConfig>,
): McpProviderSessionConfig => ({
  environmentId: EnvironmentId.make("here"),
  threadId: ThreadId.make("context-budget"),
  providerSessionId: "context-budget",
  providerInstanceId: ProviderInstanceId.make(provider),
  endpoint: "http://127.0.0.1/mcp",
  authorizationHeader: "Bearer context-test-only",
  githubEnabled: true,
  jiraEnabled: true,
  browserToolsAvailable: true,
  capabilities: new Set(tools.supportsBackgroundWait ? ["background-wait"] : []),
  ...overrides,
});

function providerInstructions(overrides: Partial<McpProviderSessionConfig> = {}) {
  const claude = session("claudeAgent", ClaudeProviderCapabilitiesV2, overrides);
  const { systemPrompt } = makeClaudeQueryOptions({
    modelSelection: { instanceId: claude.providerInstanceId, model: "claude-opus-5-5" },
    nativeThreadId: "context-budget",
    resume: false,
    cwd: null,
    mcpServers: { test_rig: { type: "http", url: claude.endpoint } },
    toolScope: runtimeToolScope(claude),
  });
  const codex = session("codex", CodexProviderCapabilitiesV2, overrides);
  const entries = buildCodexAdditionalContext(
    { model: "gpt-6.3-astra", reasoningEffort: "high", tools: runtimeToolScope(codex) },
    { browser: codex.browserToolsAvailable, device: false },
  );
  for (const [key, { value }] of Object.entries(entries)) {
    expect(Buffer.byteLength(value, "utf8"), key).toBeLessThanOrEqual(
      CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
    );
  }
  return {
    claude:
      typeof systemPrompt === "object" && "append" in systemPrompt
        ? (systemPrompt.append ?? "")
        : "",
    codex: Object.values(entries)
      .map((entry) => entry.value)
      .join(""),
    copilot: copilotSystemMessage(
      session("githubCopilot", CopilotProviderCapabilities, overrides),
      { cwd: null },
    ),
  };
}

describe("Test Rig provider context", () => {
  it("preserves a Copilot captain's workspace and file links without advertising ordinary tools", () => {
    const prompt = copilotSystemMessage(
      session("githubCopilot", CopilotProviderCapabilities, {
        capabilities: new Set(["captain"]),
        skillCatalogue: "Run code directly.",
      }),
      {
        cwd: "/workspace",
        workspace: {
          folders: [{ name: "infra", path: "/infra", isGitRepository: true }],
          extraRoots: ["/infra"],
        },
      },
    );
    expect(prompt).toContain("through the GitHub Copilot CLI harness");
    expect(prompt).toContain("absolute path");
    expect(prompt).toContain("- infra (Git repository): /infra");
    expect(prompt).not.toMatch(
      /delegate_task|pull_request_linking|Run code directly|preview_status/,
    );
  });

  it("measures built-in instructions independently of the advertised MCP schema", () => {
    const { claude, codex, copilot } = providerInstructions();
    expect({
      claudeSystemAppendBytes: Buffer.byteLength(claude, "utf8"),
      codexAdditionalContextBytes: Buffer.byteLength(codex, "utf8"),
      copilotSystemMessageBytes: Buffer.byteLength(copilot, "utf8"),
    }).toEqual({
      claudeSystemAppendBytes: budget.claudeSystemAppendBytes,
      codexAdditionalContextBytes: budget.codexAdditionalContextBytes,
      copilotSystemMessageBytes: budget.copilotSystemMessageBytes,
    });
  });

  it("keeps provider instructions in step with the caller and available tools", () => {
    const parent = providerInstructions();
    const child = providerInstructions({ subagent: true, browserToolsAvailable: false });
    const offline = providerInstructions({
      githubEnabled: false,
      jiraEnabled: false,
      browserToolsAvailable: false,
    });
    for (const name of ["claude", "codex", "copilot"] as const) {
      expect(parent[name]).toContain("watch_pull_request");
      expect(parent[name]).toContain("link_issue");
      expect(parent[name]).toContain("preview_status");
      expect(parent[name].includes("t3_background_wait")).toBe(name !== "codex");
      expect(child[name]).toContain("PR <full URL>");
      expect(child[name]).not.toContain("watch_pull_request");
      expect(child[name]).not.toContain("preview_status");
      expect(offline[name]).not.toContain("link_issue");
      expect(offline[name]).not.toContain("watch_pull_request");
      for (const text of [parent[name], child[name], offline[name]]) {
        expect(text).toContain("delegate_task");
        expect(text).not.toContain("context-test-only");
      }
    }
  });
});
