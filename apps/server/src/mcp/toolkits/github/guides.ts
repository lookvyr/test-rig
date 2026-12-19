import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { EventSinkV2 } from "../../../orchestration-v2/EventSink.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../../../provider/Services/ProviderInstanceRegistry.ts";
import { assertUnattendedCaller, unavailable } from "../../threadAccess.ts";
import { denied, requireGitHubEnabled } from "./access.ts";
import {
  currentHead,
  failed,
  gitHubContext,
  identity,
  invalid,
  readPull,
  readRepository,
  requestApproval,
  revalidate,
  type GitHubContext,
} from "./client.ts";
import { guidePrompt, normalizeStops, snapshot } from "./guideSnapshot.ts";
import { ReviewGuideStore } from "./guideStore.ts";
import type { GuideInput, WriteGuidesInput } from "./tools.ts";

const resolve = Effect.fn("ReviewGuides.resolve")(function* (
  ctx: GitHubContext,
  input: typeof GuideInput.Type,
) {
  const { repo } = ctx;
  if (
    (input.host !== undefined && input.host.toLowerCase() !== repo.host) ||
    (input.repository !== undefined && input.repository.toLowerCase() !== repo.repository)
  )
    return yield* denied("Review guides require this project's GitHub repository.");
  let number = input.number;
  if (input.url !== undefined) {
    if (!URL.canParse(input.url)) return yield* invalid("Expected an HTTPS GitHub PR URL.");
    const url = new URL(input.url);
    const parts = /^\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)\/?$/u.exec(url.pathname);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.host !== repo.host ||
      !parts ||
      parts[1]?.toLowerCase() !== repo.repository ||
      (number !== undefined && Number(parts[2]) !== number)
    )
      return yield* denied(
        "The PR URL does not match this project's GitHub repository and number.",
      );
    number = Number(parts[2]);
  }
  if (!number || !Number.isSafeInteger(number))
    return yield* invalid("Provide a GitHub PR number or URL for each guide.");
  const pr = identity(repo, number);
  return { pr, key: repo.projectId + "|" + pr.url };
});

const writer = Effect.fn("ReviewGuides.writer")(function* (ctx: GitHubContext) {
  const selection = ctx.caller.modelSelection;
  if (!selection || selection.instanceId !== ctx.caller.providerInstanceId)
    return yield* denied("This thread has no matching local provider selection for a guide.");
  const instance = yield* (yield* ProviderInstanceRegistry).getInstance(selection.instanceId);
  if (
    !instance ||
    !instance.enabled ||
    instance.instanceId !== selection.instanceId ||
    (instance.driverKind !== "codex" && instance.driverKind !== "claudeAgent") ||
    !instance.textGeneration.generateReviewGuide
  )
    return yield* denied(
      "A guide requires the calling thread's enabled local Codex or Claude provider.",
    );
  return {
    modelSelection: selection,
    driver: instance.driverKind,
    generate: instance.textGeneration.generateReviewGuide,
  };
});

const generate = Effect.fn("ReviewGuides.generate")(function* (
  ctx: GitHubContext,
  number: number,
  head: string,
  original: Effect.Success<ReturnType<typeof writer>>,
) {
  const check = Effect.gen(function* () {
    yield* requireGitHubEnabled;
    const threads = yield* ThreadManagementService;
    const caller = yield* threads.getThreadShell(ctx.caller.id).pipe(Effect.mapError(unavailable));
    const current = yield* readRepository(ctx.repo.projectId);
    if (
      !caller ||
      caller.deletedAt !== null ||
      caller.projectId !== ctx.repo.projectId ||
      caller.providerInstanceId !== ctx.caller.providerInstanceId ||
      caller.modelSelection.model !== original.modelSelection.model ||
      current.host !== ctx.repo.host ||
      current.repository !== ctx.repo.repository
    )
      return yield* denied("The review's project or model changed.");
    yield* assertUnattendedCaller(caller, "Guide generation");
    const provider = yield* writer(ctx);
    if (provider.generate !== original.generate || provider.driver !== original.driver)
      return yield* denied("The approved guide provider changed.");
    const { turnItems } = yield* (yield* ProjectionStoreV2)
      .getThreadRecords(caller.id, ["turnItems"], {
        turnItemTypes: ["run_interrupt_request"],
      })
      .pipe(Effect.mapError(unavailable));
    if (turnItems.some((item) => item.runId === ctx.caller.activeRunId))
      return yield* denied("Guide generation stopped with its requesting turn.");
    return yield* readPull(ctx, { number, expectedHeadSha: head });
  });
  yield* check;
  const input = yield* snapshot(ctx.repo, number);
  const { detail } = yield* check;
  const output = yield* original
    .generate({
      cwd: input.cwd,
      prompt: guidePrompt(detail.title, head, input),
      modelSelection: original.modelSelection,
    })
    .pipe(Effect.mapError(() => failed("The local provider could not prepare a PR guide.")));
  const stops = normalizeStops(output, input.changes);
  if (!stops.length) return yield* failed("The provider returned no verifiable guide anchors.");
  return {
    headSha: head,
    generatedAt: DateTime.formatIso(yield* DateTime.now),
    modelSelection: original.modelSelection,
    stops,
  };
}, Effect.scoped);

const closeOver = <A, E, R>(task: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.context<R>(), (context) => Effect.provide(task, context));

export const readGuide = Effect.fn("ReviewGuides.read")(function* (input: typeof GuideInput.Type) {
  const ctx = yield* gitHubContext(false, input);
  const { pr, key } = yield* resolve(ctx, input);
  const { detail } = yield* readPull(ctx, pr);
  const stored = yield* (yield* ReviewGuideStore).read(key);
  return {
    ...pr,
    ...stored,
    currentHeadSha: detail.headSha ?? null,
    stale: stored.guide !== null && stored.guide.headSha !== detail.headSha,
  };
});

export const writeGuides = Effect.fn("ReviewGuides.write")(function* (
  input: typeof WriteGuidesInput.Type,
) {
  const ctx = yield* gitHubContext(true);
  const store = yield* ReviewGuideStore;
  const sink = yield* EventSinkV2;
  const provider = yield* writer(ctx);
  const targets = yield* Effect.forEach(input.pullRequests, (target) => resolve(ctx, target));
  const unique = Array.from(new Map(targets.map((target) => [target.key, target])).values());
  const prepared = yield* Effect.forEach(unique, ({ pr, key }) =>
    Effect.gen(function* () {
      const lookedUp = yield* Effect.result(
        Effect.gen(function* () {
          const { detail } = yield* readPull(ctx, pr);
          const head = yield* currentHead(detail);
          return { head, title: detail.title };
        }),
      );
      if (lookedUp._tag === "Failure")
        return { pr, key, detail: lookedUp.failure.message, head: null };
      return { pr, key, ...lookedUp.success };
    }),
  );
  // Only the exact unique heads in this card can be scheduled below.
  const fresh = prepared.flatMap((entry) =>
    entry.head !== null && !store.running(entry.key, entry.head) ? [entry] : [],
  );
  const results = new Map<
    string,
    { outcome: "started" | "running" | "failed"; detail: string | null }
  >();
  for (const entry of prepared) {
    if (entry.head === null) results.set(entry.key, { outcome: "failed", detail: entry.detail });
    else results.set(entry.key, { outcome: "running", detail: null });
  }
  const report = () => {
    const seen = new Set<string>();
    return {
      guides: targets.map(({ pr, key }) => {
        const result = results.get(key)!;
        const repeated = seen.has(key);
        seen.add(key);
        return {
          ...pr,
          ...result,
          ...(repeated && result.outcome === "started" ? { outcome: "running" as const } : {}),
        };
      }),
    };
  };
  if (!fresh.length) return report();
  const threadId = ctx.caller.id;
  const afterSequence = yield* sink.latestSequence({ threadId }).pipe(Effect.mapError(unavailable));
  const pin = yield* requestApproval(
    ctx,
    "Run a separate local provider review for each of these GitHub revisions? This uses model quota and sends the diff and changed-file context to the selected provider.",
    {
      provider: provider.driver,
      model: provider.modelSelection.model,
      pullRequests: fresh.map(({ pr, head, title }) => ({ number: pr.number, title, head })),
    },
  );
  // Replay Stop events even when a job waited for another review to release a slot.
  const stopped = sink.stream({ threadId, afterSequence }).pipe(
    Stream.filter(
      ({ event }) =>
        event.type === "thread.deleted" ||
        event.type === "thread.archived" ||
        (event.type === "turn-item.updated" &&
          event.payload.type === "run_interrupt_request" &&
          event.payload.runId === ctx.caller.activeRunId),
    ),
    Stream.runHead,
    Effect.mapError(unavailable),
    Effect.andThen(Effect.fail(denied("The requesting thread was stopped."))),
  );
  for (const { pr, head, key } of fresh) {
    const result = yield* Effect.result(
      Effect.gen(function* () {
        yield* revalidate(ctx);
        yield* readPull(ctx, { number: pr.number, expectedHeadSha: head }).pipe(pin);
        const task = yield* closeOver(
          generate(ctx, pr.number, head, provider).pipe(pin, Effect.raceFirst(stopped)),
        );
        return yield* store.start(key, head, task);
      }),
    );
    results.set(
      key,
      result._tag === "Success"
        ? { outcome: result.success, detail: null }
        : { outcome: "failed", detail: result.failure.message },
    );
  }
  return report();
});
