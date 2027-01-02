import {
  orderKeyBetween as between,
  savedOrderSlot as savedSlot,
  orderSlotAt as slotAt,
} from "@t3tools/shared/pinOrderKey";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

type OrderRow = Pick<EnvironmentThreadShell, "id" | "environmentId" | "createdAt"> &
  Partial<
    Pick<
      EnvironmentThreadShell,
      "captain" | "unsettledAt" | "latestRun" | "activeOrderKey" | "activeOrderAt" | "pinOrderKey"
    >
  >;

export type OrderedSection = "active" | "pinned";
export type Placement = "before" | "after";
export type OrderDestination =
  | { readonly target: string; readonly placement: Placement }
  | "up"
  | "down";
export type SidebarOrder<T extends OrderRow> = {
  readonly rows: T[];
  readonly move: (
    source: string,
    destination: OrderDestination,
    now: number,
    include?: (thread: T) => boolean,
  ) => { thread: T; orderKey: string } | null;
};

function timestamp(iso: string | null | undefined) {
  return (iso && Date.parse(iso)) || 0;
}

const digits = "abcdefghijklmnopqrstuvwxyz";

// The suffix distinguishes simultaneous creations, same-position drops on
// different clients and identical thread IDs on different servers. Build it
// only for ties or the two neighbors of a drop.
function suffix(row: OrderRow) {
  let result = "a";
  for (const part of [row.id, row.environmentId]) {
    for (let i = 0; i < part.length; i++) {
      let value = part.charCodeAt(i) + 1;
      let encoded = "";
      for (let digit = 0; digit < 4; digit++) {
        encoded = digits.charAt(value % 26) + encoded;
        value = Math.floor(value / 26);
      }
      result += encoded;
    }
    result += "aaaa";
  }
  return result + "n";
}

export function sidebarOrder<T extends OrderRow>(
  section: OrderedSection,
  threads: readonly T[],
  returnedAt?: (thread: T) => number | undefined,
): SidebarOrder<T> {
  const entries = threads.map((thread) => {
    const created = timestamp(thread.createdAt);
    const returned =
      section === "active" && !thread.captain && returnedAt
        ? Math.max(
            timestamp(thread.latestRun?.requestedAt),
            timestamp(thread.latestRun?.completedAt),
            returnedAt(thread) ?? 0,
          )
        : 0;
    const anchor =
      section === "pinned" ? created : Math.max(created, timestamp(thread.unsettledAt), returned);
    const manual =
      section === "pinned"
        ? savedSlot(thread.pinOrderKey)
        : thread.activeOrderAt && returned > timestamp(thread.activeOrderAt)
          ? null
          : savedSlot(thread.activeOrderKey);
    return { thread, anchor, manual };
  });
  type Entry = (typeof entries)[number];
  const slot = (entry: Entry) => entry.manual ?? slotAt(entry.anchor);
  const fullKey = (entry: Entry) => slot(entry) + suffix(entry.thread);
  const keyOf = ({ thread }: Entry) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  entries.sort((a, b) => {
    if (section === "active" && !!a.thread.captain !== !!b.thread.captain)
      return a.thread.captain ? -1 : 1;
    if (!a.manual && !b.manual && a.anchor !== b.anchor) return b.anchor - a.anchor;
    const x = slot(a);
    const y = slot(b);
    if (x.startsWith(y) || y.startsWith(x)) {
      const left = fullKey(a);
      const right = fullKey(b);
      return left === right ? 0 : left < right ? -1 : 1;
    }
    return x < y ? -1 : 1;
  });
  return {
    rows: entries.map((entry) => entry.thread),
    move(source, destination, now, include) {
      const moving = entries.find((entry) => keyOf(entry) === source);
      if (!moving) return null;
      // Active captains keep their own order above normal cards. Pins are always manual.
      const peers = entries.filter(
        ({ thread }) =>
          (section === "pinned" || !!thread.captain === !!moving.thread.captain) &&
          (!include || include(thread)),
      );
      const from = peers.findIndex((row) => keyOf(row) === source);
      if (from < 0) return null;
      const other = peers.filter((_, index) => index !== from);
      let to: number;
      if (typeof destination === "string") {
        to = from + (destination === "up" ? -1 : 1);
      } else {
        const target = other.findIndex((row) => keyOf(row) === destination.target);
        if (target < 0) return null;
        to = target + (destination.placement === "before" ? 0 : 1);
      }
      if (to === from || to < 0 || to > other.length) return null;
      const left = other[to - 1];
      const right = other[to];
      const after = right ? fullKey(right) : null;
      // Leave room above a top drop for the next new or returning thread.
      const ceiling = slotAt(now);
      const before = left ? fullKey(left) : after && ceiling < after ? ceiling : null;
      const orderKey = between(before, after);
      return orderKey ? { thread: peers[from]!.thread, orderKey } : null;
    },
  };
}
