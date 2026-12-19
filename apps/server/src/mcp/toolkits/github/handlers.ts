import { readLogs, rerun } from "./ci.ts";
import { listPulls, readPullRequest } from "./reads.ts";
import { GitHubToolkit } from "./tools.ts";

export const GitHubHandlersLive = GitHubToolkit.toLayer({
  pull_request_list: listPulls,
  pull_request_read: readPullRequest,
  ci_logs: readLogs,
  ci_rerun: rerun,
});
