import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  dismissContextMenu,
  isContextMenuOpen,
  showContextMenuFallback,
} from "./contextMenuFallback";

type FakeListener = (event: FakeDomEvent) => void;

class FakeDomEvent {
  defaultPrevented = false;

  constructor(
    readonly type: string,
    init: Record<string, unknown> = {},
  ) {
    Object.assign(this, init);
  }

  stopPropagation() {}

  preventDefault() {
    this.defaultPrevented = true;
  }
}

class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  style: Record<string, string> & { cssText?: string } = {};
  dataset: Record<string, string> = {};
  className = "";
  disabled = false;
  type = "";
  private textValue = "";
  private readonly listeners = new Map<string, FakeListener[]>();

  constructor(readonly tagName: string) {}

  setAttribute(name: string, value: string) {
    this.dataset[name] = value;
  }

  getAttribute(name: string) {
    return this.dataset[name] ?? null;
  }

  matches(selector: string) {
    return selector === "button:focus-visible" && this.tagName === "button";
  }

  querySelector(selector: string) {
    if (selector === "button:not(:disabled)")
      return this.querySelectorAll("button").find((button) => !button.disabled) ?? null;
    return null;
  }

  click() {
    this.dispatchEvent(new FakeDomEvent("click"));
  }

  scrollIntoView() {}

  focus() {
    (document as unknown as FakeDocument).activeElement = this;
  }

  closest(selector: string): FakeElement | null {
    return selector === "dialog:modal" && this.tagName === "dialog"
      ? this
      : (this.parent?.closest(selector) ?? null);
  }

  contains(node: unknown): boolean {
    return node === this || this.children.some((child) => child.contains(node));
  }

  get isConnected(): boolean {
    return this.tagName === "body" || this.parent?.isConnected === true;
  }

  appendChild(child: FakeElement) {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  remove() {
    if (!this.parent) {
      return;
    }
    const index = this.parent.children.indexOf(this);
    if (index >= 0) {
      this.parent.children.splice(index, 1);
    }
    this.parent = null;
  }

  addEventListener(type: string, listener: FakeListener) {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  dispatchEvent(event: FakeDomEvent) {
    for (const listener of this.listeners.get(event.type) ?? []) {
      listener(event);
    }
    return true;
  }

  set textContent(value: string) {
    this.textValue = value;
  }

  get textContent() {
    return `${this.textValue}${this.children.map((child) => child.textContent).join("")}`;
  }

  querySelectorAll(tagName: string): FakeElement[] {
    const matches: FakeElement[] = [];
    if (this.tagName === tagName) {
      matches.push(this);
    }
    for (const child of this.children) {
      matches.push(...child.querySelectorAll(tagName));
    }
    return matches;
  }

  getBoundingClientRect() {
    const left = Number.parseInt(this.style.left ?? "0", 10) || 0;
    const top = Number.parseInt(this.style.top ?? "0", 10) || 0;
    const width = this.tagName === "div" ? 180 : 140;
    const height = this.tagName === "div" ? 120 : 28;
    return {
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    };
  }
}

class FakeBody extends FakeElement {
  private html = "";

  constructor() {
    super("body");
  }

  set innerHTML(value: string) {
    this.html = value;
    this.children = [];
  }

  get innerHTML() {
    return this.html;
  }
}

class FakeDocument {
  body = new FakeBody();
  activeElement: FakeElement | null = null;
  private readonly listeners = new Map<string, FakeListener[]>();

  createElement(tagName: string) {
    return new FakeElement(tagName);
  }

  addEventListener(type: string, listener: FakeListener) {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  removeEventListener(type: string, listener: FakeListener) {
    const existing = this.listeners.get(type);
    if (!existing) {
      return;
    }
    const index = existing.indexOf(listener);
    if (index >= 0) {
      existing.splice(index, 1);
    }
  }

  dispatchEvent(event: FakeDomEvent) {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
  }

  querySelectorAll(tagName: string) {
    return this.body.querySelectorAll(tagName);
  }
}

function findButton(label: string): FakeElement | undefined {
  return (document as unknown as FakeDocument)
    .querySelectorAll("button")
    .find((button) => button.textContent.includes(label));
}

beforeEach(() => {
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("Node", FakeElement);
  vi.stubGlobal("document", new FakeDocument());
  vi.stubGlobal("window", {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => {
    callback(0);
    return 0;
  });
  vi.stubGlobal(
    "MouseEvent",
    class extends FakeDomEvent {
      constructor(type: string, init: Record<string, unknown> = {}) {
        super(type, init);
      }
    },
  );
  vi.stubGlobal(
    "KeyboardEvent",
    class extends FakeDomEvent {
      constructor(type: string, init: Record<string, unknown> = {}) {
        super(type, init);
      }
    },
  );
});

afterEach(() => {
  dismissContextMenu();
  vi.unstubAllGlobals();
});

describe("showContextMenuFallback", () => {
  const nested = [
    { id: "header", label: "Thread", header: true },
    { id: "disabled", label: "Unavailable", disabled: true },
    { id: "pin", label: "Pin", detail: "Ctrl+P" },
    {
      id: "copy",
      label: "Copy",
      children: [
        { id: "missing", label: "Unavailable", disabled: true },
        { id: "path", label: "Path" },
        { id: "branch", label: "Branch" },
      ],
    },
    { id: "delete", label: "Delete" },
  ];
  const press = (key: string) => {
    const event = new FakeDomEvent("keydown", { key });
    (document as unknown as FakeDocument).dispatchEvent(event);
    return event;
  };

  it("captures typing, skips disabled rows, wraps and restores focus one level at a time", async () => {
    const doc = document as unknown as FakeDocument;
    const input = doc.body.appendChild(doc.createElement("input"));
    input.focus();
    const result = showContextMenuFallback(nested);
    expect(doc.activeElement?.getAttribute("role")).toBe("menu");
    expect(press("x").defaultPrevented).toBe(true);
    press("ArrowDown");
    expect(doc.activeElement?.getAttribute("aria-label")).toBe("Pin, Ctrl+P");
    press("ArrowUp");
    expect(doc.activeElement).toBe(findButton("Delete"));
    press("Home");
    press("ArrowDown");
    press("ArrowRight");
    expect(doc.activeElement).toBe(findButton("Path"));
    press("ArrowLeft");
    expect(doc.activeElement).toBe(findButton("Copy"));
    press(" ");
    press("End");
    expect(doc.activeElement).toBe(findButton("Branch"));
    press("Escape");
    expect(doc.activeElement).toBe(findButton("Copy"));
    expect(isContextMenuOpen()).toBe(true);
    press("Escape");
    expect(doc.activeElement).toBe(input);
    await expect(result).resolves.toBeNull();
  });

  it("selects a nested leaf before the first animation frame and leaves no prior menu", async () => {
    vi.stubGlobal("requestAnimationFrame", vi.fn());
    const first = showContextMenuFallback(nested);
    const second = showContextMenuFallback(nested);
    press("End");
    press("ArrowUp");
    press("Enter");
    press("ArrowDown");
    press("Enter");
    await expect(first).resolves.toBeNull();
    await expect(second).resolves.toBe("branch");
    expect(isContextMenuOpen()).toBe(false);
  });

  it("focuses the first available action for keyboard openers and restores focus on Tab", async () => {
    const doc = document as unknown as FakeDocument;
    const trigger = doc.body.appendChild(doc.createElement("button"));
    trigger.focus();
    const result = showContextMenuFallback(nested);
    expect(doc.activeElement).toBe(findButton("Pin"));
    expect(press("Tab").defaultPrevented).toBe(false);
    expect(doc.activeElement).toBe(trigger);
    await expect(result).resolves.toBeNull();
  });

  it("keeps a left-opening submenu during diagonal travel across an adjacent action", async () => {
    const doc = document as unknown as FakeDocument;
    const result = showContextMenuFallback(nested, { x: 1230, y: 50 });
    const copy = findButton("Copy")!;
    copy.style.left = "1100";
    copy.style.top = "80";
    copy.dispatchEvent(new FakeDomEvent("mouseenter"));
    const childMenu = doc.body.children.at(-1)!;
    expect(childMenu.getBoundingClientRect().right).toBeLessThan(1100);
    copy.dispatchEvent(new FakeDomEvent("mouseleave", { clientX: 1200, clientY: 108 }));
    findButton("Delete")?.dispatchEvent(new FakeDomEvent("mouseenter"));
    doc.dispatchEvent(new FakeDomEvent("mousemove", { clientX: 1150, clientY: 124 }));
    const branch = findButton("Branch");
    expect(branch).toBeDefined();
    branch?.dispatchEvent(new FakeDomEvent("mouseenter"));
    branch?.click();
    await expect(result).resolves.toBe("branch");
  });

  it("closes a submenu when the pointer turns away from it", async () => {
    const doc = document as unknown as FakeDocument;
    const result = showContextMenuFallback(nested);
    const copy = findButton("Copy")!;
    copy.dispatchEvent(new FakeDomEvent("mouseenter"));
    copy.dispatchEvent(new FakeDomEvent("mouseleave", { clientX: 80, clientY: 28 }));
    findButton("Delete")?.dispatchEvent(new FakeDomEvent("mouseenter"));
    doc.dispatchEvent(new FakeDomEvent("mousemove", { clientX: 40, clientY: 40 }));
    expect(findButton("Branch")).toBeUndefined();
    press("Escape");
    await expect(result).resolves.toBeNull();
  });

  it("closes only the deepest submenu after a pointer to keyboard switch", async () => {
    const result = showContextMenuFallback(nested);
    const copy = findButton("Copy");
    copy?.dispatchEvent(new FakeDomEvent("mouseenter"));
    expect(findButton("Path")).toBeDefined();
    press("Escape");
    expect(findButton("Path")).toBeUndefined();
    expect(document.activeElement).toBe(copy);
    expect(isContextMenuOpen()).toBe(true);
    press("Escape");
    await expect(result).resolves.toBeNull();
  });

  it("resolves a clicked flat menu item", async () => {
    const selectionPromise = showContextMenuFallback([
      { id: "rename", label: "Rename" },
      { id: "delete", label: "Delete", destructive: true },
    ]);

    const renameButton = findButton("Rename");
    expect(renameButton).toBeTruthy();
    renameButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    await expect(selectionPromise).resolves.toBe("rename");
  });

  it("ignores a click from the gesture that opened the menu", async () => {
    let enablePointerSelection: ((time: number) => void) | undefined;
    vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => {
      enablePointerSelection = callback;
      return 0;
    });

    const selectionPromise = showContextMenuFallback([{ id: "rename", label: "Rename" }]);
    const renameButton = findButton("Rename");

    renameButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    enablePointerSelection?.(0);
    renameButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    await expect(selectionPromise).resolves.toBe("rename");
  });

  it("opens nested submenus and resolves the clicked leaf id", async () => {
    const selectionPromise = showContextMenuFallback([
      {
        id: "rename:submenu",
        label: "Rename project",
        children: [
          { id: "rename:project-a", label: "/tmp/project-a" },
          { id: "rename:project-b", label: "/tmp/project-b" },
        ],
      },
    ]);

    const parentButton = findButton("Rename project");
    expect(parentButton).toBeTruthy();
    parentButton?.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));

    const childButton = findButton("/tmp/project-b");
    expect(childButton).toBeTruthy();
    childButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    await expect(selectionPromise).resolves.toBe("rename:project-b");
  });
});

it("opens a native fullscreen menu inside its dialog and dismisses it with Escape", async () => {
  const doc = document as unknown as FakeDocument;
  const addListener = vi.spyOn(doc, "addEventListener");
  const removeListener = vi.spyOn(doc, "removeEventListener");
  const dialog = doc.createElement("dialog");
  const opener = doc.createElement("button");
  doc.body.appendChild(dialog);
  dialog.appendChild(opener);
  opener.focus();
  const result = showContextMenuFallback([{ id: "copy", label: "Copy image" }], { x: 20, y: 20 });
  expect(addListener).toHaveBeenCalledWith("keydown", expect.any(Function), true);
  expect(dialog.children).toHaveLength(2);
  expect(doc.body.children).toEqual([dialog]);
  const event = new FakeDomEvent("keydown", { key: "Escape" });
  const stopPropagation = vi.spyOn(event, "stopPropagation");
  doc.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(stopPropagation).toHaveBeenCalledOnce();
  await expect(result).resolves.toBeNull();
  expect(removeListener).toHaveBeenCalledWith("keydown", expect.any(Function), true);
  expect(dialog.children).toEqual([opener]);
});
