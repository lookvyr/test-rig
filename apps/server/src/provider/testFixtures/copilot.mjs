#!/usr/bin/env node
// Minimal headless CLI peer. Exercises the real SDK transport, including server-initiated requests.
import * as NodeCrypto from "node:crypto";

let buffer = Buffer.alloc(0);
let sessionId;
let servers;
let systemMessage;
let sessionTrust;
let shellRunning = false;
let deferRoster = false;
function send(message) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
}
function emit(type, data, ephemeral = false) {
  send({
    method: "session.event",
    params: {
      sessionId,
      event: {
        id: NodeCrypto.randomUUID(),
        type,
        timestamp: new Date().toISOString(),
        parentId: null,
        data,
        ephemeral,
      },
    },
  });
}
function finish(content) {
  const messageId = NodeCrypto.randomUUID();
  emit("assistant.message_delta", { messageId, deltaContent: content.slice(0, 5) }, true);
  emit("assistant.message_delta", { messageId, deltaContent: content.slice(5) }, true);
  emit("assistant.message", { messageId, content });
  emit("assistant.turn_end", { turnId: "0" });
  emit("assistant.idle", {}, true);
}
function receive({ id, method, params = {}, result }) {
  if (id === "question") return finish("Selected " + result.answer);
  if (id === undefined) return;
  const reply = (result = {}) => send({ id, result });
  switch (method) {
    case "connect":
    case "ping":
    case "status.get":
      return reply({ version: "1.0.129", protocolVersion: 4 });
    case "auth.getStatus":
      return reply({
        isAuthenticated: process.env.FIXTURE_AUTH !== "off",
        login: "fixture",
        authType: "user",
      });
    case "account.getCurrentAuth":
      return reply({ authInfo: { copilotUser: { chat_enabled: true } } });
    case "models.list":
      if (process.env.FIXTURE_CATALOG) {
        return reply({
          models: [],
          auto: {
            defaultTier: "balance",
            tiers: [
              {
                id: "balance",
                displayName: "Standard",
                type: "auto",
                status: { enabled: process.env.FIXTURE_CATALOG === "free", pickerVisible: true },
              },
              {
                id: "hydrafusion",
                displayName: "High",
                type: "fusion",
                status: { enabled: false, pickerVisible: true },
              },
            ],
          },
        });
      }
      return reply({
        models: [
          { id: "auto", name: "Auto" },
          { id: "blocked", name: "Hidden", policy: { state: "disabled" } },
          { id: "fixture", name: "Fixture Model" },
        ],
      });
    case "skills.discover":
      return reply({ skills: [] });
    case "mcp.discover":
      return reply({ servers: [] });
    case "agents.discover":
    case "session.agent.list":
      return reply({ agents: [] });
    case "session.create":
    case "session.resume":
      if (!params.github?.fetchManagedSettings) throw Error("Missing managed settings");
      sessionId = params.sessionId;
      servers = params.mcp?.servers;
      systemMessage = params.systemMessage?.content;
      sessionTrust = {
        method,
        workspace: params.filesystem?.trustWorkingDirectory ?? null,
        hooks: params.hooks?.enableRepositoryHooks,
        discovery: params.enableConfigDiscovery,
        skills: params.skills?.enabled,
        tools: params.tools?.availableTools ?? null,
        lsp: !params.tools?.excludedTools?.includes("lsp"),
        ownsPrWait: systemMessage?.includes("watch_pull_request") ?? false,
      };
      return reply({ sessionId });
    case "sessions.checkInUse":
      return reply({ inUse: params.sessionIds.filter((id) => id === "busy-parent") });
    case "sessions.readPersistedEvents": {
      const first = params.cursor === undefined;
      const expired = !first && params.sessionId === "expired-parent";
      const message = { type: "user.message", data: { clientTurnId: "later" } };
      return reply({
        events: first
          ? [{ ...message, id: "nested", agentId: "child" }]
          : expired
            ? []
            : [{ ...message, id: "next-root" }],
        cursor: first ? "second-page" : "end",
        cursorStatus: expired ? "expired" : "ok",
        hasMore: first,
      });
    }
    case "sessions.fork":
      return reply({ sessionId: `fork-${params.sessionId}-${params.toEventId ?? "head"}` });
    case "session.permissions.setMode":
      return reply({ mode: params.mode });
    case "session.permissions.configure":
      return reply({ success: true });
    case "session.model.switchTo":
      return reply({ status: "applied" });
    case "session.mcp.list":
      return reply({ servers: [{ name: "tru-docs", status: "connected" }] });
    case "session.mcp.restartServer":
      if (params.serverName !== "tru-docs") throw Error("Unexpected MCP server");
      return reply();
    case "session.tasks.list":
      return reply({
        tasks: shellRunning
          ? [
              {
                id: "shell-1",
                type: "shell",
                status: "running",
                executionMode: "async",
                command: "echo hello",
                description: "Test command",
              },
            ]
          : [],
      });
    case "session.tasks.cancel":
      shellRunning = false;
      reply({ cancelled: params.id === "shell-1" });
      if (deferRoster) return;
      return emit("session.background_tasks_changed", {}, true);
    case "session.getEvents":
      return reply({ events: [] });
    case "user.settings.get":
      return reply({ settings: {} });
    case "session.abort":
      reply();
      emit("assistant.idle", { aborted: true }, true);
      if (deferRoster) emit("session.background_tasks_changed", {}, true);
      return;
    case "session.detach":
    case "session.delete":
      return reply({ success: true });
    case "session.sendAndWait":
      return reply({
        response: {
          type: "assistant.message",
          data: {
            content: JSON.stringify({ title: "Translate the greeting", needsRefinement: false }),
          },
        },
      });
    case "session.send": {
      reply({ messageId: NodeCrypto.randomUUID() });
      emit("user.message", { content: params.prompt, clientTurnId: params.clientTurnId });
      emit("assistant.turn_start", { turnId: "0" });
      if (params.prompt === "hold") return;
      if (params.prompt === "instructions") return finish(systemMessage ?? "");
      if (params.prompt === "trust") return finish(JSON.stringify(sessionTrust));
      if (params.prompt === "mcp") return finish(JSON.stringify(servers ?? {}));
      if (params.prompt === "background" || params.prompt === "background-hold") {
        deferRoster = params.prompt === "background-hold";
        shellRunning = true;
        emit("session.background_tasks_changed", {}, true);
        if (deferRoster) return;
        return finish("Started shell-1");
      }
      if (params.prompt === "ask")
        return send({
          id: "question",
          method: "userInput.request",
          params: {
            sessionId,
            requestId: "prompt",
            question: "Choose a color",
            choices: ["Blue", "Green"],
          },
        });
      if (params.prompt === "launch" || params.prompt === "edit") {
        const permissionRequest =
          params.prompt === "launch"
            ? {
                kind: "mcp",
                toolCallId: "launch",
                serverName: "test_rig",
                toolName: "t3_thread_launch",
              }
            : {
                kind: "write",
                toolCallId: "edit",
                fileName: "color.txt",
                intention: "Edit color.txt",
                diff: "+blue",
              };
        emit("permission.requested", {
          requestId: "permission",
          permissionRequest,
          promptRequest: permissionRequest,
          approvalPolicy: {
            requiresHumanApproval: params.prompt === "edit",
            hostAutoApprovalAllowed: true,
          },
        });
        return;
      }
      const toolCallId = NodeCrypto.randomUUID();
      emit("tool.execution_start", {
        toolCallId,
        toolName: "bash",
        arguments: { command: "echo hello" },
      });
      emit("tool.execution_complete", {
        toolCallId,
        success: true,
        result: { content: "hello" },
        shellExecution: { exitCode: 0 },
      });
      return finish("Hello from the local fixture");
    }
    default:
      if (method.endsWith("handlePendingPermissionRequest")) {
        reply();
        return finish("Permission: " + params.result?.kind);
      }
      return reply();
  }
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const end = buffer.indexOf("\r\n\r\n");
    if (end < 0) return;
    const length = Number(
      buffer
        .subarray(0, end)
        .toString()
        .match(/Content-Length: (\d+)/i)[1],
    );
    if (buffer.length < end + 4 + length) return;
    const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString());
    buffer = buffer.subarray(end + 4 + length);
    receive(message);
  }
});
