import * as Access from "../../McpToolAccess.ts";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import { readCaller, readMutationCaller, runsUnattended, unavailable } from "../../threadAccess.ts";
import { HtmlPreviewToolkit, HtmlRenderToolkit } from "./tools.ts";

const toFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "HtmlRenderLocalImagesDeniedError"
        ? "capability_denied"
        : [
              "HtmlRenderFileError",
              "HtmlRenderFileNotFoundError",
              "HtmlRenderFileTooLargeError",
              "HtmlRenderImagesNotFoundError",
              "HtmlRenderImageTooLargeError",
              "HtmlRenderPageTooLargeError",
            ].includes(error._tag)
          ? "invalid_request"
          : "orchestration_error",
    message: error.message,
  });

// Resolve the workspace from the live credential. The agent supplies a document, never a root.
const pageSource = Effect.fn("HtmlToolkit.pageSource")(function* (
  input: {
    readonly html?: string | undefined;
    readonly path?: string | undefined;
  },
  publish: boolean,
) {
  const local =
    input.path !== undefined ||
    (input.html !== undefined && HtmlRender.referencesLocalImages(input.html));
  const { caller, scope } = yield* publish || local ? readMutationCaller() : readCaller();
  if ((input.html === undefined) === (input.path === undefined)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Pass exactly one of html or path.",
    });
  }
  if (!local && input.html !== undefined) return { scope, source: { html: input.html } };
  if (!runsUnattended(caller.runtimeMode)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        "Local HTML files and image paths require an Auto or Full Access thread. Pass inline HTML and embedded images instead.",
    });
  }
  let workspaceRoot = caller.worktreePath;
  if (workspaceRoot == null) {
    const projects = yield* ProjectService.ProjectService;
    const project = yield* projects.getById(caller.projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project))
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The thread has no available workspace.",
      });
    workspaceRoot = project.value.workspaceRoot;
  }
  const source: HtmlRender.HtmlRenderSource =
    input.path === undefined
      ? { html: input.html!, workspaceRoot }
      : { path: input.path, workspaceRoot };
  return { scope, source };
});

export const HtmlRenderHandlersLive = Access.toLayer(HtmlRenderToolkit, {
  html_render: Access.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, source } = yield* pageSource(input, true);
      const htmlRender = yield* HtmlRender.HtmlRender;
      const reference = yield* htmlRender
        .publish({ threadId: scope.threadId, ...source, title: input.title, height: input.height })
        .pipe(Effect.mapError(toFailure));
      return {
        htmlRender: reference,
        message:
          "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.",
      };
    }),
  ),
});

export const HtmlPreviewHandlersLive = Access.toLayer(HtmlPreviewToolkit, {
  html_preview: Access.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { source } = yield* pageSource(input, false);
      const htmlRender = yield* HtmlRender.HtmlRender;
      const { png, ...preview } = yield* htmlRender
        .preview({ ...source, width: input.width, appearance: input.appearance })
        .pipe(Effect.mapError(toFailure));
      return {
        ...preview,
        screenshot: {
          mimeType: "image/png" as const,
          data: png,
          width: preview.width,
          height: preview.capturedHeight,
        },
      };
    }),
  ),
});
