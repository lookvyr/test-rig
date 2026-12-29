import type { EnvironmentId } from "@t3tools/contracts";
import { useEnvironment } from "../../state/environments";

/** A step opens only through the client's direct connection to its own environment. */
export function useWorkflowThreadOpen(
  viaEnvironmentId: EnvironmentId,
  environmentId: EnvironmentId,
) {
  const environment = useEnvironment(environmentId);
  const available =
    environmentId === viaEnvironmentId && environment?.connection.phase === "connected";
  return {
    open: available ? ("direct" as const) : ("unavailable" as const),
    label: environment?.label ?? null,
  };
}
