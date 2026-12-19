// Upstream fractional indexing uses lowercase digits. A leading 0 reserves the
// tier for rows with an implied date slot. Neither neighbor needs a write.
const digits = "abcdefghijklmnopqrstuvwxyz";
const maximum = 26 ** 10 - 1;

export function orderSlotAt(ms: number) {
  let value = maximum - Math.max(0, Math.min(maximum, Math.trunc(ms)));
  let key = "n";
  for (let i = 0; i < 10; i++) {
    key = digits.charAt(value % 26) + key;
    value = Math.floor(value / 26);
  }
  return "0" + key;
}

export function savedOrderSlot(key: string | null | undefined) {
  return key && /^0?[a-z]*[b-z]$/.test(key) ? key : null;
}

export function orderKeyBetween(before: string | null, after: string | null): string | null {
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

/** Before both explicit order keys and older pins whose order comes from their creation date. */
export function topOfPinnedRunOrderKey(
  pins: Iterable<{ readonly key?: string | null | undefined; readonly createdAt: number }>,
) {
  let first: string | null = null;
  for (const pin of pins) {
    const key = savedOrderSlot(pin.key) ?? orderSlotAt(pin.createdAt);
    if (first === null || key < first) first = key;
  }
  return orderKeyBetween(null, first);
}
