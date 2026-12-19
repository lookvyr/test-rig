import type { TerminalCloseSelectedInput, TerminalCloseSelectedResult } from "@t3tools/contracts";

export type TerminalCloseTargets = string | readonly string[];
export type TerminalCloseSource = "user" | "exit";
export type TerminalClosePrompt = Extract<TerminalCloseSelectedResult, { status: "confirm" }>;

export async function requestTerminalClose(options: {
  threadId: string;
  terminalIds: readonly string[];
  source: TerminalCloseSource;
  confirmBusy: boolean;
  close: (input: TerminalCloseSelectedInput) => Promise<TerminalCloseSelectedResult | null>;
  confirm: (prompt: TerminalClosePrompt) => Promise<boolean>;
}): Promise<boolean> {
  const target = { threadId: options.threadId, terminalIds: options.terminalIds };
  const condition = options.source === "exit" ? "exited" : options.confirmBusy ? "idle" : "always";
  let result = await options.close({ ...target, condition });
  if (result?.status === "confirm") {
    if (condition !== "idle" || !(await options.confirm(result))) return false;
    result = await options.close({ ...target, condition: { confirmed: result.snapshot } });
  }
  if (result?.status === "changed" && options.source === "user") {
    throw new Error(
      "The terminal changed while the dialog was open. Check it before closing again.",
    );
  }
  return result?.status === "closed";
}
