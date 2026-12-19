import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { createEmptyThreadDraft, useComposerDraftStore } from "../../composerDraftStore";
import {
  MAX_STASH_ENTRIES,
  usePromptStashStore,
  writePromptStashStorageForTest,
} from "../../promptStashStore";
import { offerDeletedStashUndo, recoverFailedSend } from "./draftRecoveryNotice";

const manager = vi.hoisted(() => ({
  add: vi.fn((_options: { actionProps: { onClick: () => void } }) => "notice"),
  close: vi.fn(),
  update: vi.fn(),
}));
vi.mock("../ui/toast", () => ({ toastManager: manager }));

const ref = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("chat"));
const saved = {
  id: "deleted",
  prompt: "old",
  createdAt: "2026-12-01T00:00:00.000Z",
  attachments: [],
  droppedImageNames: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  writePromptStashStorageForTest("");
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
});

it("keeps the same Undo action usable after a full stash refuses it", () => {
  const stash = usePromptStashStore.getState();
  for (let i = 0; i < MAX_STASH_ENTRIES; i++) {
    stash.stashEntry({ ...saved, id: String(i) });
  }
  offerDeletedStashUndo(saved);
  const undo = manager.add.mock.calls[0]![0].actionProps.onClick;
  undo();
  expect(manager.close).not.toHaveBeenCalled();
  expect(manager.update).toHaveBeenCalledWith("notice", expect.objectContaining({ timeout: 0 }));
  stash.takeEntry("0");
  undo();
  expect(stash.refresh()?.[0]).toEqual(saved);
  expect(manager.close).toHaveBeenCalledWith("notice");
});

it("restores a failed submission only after the newer draft is safely out of the way", () => {
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(ref, "new");
  recoverFailedSend(ref, { ...createEmptyThreadDraft(), prompt: "old" });
  const restore = manager.add.mock.calls[0]![0].actionProps.onClick;
  restore();
  expect(drafts.getComposerDraft(ref)?.prompt).toBe("new");
  expect(manager.close).not.toHaveBeenCalled();
  drafts.clearComposerContent(ref);
  restore();
  expect(drafts.getComposerDraft(ref)?.prompt).toBe("old");
  expect(manager.close).toHaveBeenCalledWith("notice");
});
