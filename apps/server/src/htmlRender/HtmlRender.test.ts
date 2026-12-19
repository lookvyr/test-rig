import * as NodeServices from "@effect/platform-node/NodeServices";
import { HostProcessEnvironment, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";

import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as HtmlRender from "./HtmlRender.ts";
const layerHtmlRender = (
  executable?: string,
  installed: Effect.Effect<Option.Option<string>> = Effect.succeed(
    Option.fromUndefinedOr(executable),
  ),
) =>
  HtmlRender.layer.pipe(
    Layer.provide(
      Layer.succeed(
        PreviewBrowser.PreviewBrowser,
        PreviewBrowser.PreviewBrowser.of({
          executable:
            executable === undefined
              ? Effect.die("This test has no preview browser.")
              : Effect.succeed(executable),
          installed,
        }),
      ),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "test-rig-html-render-" })),
    Layer.provideMerge(NodeServices.layer),
  );
const layerTest = layerHtmlRender();

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("HtmlRender", () => {
  it.live("matches preview media queries and text colors to the requested appearance", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcessEnvironment).TEST_RIG_TEST_BROWSER;
      if (!executable) return ctx.skip("Set TEST_RIG_TEST_BROWSER to run this test.");
      yield* Effect.gen(function* () {
        const htmlRender = yield* HtmlRender.HtmlRender;
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "preview-test-" });
        const path = paths.join(workspaceRoot, "garden.html");
        const html = [
          "<!doctype html><html><head><style>h1{color:#18181b}@media(prefers-color-scheme:dark){h1{color:#fafafa}}</style></head>",
          "<body><h1>The moon garden opens at dusk</h1>",
          '<script>console.log(matchMedia("(prefers-color-scheme:dark)").matches,',
          'getComputedStyle(document.querySelector("h1")).color);</script></body></html>',
        ].join("");
        yield* fs.writeFileString(path, html);
        for (const appearance of [undefined, "dark", "light"] as const) {
          const preview = yield* htmlRender.preview({
            appearance,
            ...(appearance === undefined ? { html } : { path, workspaceRoot }),
          });
          expect(preview.consoleMessages).toContainEqual({
            level: "log",
            text: appearance === "light" ? "false rgb(24, 24, 27)" : "true rgb(250, 250, 250)",
          });
        }
      }).pipe(Effect.provide(layerHtmlRender(executable)), Effect.scoped);
    }),
  );
  it.effect("inlines local images by absolute path and leaves URLs and relative paths alone", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-images-" });
      const png = path.join(directory, "shot.png");
      const svg = path.join(directory, "logo.svg");
      yield* fileSystem.writeFile(png, PNG_BYTES);
      yield* fileSystem.writeFileString(svg, "<svg/>");
      const kept = [
        "https://example.com/a.png",
        "//cdn.example.com/b.png",
        "./c.png",
        "data:image/png;base64,AAAA",
      ];

      const prepared = yield* htmlRender.prepare(
        [
          "<!doctype html><html><head><title>Shots</title></head><body>",
          `<img src="${png}"><div style="background:url(${svg})"></div>`,
          `<script>const shots = ['${png}', \`${svg}\`];</script>`,
          ...kept.map((src) => `<img src="${src}">`),
          "</body></html>",
        ].join(""),
        directory,
      );

      const pngUri = `data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`;
      const svgUri = `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`;
      expect(prepared).toContain(`<img src="${pngUri}">`);
      expect(prepared).toContain(`url(${svgUri})`);
      expect(prepared).toContain(`['${pngUri}', \`${svgUri}\`]`);
      expect(prepared).not.toContain(directory);
      for (const src of kept) expect(prepared).toContain(`<img src="${src}">`);
      // The theme bootstrap opens the head, ahead of the page's own markup.
      expect(prepared.indexOf("<head>")).toBeLessThan(prepared.indexOf('<style id="t3-theme">'));
      expect(prepared.indexOf('<style id="t3-theme">')).toBeLessThan(prepared.indexOf("<title>"));
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("inlines an SVG behind processing instructions and a doctype subset", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-images-" });
      const svg = path.join(directory, "styled.svg");
      const source = [
        '<?xml version="1.0"?>',
        '<?xml-stylesheet href="theme.css"?>',
        '<!DOCTYPE svg [ <!ENTITY fill "red"> ]>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>',
      ].join("\n");
      yield* fileSystem.writeFileString(svg, source);

      const prepared = yield* htmlRender.prepare(`<img src="${svg}">`, directory);

      expect(prepared).toContain(
        `data:image/svg+xml;base64,${Buffer.from(source).toString("base64")}`,
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("lists every local image it cannot read", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-images-" });
      const folder = path.join(directory, "folder.png");
      yield* fileSystem.makeDirectory(folder);
      const missing = path.join(directory, "missing.jpg");
      // Named like an image, but a symlink or renamed file must not carry other data.
      const secret = path.join(directory, "secret.png");
      yield* fileSystem.writeFileString(secret, "API_KEY=abc123");
      const report = path.join(directory, "report.svg");
      yield* fileSystem.writeFileString(report, "<!doctype html><body><svg></svg>API_KEY=abc123");
      // An <svg> inside a quoted entity, and a prolog shaped to stall a backtracking matcher.
      const config = path.join(directory, "config.svg");
      yield* fileSystem.writeFileString(
        config,
        '<!DOCTYPE config [<!ENTITY a "a"><!ENTITY b "]><svg/>">]><config>API_KEY=abc123</config>',
      );
      const stalling = path.join(directory, "stalling.svg");
      yield* fileSystem.writeFileString(stalling, `${"<?p?>".repeat(40)}<config><svg/></config>`);
      const unclosed = path.join(directory, "unclosed.svg");
      yield* fileSystem.writeFileString(unclosed, '<!DOCTYPE svg [<!ENTITY a "x><svg/>');
      // Roots named SVG or svgé are other elements.
      const upper = path.join(directory, "upper.svg");
      yield* fileSystem.writeFileString(upper, "<SVG/>API_KEY=abc123");
      const longer = path.join(directory, "longer.svg");
      yield* fileSystem.writeFileString(longer, "<svg\u00e9/>API_KEY=abc123");

      const error = yield* htmlRender
        .prepare(
          `<img src="${missing}"><img src='${folder}'><img src="C:\\nope\\shot.webp"><img src="${secret}"><img src="${report}"><img src="${config}"><img src="${stalling}"><img src="${unclosed}"><img src="${upper}"><img src="${longer}">`,
          directory,
        )
        .pipe(Effect.flip);

      expect(error).toBeInstanceOf(HtmlRender.HtmlRenderImagesNotFoundError);
      expect(error._tag === "HtmlRenderImagesNotFoundError" && error.paths).toEqual([
        missing,
        folder,
        "C:\\nope\\shot.webp",
        secret,
        report,
        config,
        stalling,
        unclosed,
        upper,
        longer,
      ]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("publishes the prepared page as an html thread attachment", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const htmlRender = yield* HtmlRender.HtmlRender;

      const reference = yield* htmlRender.publish({
        threadId: ThreadId.make("thread-html-render"),
        html: "<p>Quarterly revenue</p>",
        title: "  Revenue  ",
        height: 9_000,
      });

      expect(reference).toEqual({
        attachmentId: expect.any(String),
        title: "Revenue",
        height: 2_000,
      });
      const stored = resolveAttachmentPathById({
        attachmentsDir: config.attachmentsDir,
        attachmentId: reference.attachmentId,
      });
      expect(stored?.endsWith(".html")).toBe(true);
      const html = yield* fileSystem.readFileString(stored ?? "");
      expect(html).toContain('<style id="t3-theme">');
      expect(html).toContain("<p>Quarterly revenue</p>");
    }).pipe(Effect.provide(layerTest)),
  );
  it.effect(
    "publishes a workspace document and enforces file and image boundaries before launching Chrome",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const service = yield* HtmlRender.HtmlRender;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "html-root-" });
        const outside = yield* fs.makeTempDirectoryScoped({ prefix: "html-outside-" });
        const inside = (file: string) => path.join(workspaceRoot, file);
        const render = (file: string) =>
          service.publish({
            threadId: ThreadId.make("workspace-chart"),
            title: "Chart",
            height: 220,
            path: file,
            workspaceRoot,
          });
        const plot = inside("plot.png");
        yield* fs.writeFile(plot, PNG_BYTES);
        const report = inside("report.html");
        yield* fs.writeFileString(
          report,
          '<!DOCTYPE html><html><img src="' + plot + '"><p>Quarterly results</p></html>',
        );
        const reference = yield* render(report);
        const stored = resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId: reference.attachmentId,
        });
        const published = yield* fs.readFileString(stored!);
        expect(published).toContain("Quarterly results");
        expect(published).toContain("data:image/png;base64,");
        expect(published).not.toContain(workspaceRoot);
        const remote = path.join(outside, "report.html");
        yield* fs.writeFileString(remote, "<html>Separate project</html>");
        const sensitive = inside("key.html");
        yield* fs.writeFileString(sensitive, "API_KEY=secret");
        yield* fs.writeFileString(inside("wrong.txt"), "<html>Not a document file</html>");
        for (const invalid of [remote, "report.html", sensitive, inside("wrong.txt")]) {
          const error = yield* render(invalid).pipe(Effect.flip);
          expect(error._tag).toBe("HtmlRenderFileError");
          expect(error.message).not.toContain("API_KEY");
        }
        expect((yield* render(inside("missing.html")).pipe(Effect.flip))._tag).toBe(
          "HtmlRenderFileNotFoundError",
        );
        const internal = path.join(config.stateDir, "report.html");
        yield* fs.writeFileString(internal, "<html>Internal</html>");
        expect(
          (yield* service
            .preview({ workspaceRoot: config.baseDir, path: internal })
            .pipe(Effect.flip))._tag,
        ).toBe("HtmlRenderFileError");
        if ((yield* HostProcessPlatform) !== "win32") {
          const alias = inside("alias.html");
          yield* fs.symlink(remote, alias);
          expect((yield* render(alias).pipe(Effect.flip))._tag).toBe("HtmlRenderFileError");
          const hard = inside("linked.html");
          yield* fs.link(remote, hard);
          expect((yield* render(hard).pipe(Effect.flip))._tag).toBe("HtmlRenderFileError");
          const externalImage = path.join(outside, "external.png");
          yield* fs.writeFile(externalImage, PNG_BYTES);
          const imageLink = inside("image-link.png");
          yield* fs.symlink(externalImage, imageLink);
          yield* fs.writeFileString(report, '<html><img src="' + imageLink + '"></html>');
          expect((yield* render(report).pipe(Effect.flip))._tag).toBe(
            "HtmlRenderImagesNotFoundError",
          );
        }
        expect(
          (yield* service.preview({ html: '<img src="' + plot + '">' }).pipe(Effect.flip))._tag,
        ).toBe("HtmlRenderLocalImagesDeniedError");
        yield* fs.truncate(report, 25 * 1024 * 1024 + 1);
        expect((yield* render(report).pipe(Effect.flip))._tag).toBe("HtmlRenderFileTooLargeError");
        yield* fs.truncate(plot, 10 * 1024 * 1024 + 1);
        expect(
          (yield* service.prepare('<img src="' + plot + '">', workspaceRoot).pipe(Effect.flip))
            ._tag,
        ).toBe("HtmlRenderImageTooLargeError");
      }).pipe(Effect.provide(layerTest)),
  );
  it.effect("removes the page when publishing is interrupted", () =>
    Effect.gen(function* () {
      const measuring = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const config = yield* ServerConfig.ServerConfig;
        const htmlRender = yield* HtmlRender.HtmlRender;
        const storedPages = fileSystem
          .readDirectory(config.attachmentsDir, { recursive: true })
          .pipe(Effect.map((names) => names.filter((name) => name.endsWith(".html"))));

        const publishing = yield* htmlRender
          .publish({
            threadId: ThreadId.make("thread-html-cancel"),
            html: "<p>x</p>",
            title: "X",
            height: 200,
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(measuring);
        expect(yield* storedPages).toHaveLength(1);
        yield* Fiber.interrupt(publishing);
        expect(yield* storedPages).toEqual([]);
      }).pipe(
        Effect.provide(
          layerHtmlRender(
            undefined,
            Deferred.succeed(measuring, undefined).pipe(Effect.andThen(Effect.never)),
          ),
        ),
      );
    }),
  );
});
