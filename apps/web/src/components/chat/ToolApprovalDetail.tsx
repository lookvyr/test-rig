import type { PendingApproval } from "../../session-logic";

const FIELD_NAMES = new Map([
  ["project", "Scope"],
  ["url", "URL"],
  ["head", "Commit"],
  ["args", "Arguments"],
  ["name", "Server"],
  ["pullRequest", "Pull request"],
  ["affectedProjectIds", "Projects"],
]);

function fieldName(key: string) {
  const label = key.replace(/([a-z])([A-Z])/g, "$1 $2");
  return FIELD_NAMES.get(key) ?? label.charAt(0).toUpperCase() + label.slice(1).toLowerCase();
}

function fieldValue(key: string, value: unknown): string {
  if (
    typeof value === "string" &&
    value.trim() === value &&
    value !== "" &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  )
    return value;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value) && value.length === 0) return "None";
  if (
    key === "providers" &&
    Array.isArray(value) &&
    value.every((id) => id === "codex" || id === "claudeAgent" || id === "githubCopilot")
  ) {
    return value
      .map((id) =>
        id === "codex" ? "Codex" : id === "githubCopilot" ? "GitHub Copilot" : "Claude Code",
      )
      .join(", ");
  }
  const encoded = JSON.stringify(value);
  // Keep invisible formatting controls visible even inside an argument list.
  return (encoded.length > 76 ? JSON.stringify(value, null, 2) : encoded).replace(
    /[\p{Cf}\u007f-\u009f]/gu,
    (control) =>
      Array.from(
        { length: control.length },
        (_, i) => "\\u" + control.charCodeAt(i).toString(16).padStart(4, "0"),
      ).join(""),
  );
}

// Only locally issued one-time requests own the two-part detail format. Old,
// malformed and provider-supplied prompts retain their exact text.
function localReview(approval: PendingApproval) {
  if (
    approval.requestKind !== "mcp-elicitation" ||
    !approval.detail ||
    !(
      (approval.requestId.startsWith("github-approval:") &&
        approval.appName === "Test Rig · GitHub") ||
      (approval.requestId.startsWith("jira-approval:") && approval.appName === "Test Rig · Jira") ||
      (approval.requestId.startsWith("mcp-server-approval:") &&
        approval.appName === "Test Rig · MCP server")
    )
  )
    return;
  const start = approval.detail.indexOf("\n\n{");
  if (start <= 0) return;
  try {
    const fields: unknown = JSON.parse(approval.detail.slice(start + 2));
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return;
    const entries = Object.entries(fields);
    if (entries.length === 0) return;
    return { action: approval.detail.slice(0, start), entries };
  } catch {
    return;
  }
}

export function ToolApprovalDetail({
  approval,
  label,
  fallback,
}: {
  readonly approval: PendingApproval;
  readonly label: string;
  readonly fallback: string;
}) {
  const review = localReview(approval);
  if (!review) {
    return (
      <code
        aria-label={label}
        className="block max-h-40 min-w-0 overflow-auto whitespace-pre-wrap font-mono text-xs leading-5 text-foreground select-text! wrap-anywhere [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        data-approval-detail="complete"
        tabIndex={0}
      >
        {approval.detail || fallback}
      </code>
    );
  }
  return (
    <div
      aria-label={label}
      role="region"
      data-approval-detail="complete"
      tabIndex={0}
      className="my-1 max-h-[min(42vh,26rem)] min-w-0 overflow-auto rounded-xl border bg-card px-3 py-2.5 text-foreground wrap-anywhere [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
    >
      <p className="text-sm font-medium select-text!">{review.action}</p>
      <dl className="mt-2 grid grid-cols-[minmax(5rem,24%)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs leading-5">
        {review.entries.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-muted-foreground">{fieldName(key)}</dt>
            <dd dir="ltr" className="m-0 font-mono whitespace-pre-wrap select-text!">
              {fieldValue(key, value)}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
