import type { PullRequestCheck, PullRequestCheckStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { dedupeChecks } from "./pullRequestChecks.ts";

function entry(
  name: string,
  status: PullRequestCheckStatus,
  extra: {
    readonly workflowName?: string | null;
    readonly at?: string | null;
    readonly sequence?: number;
  } = {},
): {
  readonly check: PullRequestCheck;
  readonly workflowName: string | null;
  readonly at: string | null;
  readonly sequence?: number;
} {
  return {
    check: { name, status, description: null, url: null },
    workflowName: extra.workflowName ?? null,
    at: extra.at ?? null,
    ...(extra.sequence === undefined ? {} : { sequence: extra.sequence }),
  };
}

describe("dedupeChecks", () => {
  // regression: #20094 runs were compared as timestamp text, picking the older run
  it.each([
    ["2026-10-16T12:00:00+02:00", "2026-10-16T10:30:00Z"],
    ["2026-10-16T10:30:00Z", "2026-10-16T10:30:00.001Z"],
    ["2026-10-16T10:30:00.123001Z", "2026-10-16T10:30:00.12301Z"],
    ["2026-10-16T10:30:00.120001Z", "2026-10-16T10:30:00.121Z"],
  ])("keeps the newer instant between %s and %s in either listing order", (older, newer) => {
    const oldRun = entry("build", "success", { at: older });
    const newRun = entry("build", "failure", { at: newer });

    expect(
      [
        [oldRun, newRun],
        [newRun, oldRun],
      ].map((runs) => dedupeChecks(runs)[0]?.status),
    ).toEqual(["failure", "failure"]);
  });

  it("takes the higher sequence when instants tie, whichever is listed first", () => {
    const final = entry("build", "success", { at: "2026-10-12T10:14:29Z", sequence: 15 });
    const pending = entry("build", "pending", { at: "2026-10-12T10:14:29Z", sequence: 14 });

    expect(
      [
        [final, pending],
        [pending, final],
      ].map((runs) => dedupeChecks(runs)[0]?.status),
    ).toEqual(["success", "success"]);
  });

  it("keeps the newest run of a check the host listed twice", () => {
    const checks = dedupeChecks([
      entry("Prepare PR size config", "success", {
        workflowName: "PR Size",
        at: "2026-08-11T16:06:25Z",
      }),
      entry("Prepare PR size config", "pending", {
        workflowName: "PR Size",
        at: "2026-08-11T17:01:04Z",
      }),
    ]);

    expect(checks.map((check) => [check.name, check.status])).toEqual([
      ["Prepare PR size config", "pending"],
    ]);
  });

  it("holds a check at the place it first appeared, so a re-run does not reshuffle the list", () => {
    const checks = dedupeChecks([
      entry("lint", "success", { workflowName: "CI", at: "2026-08-11T16:00:00Z" }),
      entry("test", "success", { workflowName: "CI", at: "2026-08-11T16:00:00Z" }),
      entry("lint", "failure", { workflowName: "CI", at: "2026-08-11T18:00:00Z" }),
    ]);

    expect(checks.map((check) => [check.name, check.status])).toEqual([
      ["lint", "failure"],
      ["test", "success"],
    ]);
  });

  it("keeps distinct workflow and check pairs even when their names join to the same text", () => {
    const checks = dedupeChecks([
      entry("Linux tests", "success", {
        workflowName: "Build",
        at: "2026-08-11T16:00:00Z",
      }),
      entry("tests", "success", {
        workflowName: "Build Linux",
        at: "2026-08-11T19:00:00Z",
      }),
      entry("Linux tests", "failure", {
        workflowName: "Build",
        at: "2026-08-11T18:00:00Z",
      }),
    ]);

    expect(checks.map((check) => [check.name, check.status])).toEqual([
      ["Linux tests", "failure"],
      ["tests", "success"],
    ]);
  });

  it("loses a run that never said when it happened to one that did, whichever came first", () => {
    const undated = dedupeChecks([
      entry("build", "success", { at: "2026-08-11T16:00:00Z" }),
      entry("build", "pending"),
    ]);
    const dated = dedupeChecks([
      entry("build", "pending"),
      entry("build", "success", { at: "2026-08-11T16:00:00Z" }),
    ]);

    expect([undated[0]?.status, dated[0]?.status]).toEqual(["success", "success"]);
  });

  it("takes the last copy when neither run is dated, which is how an update is listed", () => {
    const checks = dedupeChecks([entry("build", "pending"), entry("build", "failure")]);

    expect(checks.map((check) => check.status)).toEqual(["failure"]);
  });

  it("keeps two workflows that name a job the same thing, and says which is which", () => {
    const checks = dedupeChecks([
      entry("build", "success", { workflowName: "CI", at: "2026-08-11T16:00:00Z" }),
      entry("build", "failure", { workflowName: "Release", at: "2026-08-11T16:00:00Z" }),
    ]);

    expect(checks.map((check) => [check.name, check.status])).toEqual([
      ["Release / build", "failure"],
      ["CI / build", "success"],
    ]);
  });

  it("leaves a colliding check with no workflow of its own unqualified", () => {
    // An app-provided check run belongs to no workflow, which GitHub reports as an empty name.
    const checks = dedupeChecks([
      entry("build", "success", { workflowName: "", at: "2026-08-11T16:00:00Z" }),
      entry("build", "failure", { workflowName: "CI", at: "2026-08-11T16:00:00Z" }),
    ]);

    expect(checks.map((check) => check.name)).toEqual(["CI / build", "build"]);
  });
});
