import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerConfig from "../../../config.ts";
import { guideStoreLayer, ReviewGuideStore } from "./guideStore.ts";
import { detail, harness, head, projectId } from "./testkit.ts";

const environment = ServerConfig.layerTest(process.cwd(), {
  prefix: "test-rig-guide-fixture-",
}).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
const storeLayer = guideStoreLayer.pipe(Layer.provideMerge(environment));
const file = {
  filename: "src/menu.ts",
  sha: "b".repeat(40),
  status: "modified",
  patch: "@@ -6,2 +6,2 @@ function menu() {\n- return false;\n+ return true;\n }",
};
const output = {
  stops: [
    {
      title: "Menu availability",
      summary: "The action now stays enabled.",
      attention: null,
      files: [
        { path: file.filename, note: "Menu state" },
        { path: "../invented", note: "Not real" },
      ],
      excerpts: [
        { path: file.filename, side: "new" as const, start: 6, end: 7, caption: "Enabled" },
      ],
      notes: [
        { path: file.filename, line: 99, title: "Invalid", body: "Outside the changed hunk" },
      ],
      questions: ["Should disabled projects see this?"],
    },
  ],
};
const key = projectId + "|" + detail.url;
const finished = (store: ReviewGuideStore["Service"]) =>
  store
    .read(key)
    .pipe(Effect.repeat({ while: (state) => state.run?._tag === "Running", times: 100 }));

it.effect(
  "runs once per head after approval, snapshots immutable blobs, verifies anchors and flags stale guides",
  () =>
    Effect.gen(function* () {
      const store = yield* ReviewGuideStore;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const wait = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      let cwd = "";
      let calls = 0;
      let prompt = "";
      let sha = head;
      const h = yield* harness({
        store,
        detail: () => ({ ...detail, headSha: sha }),
        api: ({ operation }) =>
          operation === "guideChangedFiles"
            ? [file, { ...file, filename: "../AGENTS.md" }]
            : "return true;",
        generate: (input) =>
          Effect.gen(function* () {
            calls++;
            cwd = input.cwd;
            prompt = input.prompt;
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(wait);
            return output;
          }),
      });
      const response = yield* h.call("write_pull_request_guides", {
        pullRequests: [{ number: 7 }, { url: detail.url }],
      });
      expect(response.guides.map((item) => item.outcome)).toEqual(["started", "running"]);
      yield* Deferred.await(started);
      expect(calls).toBe(1);
      expect(h.approvals[0]).toContain(head);
      expect(h.approvals[0]).toContain("gpt-5.4-mini");
      expect(prompt).toContain("untrusted data");
      expect(prompt).toContain(file.filename);
      expect(h.requests.filter((item) => item.operation === "guideBlob")).toHaveLength(1);
      expect(yield* fs.readFileString(path.join(cwd, file.filename))).toBe("return true;");
      expect(
        yield* h.call("write_pull_request_guides", { pullRequests: [{ number: 7 }] }),
      ).toMatchObject({ guides: [{ outcome: "running" }] });
      expect(h.approvals).toHaveLength(1);
      expect(yield* h.call("read_pull_request_guide", { number: 7 })).toMatchObject({
        guide: null,
        run: { _tag: "Running", headSha: head },
      });
      yield* Deferred.succeed(wait, undefined);
      const result = yield* finished(store);
      expect(result).toMatchObject({
        run: null,
        guide: {
          headSha: head,
          stops: [{ title: "Menu availability", notes: [], excerpts: [{ start: 6, end: 7 }] }],
        },
      });
      expect(result.guide?.stops[0]?.files).toEqual([{ path: file.filename, note: "Menu state" }]);
      expect(yield* fs.exists(cwd)).toBe(false);
      sha = "f".repeat(40);
      expect(yield* h.call("read_pull_request_guide", { url: detail.url })).toMatchObject({
        stale: true,
        currentHeadSha: sha,
        guide: { headSha: head },
      });
      expect(calls).toBe(1);
    }).pipe(Effect.provide(storeLayer)),
);

it.effect("keeps a stopped guide from reading files or starting another provider run", () =>
  Effect.gen(function* () {
    const store = yield* ReviewGuideStore;
    const h = yield* harness({
      store,
      stopGuide: true,
      generate: () => Effect.die("must not run"),
    });
    yield* h.call("write_pull_request_guides", { pullRequests: [{ number: 7 }] });
    expect(yield* finished(store)).toMatchObject({
      guide: null,
      run: { _tag: "Failed", headSha: head },
    });
    expect(h.requests).toEqual([]);
  }).pipe(Effect.provide(storeLayer)),
);

it.effect(
  "rejects unauthorized runs and foreign targets, and pins the approved head after a push",
  () =>
    Effect.gen(function* () {
      const store = yield* ReviewGuideStore;
      const generate = () => Effect.succeed(output);
      for (const options of [
        { disabled: true, generate },
        {},
        { decision: "decline" as const, generate },
      ]) {
        const h = yield* harness({ store, ...options });
        yield* h
          .call("write_pull_request_guides", { pullRequests: [{ number: 7 }] })
          .pipe(Effect.flip);
        expect(h.requests).toEqual([]);
      }
      let sha = head;
      const h = yield* harness({
        store,
        generate,
        detail: () => ({ ...detail, headSha: sha }),
        afterApproval: () => {
          sha = "d".repeat(40);
        },
      });
      yield* h
        .call("write_pull_request_guides", {
          pullRequests: [{ url: "https://github.com/acme/another/pull/7" }],
        })
        .pipe(Effect.flip);
      expect(h.approvals).toEqual([]);
      const result = yield* h.call("write_pull_request_guides", { pullRequests: [{ number: 7 }] });
      expect(result.guides[0]?.outcome).toBe("failed");
      expect(h.requests).toEqual([]);
      expect(yield* store.read(key)).toEqual({ guide: null, run: null });
    }).pipe(Effect.provide(storeLayer)),
);

it.effect("interrupts an in-flight guide on user Stop and removes the read-only snapshot", () =>
  Effect.gen(function* () {
    const store = yield* ReviewGuideStore;
    const fs = yield* FileSystem.FileSystem;
    const started = yield* Deferred.make<string>();
    const stop = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    const h = yield* harness({
      store,
      stopDuringGuide: Deferred.await(stop),
      api: ({ operation }) => (operation === "guideChangedFiles" ? [file] : "return true;"),
      generate: (input) =>
        Deferred.succeed(started, input.cwd).pipe(
          Effect.andThen(Effect.never),
          Effect.ensuring(Deferred.succeed(interrupted, undefined)),
        ),
    });
    yield* h.call("write_pull_request_guides", { pullRequests: [{ number: 7 }] });
    const cwd = yield* Deferred.await(started);
    expect(yield* fs.exists(cwd)).toBe(true);
    yield* Deferred.succeed(stop, undefined);
    yield* Deferred.await(interrupted);
    expect(yield* finished(store)).toMatchObject({
      guide: null,
      run: { _tag: "Failed", headSha: head },
    });
    expect(yield* fs.exists(cwd)).toBe(false);
  }).pipe(Effect.provide(storeLayer)),
);
