import * as NodeCrypto from "node:crypto";
import { mcpServerVariableRecord, type ResolvedMcpServer } from "@t3tools/contracts";
import type { McpProviderSessionConfig } from "./McpProviderSession.ts";

/** Providers receive only a scoped local credential; upstream HTTP secrets stay in Test Rig. */
export function appMcpProviderServers(
  session: McpProviderSessionConfig,
): ReadonlyArray<ResolvedMcpServer> {
  return (session.appMcpServers ?? []).map((server) =>
    server.transport.type === "stdio"
      ? server
      : {
          ...server,
          transport: {
            type: "http" as const,
            url: `${session.endpoint.replace(/\/$/, "")}/app/${encodeURIComponent(server.name)}`,
            headers: [
              { name: "Authorization", value: session.authorizationHeader, sensitive: true },
            ],
          },
        },
  );
}

export const appMcpRuntimeName = (name: string) => `tru-${name}`;
export function codexAppMcpConfig(servers: ReadonlyArray<ResolvedMcpServer>) {
  return Object.fromEntries(
    servers.map(({ name, transport }) => [
      appMcpRuntimeName(name),
      transport.type === "stdio"
        ? {
            command: transport.command,
            args: [...transport.args],
            env: mcpServerVariableRecord(transport.env),
          }
        : { url: transport.url, http_headers: mcpServerVariableRecord(transport.headers) },
    ]),
  );
}
/** Claude serializes MCP config into argv; put header secrets in the child environment. */
export function claudeAppMcpConfig(servers: ReadonlyArray<ResolvedMcpServer>) {
  const environment: Record<string, string> = {};
  const configs = Object.fromEntries(
    servers.map(({ name, transport }) => {
      const runtimeName = appMcpRuntimeName(name);
      const references = (variables: Readonly<Record<string, string>>) =>
        Object.fromEntries(
          Object.entries(variables).map(([key, value], index) => {
            const envName = `TEST_RIG_MCP_${NodeCrypto.createHash("sha256").update(name).digest("hex").slice(0, 16).toUpperCase()}_${index}`;
            environment[envName] = value;
            return [key, "${" + envName + "}"];
          }),
        );
      if (transport.type === "stdio")
        return [
          runtimeName,
          {
            type: "stdio" as const,
            command: transport.command,
            args: [...transport.args],
            env: references(mcpServerVariableRecord(transport.env)),
          },
        ];
      return [
        runtimeName,
        {
          type: "http" as const,
          url: transport.url,
          headers: references(mcpServerVariableRecord(transport.headers)),
        },
      ];
    }),
  );
  return { configs, environment };
}

// ClaudeAdapterV2.test.ts cross-checks these pre-approvals against the
// orchestration toolkits. Browser interactions always keep their own review.
export const READ_ONLY_T3_MCP_TOOLS: ReadonlyArray<string> = [
  "t3_theme_read",
  "t3_submit_output",
  "send_to_user",
  "t3_mcp_servers_read",
  "pull_request_list",
  "pull_request_read",
  "ci_logs",
  "read_pull_request_guide",
  "list_issues",
  "read_issue",
  "list_thread_issues",
  "list_thread_pull_requests",
  "html_preview",
  "html_render",
  "orchestrator_capabilities",
  "list_scheduled_tasks",
  "t3_thread_list",
  "t3_thread_read",
  "task_status",
  "t3_thread_wait",
  "t3_background_wait",
  "t3_worktree_status",
  "t3_worktree_list",
  "t3_project_list",
  "t3_project_read",
  "t3_thread_search",
  "t3_preview_list",
  "t3_environment_read",
];

// Leave room for the hour a user can take to answer request_secret.
export const T3_MCP_TOOL_TIMEOUT_MS = 65 * 60 * 1_000;
