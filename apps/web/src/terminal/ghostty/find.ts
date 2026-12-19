import { GHOSTTY_CELL_WIDE, type GhosttyCell, type GhosttyTerminalCore } from "./core";

export function terminalCellText(cell: GhosttyCell): string {
  if (cell.wide === GHOSTTY_CELL_WIDE.spacerTail || cell.wide === GHOSTTY_CELL_WIDE.spacerHead) {
    return "";
  }
  return cell.text || " ";
}

export interface TerminalFindStatus {
  readonly count: number;
  readonly active: number;
}

function lowerBound(sorted: readonly number[], offset: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sorted[mid]! < offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Screen row starts in the unwrapped text. Read both representations from
 * Ghostty so grapheme widths, wide wrap spacers and terminal reflow all agree
 * with the rendered grid, without guessing where hard line breaks occurred. */
function rowStarts(physical: string, logical: string): number[] {
  const starts = [0];
  let offset = 0;
  let from = 0;
  for (let end = physical.indexOf("\n"); end >= 0; end = physical.indexOf("\n", from)) {
    offset += end - from;
    if (logical[offset] === "\n") offset++;
    starts.push(offset);
    from = end + 1;
  }
  return starts;
}

export class TerminalFind {
  private text: string | null = null;
  private starts: number[] = [];
  private offsets: number[] = [];
  private active = -1;
  private previous: number | undefined;
  query = "";

  invalidate(): void {
    this.previous = this.offsets[this.active] ?? this.previous;
    this.active = -1;
    this.text = null;
    this.starts = [];
    this.offsets = [];
  }

  search(
    core: Pick<GhosttyTerminalCore, "screenText">,
    query: string,
    direction: -1 | 0 | 1 = 0,
  ): TerminalFindStatus & { row: number | null } {
    if (!query) {
      this.invalidate();
      this.query = "";
      this.previous = undefined;
      return { count: 0, active: -1, row: null };
    }
    if (query !== this.query || this.starts.length === 0) {
      const text = this.text ?? core.screenText(true);
      if (this.text === null) {
        this.starts = rowStarts(core.screenText(false), text);
        // Bound retained scrollback while typing. Stepping reuses the offsets
        // even for buffers too large to cache their text.
        if (text.length <= 1_048_576) this.text = text;
      }
      const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "giu");
      this.offsets = [];
      for (const hit of text.matchAll(literal)) this.offsets.push(hit.index);
      // Start nearest the prompt. Preserve the active hit as output arrives.
      this.active = this.offsets.length - 1;
      if (query === this.query && this.previous !== undefined) {
        this.active = Math.min(this.active, lowerBound(this.offsets, this.previous));
      }
      this.previous = undefined;
      this.query = query;
    }
    const count = this.offsets.length;
    if (count > 0) this.active = (this.active + direction + count) % count;
    const offset = this.offsets[this.active];
    const row = offset === undefined ? null : lowerBound(this.starts, offset + 1) - 1;
    return { count, active: this.active, row };
  }

  /** Only map UTF-16 offsets to grid columns for the rows being painted. */
  highlights(row: number, cells: readonly GhosttyCell[]) {
    const ranges: Array<{ start: number; end: number; active: boolean }> = [];
    const first = this.starts[row];
    if (first === undefined || !this.offsets.length) return ranges;
    let offset = first;
    const end = this.starts[row + 1] ?? Infinity;
    let hit = lowerBound(this.offsets, offset - this.query.length + 1);
    for (let x = 0; x < cells.length && offset < end; x++) {
      const start = this.offsets[hit];
      if (start === undefined || start >= end) break;
      const next = offset + terminalCellText(cells[x]!).length;
      if (next > offset && next > start) {
        const last = ranges.at(-1);
        const through = cells[x + 1]?.wide === GHOSTTY_CELL_WIDE.spacerTail ? x + 1 : x;
        if (last && last.end + 1 === x && last.active === (hit === this.active)) {
          last.end = through;
        } else {
          ranges.push({ start: x, end: through, active: hit === this.active });
        }
      }
      while (hit < this.offsets.length && this.offsets[hit]! + this.query.length <= next) hit++;
      offset = next;
    }
    return ranges;
  }
}
