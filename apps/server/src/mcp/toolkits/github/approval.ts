import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { requestToolApproval } from "../../requestToolApproval.ts";

export const requestGitHubApproval = (
  caller: OrchestrationV2ThreadShell,
  action: string,
  summary: Readonly<Record<string, unknown>>,
) => requestToolApproval("GitHub", caller, action, summary);
