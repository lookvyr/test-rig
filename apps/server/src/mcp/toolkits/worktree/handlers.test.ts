import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { GitWorkflowService } from "../../../git/GitWorkflowService.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import {
  v2Project,
  v2Projection,
  v2ThreadShell,
} from "../../../orchestration-v2/testkit/fixtures.ts";
import { ProjectService } from "../../../project/ProjectService.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import { WorktreeToolkitHandlersLive } from "./handlers.ts";
import { WorktreeToolkit } from "./tools.ts";

it.effect(
  "lists refs for a named thread and falls back to its project if cleanup removed its checkout",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "mcp-list-refs-" });
      const checkout = `${root}/worktree`;
      yield* fs.makeDirectory(checkout);
      const target = ThreadId.make("target");
      const seen: string[] = [];
      const dependencies = Layer.mergeAll(
        Layer.succeed(McpInvocationContext, {
          environmentId: EnvironmentId.make("here"),
          threadId: v2ThreadShell.id,
          providerInstanceId: v2ThreadShell.providerInstanceId,
          providerSessionId: "caller",
          issuedAt: 0,
          capabilities: new Set(["orchestration", "worktree"] as const),
        }),
        Layer.mock(ThreadManagementService)({
          getThreadShell: (id) => Effect.succeed({ ...v2ThreadShell, id }),
          getProjectThreadRecords: ({ threadId }) => {
            expect(threadId).toBe(target);
            return Effect.succeed({
              ...v2Projection,
              thread: { ...v2Projection.thread, id: threadId, worktreePath: checkout },
            });
          },
        }),
        Layer.mock(ProjectService)({
          getById: () => Effect.succeed(Option.some({ ...v2Project, deletedAt: null })),
        }),
        Layer.mock(GitWorkflowService)({
          listRefs: ({ cwd }) => {
            seen.push(cwd);
            return Effect.succeed({
              refs: [],
              isRepo: true,
              hasPrimaryRemote: false,
              nextCursor: null,
              totalCount: 0,
            });
          },
        }),
      );
      const toolkit = yield* WorktreeToolkit.pipe(
        Effect.provide(WorktreeToolkitHandlersLive.layer),
      );
      const list = () =>
        toolkit
          .handle("t3_worktree_list", { threadId: target })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      yield* list();
      yield* fs.remove(checkout, { recursive: true });
      yield* list();
      expect(seen).toEqual([checkout, v2Project.workspaceRoot]);
    }).pipe(Effect.provide(NodeServices.layer)),
);
