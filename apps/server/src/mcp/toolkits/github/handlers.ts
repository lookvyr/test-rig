import * as Access from "../../McpToolAccess.ts";
import { writeGuides, readGuide } from "./guides.ts";
import { createPull } from "./create.ts";
import { updatePull, respondToPull, reviewPull, mergePull } from "./writes.ts";
import { readLogs, rerun } from "./ci.ts";
import { listPulls, readPullRequest } from "./reads.ts";
import { GitHubToolkit } from "./tools.ts";

export const GitHubHandlersLive = Access.toLayer(GitHubToolkit, {
  read_pull_request_guide: Access.reads(readGuide),
  write_pull_request_guides: Access.writesWithCapability("pull-requests", writeGuides),
  pull_request_list: Access.reads(listPulls),
  pull_request_read: Access.reads(readPullRequest),
  ci_logs: Access.reads(readLogs),
  ci_rerun: Access.writesWithCapability("pull-requests", rerun),
  pull_request_create: Access.writesWithCapability("pull-requests", createPull),
  pull_request_update: Access.writesWithCapability("pull-requests", updatePull),
  pull_request_respond: Access.writesWithCapability("pull-requests", respondToPull),
  pull_request_review: Access.writesWithCapability("pull-requests", reviewPull),
  pull_request_merge: Access.writesWithCapability("pull-requests", mergePull),
});
