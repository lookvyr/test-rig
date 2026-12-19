import * as NodeCrypto from "node:crypto";

import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ServerConfig } from "../../../config.ts";
import { ReviewGuide, ReviewGuideRun } from "../../../textGeneration/ReviewGuide.ts";
import { failed } from "./client.ts";

const GuideState = Schema.Struct({
  guide: Schema.NullOr(ReviewGuide),
  run: Schema.NullOr(ReviewGuideRun),
});
type GuideState = typeof GuideState.Type;
const format = Schema.fromJsonString(GuideState);
const decode = Schema.decodeUnknownEffect(format);
const encode = Schema.encodeEffect(format);
const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
const isFailure = Schema.is(OrchestratorMcpFailure);

export class ReviewGuideStore extends Context.Service<
  ReviewGuideStore,
  {
    readonly read: (key: string) => Effect.Effect<GuideState, OrchestratorMcpFailure>;
    readonly running: (key: string, head: string) => boolean;
    readonly start: (
      key: string,
      head: string,
      generate: Effect.Effect<ReviewGuide, OrchestratorMcpFailure>,
    ) => Effect.Effect<"started" | "running", OrchestratorMcpFailure>;
  }
>()("t3/mcp/toolkits/github/guideStore/ReviewGuideStore") {}

/** One queue per server. Runs outlive the requesting MCP call, but not the server. */
export const guideStoreLayer = Layer.effect(
  ReviewGuideStore,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const scope = yield* Effect.scope;
    const home = path.join((yield* ServerConfig).stateDir, "review-guides");
    const file = (key: string) =>
      path.join(home, NodeCrypto.createHash("sha256").update(key).digest("hex") + ".json");
    const workers = yield* Semaphore.make(2);
    const lock = yield* Semaphore.make(1);
    const active = new Map<string, string>();
    const storageError = () => failed("Test Rig could not access the local PR guide.");
    const load = Effect.fn("ReviewGuides.load")(function* (key: string) {
      const name = file(key);
      if (!(yield* fs.exists(name).pipe(Effect.mapError(storageError))))
        return { guide: null, run: null };
      return yield* fs
        .readFileString(name)
        .pipe(Effect.flatMap(decode), Effect.mapError(storageError));
    });
    const save = (key: string, state: GuideState) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(home, { recursive: true, mode: 0o700 });
        const tmp = yield* fs.makeTempFileScoped({ directory: home, prefix: "guide-" });
        yield* fs.writeFileString(tmp, yield* encode(state));
        yield* fs.rename(tmp, file(key));
      }).pipe(Effect.scoped, Effect.mapError(storageError));
    const read: ReviewGuideStore["Service"]["read"] = (key) =>
      Effect.gen(function* () {
        const state = yield* load(key);
        if (state.run?._tag !== "Running" || active.get(key) === state.run.headSha) return state;
        // A persisted running state without its server job represents a shutdown or crash.
        const run: ReviewGuideRun = {
          _tag: "Failed",
          headSha: state.run.headSha,
          failedAt: yield* now,
          detail: "The server stopped before this guide finished.",
        };
        yield* save(key, { ...state, run });
        return { ...state, run };
      }).pipe(lock.withPermit);
    const start: ReviewGuideStore["Service"]["start"] = (key, head, generate) =>
      Effect.gen(function* () {
        const existing = active.get(key);
        if (existing === head) return "running" as const;
        if (existing !== undefined)
          return yield* failed(
            "A guide for an earlier revision is still running. Try again after it finishes.",
          );
        if (active.size >= 40) return yield* failed("The local PR guide queue is full.");
        const previous = yield* load(key);
        const running: ReviewGuideRun = { _tag: "Running", headSha: head, startedAt: yield* now };
        yield* save(key, { guide: previous.guide, run: running });
        active.set(key, head);
        const job = generate.pipe(
          workers.withPermit,
          Effect.timeout("30 minutes"),
          Effect.flatMap((guide) => save(key, { guide, run: null })),
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              const error = Cause.squash(cause);
              const run: ReviewGuideRun = {
                _tag: "Failed",
                headSha: head,
                failedAt: yield* now,
                detail: isFailure(error)
                  ? error.message
                  : "Guide generation did not finish. Check the current PR head, GitHub access and local provider before retrying.",
              };
              yield* save(key, { guide: previous.guide, run });
            }),
          ),
          // A reader may have captured the previous Running file while the
          // result was being saved. Keep the job visible until that reader
          // releases the lock, or it can overwrite the result as a crash.
          Effect.ensuring(
            lock.withPermit(
              Effect.sync(() => {
                active.delete(key);
              }),
            ),
          ),
        );
        yield* Effect.forkIn(Effect.interruptible(job), scope);
        return "started" as const;
      }).pipe(lock.withPermit, Effect.uninterruptible);
    return { read, start, running: (key: string, head: string) => active.get(key) === head };
  }),
);
