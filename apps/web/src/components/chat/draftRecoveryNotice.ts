import { recoverSubmittedDraft } from "../../composerDraftStore";
import { usePromptStashStore, type PromptStashEntry } from "../../promptStashStore";
import { cloneComposerImageForRetry } from "../ChatView.logic";
import { toastManager } from "../ui/toast";

/** Keep the same action and its backup alive if recovery would overwrite a newer edit. */
export function recoverFailedSend(
  target: Parameters<typeof recoverSubmittedDraft>[0],
  submitted: Parameters<typeof recoverSubmittedDraft>[1] | null,
  options?: { clonePreviews: boolean },
) {
  if (!submitted) return;
  const restore = () =>
    recoverSubmittedDraft(
      target,
      submitted,
      options?.clonePreviews ? cloneComposerImageForRetry : (image) => image,
    );
  if (restore()) return;
  const id = toastManager.add({
    type: "warning",
    title: "Your unsent message is still available",
    description: "Stash or send the newer draft in that chat, then restore this message.",
    timeout: 0,
    actionProps: {
      children: "Restore",
      onClick: () => {
        if (restore()) toastManager.close(id);
        else
          toastManager.update(id, {
            description: "The chat still has a draft. Make room and try Restore again.",
          });
      },
    },
  });
}

export function offerDeletedStashUndo(entry: PromptStashEntry) {
  const id = toastManager.add({
    type: "info",
    title: "Stashed prompt deleted",
    timeout: 10_000,
    actionProps: {
      children: "Undo",
      onClick: () => {
        const store = usePromptStashStore.getState();
        if (store.refresh()?.some((item) => item.id === entry.id)) {
          toastManager.close(id);
          return;
        }
        const result = store.stashEntry(entry);
        if (result.written) toastManager.close(id);
        else
          toastManager.update(id, {
            type: "warning",
            title: "The prompt is still available",
            description: result.full
              ? "Make room in the stash, then try Undo again."
              : "Check browser storage, then try Undo again.",
            timeout: 0,
          });
      },
    },
  });
}
