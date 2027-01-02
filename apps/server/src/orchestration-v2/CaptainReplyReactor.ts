import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { backgroundWorkNeedsUserAction } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import {
  captainMovedMessage,
  captainUnansweredMessage,
  hasUnansweredUserMessage,
  readUntoldMoves,
} from "./captain.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/** Threads moved together arrive as separate moves, and one wake covers them. */
const MOVE_SETTLE = "1 second";

const isUntoldMove = (
  event: OrchestrationV2DomainEvent,
): event is Extract<OrchestrationV2DomainEvent, { readonly type: "turn-item.updated" }> =>
  event.type === "turn-item.updated" &&
  event.payload.type === "system_notice" &&
  event.payload.status === "completed" &&
  event.payload.captainThread?.told === false &&
  event.payload.captainThread.said === undefined;

/** Cards that wait for the user. A captain's chat also shows the ones of the threads it runs. */
const ASKS_USER: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "approval_request",
  "secret_request",
  "user_input_request",
]);

const asksUser = (item: OrchestrationV2TurnItem) =>
  item.status === "waiting" && ASKS_USER.has(item.type);

/** A wait only the user can end, such as a sign-in. The captain's chat shows a card for it. */
const awaitsUserAction = (event: OrchestrationV2DomainEvent) =>
  event.type === "provider-thread.updated" &&
  backgroundWorkNeedsUserAction(event.payload.pendingBackgroundTasks ?? []);

const isNews = (event: OrchestrationV2DomainEvent) =>
  awaitsUserAction(event) ||
  (event.type === "turn-item.updated" &&
    (asksUser(event.payload) ||
      (event.payload.type === "dynamic_tool" &&
        event.payload.status === "completed" &&
        sentMessageFromToolItem(event.payload) !== undefined)));

/**
 * A captain's text is hidden, so a turn that ends without `message_user` leaves the user with
 * silence. This asks once for the missing answer. The reminder is not a user message, so a captain
 * that ignores it is not asked again, and clients then say that it did not reply.
 */
export class CaptainReplyReactor extends Context.Service<
  CaptainReplyReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** Wakes a captain that was given a thread, so the user hears what becomes of it. */
    readonly handleMove: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** Reopens a settled captain once it, or a thread it runs, has something for the user. */
    readonly handleNews: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/CaptainReplyReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const sink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  // Runs for every lifecycle event; most return before any read.
  const handle: CaptainReplyReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type !== "run.updated") return;
      const { status } = event.payload;
      // A run a restart cancels goes on in the next one, and so does what it said.
      if (status !== "completed" && status !== "failed" && status !== "interrupted") return;
      const { threadId } = event;
      const runId = event.payload.id;
      const thread = yield* projections.getThread(threadId);
      if (thread.captain == null || thread.archivedAt !== null || thread.deletedAt !== null) return;
      if (status !== "completed") {
        if (thread.captain.status === undefined) return;
        yield* engine.dispatch({
          type: "captain_status.record",
          commandId: CommandId.make(`server:captain-status-ended:${runId}`),
          threadId,
          runId,
          status: null,
        });
        return;
      }
      // What a run cut short was asked is still to be answered in the one that goes on for it.
      const runIds = [runId];
      let source = event.payload.restartContinuationOfRunId;
      while (source !== undefined && !runIds.includes(source)) {
        runIds.push(source);
        const { runs } = yield* projections.getThreadRecords(threadId, ["runs"], {
          runIds: [source],
        });
        source = runs[0]?.restartContinuationOfRunId;
      }
      const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemRunIds: runIds,
        turnItemTypes: ["user_message", "dynamic_tool"],
      });
      if (!hasUnansweredUserMessage(turnItems)) return;
      yield* engine.dispatch(
        captainUnansweredMessage({
          commandId: CommandId.make(`server:captain-unanswered:${runId}`),
          threadId,
          messageId: MessageId.make(`message:captain-unanswered:${runId}`),
        }),
      );
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("following up on a captain's run failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  // Also untraced: it mostly sleeps, and the message it sends has its own span.
  const handleMove: CaptainReplyReactor["Service"]["handleMove"] = Effect.fnUntraced(
    function* (event) {
      if (!isUntoldMove(event)) return;
      const { threadId } = event;
      yield* Effect.sleep(MOVE_SETTLE);
      const moves = (yield* readUntoldMoves(projections, threadId)).filter(
        ({ captainThread }) => captainThread.said === undefined,
      );
      // An undone or delivered move is gone from these, and the last of several speaks for them all.
      const last = moves.at(-1);
      // If the newest move was undone, its timer still covers the ones before it.
      if (last === undefined || DateTime.isGreaterThan(last.updatedAt, event.payload.updatedAt))
        return;
      const captain = yield* projections.getThreadRecords(threadId, ["runs"], {
        runStatuses: ["preparing", "starting", "running", "waiting"],
        includeLatestExecutedRun: true,
      });
      if (captain.thread.captain == null || captain.thread.archivedAt !== null) return;
      if (captain.thread.deletedAt !== null) return;
      const active = captain.runs.some((run) => run.completedAt === null);
      // Stop pressed since the move holds; the captain's next message brings the news.
      const stopped = captain.runs.some(
        (run) =>
          run.status === "interrupted" &&
          run.completedAt !== null &&
          DateTime.isGreaterThanOrEqualTo(run.completedAt, last.updatedAt),
      );
      if (stopped && !active) return;
      // A thread that left matters now only to a captain that may be about to use it.
      if (!active && !moves.some(({ captainThread }) => captainThread.taken)) {
        return;
      }
      yield* engine.dispatch(
        captainMovedMessage({
          commandId: CommandId.make(`server:captain-moved:${last.id}`),
          threadId,
          messageId: MessageId.make(`message:captain-moved:${last.id}`),
        }),
      );
    },
    (effect, event) =>
      effect.pipe(
        // Its next message still brings the news.
        Effect.catchCause((cause) =>
          Effect.logWarning("waking a captain for a moved thread failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  // A turn can open between the initial dispatch read and its receipt. Both
  // events try delivery. Clear the entry once the target leaves startup.
  const opening = new Set<OrchestrationV2DomainEvent["threadId"]>();
  const deliver = Effect.fnUntraced(
    function* (event: OrchestrationV2DomainEvent) {
      const { threadId } = event;
      if (event.type === "run.created" && event.payload.steerWhenReadyRunId !== undefined) {
        opening.add(threadId);
      } else if (
        !opening.has(threadId) ||
        (event.type !== "provider-turn.updated" && event.type !== "run.updated")
      )
        return;
      const { runs, providerTurns } = yield* projections.getThreadRecords(
        threadId,
        ["runs", "providerTurns"],
        {
          runStatuses: ["queued", "starting", "preparing", "running"],
        },
      );
      const target = runs.find(
        (run) =>
          run.status !== "queued" &&
          runs.some(
            (other) =>
              other.status === "queued" &&
              other.steerWhenReadyRunId === run.id &&
              other.queueHeld !== true,
          ),
      );
      if (target === undefined) {
        opening.delete(threadId);
        return;
      }
      if (
        target.status !== "running" ||
        !providerTurns.some(
          (turn) => turn.runAttemptId === target.activeAttemptId && turn.status === "running",
        )
      )
        return;
      opening.delete(threadId);
      const batch = runs
        .filter((run) => run.status === "queued" && run.steerWhenReadyRunId === target.id)
        .toSorted((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal));
      for (const queued of batch) {
        // If one delivery has to wait, keep the rest behind it.
        const result = yield* engine
          .dispatch({
            type: "queued-message.promote-to-steer",
            commandId: CommandId.make("server:captain-ready:" + queued.id + ":" + target.id),
            threadId,
            queuedRunId: queued.id,
            targetRunId: target.id,
          })
          .pipe(Effect.result);
        if (result._tag === "Failure") break;
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("delivering a captain's startup messages failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  // Untraced as well: it reads for few events, and the reopening has its own span.
  const handleNews: CaptainReplyReactor["Service"]["handleNews"] = Effect.fnUntraced(
    function* (event) {
      if (!isNews(event)) return;
      // Only the captain's own messages are for the user, but the cards of its threads are too.
      const asks = event.type !== "turn-item.updated" || asksUser(event.payload);
      let thread = yield* projections.getThread(event.threadId);
      if (asks) {
        const visited = new Set([thread.id]);
        while (
          thread.captain == null &&
          thread.lineage.relationshipToParent === "subagent" &&
          thread.lineage.parentThreadId !== null &&
          !visited.has(thread.lineage.parentThreadId)
        ) {
          thread = yield* projections.getThread(thread.lineage.parentThreadId);
          visited.add(thread.id);
        }
      }
      if (thread.captain == null || thread.settledOverride !== "settled") return;
      if (thread.archivedAt !== null || thread.deletedAt !== null) return;
      // What the user had seen when they settled it does not bring it back.
      let at = event.occurredAt;
      if (event.type === "turn-item.updated") {
        at = event.payload.completedAt ?? event.payload.startedAt ?? at;
      } else {
        // Rosters are resent, so only the stored one knows when the wait began.
        const { providerThreads } = yield* projections.getThreadRecords(event.threadId, [
          "providerThreads",
        ]);
        const marks = providerThreads
          .flatMap((providerThread) => providerThread.pendingBackgroundTasks ?? [])
          .flatMap((task) =>
            task.needsUserAction === true && task.needsUserActionAt !== undefined
              ? [Date.parse(task.needsUserActionAt)]
              : [],
          );
        if (marks.length === 0) return;
        at = DateTime.makeUnsafe(Math.max(...marks));
      }
      if (thread.settledAt !== null && DateTime.isLessThan(at, thread.settledAt)) return;
      yield* engine.dispatch({
        type: "thread.unsettle",
        commandId: CommandId.make(`server:captain-news:${event.id}`),
        threadId: thread.id,
        reason: "user",
      });
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("reopening a settled captain failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const start: CaptainReplyReactor["Service"]["start"] = Effect.fn("CaptainReplyReactor.start")(
    function* () {
      yield* forkParked(
        Effect.gen(function* () {
          const afterSequence = yield* sink.latestSequence();
          yield* Stream.runForEach(sink.stream({ afterSequence }), ({ event }) =>
            isUntoldMove(event)
              ? Effect.asVoid(Effect.forkScoped(handleMove(event)))
              : isNews(event)
                ? Effect.asVoid(Effect.forkScoped(handleNews(event)))
                : Effect.andThen(deliver(event), handle(event)),
          );
        }).pipe(
          Effect.catchCause((cause) => Effect.logWarning("captain event stream failed", { cause })),
        ),
      );
    },
  );

  return { start, handle, handleMove, handleNews } satisfies CaptainReplyReactor["Service"];
});

export const layer = Layer.effect(CaptainReplyReactor, make);
