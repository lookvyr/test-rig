import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

type OrderRow = Pick<EnvironmentThreadShell, "id" | "environmentId" | "createdAt"> &
  Partial<
    Pick<
      EnvironmentThreadShell,
      "unsettledAt" | "latestRun" | "activeOrderKey" | "activeOrderAt" | "pinOrderKey"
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

// Upstream fractional indexing uses lowercase digits. A leading 0 reserves the
// tier for rows with an implied date slot. Neither neighbor needs a write.
const digits = "abcdefghijklmnopqrstuvwxyz";
const maximum = 26 ** 10 - 1;

function slotAt(ms: number) {
  let value = maximum - Math.max(0, Math.min(maximum, Math.trunc(ms)));
  let key = "n";
  for (let i = 0; i < 10; i++) {
    key = digits.charAt(value % 26) + key;
    value = Math.floor(value / 26);
  }
  return "0" + key;
}

function savedSlot(key: string | null | undefined) {
  return key && /^0?[a-z]*[b-z]$/.test(key) ? key : null;
}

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

function between(before: string | null, after: string | null): string | null {
  if (before !== null && after !== null && before >= after) return null;
  // Stay in the leading tier when inserting between tiers.
  const leading = before?.startsWith("0") || after?.startsWith("0");
  const left = (leading ? before?.slice(1) : before) ?? "";
  const right = (leading ? (after?.startsWith("0") ? after.slice(1) : null) : after) ?? "";
  let prefix = leading ? "0" : "";
  let bounded = right !== "";
  // Stop at the first digit with room on both sides. Never return a prefix
  // of the right bound: a tie-break suffix will be appended during sorting.
  for (let i = 0; ; i++) {
    const a = i < left.length ? digits.indexOf(left.charAt(i)) : 0;
    const b = bounded ? digits.indexOf(right.charAt(i)) : 26;
    if (b - a > 1) return prefix + digits.charAt(Math.round((a + b) / 2));
    prefix += digits.charAt(a);
    if (a < b) bounded = false;
  }
}

export function sidebarOrder<T extends OrderRow>(
  section: OrderedSection,
  threads: readonly T[],
  returnedAt?: (thread: T) => number | undefined,
): SidebarOrder<T> {
  const entries = threads.map((thread) => {
    const created = timestamp(thread.createdAt);
    const returned =
      section === "active" && returnedAt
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
      const peers = include ? entries.filter(({ thread }) => include(thread)) : entries;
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
