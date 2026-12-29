import type {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  ThreadToolOverrides,
  ResolvedMcpServer,
} from "@t3tools/contracts";
import type * as Effect from "effect/Effect";

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  readonly subagent?: boolean;
  /** Read live when a native goal would re-prompt while waiting on Test Rig work. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
  /** Prompt hints only. The server checks live integration settings on every request. */
  readonly githubEnabled?: boolean;
  readonly jiraEnabled?: boolean;
  readonly browserToolsAvailable: boolean;
  readonly projectId?: ProjectId;
  readonly appMcpServers?: ReadonlyArray<ResolvedMcpServer>;
  readonly skillCatalogue?: string;
  readonly toolOverrides?: ThreadToolOverrides;
  readonly capabilities?: ReadonlySet<string>;
}

const sessionsByThread = new Map<ThreadId, McpProviderSessionConfig>();

export function setMcpProviderSession(config: McpProviderSessionConfig): void {
  sessionsByThread.set(config.threadId, config);
}

export function readMcpProviderSession(threadId: ThreadId): McpProviderSessionConfig | undefined {
  return sessionsByThread.get(threadId);
}

export function clearMcpProviderSession(threadId: ThreadId): void {
  sessionsByThread.delete(threadId);
}

export function clearAllMcpProviderSessions(): void {
  sessionsByThread.clear();
}
