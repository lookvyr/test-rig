import type { TerminalCloseSelectedInput, TerminalCloseSelectedResult } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { requestTerminalClose } from "./terminalClose";

const target = { threadId: "thread-1", terminalIds: ["term-1", "term-2"] };
const snapshot = target.terminalIds.map((terminalId, i) => ({
  terminalId,
  pid: 42 + i,
  inputCount: i,
}));
const prompt = { status: "confirm", reason: "busy", snapshot } as const;

function setup() {
  return {
    ...target,
    source: "user" as const,
    confirmBusy: true,
    close:
      vi.fn<(input: TerminalCloseSelectedInput) => Promise<TerminalCloseSelectedResult | null>>(),
    confirm: vi.fn<() => Promise<boolean>>(),
  };
}

describe("requestTerminalClose", () => {
  it("asks once for a split and sends no destructive follow-up on cancel", async () => {
    const options = setup();
    options.close.mockResolvedValue(prompt);
    options.confirm.mockResolvedValue(false);
    expect(await requestTerminalClose(options)).toBe(false);
    expect(options.close.mock.calls).toEqual([[{ ...target, condition: "idle" }]]);
    expect(options.confirm).toHaveBeenCalledExactlyOnceWith(prompt);
  });

  it("confirms unknown activity with the exact identities returned by the server", async () => {
    const options = setup();
    options.close
      .mockResolvedValueOnce({ ...prompt, reason: "unknown" })
      .mockResolvedValueOnce({ status: "closed" });
    options.confirm.mockResolvedValue(true);
    expect(await requestTerminalClose(options)).toBe(true);
    expect(options.close.mock.calls[1]).toEqual([
      { ...target, condition: { confirmed: snapshot } },
    ]);
  });

  it("does not retry a replaced or interrupted session", async () => {
    const options = setup();
    options.close.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: "changed" });
    expect(await requestTerminalClose(options)).toBe(false);
    await expect(requestTerminalClose(options)).rejects.toThrow("terminal changed");
    expect(options.confirm).not.toHaveBeenCalled();
    expect(options.close).toHaveBeenCalledTimes(2);
  });

  it("uses the exited-only guard even when confirmation is disabled", async () => {
    const options = setup();
    options.confirmBusy = false;
    options.close.mockResolvedValue({ status: "closed" });
    expect(await requestTerminalClose({ ...options, source: "exit" })).toBe(true);
    expect(await requestTerminalClose(options)).toBe(true);
    expect(options.close.mock.calls).toEqual([
      [{ ...target, condition: "exited" }],
      [{ ...target, condition: "always" }],
    ]);
    expect(options.confirm).not.toHaveBeenCalled();
  });
});
