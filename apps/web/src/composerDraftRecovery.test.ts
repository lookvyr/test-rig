import { EnvironmentId, ThreadId, PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "./lib/storage";
import { threadContextRecord } from "./lib/composerContextRecords";

const a = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("a"));
const b = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("b"));
const image = {
  id: "img",
  name: "shot.png",
  mimeType: "image/png",
  sizeBytes: 3,
  dataUrl: "data:image/png;base64,AQID",
};
const entry = {
  id: "saved",
  prompt: "saved prompt",
  createdAt: "2026-01-01T00:00:00.000Z",
  droppedImageNames: [],
  attachments: [image],
  threadContexts: [threadContextRecord(b, "Other thread")],
};

function imageRead() {
  let resolve!: (url: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const freshTab = async () => {
  vi.resetModules();
  const drafts = await import("./composerDraftStore");
  const stash = await import("./promptStashStore");
  return {
    ...drafts,
    ...stash,
    store: drafts.useComposerDraftStore.getState(),
    stash: stash.usePromptStashStore.getState(),
  };
};

let storage: ReturnType<typeof createMemoryStorage>;
beforeEach(() => {
  storage = createMemoryStorage();
  vi.stubGlobal("localStorage", storage);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("writes images and chat references before taking a stash and survives an immediate reload", async () => {
  const tab = await freshTab();
  tab.store.setPrompt(a, "editing");
  tab.stash.stashEntry(entry);
  const restore = () =>
    tab.restoreStashedDraft(a, entry, () => {
      const raw = storage.getItem(tab.COMPOSER_DRAFT_STORAGE_KEY) as string;
      expect(JSON.parse(raw).state.draftsByThreadKey[scopedThreadKey(a)]).toMatchObject({
        prompt: "editing\n\nsaved prompt",
        attachments: [image],
        threadContexts: entry.threadContexts,
      });
      return tab.stash.takeEntry(entry.id).entry !== null;
    });
  expect(restore().error).toBeUndefined();
  expect(tab.stash.refresh()).toEqual([]);
  const reloaded = await freshTab();
  const draft = reloaded.store.getComposerDraft(a);
  expect(draft?.prompt).toBe("editing\n\nsaved prompt");
  expect(draft?.threadContexts).toEqual(entry.threadContexts);
  expect(draft?.images[0]?.file.size).toBe(3);
  expect(reloaded.stash.refresh()).toEqual([]);
});

it.each(["draft", "stash", "read"])(
  "keeps both originals after a failed %s operation",
  async (failure) => {
    const tab = await freshTab();
    tab.store.setPrompt(a, "my draft");
    vi.advanceTimersByTime(301);
    tab.stash.stashEntry(entry);
    const write = storage.setItem;
    const get = storage.getItem;
    storage.setItem = (key, value) => {
      if (
        failure !== "read" &&
        key ===
          (failure === "draft" ? tab.COMPOSER_DRAFT_STORAGE_KEY : tab.PROMPT_STASH_STORAGE_KEY)
      )
        throw new Error("quota");
      return write(key, value);
    };
    if (failure === "read")
      storage.getItem = () => {
        throw new Error("blocked");
      };
    const result = tab.restoreStashedDraft(
      a,
      entry,
      () => tab.stash.takeEntry(entry.id).entry !== null,
    );
    expect(result.error).toBeDefined();
    expect(tab.store.getComposerDraft(a)?.prompt).toBe("my draft");
    storage.getItem = get;
    storage.setItem = write;
    const reloaded = await freshTab();
    expect(reloaded.store.getComposerDraft(a)?.prompt).toBe("my draft");
    expect(reloaded.stash.refresh()).toEqual([entry]);
  },
);

it("refuses partial restores and stale duplicate activations", async () => {
  const tab = await freshTab();
  const consume = vi.fn(() => false);
  const tooMany = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS + 1 }, (_, index) => ({
    ...image,
    id: String(index),
  }));
  expect(
    tab.restoreStashedDraft(a, { ...entry, attachments: tooMany }, consume).error,
  ).toBeDefined();
  expect(
    tab.restoreStashedDraft(a, { ...entry, attachments: [{ ...image, dataUrl: "" }] }, consume)
      .error,
  ).toBeDefined();
  expect(consume).not.toHaveBeenCalled();
  expect(tab.restoreStashedDraft(a, entry, consume).error).toBeDefined();
  expect(tab.store.getComposerDraft(a)).toBeNull();
  expect((await freshTab()).store.getComposerDraft(a)).toBeNull();
});

it("merges a late first image with another tab's edits and preserves unrelated drafts", async () => {
  const first = await freshTab();
  first.store.setPrompt(a, "old");
  vi.advanceTimersByTime(301);
  const other = await freshTab();
  first.store.addImage(a, {
    ...image,
    type: "image",
    previewUrl: "blob:img",
    file: new File(["abc"], image.name),
  });
  const read = imageRead();
  const saving = first.saveComposerDraftImages(a, () => read.promise);
  other.store.setPrompt(a, "new");
  other.store.setPrompt(b, "unrelated");
  vi.advanceTimersByTime(301);
  read.resolve(image.dataUrl);
  await saving;
  await Promise.resolve();
  const reloaded = await freshTab();
  expect(reloaded.store.getComposerDraft(a)?.prompt).toBe("new");
  expect(reloaded.store.getComposerDraft(a)?.persistedAttachments).toEqual([image]);
  expect(reloaded.store.getComposerDraft(b)?.prompt).toBe("unrelated");
  other.store.setPrompt(a, "newer");
  vi.advanceTimersByTime(301);
  const afterEdit = await freshTab();
  expect(afterEdit.store.getComposerDraft(a)?.prompt).toBe("newer");
  expect(afterEdit.store.getComposerDraft(a)?.persistedAttachments).toEqual([image]);
});

it("does not consume a stash into a different window's newer draft", async () => {
  const first = await freshTab();
  first.store.setPrompt(a, "old");
  vi.advanceTimersByTime(301);
  const other = await freshTab();
  other.store.setPrompt(a, "new");
  vi.advanceTimersByTime(301);
  const consume = vi.fn(() => true);
  expect(first.restoreStashedDraft(a, entry, consume).error).toBeDefined();
  expect(consume).not.toHaveBeenCalled();
  expect((await freshTab()).store.getComposerDraft(a)?.prompt).toBe("new");
});

it("never resurrects an image removed while the encoder was running", async () => {
  const tab = await freshTab();
  tab.store.addImage(a, {
    ...image,
    type: "image",
    previewUrl: "blob:img",
    file: new File(["abc"], image.name),
  });
  const read = imageRead();
  const saving = tab.saveComposerDraftImages(a, () => read.promise);
  tab.store.removeImage(a, image.id);
  tab.store.setPrompt(a, "updated");
  read.resolve(image.dataUrl);
  await saving;
  vi.advanceTimersByTime(301);
  const reloaded = (await freshTab()).store.getComposerDraft(a);
  expect(reloaded?.prompt).toBe("updated");
  expect(reloaded?.images).toEqual([]);
});

it("keeps the failed submission recoverable when newer text or attachments block restoration", async () => {
  const tab = await freshTab();
  tab.restoreStashedDraft(a, entry, () => true);
  const submitted = tab.store.getComposerDraft(a)!;
  tab.store.clearComposerContent(a);
  tab.store.setPrompt(a, "newer edit");
  const recover = () => tab.recoverSubmittedDraft(a, submitted, (image) => image);
  expect(recover()).toBe(false);
  expect(tab.store.getComposerDraft(a)?.prompt).toBe("newer edit");
  tab.store.clearComposerContent(a);
  tab.store.setThreadContexts(a, entry.threadContexts);
  expect(recover()).toBe(false);
  tab.store.clearComposerContent(a);
  tab.store.setRuntimeMode(a, "full-access");
  expect(recover()).toBe(true);
  expect(recover()).toBe(false);
  const restored = tab.store.getComposerDraft(a);
  expect(restored?.prompt).toBe(entry.prompt);
  expect(restored?.images[0]?.file.size).toBe(3);
  expect(restored?.threadContexts).toEqual(entry.threadContexts);
  expect(restored?.runtimeMode).toBe("full-access");
});

it("retries a failed read without overwriting drafts written elsewhere", async () => {
  const first = await freshTab();
  const other = await freshTab();
  other.store.setPrompt(b, "other window");
  vi.advanceTimersByTime(301);
  const get = storage.getItem;
  storage.getItem = () => {
    throw new Error("unavailable");
  };
  first.store.setPrompt(a, "in progress");
  vi.advanceTimersByTime(301);
  storage.getItem = get;
  first.store.setPrompt(a, "ready");
  vi.advanceTimersByTime(301);
  const current = await freshTab();
  expect(current.store.getComposerDraft(a)?.prompt).toBe("ready");
  expect(current.store.getComposerDraft(b)?.prompt).toBe("other window");
});

it("does not clear a newer draft in another tab when sending an older draft", async () => {
  const first = await freshTab();
  first.store.setPrompt(a, "sent message");
  vi.advanceTimersByTime(301);
  const other = await freshTab();
  other.store.setPrompt(a, "new draft");
  vi.advanceTimersByTime(301);
  first.store.clearComposerContent(a);
  vi.advanceTimersByTime(301);
  expect((await freshTab()).store.getComposerDraft(a)?.prompt).toBe("new draft");
});
