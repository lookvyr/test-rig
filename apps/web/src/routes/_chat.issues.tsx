import { createFileRoute } from "@tanstack/react-router";
import { IssuesPage } from "../components/jira/IssuesPage";

export const Route = createFileRoute("/_chat/issues")({ component: IssuesPage });
