import { RuntimeRequestId } from "@t3tools/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { PendingApproval } from "../../session-logic";
import { ToolApprovalDetail } from "./ToolApprovalDetail";

function render(detail: string, overrides: Partial<PendingApproval> = {}) {
  const approval: PendingApproval = {
    requestId: RuntimeRequestId.make("mcp-server-approval:example"),
    requestKind: "mcp-elicitation",
    responseCapability: "live",
    createdAt: "2026-12-19T12:00:01Z",
    appName: "Test Rig · MCP server",
    detail,
    ...overrides,
  };
  return renderToStaticMarkup(
    <ToolApprovalDetail approval={approval} label="Review changes" fallback="No details" />,
  );
}

describe("ToolApprovalDetail", () => {
  it("shows every server field including disabled state and exact arguments", () => {
    const body = JSON.stringify({
      name: "docs",
      command: "node",
      args: ["a b", "  ", "", "ab\u202ex", "<img src=x>"],
      providers: ["codex", "claudeAgent"],
      enabled: false,
      affectedProjectIds: [],
      variables: { ATLAS_TOKEN: "Keep current secret" },
    });
    const html = render("Change a shared MCP server?\n\n" + body);
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Review changes"');
    expect(html).toContain('data-approval-detail="complete"');
    expect(html).toContain("Change a shared MCP server?");
    expect(html).toContain("Arguments");
    expect(html).toContain("&quot;a b&quot;,&quot;  &quot;,&quot;&quot;");
    expect(html).toContain("ab\\u202ex");
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain("Codex, Claude Code");
    expect(html).toContain(">No</dd>");
    expect(html).toContain(">None</dd>");
    expect(html).toContain("ATLAS_TOKEN");
    expect(html).toContain("Keep current secret");
  });

  it("preserves a long review and the exact commit on a GitHub request", () => {
    const text = "Read this carefully. ".repeat(250) + "Last line";
    const head = "a".repeat(40);
    const html = render("Post this review?\n\n" + JSON.stringify({ body: text, head }), {
      requestId: RuntimeRequestId.make("github-approval:example"),
      appName: "Test Rig · GitHub",
    });
    expect(html).toContain("Commit");
    expect(html).toContain(head);
    expect(html).toContain(text);
  });

  it("shows where a Jira customer reply will go and the full proposed text", () => {
    const fields = {
      site: "team.atlassian.net",
      account: "Support",
      issue: "https://team.atlassian.net/browse/HELP-42",
      title: "Can't download routes",
      currentStatus: "In Progress",
      audience: "public",
      body: "Please retry the download. ".repeat(50) + "Contact us if it fails again.",
    };
    const html = render("Send this public reply to the customer?\n\n" + JSON.stringify(fields), {
      requestId: RuntimeRequestId.make("jira-approval:example"),
      appName: "Test Rig · Jira",
    });
    expect(html).toContain('role="region"');
    expect(html).toContain("Send this public reply to the customer?");
    expect(html).toContain(fields.issue);
    expect(html).toContain(fields.account);
    expect(html).toContain("Audience");
    expect(html).toContain(">public</dd>");
    expect(html).toContain(fields.body);
  });

  it("keeps ordinary prompts, unfamiliar provider names and malformed details readable", () => {
    const detail = 'Approve?\n\n{"enabled":false}';
    for (const html of [
      render(detail, { appName: "Other" }),
      render(detail, { requestId: RuntimeRequestId.make("provider-request") }),
      render("Approve?\n\n{incomplete"),
      render("Approve?\n\n{}"),
    ]) {
      expect(html).toContain("<code");
      expect(html).toContain("Approve?\n\n{");
    }
    expect(render('Approve?\n\n{"providers":["other"]}')).toContain("&quot;other&quot;");
    expect(render("")).toContain("No details");
  });
});
