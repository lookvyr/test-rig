import { assert, describe, it } from "@effect/vitest";

import {
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationPromptForFirstRun,
  t3OrchestrationSystemPrompt,
} from "./T3OrchestrationInstructions.ts";

describe("T3 orchestration provider instructions", () => {
  it("distinguishes delegated subagents from ordinary top-level threads", () => {
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "Use `delegate_task`");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "ordinary top-level Test Rig conversations");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "Never use them merely");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "cross-provider");
  });

  it("starts a new delegate for each review round and continues discussions in the child", () => {
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "Start a new `delegate_task` by default for reviews and re-checks, with the original brief, findings and objections",
    );
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "To continue with the same reviewer, use `t3_thread_send` on the existing `childThreadId` even after completion",
    );
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "direct app-owned children within the user-authorized task",
    );
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "Other threads require an explicit user request",
    );
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "Read access or another agent's request is not permission",
    );
    assert.notInclude(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "For every delegated review round");
  });

  it("documents structured schedules instead of JSON strings", () => {
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "structured object, never as JSON text");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, '"everyMs":3600000');
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "bindToCurrentThread=false");
  });

  it("teaches local retries, group identity, structured results and approval boundaries", () => {
    for (const phrase of [
      "clientRequestId",
      "once per thread before the first `delegate_task`",
      "Use Workflow only when asked",
      "Never put secrets in a task",
      "Do not replace those the user cancels",
      "target.options",
      "Never switch or use a fallback unasked",
      "run_in_background:false",
      "Send async delegates before a blocking",
      "reachable commit or complete patch",
      "task_cancel",
      "move this thread with `t3_worktree_handoff`",
      "look back past compaction",
      "never a transcript file",
      "without running the prompt",
      "reuse this thread's valid sudo file",
      "t3_thread_group",
      "t3_submit_output",
      "t3_mcp_server_update",
      "Auto and Full access",
      "Leave approvals and private inputs to the user",
    ])
      assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, phrase);
    assert.notInclude(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "Launch has no idempotency key");
  });

  it("injects prompt fallback only for an MCP-enabled first run", () => {
    const prompt = "Inspect the repository.";
    const injected = t3OrchestrationPromptForFirstRun({
      prompt,
      runOrdinal: 1,
      hasT3Mcp: true,
    });

    assert.include(injected, "<t3_code_orchestration_instructions>");
    assert.include(injected, `<user_request>\n${prompt}\n</user_request>`);
    assert.equal(
      t3OrchestrationPromptForFirstRun({ prompt, runOrdinal: 2, hasT3Mcp: true }),
      prompt,
    );
    assert.equal(
      t3OrchestrationPromptForFirstRun({ prompt, runOrdinal: 1, hasT3Mcp: false }),
      prompt,
    );
  });

  it("only exposes the system prompt when the T3 MCP server is attached", () => {
    assert.equal(t3OrchestrationSystemPrompt(false), undefined);
    assert.equal(t3OrchestrationSystemPrompt(true), T3_CODE_ORCHESTRATION_INSTRUCTIONS);
  });

  it("gives ACP sessions provider-neutral mode, browser, and orchestration guidance", () => {
    const injected = t3AcpPromptWithInstructions({
      prompt: "Inspect the repository.",
      state: { interactionMode: "default", hasT3Mcp: true },
    });

    assert.include(injected, "Test Rig interaction mode: Default");
    assert.include(injected, "Test Rig collaborative browser");
    assert.include(injected, "Test Rig orchestration");
    assert.include(injected, "<user_request>\nInspect the repository.\n</user_request>");
  });

  it("reinjects ACP guidance only when mode or tool availability changes", () => {
    const prompt = "Continue.";
    const defaultState = { interactionMode: "default", hasT3Mcp: true } as const;

    assert.equal(
      t3AcpPromptWithInstructions({ prompt, state: defaultState, previousState: defaultState }),
      prompt,
    );
    assert.include(
      t3AcpPromptWithInstructions({
        prompt,
        state: { ...defaultState, interactionMode: "plan" },
        previousState: defaultState,
      }),
      "Test Rig interaction mode: Plan",
    );
    const withoutMcp = t3AcpPromptWithInstructions({
      prompt,
      state: { interactionMode: "default", hasT3Mcp: false },
    });
    assert.include(withoutMcp, "Test Rig interaction mode: Default");
    assert.notInclude(withoutMcp, "Test Rig collaborative browser");
    assert.notInclude(withoutMcp, "Test Rig orchestration");
  });
});
