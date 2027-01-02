import type { ServerSettings } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { ProjectionLimitRecoveryCandidate } from "./ProjectionStore.ts";

/** Identifies automatic arms, so an explicit re-enable after Stop still works. */
export const LIMIT_ARM_COMMAND_PREFIX = "limit-arm:";

/** One eligibility check for the recovery sweep, settlement and worktree cleanup. */
export function limitRecoveryReset(thread: ProjectionLimitRecoveryCandidate): number | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  return resetMs;
}

/** Covers both an armed resume and the interval before the next recovery sweep. */
export function heldForLimitRecovery(
  thread: ProjectionLimitRecoveryCandidate,
  settings: Pick<ServerSettings, "autoResumeLimitedThreads" | "snoozeLimitedThreads">,
  nowMs: number,
): boolean {
  const reset = limitRecoveryReset(thread);
  if (reset === null) return false;
  const armed = thread.limitRecovery;
  if (
    armed != null &&
    armed.runId === thread.latestRunId &&
    armed.resetAt === thread.usageLimitResetAt
  )
    return armed.autoResume || (armed.snooze === true && reset > nowMs);
  return settings.autoResumeLimitedThreads || (settings.snoozeLimitedThreads && reset > nowMs);
}
