import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  ClipboardApiUnavailableError,
  ClipboardWriteError,
  writeTextToClipboard,
} from "./useCopyToClipboard";

describe("writeTextToClipboard", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports unavailable clipboard support with structural context", async () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", {});

    const error = await writeTextToClipboard("plan contents", "plan").then(
      () => undefined,
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(ClipboardApiUnavailableError);
    expect(error).toMatchObject({
      target: "plan",
    });
    expect((error as Error).message).not.toContain("plan contents");
  });

  it("preserves the exact clipboard failure without exposing copied contents", async () => {
    const cause = new Error("browser clipboard failure");
    const writeText = vi.fn().mockRejectedValue(cause);
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const error = await writeTextToClipboard("secret clipboard contents", "error-message").then(
      () => undefined,
      (failure: unknown) => failure,
    );

    expect(writeText).toHaveBeenCalledWith("secret clipboard contents");
    expect(error).toBeInstanceOf(ClipboardWriteError);
    expect(error).toMatchObject({
      target: "error-message",
      cause,
    });
    expect((error as Error).message).not.toContain("secret clipboard contents");
  });

  it("keeps empty values as a no-op when clipboard support is available", async () => {
    const writeText = vi.fn();
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await expect(writeTextToClipboard("", "plan")).resolves.toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies through the desktop app so an unfocused window can still copy", async () => {
    const writeClipboard = vi.fn().mockResolvedValue(true);
    const writeText = vi.fn();
    vi.stubGlobal("window", { desktopBridge: { writeClipboard } });
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await expect(writeTextToClipboard("/repo/shot.png", "file path")).resolves.toBe(true);
    expect(writeClipboard).toHaveBeenCalledExactlyOnceWith({ text: "/repo/shot.png" });
    expect(writeText).not.toHaveBeenCalled();
  });

  it("reports a failed desktop copy as a clipboard write error", async () => {
    const cause = new Error("ipc failed");
    vi.stubGlobal("window", {
      desktopBridge: { writeClipboard: vi.fn().mockRejectedValue(cause) },
    });

    await expect(writeTextToClipboard("x", "URL")).rejects.toMatchObject({
      target: "URL",
      cause,
    });
  });
});
