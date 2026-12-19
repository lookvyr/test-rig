import { closeHistory, history, redo, redoDepth, undo, undoDepth } from "@tiptap/pm/history";
import { EditorState, Selection } from "@tiptap/pm/state";

// Keep serializable edits only, never an unmounted editor, its plugins, or attached files.
export const MAX_DRAFT_HISTORIES = 20;
const MAX_STEPS = 32;
const MAX_HISTORY_CHARS = 256 * 1024;

interface Snapshot {
  doc: string;
  selection: ReturnType<Selection["toJSON"]>;
}

interface SavedHistory {
  current: Snapshot;
  past: Snapshot[];
  future: Snapshot[];
}

const histories = new Map<string, SavedHistory>();

function snapshot(state: EditorState): Snapshot {
  return { doc: JSON.stringify(state.doc.toJSON()), selection: state.selection.toJSON() };
}

function step(state: EditorState, move: typeof undo) {
  let next: EditorState | undefined;
  move(state, (tr) => {
    next = state.apply(tr);
  });
  return next;
}

export function saveDraftHistory(key: string, state: EditorState): void {
  histories.delete(key);
  if (!undoDepth(state) && !redoDepth(state)) return;
  const current = snapshot(state);
  let budget = MAX_HISTORY_CHARS - current.doc.length;
  if (budget <= 0) return;
  // Strip node views, decorations and editor callbacks before walking the history.
  const head = state.reconfigure({ plugins: [history()] });
  const collect = (move: typeof undo) => {
    const snapshots: Snapshot[] = [];
    let cursor = head;
    while (snapshots.length < MAX_STEPS) {
      const next = step(cursor, move);
      if (!next) break;
      const value = snapshot(next);
      if (value.doc.length > budget) break;
      snapshots.push(value);
      budget -= value.doc.length;
      cursor = next;
    }
    return snapshots;
  };
  const past = collect(undo).toReversed();
  const future = collect(redo);
  if (past.length === 0 && future.length === 0) return;
  histories.set(key, { current, past, future });
  while (histories.size > MAX_DRAFT_HISTORIES) histories.delete(histories.keys().next().value!);
}

/** Replay on the new schema. A changed draft always wins over a stale editor cache. */
export function takeDraftHistory(key: string, state: EditorState): EditorState | null {
  const saved = histories.get(key);
  if (!saved) return null;
  histories.delete(key);
  if (saved.current.doc !== JSON.stringify(state.doc.toJSON())) return null;
  try {
    const timeline = [...saved.past, saved.current, ...saved.future];
    const docFor = (entry: Snapshot) => state.schema.nodeFromJSON(JSON.parse(entry.doc));
    const first = timeline[0]!;
    let replayed = EditorState.create({ doc: docFor(first), plugins: [history()] });
    replayed = replayed.apply(
      replayed.tr.setSelection(Selection.fromJSON(replayed.doc, first.selection)),
    );
    for (const entry of timeline.slice(1)) {
      const tr = closeHistory(
        replayed.tr.replaceWith(0, replayed.doc.content.size, docFor(entry).content),
      );
      tr.setSelection(Selection.fromJSON(tr.doc, entry.selection));
      replayed = replayed.apply(tr);
    }
    for (let i = 0; i < saved.future.length; i++) {
      const previous = step(replayed, undo);
      if (!previous) return null;
      replayed = previous;
    }
    if (!state.doc.eq(replayed.doc)) return null;
    return replayed.apply(closeHistory(replayed.tr)).reconfigure({ plugins: state.plugins });
  } catch {
    // A removed node type or changed plugin schema invalidates only this history.
    return null;
  }
}

export function forgetDraftHistory(matches: (key: string) => boolean) {
  for (const key of histories.keys()) {
    if (matches(key)) histories.delete(key);
  }
}

/** Chromium can route another input's undo to a blurred contenteditable. */
export function blockForeignHistoryInput(inputType: string, focused: boolean): boolean {
  return !focused && (inputType === "historyUndo" || inputType === "historyRedo");
}
