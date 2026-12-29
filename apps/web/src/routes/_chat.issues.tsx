import { createFileRoute } from "@tanstack/react-router";
import { IssuesPage } from "../components/jira/IssuesPage";

export const Route = createFileRoute("/_chat/issues")({
  validateSearch: (raw: Record<string, unknown>): { source?: string; issue?: string } =>
    typeof raw.source === "string" &&
    typeof raw.issue === "string" &&
    /^[A-Z][A-Z0-9_]*-\d+$/i.test(raw.issue)
      ? { source: raw.source, issue: raw.issue }
      : {},
  component: IssuesPage,
});
