import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { HtmlRenderHandlersLive } from "./handlers.ts";
import { HtmlRenderToolkit } from "./tools.ts";

it.effect(
  "publishes only for the credential's live caller and returns actionable page errors",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("render-owner");
      const providerInstanceId = ProviderInstanceId.make("codex");
      const projectId = ProjectId.make("render-project");
      let worktreePath: string | null = "/project/worktree";
      let projectAvailable = true;
      let active = true;
      let runtimeMode: OrchestrationV2ThreadShell["runtimeMode"] = "approval-required";
      const sources: HtmlRender.HtmlRenderSource[] = [];
      let fail = false;
      const published: ThreadId[] = [];
      const reference = { attachmentId: "page", title: "Chart", height: 300 };
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({
          getById: (id) => {
            expect(id).toBe(projectId);
            return Effect.succeed(
              projectAvailable
                ? Option.some({
                    id,
                    title: "Project",
                    workspaceRoot: "/project/root",
                    defaultModelSelection: null,
                    scripts: [],
                    createdAt: "2026-06-28T00:00:00Z",
                    updatedAt: "2026-06-28T00:00:00Z",
                    deletedAt: null,
                  })
                : Option.none(),
            );
          },
        }),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment"),
          threadId,
          providerSessionId: "session",
          providerInstanceId,
          issuedAt: 0,
          capabilities: new Set(["orchestration" as const]),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () =>
            Effect.succeed({
              id: threadId,
              providerInstanceId,
              activeRunId: active ? "run" : null,
              runtimeMode,
              projectId,
              worktreePath,
              archivedAt: null,
              deletedAt: null,
            } as OrchestrationV2ThreadShell),
        }),
        Layer.mock(HtmlRender.HtmlRender)({
          publish: (input) => {
            published.push(input.threadId);
            sources.push(input);
            return fail
              ? Effect.fail(
                  new HtmlRender.HtmlRenderImagesNotFoundError({ paths: ["/missing.png"] }),
                )
              : Effect.succeed(reference);
          },
        }),
      );
      yield* Effect.gen(function* () {
        const toolkit = yield* HtmlRenderToolkit.pipe(Effect.provide(HtmlRenderHandlersLive.layer));
        const render = () =>
          toolkit
            .handle("html_render", { html: "<p>Chart</p>", title: "Chart", height: 300 })
            .pipe(Stream.unwrap, Stream.runCollect);
        expect((yield* render()).at(-1)?.result).toMatchObject({ htmlRender: reference });
        expect(published).toEqual([threadId]);
        active = false;
        expect((yield* render()).at(-1)?.result).toMatchObject({ code: "parent_not_active" });
        expect(published).toEqual([threadId]);
        active = true;
        fail = true;
        expect((yield* render()).at(-1)?.result).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("/missing.png"),
        });
        fail = false;
        const renderPage = (source: { html?: string; path?: string }) =>
          toolkit.handle("html_render", { ...source, title: "Report", height: 400 }).pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map((results) => results.at(-1)?.result),
          );
        const path = "/project/worktree/report.html";
        expect(yield* renderPage({})).toMatchObject({ code: "invalid_request" });
        expect(yield* renderPage({ path, html: "<p>Both</p>" })).toMatchObject({
          code: "invalid_request",
        });
        expect(yield* renderPage({ path })).toMatchObject({ code: "capability_denied" });
        expect(yield* renderPage({ html: '<img src="/project/worktree/plot.png">' })).toMatchObject(
          { code: "capability_denied" },
        );
        expect(published).toHaveLength(2);
        for (const mode of ["full-access", "auto"] as const) {
          runtimeMode = mode;
          expect(yield* renderPage({ path })).toMatchObject({ htmlRender: reference });
          expect(sources.at(-1)).toMatchObject({ path, workspaceRoot: "/project/worktree" });
        }
        worktreePath = null;
        const projectDocument = "/project/root/report.html";
        expect(yield* renderPage({ path: projectDocument })).toMatchObject({
          htmlRender: reference,
        });
        expect(sources.at(-1)).toMatchObject({
          path: projectDocument,
          workspaceRoot: "/project/root",
        });
        projectAvailable = false;
        expect(yield* renderPage({ path: projectDocument })).toMatchObject({
          code: "invalid_request",
        });
        active = false;
        expect(yield* renderPage({ path })).toMatchObject({ code: "parent_not_active" });
      }).pipe(Effect.provide(dependencies));
    }),
);
