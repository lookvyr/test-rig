import {
  type PullRequestActivity,
  type PullRequestRef,
  type PullRequestReviewThread,
  type PullRequestThreadCommentsResult,
  NonNegativeInt,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { PullRequestService } from "../../../pullRequest/PullRequestService.ts";
import { invalid } from "./client.ts";
import { shortenStatusComment } from "./shortenStatusComment.ts";
import type { ReadPullInput } from "./tools.ts";

const CONVERSATION_PAGE_CHARS = 32_000;
const THREAD_COMMENT_PAGES = 4;
const encodeItem = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const offsets = Schema.fromJsonString(
  Schema.Struct({
    threads: Schema.NullOr(NonNegativeInt),
    comments: Schema.NullOr(NonNegativeInt),
    includeResolved: Schema.Boolean,
  }),
);
const encodeOffsets = Schema.encodeSync(offsets);
const decodeOffsets = Schema.decodeUnknownEffect(offsets);

function readComment(comment: PullRequestActivity["comments"][number]) {
  // A bot's inline comments and reviews can contain findings even inside collapsed blocks.
  if (comment.kind !== "issue-comment" || comment.author?.isBot !== true) return comment;
  const body = shortenStatusComment(comment.body);
  return body === comment.body
    ? comment
    : { ...comment, body, fullTextCursor: "comment:" + comment.id };
}

function conversationPage(
  activity: PullRequestActivity,
  start: { readonly threads: number | null; readonly comments: number | null },
  includeResolved: boolean,
) {
  // Offsets index the unfiltered lists, whose order resolving a thread does not change.
  const { reviewThreads, comments } = activity;
  const pageThreads: Array<PullRequestReviewThread> = [];
  const pageComments: Array<ReturnType<typeof readComment>> = [];
  let size = 0;
  let thread = start.threads === null ? null : Math.min(start.threads, reviewThreads.length);
  let comment = start.comments === null ? null : Math.min(start.comments, comments.length);
  const fits = (item: unknown) => {
    const next = size + encodeItem(item).length;
    if (next > CONVERSATION_PAGE_CHARS && pageThreads.length + pageComments.length > 0) {
      return false;
    }
    size = next;
    return true;
  };
  // Review threads come first: they hold the feedback an agent acts on.
  while (thread !== null && thread < reviewThreads.length) {
    const next = reviewThreads[thread]!;
    if (includeResolved || !next.isResolved) {
      if (!fits(next)) break;
      pageThreads.push(next);
    }
    thread += 1;
  }
  const threadsDone = thread === null || thread === reviewThreads.length;
  if (threadsDone) {
    while (comment !== null && comment < comments.length) {
      const next = readComment(comments[comment]!);
      if (!fits(next)) break;
      pageComments.push(next);
      comment += 1;
    }
  }
  const done = threadsDone && (comment === null || comment === comments.length);
  return {
    threads: pageThreads,
    comments: pageComments,
    next: done ? null : { threads: thread, comments: comment, includeResolved },
  };
}

const completeThread = Effect.fn("GitHubTools.completeThread")(function* (
  service: PullRequestService["Service"],
  ref: PullRequestRef,
  thread: PullRequestReviewThread,
) {
  if (!thread.nextCommentsCursor) return thread;
  const { nextCommentsCursor, ...rest } = thread;
  let cursor: string | undefined = nextCommentsCursor;
  const comments = [...thread.comments];
  for (let page = 0; cursor !== undefined && page < THREAD_COMMENT_PAGES; page += 1) {
    const read: Option.Option<PullRequestThreadCommentsResult> = yield* service
      .threadComments({ ...ref, threadId: thread.id, cursor }, "conversation")
      .pipe(Effect.option);
    if (Option.isNone(read)) break;
    comments.push(...read.value.comments);
    cursor = read.value.nextCursor ?? undefined;
  }
  return { ...rest, comments, ...(cursor && { nextCommentsCursor: cursor, moreComments: true }) };
});

export const readConversation = Effect.fn("GitHubTools.readConversation")(function* (
  service: PullRequestService["Service"],
  ref: PullRequestRef,
  activity: PullRequestActivity,
  input: typeof ReadPullInput.Type,
) {
  const { cursor, include = [] } = input;
  if (cursor?.startsWith("comment:")) {
    const comment = activity.comments.find((c) => c.id === cursor.slice("comment:".length));
    if (!comment) return yield* invalid("The requested comment is no longer available.");
    return { comments: [comment], nextCursor: null, truncated: false };
  }
  if (cursor && !cursor.startsWith("conversation:"))
    return yield* invalid("Invalid conversation cursor.");
  // Older calls supplied one numeric offset and repeated the requested sections.
  const legacy = cursor && /^conversation:(\d{1,8})$/u.exec(cursor);
  const offset = legacy ? Number(legacy[1]) : 0;
  // A legacy offset counted only visible threads. Convert it once to a raw index.
  let threadOffset = offset;
  if (offset && include.includes("threads") && !input.includeResolved) {
    let visible = 0;
    threadOffset = 0;
    for (const thread of activity.reviewThreads) {
      threadOffset += 1;
      if (!thread.isResolved && ++visible === offset) break;
    }
  }
  const start =
    cursor && !legacy
      ? yield* decodeOffsets(cursor.slice("conversation:".length)).pipe(
          Effect.mapError(() => invalid("Invalid conversation cursor.")),
        )
      : {
          threads: include.includes("threads") ? threadOffset : null,
          comments: include.includes("comments") ? offset : null,
          includeResolved: input.includeResolved ?? false,
        };
  if (start.threads === null && start.comments === null)
    return yield* invalid("Select threads or comments.");
  const page = conversationPage(activity, start, start.includeResolved);
  const threads = yield* Effect.forEach(
    page.threads,
    (thread) => completeThread(service, ref, thread),
    { concurrency: 4 },
  );
  return {
    ...(start.threads !== null && { reviewThreads: threads }),
    ...(start.comments !== null && { comments: page.comments }),
    truncated:
      page.next !== null ||
      (start.comments !== null && activity.commentsTruncated) ||
      (start.threads !== null &&
        (!!activity.reviewThreadsTruncated ||
          threads.some((thread) => thread.nextCommentsCursor !== undefined))),
    nextCursor: page.next ? "conversation:" + encodeOffsets(page.next) : null,
  };
});
