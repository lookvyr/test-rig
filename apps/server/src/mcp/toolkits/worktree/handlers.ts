import * as Access from "../../McpToolAccess.ts";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as GitWorkflow from "../../../git/GitWorkflowService.ts";
import * as Project from "../../../project/ProjectService.ts";
import { readThread, unavailable } from "../../threadAccess.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as WorktreeMcpService from "../../WorktreeMcpService.ts";
import { WorktreeToolkit } from "./tools.ts";

const handlers = {
  t3_worktree_list: Access.reads((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("worktree"))
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This credential cannot inspect worktrees.",
        });
      const { threadId, ...refs } = input;
      const {
        projection: { thread },
      } = yield* readThread(threadId);
      const projects = yield* Project.ProjectService;
      const project = yield* projects.getById(thread.projectId).pipe(Effect.mapError(unavailable));
      if (Option.isNone(project))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The project was not found.",
        });
      const git = yield* GitWorkflow.GitWorkflowService;
      const fs = yield* FileSystem.FileSystem;
      const cwd =
        thread.worktreePath !== null &&
        (yield* fs.exists(thread.worktreePath).pipe(Effect.orElseSucceed(() => false)))
          ? thread.worktreePath
          : project.value.workspaceRoot;
      return yield* git.listRefs({ ...refs, cwd }).pipe(Effect.mapError(unavailable));
    }),
  ),
  t3_worktree_handoff: Access.actsAsCaller((input, { scope }) =>
    Effect.gen(function* () {
      const service = yield* WorktreeMcpService.WorktreeMcpService;
      return yield* service.handoff(scope, input);
    }),
  ),
  t3_worktree_status: Access.readsAsCaller((_, scope) =>
    Effect.gen(function* () {
      const service = yield* WorktreeMcpService.WorktreeMcpService;
      return yield* service.status(scope);
    }),
  ),
} satisfies Access.Handlers<typeof WorktreeToolkit.tools>;

export const WorktreeToolkitHandlersLive = Access.toLayer(WorktreeToolkit, handlers);
