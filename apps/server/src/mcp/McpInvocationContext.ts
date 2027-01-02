import {
  type EnvironmentId,
  McpCapabilityUnavailableError,
  PreviewAutomationUnavailableError,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import type { WorkflowClient } from "../auth/EnvironmentAuth.ts";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";

const ALL_MCP_CAPABILITIES = [
  "preview",
  "orchestration",
  "worktree",
  "device",
  "pull-requests",
  "background-wait",
  "captain",
] as const;
export type McpCapability = (typeof ALL_MCP_CAPABILITIES)[number];

export interface McpInvocationScope {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly capabilities: ReadonlySet<McpCapability>;
  readonly subagent?: boolean;
  readonly issuedAt: number;
  /** Sampled for each request, including discovery, so a live credential follows Labs. */
  readonly threadGroups?: boolean;
  readonly githubEnabled?: boolean;
  readonly jiraAccess?: "links" | "full" | undefined;
}

/** Deliberately disjoint from provider sessions. No workflow client can act as a thread. */
export class WorkflowClientContext extends Context.Service<WorkflowClientContext, WorkflowClient>()(
  "t3/mcp/McpInvocationContext/WorkflowClientContext",
) {}

export class McpInvocationContext extends Context.Service<
  McpInvocationContext,
  McpInvocationScope
>()("t3/mcp/McpInvocationContext") {}

/** A native turn may start while an MCP call waits. Revalidate its credential before acting. */
export const credentialIsCurrent = Context.Reference<Effect.Effect<boolean>>(
  "t3/mcp/credentialIsCurrent",
  { defaultValue: () => Effect.succeed(true) },
);

/** Only advertise operations that need GitHub when the hosting integration is enabled.
 * Handlers still check the current setting before making a request. */
export const githubEnabled = (): boolean => {
  const fiber = Fiber.getCurrent();
  return (
    !!fiber && Context.getOrUndefined(fiber.context, McpInvocationContext)?.githubEnabled === true
  );
};

/** Delegated children report PR state to their parent. A parent can always clear a local watch. */
export const hiddenFromSubagents = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return !!scope && scope.subagent !== true;
};

/** `McpSchema.EnabledWhen` for the one way a captain speaks to the user. */
export const captainsOnly = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return scope?.capabilities.has("captain") === true;
};

export const previewEnabled = (): boolean => {
  const fiber = Fiber.getCurrent();
  return (
    !!fiber &&
    Context.getOrUndefined(fiber.context, McpInvocationContext)?.capabilities.has("preview") ===
      true
  );
};

export const backgroundWaitEnabled = (): boolean => {
  const fiber = Fiber.getCurrent();
  return (
    !!fiber &&
    Context.getOrUndefined(fiber.context, McpInvocationContext)?.capabilities.has(
      "background-wait",
    ) === true
  );
};

/** The same issue tool names serve GitHub and opted-in Jira projects. */
export const issueEnabled = (linksOnly = false) => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return (
    scope?.githubEnabled === true ||
    scope?.jiraAccess === "full" ||
    (linksOnly && scope?.jiraAccess === "links")
  );
};

/** Discovery only. The write handler and the orchestrator check the setting as well. */
export const hiddenWhileThreadGroupsOff = (): boolean => {
  const fiber = Fiber.getCurrent();
  return (
    !!fiber && Context.getOrUndefined(fiber.context, McpInvocationContext)?.threadGroups === true
  );
};

/** The error a missing capability surfaces as; preview keeps its own so the broker can route it. */
export type McpCapabilityError<C extends McpCapability> = C extends "preview"
  ? PreviewAutomationUnavailableError
  : McpCapabilityUnavailableError;

const missingCapability = (
  invocation: McpInvocationScope,
  capability: McpCapability,
): PreviewAutomationUnavailableError | McpCapabilityUnavailableError => {
  const fields = {
    environmentId: invocation.environmentId,
    threadId: invocation.threadId,
    providerSessionId: invocation.providerSessionId,
    providerInstanceId: invocation.providerInstanceId,
  };
  return capability === "preview"
    ? new PreviewAutomationUnavailableError({ capability, ...fields })
    : new McpCapabilityUnavailableError({ capability, ...fields });
};

export const requireMcpCapability = <const C extends McpCapability>(
  capability: C,
): Effect.Effect<McpInvocationScope, McpCapabilityError<C>, McpInvocationContext> =>
  McpInvocationContext.pipe(
    Effect.filterOrFail(
      (invocation) => invocation.capabilities.has(capability),
      // The conditional type narrows what the literal argument decided at runtime.
      (invocation) => missingCapability(invocation, capability) as McpCapabilityError<C>,
    ),
    Effect.withSpan("mcp.requireCapability"),
  );
