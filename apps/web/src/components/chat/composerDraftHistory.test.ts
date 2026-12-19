import { closeHistory, history, redo, redoDepth, undo, undoDepth } from "@tiptap/pm/history";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  blockForeignHistoryInput,
  forgetDraftHistory,
  MAX_DRAFT_HISTORIES,
  saveDraftHistory,
  takeDraftHistory,
} from "./composerDraftHistory";

function editor(text = "") {
  const schema = new Schema({
    nodes: {
      doc: { content: "paragraph+" },
      paragraph: { content: "text*" },
      text: { inline: true },
    },
  });
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, text ? schema.text(text) : []),
  ]);
  return EditorState.create({ doc, selection: TextSelection.atEnd(doc), plugins: [history()] });
}

function insert(state: EditorState, text: string) {
  return state.apply(closeHistory(state.tr.insertText(text)));
}

function move(state: EditorState, action: typeof undo) {
  let next = state;
  expect(
    action(state, (tr) => {
      next = state.apply(tr);
    }),
  ).toBe(true);
  return next;
}

describe("composer edit history", () => {
  afterEach(() => forgetDraftHistory(() => true));

  it("restores undo and redo across remounts without carrying over another editor's changes", () => {
    const first = insert(editor("original"), " A");
    const second = insert(first, " B");
    saveDraftHistory("local/a", move(second, undo));
    saveDraftHistory("local/b", insert(editor("elsewhere"), "!"));
    expect(takeDraftHistory("remote/a", editor("original A"))).toBeNull();
    const restored = takeDraftHistory("local/a", editor("original A"))!;
    expect(undoDepth(restored)).toBe(1);
    expect(redoDepth(restored)).toBe(1);
    expect(move(restored, undo).doc.textContent).toBe("original");
    expect(move(restored, redo).doc.textContent).toBe("original A B");
    expect(move(takeDraftHistory("local/b", editor("elsewhere!"))!, undo).doc.textContent).toBe(
      "elsewhere",
    );
  });

  it("retains redo after undoing the entire draft", () => {
    saveDraftHistory("a", move(insert(editor(), "recover"), undo));
    expect(move(takeDraftHistory("a", editor())!, redo).doc.textContent).toBe("recover");
  });

  it("drops history when the draft changed while the editor was closed", () => {
    saveDraftHistory("a", insert(editor(), "old"));
    expect(takeDraftHistory("a", editor("newer"))).toBeNull();
    expect(takeDraftHistory("a", editor("old"))).toBeNull();
  });

  it("bounds both the draft count and cached steps", () => {
    let state = editor();
    for (let index = 0; index < 45; index++) state = insert(state, "a");
    for (let index = 0; index <= MAX_DRAFT_HISTORIES; index++)
      saveDraftHistory(String(index), state);
    expect(takeDraftHistory("0", editor(state.doc.textContent))).toBeNull();
    const kept = takeDraftHistory("1", editor(state.doc.textContent))!;
    expect(undoDepth(kept)).toBe(32);
  });

  it("keeps citation and question field history outside a blurred draft", () => {
    expect(blockForeignHistoryInput("historyUndo", false)).toBe(true);
    expect(blockForeignHistoryInput("historyRedo", false)).toBe(true);
    expect(blockForeignHistoryInput("historyUndo", true)).toBe(false);
    expect(blockForeignHistoryInput("insertText", false)).toBe(false);
  });
});
