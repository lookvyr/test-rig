import {
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type ThreadGroup,
} from "@t3tools/contracts";
import { randomUuidV4 } from "./RandomUuid.ts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { graphemePrefix, graphemeSegmenter } from "../utils/graphemePrefix.ts";

/** Adopted threads keep their original group through whole-group edits. Legacy
 * delegates with an inherited group were never members in their own right. */
export const canRetainGroup = (thread: OrchestrationV2AppThread) =>
  thread.sideOfThreadId == null &&
  isListedThreadLineage(thread.takenOver?.lineage ?? thread.lineage);

export const canShareGroup = (
  thread: Pick<OrchestrationV2AppThread, "lineage" | "sideOfThreadId" | "deletedAt">,
) =>
  thread.deletedAt == null &&
  thread.sideOfThreadId == null &&
  isListedThreadLineage(thread.lineage);

export const newGroupFor = (title: string) =>
  randomUuidV4.pipe(
    Effect.map((id): ThreadGroup => ({
      id,
      name: graphemePrefix(title.replace(/[\p{Cc}\s]+/gu, " ").trim(), 80).trim() || "Thread group",
    })),
  );

/** Only active, listed members determine whether the destination is entirely asleep. */
export function groupWakeTime(members: readonly OrchestrationV2AppThread[], now: DateTime.Utc) {
  let last: DateTime.Utc | undefined;
  for (const member of members) {
    if (
      !canShareGroup(member) ||
      member.archivedAt !== null ||
      member.settledAt != null ||
      member.settledOverride === "settled"
    )
      continue;
    const until = member.snoozedUntil;
    if (!until || member.pinnedAt != null || DateTime.isLessThanOrEqualTo(until, now))
      return undefined;
    if (last === undefined || DateTime.isGreaterThan(until, last)) last = until;
  }
  return last;
}

export const validGroupIcon = (icon: NonNullable<ThreadGroup["icon"]>) => {
  if (icon.kind === "lucide") return true;
  const text = icon.kind === "emoji" ? icon.emoji : icon.text;
  return Array.from(graphemeSegmenter().segment(text)).length <= (icon.kind === "emoji" ? 1 : 2);
};
