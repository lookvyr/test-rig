import {
  CommandId,
  MessageId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { ThreadManagementServiceShape } from "../../../orchestration-v2/ThreadManagementService.ts";

const noticeWaitMs = 24 * 60 * 60 * 1000;

/**
 * The wait can outlive the tool call. Use the first run as its anchor, then report
 * the final outcome after delegated work settles. Stable receipt ids allow a retry
 * to safely re-arm a notice lost to a server restart.
 */
export const notifyWhenLaunchEnds = Effect.fn("mcp.notifyWhenLaunchEnds")(function* (
  threads: ThreadManagementServiceShape,
  launched: {
    readonly callerId: ThreadId;
    readonly requestedByRunId: RunId;
    readonly callerProjectId: ProjectId;
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly runId: RunId;
    readonly link: string;
  },
) {
  const { threadId, projectId, runId } = launched;
  const wait = yield* threads.waitForThread({
    threadId,
    projectId,
    runId,
    timeoutMs: noticeWaitMs,
    untilDelegatedWorkSettled: true,
  });
  const run = wait.resultRun ?? wait.run;
  if (wait.timedOut || run === null) return;
  const caller = yield* threads.getThreadShell(launched.callerId);
  if (
    caller === null ||
    caller.projectId !== launched.callerProjectId ||
    caller.archivedAt !== null ||
    caller.deletedAt !== null ||
    caller.status === "interrupted" ||
    caller.status === "cancelled"
  )
    return;
  const { status } = run;
  const key = `${threadId}:${runId}`;
  yield* threads.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`server:launch-notice:${key}`),
    threadId: launched.callerId,
    messageId: MessageId.make(`message:launch-notice:${key}`),
    text: `The thread you launched, ${launched.link}, ended: ${status}. Read it with t3_thread_read threadId ${launched.threadId}.`,
    notification: {
      source: { kind: "system", requestedByRunId: launched.requestedByRunId },
      outcome:
        status === "completed" || status === "failed"
          ? status
          : status === "cancelled" || status === "interrupted"
            ? "cancelled"
            : "unknown",
      summary: `Launched thread ${status}`,
    },
    attachments: [],
    dispatchMode: { type: "queue_after_active" },
    createdBy: "agent",
    creationSource: "server",
  });
});
