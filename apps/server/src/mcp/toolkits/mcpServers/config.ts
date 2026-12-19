import {
  ALL_PROJECTS_TOOLS_ASSIGNMENT,
  DEFAULT_MCP_SERVER_PROVIDERS,
  McpServerConfig,
  OrchestratorMcpFailure,
  isToolsAssignmentAvailable,
  type McpServerVariable,
  type McpServers,
  type ProjectId,
  type ToolsAssignment,
  type ToolsScopeId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";

import { SecretRequests } from "../../../secrets/SecretRequests.ts";
import type { Inventory, ServerInput, McpValue } from "./tools.ts";

export interface ProjectScope {
  readonly scopeId: ToolsScopeId;
  readonly projectIds: ReadonlyArray<ProjectId>;
}
export const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

function site(url: string) {
  const parsed = URL.parse(url);
  if (parsed === null || !["http:", "https:"].includes(parsed.protocol)) return;
  return parsed.origin;
}

const stored = (variables: ReadonlyArray<McpServerVariable>) =>
  Object.fromEntries(
    variables.map((item) => [item.name, { stored: item.sensitive && !!item.value }]),
  );

/** Even unmarked headers, URL path segments and arguments can contain credentials. */
export function inventory(servers: McpServers, project?: ProjectScope): Inventory {
  return {
    servers: Object.fromEntries(
      Object.entries(servers).flatMap<readonly [string, Inventory["servers"][string]]>(
        ([name, server]) => {
          if (
            project &&
            !isToolsAssignmentAvailable(server.assignment, project.scopeId, project.projectIds)
          )
            return [];
          const { transport, providers, enabled, assignment } = server;
          const common = { providers, enabled, allProjects: assignment.allProjects };
          if (transport.type === "http")
            return [
              [
                name,
                {
                  ...common,
                  type: "http" as const,
                  origin: site(transport.url) ?? "(hidden)",
                  headers: stored(transport.headers),
                },
              ] as const,
            ];
          const executable = transport.command.split(/[/\\]/u).at(-1) ?? "";
          return [
            [
              name,
              {
                ...common,
                type: "stdio" as const,
                command: /^[a-zA-Z0-9_.-]+$/u.test(executable) ? executable : "(hidden)",
                argumentCount: transport.args.length,
                env: stored(transport.env),
              },
            ] as const,
          ];
        },
      ),
    ),
  };
}

function setAssignment(
  previous: ToolsAssignment,
  scope: ProjectScope,
  assigned: boolean,
): ToolsAssignment {
  const ids = (previous.scopeIds ?? []).filter((id) => id !== scope.scopeId);
  const disabled = (previous.disabledScopeIds ?? []).filter((id) => id !== scope.scopeId);
  return {
    ...previous,
    scopeIds: assigned ? [...ids, scope.scopeId] : ids,
    disabledScopeIds: assigned ? disabled : [...disabled, scope.scopeId],
  };
}

function exclusiveTo(server: McpServerConfig, project: ProjectScope) {
  const { assignment } = server;
  return (
    !assignment.allProjects &&
    isToolsAssignmentAvailable(assignment, project.scopeId, project.projectIds) &&
    (assignment.scopeIds ?? []).every((id) => id === project.scopeId) &&
    assignment.projectIds.every((id) => project.projectIds.includes(id))
  );
}

const isVariable = (name: string, http: boolean) =>
  (http ? /^[A-Za-z0-9!#$%&'*+.^_|~-]+$/u : /^[A-Za-z_][A-Za-z0-9_]*$/u).test(name);
const isPrivate =
  /(?:token|secret|authorization|password|passphrase|cookie|api[-_]?key|credential|private[-_]?key)/iu;
const hasControl = (value: string) => /[\p{Cc}\p{Cf}]/u.test(value);

const validateVariables = Effect.fn("mcpServers.validateVariables")(function* (
  entries: ReadonlyArray<readonly [string, McpValue]>,
  http: boolean,
  reusable: ReadonlyArray<McpServerVariable>,
) {
  const names = new Set<string>();
  const references = new Set<string>();
  if (entries.length > 100) return yield* invalid("A server accepts at most 100 variables.");
  for (const [name, value] of entries) {
    const key = http ? name.toLowerCase() : name;
    if (!isVariable(name, http) || names.has(key))
      return yield* invalid("Invalid or duplicate environment variable or header name.");
    names.add(key);
    if (typeof value === "string") {
      if (
        hasControl(value) ||
        (isPrivate.test(name) && !/^\$\{[a-zA-Z_][a-zA-Z0-9_]*\}$/u.test(value))
      )
        return yield* invalid(
          "Use request_secret for credentials. Only plain, single-line configuration values may be supplied directly.",
        );
    } else if ("stored" in value) {
      if (!reusable.some((item) => item.name === name && item.sensitive && item.value.length > 0))
        return yield* invalid(
          "Keep stored credentials only with the same variable and unchanged command, arguments or URL.",
        );
    } else {
      if (references.has(value.secretRef) || hasControl(value.prefix ?? ""))
        return yield* invalid("Use each secret reference once with a single-line prefix.");
      references.add(value.secretRef);
    }
  }
});

export const prepareChange = Effect.fn("mcpServers.prepareChange")(function* (
  input: ServerInput | null,
  previous: McpServerConfig | undefined,
  project: ProjectScope | undefined,
) {
  const inherited = previous?.assignment ?? ALL_PROJECTS_TOOLS_ASSIGNMENT;
  const providers = previous?.providers ?? DEFAULT_MCP_SERVER_PROVIDERS;
  if (!input || (input.command === undefined && input.url === undefined)) {
    if (!previous)
      return yield* invalid("No server exists with this name. Give a command or URL to add one.");
    if (input && (input.enabled === undefined || input.args || input.env || input.headers))
      return yield* invalid(
        "Use enabled alone to switch a server, or supply a complete command or URL.",
      );
    if (project && input?.enabled && !previous.enabled)
      return yield* invalid(
        "This server is switched off globally. Enable it there before assigning it.",
      );
    const next =
      !input && (!project || exclusiveTo(previous, project))
        ? null
        : project
          ? { ...previous, assignment: setAssignment(inherited, project, input?.enabled === true) }
          : { ...previous, enabled: input?.enabled === true };
    return {
      review: {
        operation: !next
          ? "Remove server"
          : project
            ? input?.enabled
              ? "Assign to project"
              : "Remove from project"
            : next.enabled
              ? "Enable"
              : "Disable",
        providers,
        current: inventory({ configured: previous }).servers.configured,
      },
      build: (_projectId: ProjectId) => Effect.succeed(next),
    };
  }
  if (project && previous && !exclusiveTo(previous, project))
    return yield* invalid(
      "A definition shared with another project cannot be replaced here. Use a unique name, or switch its project assignment with enabled.",
    );
  const http = input.url !== undefined;
  if (
    (http &&
      (input.command !== undefined || input.args !== undefined || input.env !== undefined)) ||
    (!http && input.headers !== undefined)
  )
    return yield* invalid("Choose command with args and env, or url with headers.");
  const args = input.args ?? [];
  if (http) {
    const url = URL.parse(input.url!);
    if (
      !url ||
      !site(input.url!) ||
      url.username ||
      url.password ||
      url.hash ||
      [...url.searchParams.keys()].some((key) => isPrivate.test(key)) ||
      hasControl(input.url!)
    )
      return yield* invalid(
        "Use an HTTP(S) URL with no embedded credentials or fragment. Use a secret reference in a header for authentication.",
      );
  } else if (
    !input.command ||
    hasControl(input.command) ||
    args.some(
      (arg) => hasControl(arg) || /^--?(?:token|secret|password|api[-_]?key)(?:=|$)/iu.test(arg),
    )
  ) {
    return yield* invalid(
      "Use a single-line command and arguments. Store credentials in env with a secret reference.",
    );
  }
  const transport = previous?.transport;
  const reusable =
    transport?.type === "http" && transport.url === input.url
      ? transport.headers
      : transport?.type === "stdio" &&
          transport.command === input.command &&
          Equal.equals(transport.args, args)
        ? transport.env
        : [];
  const entries = Object.entries((http ? input.headers : input.env) ?? {});
  yield* validateVariables(entries, http, reusable);
  const assignment = project
    ? setAssignment({ allProjects: false, projectIds: [], disabledProjectIds: [] }, project, true)
    : inherited;
  const enabled = input.enabled ?? previous?.enabled ?? true;
  const review = {
    operation: previous ? "Replace server" : "Add server",
    ...(http ? { url: input.url } : { command: input.command, args }),
    enabled,
    providers,
    ...(entries.length
      ? {
          variables: Object.fromEntries(
            entries.map(([key, value]) => [
              key,
              typeof value === "string"
                ? value
                : "stored" in value
                  ? "Keep saved secret"
                  : "Use requested secret",
            ]),
          ),
        }
      : {}),
  };
  return {
    review,
    build: (projectId: ProjectId) =>
      Effect.gen(function* () {
        const requests = yield* SecretRequests;
        const variables = yield* Effect.forEach(entries, ([name, value]) =>
          Effect.gen(function* () {
            if (typeof value === "string") return { name, value, sensitive: false };
            if ("stored" in value) return { name, value: "", sensitive: true, valueRedacted: true };
            const raw = yield* requests
              .consume({ ref: value.secretRef, projectId })
              .pipe(
                Effect.mapError(() =>
                  invalid("The secret is unavailable or has expired. Request a new one."),
                ),
              );
            if (!raw || (http && hasControl(raw)))
              return yield* invalid("The requested credential cannot be used in this field.");
            return { name, value: (value.prefix ?? "") + raw, sensitive: true };
          }),
        );
        const result: McpServerConfig = {
          enabled,
          providers,
          assignment,
          transport: http
            ? { type: "http", url: input.url!, headers: variables }
            : { type: "stdio", command: input.command!, args, env: variables },
        };
        if (!valid(result)) return yield* invalid("Test Rig could not validate this server.");
        return result;
      }),
  };
});
const valid = Schema.is(McpServerConfig);
