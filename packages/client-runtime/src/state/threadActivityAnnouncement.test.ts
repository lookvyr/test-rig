import { RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import {
  nextThreadAnnouncement,
  announcedRun,
  type ThreadActivitySnapshot,
  type ThreadAnnouncementMemory,
} from "./threadActivityAnnouncement.ts";

const firstRun = RunId.make("run-1");
const secondRun = RunId.make("run-2");

const idle = (
  runId: RunId | null,
  runStatus: ThreadActivitySnapshot["runStatus"],
): ThreadActivitySnapshot => ({ status: "idle", requestId: null, runId, runStatus });
const busy = (
  status: Exclude<ThreadActivitySnapshot["status"], "idle"> = "working",
  runId: RunId | null = secondRun,
  runStatus: ThreadActivitySnapshot["runStatus"] = "running",
  requestId: string | null = status === "working" ? null : "request-1",
): ThreadActivitySnapshot => ({ status, requestId, runId, runStatus });

function speak(snapshots: ReadonlyArray<ThreadActivitySnapshot>) {
  let memory: ThreadAnnouncementMemory | null = null;
  const spoken: string[] = [];
  for (const snapshot of snapshots) {
    const result = nextThreadAnnouncement(memory, snapshot);
    memory = result.memory;
    if (result.announcement !== null) spoken.push(result.announcement);
  }
  return spoken;
}

describe("nextThreadAnnouncement", () => {
  it("follows a turn from start to finish", () => {
    expect(
      speak([idle(firstRun, "completed"), busy(), busy(), idle(secondRun, "completed")]),
    ).toEqual(["Working", "Done"]);
  });

  it("stays silent when a thread opens mid-turn or after one", () => {
    expect(speak([idle(firstRun, "completed"), idle(firstRun, "completed")])).toEqual([]);
    expect(speak([busy(), busy()])).toEqual([]);
  });

  it("announces each request once without repeating that work resumed", () => {
    expect(
      speak([
        busy(),
        busy("approval"),
        busy("approval"),
        busy(),
        busy("input"),
        idle(secondRun, "completed"),
      ]),
    ).toEqual(["Needs approval", "Needs your input", "Done"]);
  });

  it("waits through a send gap and never reads the previous result as the new turn's", () => {
    expect(
      speak([
        idle(firstRun, "completed"),
        busy("working", firstRun, "completed"),
        busy("working", secondRun, "preparing"),
        idle(secondRun, "running"),
        busy(),
        idle(secondRun, "failed"),
        idle(secondRun, "failed"),
      ]),
    ).toEqual(["Working", "Failed"]);
    expect(
      speak([
        idle(firstRun, "completed"),
        busy("working", firstRun, "completed"),
        idle(firstRun, "completed"),
      ]),
    ).toEqual(["Working"]);
  });

  it("reads a stop once when a thread was opened while running", () => {
    expect(speak([busy(), idle(secondRun, "interrupted"), idle(secondRun, "cancelled")])).toEqual([
      "Stopped",
    ]);
  });

  it("ignores an unsent cancelled message when finding the turn outcome", () => {
    const cancelled = { runId: secondRun, status: "cancelled", startedAt: null } as const;
    const ran = { id: firstRun, status: "completed" } as OrchestrationV2Run;
    const queued = { id: secondRun, status: "cancelled", startedAt: null } as OrchestrationV2Run;
    expect(announcedRun(cancelled, [ran, queued])).toEqual({
      runId: firstRun,
      status: "completed",
    });
  });
});
