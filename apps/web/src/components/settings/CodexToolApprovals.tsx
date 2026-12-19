import { useState } from "react";
import {
  codexMcpToolApprovalKey,
  type CodexMcpToolApproval,
  type ServerProvider,
} from "@t3tools/contracts";
import { Button } from "../ui/button";
import { SettingsSection } from "./settingsLayout";
import type { ToolsProject } from "./ToolsAvailability";

export function CodexToolApprovals({
  approvals,
  projects,
  providers,
  projectFilter,
  query,
  disabled,
  onRevoke,
}: {
  approvals: readonly CodexMcpToolApproval[];
  projects: readonly ToolsProject[];
  providers: readonly Pick<ServerProvider, "instanceId" | "displayName">[];
  projectFilter: string | undefined;
  query: string;
  disabled: boolean;
  onRevoke: (approvals: readonly CodexMcpToolApproval[]) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const rows = approvals.flatMap((grant) => {
    const project = projects.find((item) => item.memberProjectIds.includes(grant.projectId));
    if (projectFilter && projectFilter !== project?.id && projectFilter !== grant.projectId)
      return [];
    const name = project?.name ?? grant.projectId;
    const instance = providers.find((entry) => entry.instanceId === grant.instanceId);
    const provider =
      instance && instance.displayName !== instance.instanceId
        ? `${instance.displayName} (${instance.instanceId})`
        : grant.instanceId;
    const projectLabel =
      project && project.memberProjectIds.length > 1 ? `${name} (${grant.projectId})` : name;
    const details = `${projectLabel} · ${provider} · ${grant.server}`;
    if (!`${grant.tool} ${details}`.toLowerCase().includes(query.trim().toLowerCase())) return [];
    return [{ grant, details }];
  });
  if (rows.length === 0) return null;

  const revoke = async (grants: readonly CodexMcpToolApproval[]) => {
    setSaving(true);
    setError("");
    try {
      await onRevoke(grants);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not revoke the approval.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection
      id="codex-tool-approvals"
      title="Codex tool approvals"
      headerAction={
        rows.length > 1 ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || saving}
            onClick={() => void revoke(rows.map(({ grant }) => grant))}
          >
            Revoke all shown
          </Button>
        ) : null
      }
    >
      <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">
        These approvals apply to one project and Codex instance. Revoking one takes effect on the
        next approval request, including in open threads.
      </p>
      {rows.map(({ grant, details }) => (
        <div
          key={codexMcpToolApprovalKey(grant)}
          className="flex items-center justify-between gap-3 px-3 py-3 sm:px-4"
        >
          <div className="min-w-0">
            <p className="break-all font-mono text-sm">{grant.tool}</p>
            <p className="break-words text-xs text-muted-foreground">{details}</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || saving}
            aria-label={`Revoke ${grant.tool} in ${details}`}
            onClick={() => void revoke([grant])}
          >
            Revoke
          </Button>
        </div>
      ))}
      {error ? (
        <p role="alert" className="px-3 py-3 text-sm text-destructive sm:px-4">
          {error}
        </p>
      ) : null}
    </SettingsSection>
  );
}
