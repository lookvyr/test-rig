import { describe, expect, it, vi } from "vite-plus/test";
import { buildNestedSearchItems, filterCommandPaletteGroups } from "./CommandPalette.logic";
import { buildCurrentThreadPaletteItems } from "./CommandPaletteThreadActions";
import type { ThreadActionMenuId } from "./threadActionMenu.logic";

function fixture() {
  const run = vi.fn(async (_id: ThreadActionMenuId) => {});
  const items = buildCurrentThreadPaletteItems({
    run,
    items: [
      { id: "pin", label: "Pin thread" },
      { id: "regenerate-title", label: "Regenerate title" },
      { id: "copy", label: "Copy", children: [{ id: "copy-thread-id", label: "Thread ID" }] },
      {
        id: "snooze",
        label: "Snooze",
        disabled: true,
        children: [{ id: "snooze:custom", label: "Custom…" }],
      },
      { id: "delete", label: "Delete" },
    ],
  });
  const groups = [{ value: "current-thread", label: "Current thread", items }];
  function search(query: string) {
    return filterCommandPaletteGroups({
      query,
      activeGroups: groups,
      isInSubmenu: false,
      allOptions: { rootGroups: groups, nestedItems: buildNestedSearchItems(items, query) },
      projectSearchItems: [],
      threadSearchItems: [],
      messageSearchItems: [],
    }).flatMap((group) => group.items);
  }
  return { items, search, run };
}

describe("current thread commands", () => {
  it("keeps drafts and permanent deletion out of command search", () => {
    expect(buildCurrentThreadPaletteItems(null)).toEqual([]);
    expect(fixture().items.map((item) => item.value)).not.toContain("thread-action:delete");
  });

  it("runs a copy leaf found by typing directly at the root", async () => {
    const { search, run } = fixture();
    const action = search("copy thread id")[0];
    expect(action?.value).toBe("thread-action:copy-thread-id");
    if (action?.kind !== "action") throw new Error("Expected a copy action");
    await action.run();
    expect(run).toHaveBeenCalledWith("copy-thread-id");
  });

  it("supports the command-only filter and uses the shared keybinding command", () => {
    const { search } = fixture();
    expect(search(">pin thread")[0]).toMatchObject({ shortcutCommand: "thread.pin" });
    expect(search(">copy thread id")[0]?.value).toBe("thread-action:copy-thread-id");
    expect(search("regenerate title")[0]).toMatchObject({
      shortcutCommand: "thread.regenerateTitle",
    });
  });

  it("keeps blocked child commands disabled even when found outside their submenu", () => {
    const { search } = fixture();
    expect(search("snooze custom")[0]).toMatchObject({
      value: "thread-action:snooze:custom",
      disabled: true,
    });
  });
});
