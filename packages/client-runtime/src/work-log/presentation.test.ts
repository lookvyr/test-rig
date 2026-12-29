import { ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  contextCompactionLabel,
  liveThoughtLine,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  workEntryHiddenByToolCallVisibility,
  type WorkLogPresentationEntry,
} from "./presentation.ts";

describe("action tool summaries", () => {
  const readConfiguration: WorkLogPresentationEntry = {
    id: "configure",
    createdAt: "2026-11-07T00:00:00Z",
    label: "test_rig.t3_thread_configure",
    tone: "tool",
    toolLifecycleStatus: "completed",
    structuredPayload: {
      id: TurnItemId.make("configure"),
      type: "dynamic_tool",
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: null,
      toolName: "test_rig.t3_thread_configure",
      input: {},
      output: {},
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-11-07T00:00:00Z"),
    },
  };
  const listQueue: WorkLogPresentationEntry = {
    id: "queue",
    createdAt: "2026-11-07T00:00:01Z",
    label: "mcp__test_rig__t3_queue",
    tone: "tool",
    toolLifecycleStatus: "completed",
    toolData: { arguments: { action: "list" } },
  };

  it("labels configuration and queue reads consistently in rows and groups", () => {
    expect(resolveWorkEntryToolPresentation(readConfiguration)?.displayName).toBe(
      "Read thread configuration",
    );
    expect(resolveWorkEntryToolPresentation(listQueue)?.displayName).toBe("Listed queued messages");
    expect(summarizeToolGroup([readConfiguration, listQueue])).toEqual({
      summary: "Checked thread configuration 1 time and listed queued messages 1 time",
      hasFailure: false,
    });
  });

  it("keeps queue edits separate from reads of the same tool", () => {
    const edit = { ...listQueue, id: "edit", toolData: { input: { action: "edit" } } };
    expect(summarizeToolGroup([listQueue, edit]).summary).toBe(
      "Listed queued messages 1 time and edited 1 queued message",
    );
  });
});

describe("contextCompactionLabel", () => {
  it.each(["pending", "running", "waiting"] as const)(
    "shows an ongoing %s compaction without claiming success",
    (status) => {
      expect(contextCompactionLabel({ status })).toBe("Compacting context");
    },
  );

  it.each(["cancelled", "interrupted"] as const)(
    "shows a %s compaction as stopped even with token counts",
    (status) => {
      expect(
        contextCompactionLabel({ status, beforeTokenCount: 12000, afterTokenCount: 2000 }),
      ).toBe("Context compaction stopped");
    },
  );

  it("distinguishes failure from successful completion", () => {
    expect(contextCompactionLabel({ status: "failed" })).toBe("Context compaction failed");
    expect(contextCompactionLabel({ status: "completed" })).toBe("Context compacted");
    expect(
      contextCompactionLabel({
        status: "completed",
        beforeTokenCount: 12000,
        afterTokenCount: 2000,
      }),
    ).toBe("Context compacted 12K → 2K tokens");
  });
});

describe("tool call visibility", () => {
  const command: WorkLogPresentationEntry = {
    id: "command",
    createdAt: "2026-11-07T00:00:00Z",
    label: "Run tests",
    tone: "tool",
    itemType: "command_execution",
    toolLifecycleStatus: "completed",
  };
  it("hides completed successful calls and preserves running calls until completion", () => {
    expect(workEntryHiddenByToolCallVisibility(command, "showAll")).toBe(false);
    expect(workEntryHiddenByToolCallVisibility(command, "hideSuccessful")).toBe(true);
    expect(
      workEntryHiddenByToolCallVisibility(
        { ...command, toolLifecycleStatus: "inProgress" },
        "hideSuccessful",
      ),
    ).toBe(false);
    for (const visibility of ["hideAll", "zen"] as const) {
      expect(
        workEntryHiddenByToolCallVisibility(
          { ...command, toolLifecycleStatus: "inProgress" },
          visibility,
        ),
      ).toBe(true);
    }
  });
  it.each(["hideSuccessful", "hideAll"] as const)(
    "keeps errors and interaction items in %s",
    (visibility) => {
      expect(
        workEntryHiddenByToolCallVisibility(
          { ...command, toolLifecycleStatus: "failed" },
          visibility,
        ),
      ).toBe(false);
      expect(workEntryHiddenByToolCallVisibility({ ...command, tone: "error" }, visibility)).toBe(
        false,
      );
      for (const itemType of [
        "approval_request",
        "user_input_request",
        "secret_request",
        "subagent",
      ] as const) {
        expect(workEntryHiddenByToolCallVisibility({ ...command, itemType }, visibility)).toBe(
          false,
        );
      }
    },
  );
});

describe("liveThoughtLine", () => {
  it("prefers a bold heading, otherwise the first sentence, without markup", () => {
    expect(liveThoughtLine("**Checking the tests**\nThen more.")).toBe("Checking the tests");
    expect(liveThoughtLine("Reading `src/app.ts` now. Next I will edit it.")).toBe(
      "Reading src/app.ts now.",
    );
    expect(liveThoughtLine("- See [the docs](https://example.com) for *details*")).toBe(
      "See the docs for details",
    );
    expect(liveThoughtLine("   ")).toBe("");
  });
});
