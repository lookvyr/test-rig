import { writeGuides, readGuide } from "./guides.ts";
import { createPull } from "./create.ts";
import { updatePull, respondToPull, reviewPull, mergePull } from "./writes.ts";
import { readLogs, rerun } from "./ci.ts";
import { listPulls, readPullRequest } from "./reads.ts";
import { GitHubToolkit } from "./tools.ts";

export const GitHubHandlersLive = GitHubToolkit.toLayer({
  read_pull_request_guide: readGuide,
  write_pull_request_guides: writeGuides,
  pull_request_list: listPulls,
  pull_request_read: readPullRequest,
  ci_logs: readLogs,
  ci_rerun: rerun,
  pull_request_create: createPull,
  pull_request_update: updatePull,
  pull_request_respond: respondToPull,
  pull_request_review: reviewPull,
  pull_request_merge: mergePull,
});
