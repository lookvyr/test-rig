import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useRef, useState } from "react";
import { useAtomCommand } from "../../state/use-atom-command";

/** Keep a failed edit open, report it beside the form and prevent duplicate submissions. */
export function useJiraAction<I, A, E>(
  environmentId: EnvironmentId,
  command: AtomCommand<{ environmentId: EnvironmentId; input: I }, A, E>,
) {
  const run = useAtomCommand(command, { reportFailure: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  async function submit(input: I, done?: (value: A) => void) {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await run({ environmentId, input });
      if (result._tag === "Failure") {
        const cause = Cause.squash(result.cause);
        setError(cause instanceof Error ? cause.message : "Could not complete this Jira request.");
        return false;
      }
      done?.(result.value);
      return true;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { submit, busy, error, clearError: () => setError(null) };
}
