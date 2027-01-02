import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { captainBrief } from "./captain.ts";

it("refreshes older captains once when PR watches move to their workers", () => {
  const old = DateTime.makeUnsafe("2027-01-02T12:00:00Z");
  const thread = { captain: { promotedAt: DateTime.formatIso(old) } };
  const heard = [{ startedAt: old, sameConversation: true }];
  const now = DateTime.makeUnsafe("2027-01-02T18:00:00Z");
  expect(captainBrief(thread, heard, null, now, null)).toContain("watch the PR itself");

  heard.push({ startedAt: now, sameConversation: true });
  expect(captainBrief(thread, heard, null, now, null)).toBe("");
});
