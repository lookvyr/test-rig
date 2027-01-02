import * as Access from "../../McpToolAccess.ts";
import { rejectionText } from "../../../orchestration-v2/runOutput.ts";
import { withDispatchModeLimit } from "../../dispatchAccess.ts";
import {
  sameThreadGroup,
  type CommandId,
  type MessageId,
  type ProviderUserInputAnswers,
  type RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type RunId,
  OrchestratorMcpFailure,
  type OrchestrationV2Command,
} from "@t3tools/contracts";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { firstLineTitle } from "../../firstLineTitle.ts";
import { graphemeSegmenter } from "../../../utils/graphemePrefix.ts";
import * as ProviderRegistry from "../../../provider/Services/ProviderRegistry.ts";
import * as ProviderAdapters from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import { topOfPinnedRunOrderKey } from "@t3tools/shared/pinOrderKey";
import { modelSelectionCommandType, withLegacyUltracodeEffort } from "@t3tools/shared/model";

import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as OrchestrationMcp from "../../OrchestratorMcpService.ts";
import {
  dispatchFailure,
  newCommandId,
  readCaller,
  readThread,
  unavailable,
} from "../../threadAccess.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import { queuedRunsInDeliveryOrder } from "../../../orchestration-v2/QueuedRunOrder.ts";
import { ThreadToolkit } from "./tools.ts";

const MARK = /^\p{M}/u;

// Keep whole grapheme clusters within the code point limit so a flag or joined emoji is never cut.
function cutQueuedText(text: string, limit: number) {
  const starts: number[] = [];
  let count = 0;
  for (const { index, segment } of graphemeSegmenter().segment(text)) {
    count += Array.from(segment).length;
    if (count > limit) {
      // Segmenter splits some dependent vowel signs (Myanmar ါ) off their letter; drop the letter too.
      let end = index;
      while (end > 0 && MARK.test(text.slice(end, end + 2))) end = starts.pop() ?? 0;
      return { text: text.slice(0, end), truncated: true };
    }
    starts.push(index);
  }
  return { text, truncated: false };
}

export function queueEntry(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  runId: RunId,
  limit: number,
) {
  const run = projection.runs.find((run) => run.id === runId && run.status === "queued");
  const message = projection.messages.find((message) => message.id === run?.userMessageId);
  if (run === undefined || message === undefined) return undefined;
  return { queuedRunId: run.id, ...cutQueuedText(message.text, limit) };
}
const dispatch = Effect.fn("mcp.dispatchThreadCommand")(function* (
  { thread, threads }: Access.ThreadAccess,
  command: (common: { commandId: CommandId; threadId: ThreadId }) => OrchestrationV2Command,
) {
  const result = yield* threads
    .dispatch(command({ commandId: yield* newCommandId(), threadId: thread.id }))
    .pipe(Effect.mapError(dispatchFailure));
  return { sequence: result.sequence };
});

const decodeQuotedQuestionId = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

function unwrapQuotedQuestionId(key: string, questionIds: ReadonlySet<string>): string | undefined {
  if (key.length < 2 || !key.startsWith('"') || !key.endsWith('"')) return undefined;
  const parsed = decodeQuotedQuestionId(key);
  if (Option.isSome(parsed) && questionIds.has(parsed.value)) {
    return parsed.value;
  }
  const stripped = key.slice(1, -1);
  return questionIds.has(stripped) ? stripped : undefined;
}

/** Unwrap a quoted question id only when no other answer maps to that id. */
export function normalizeAnswerKeys(
  answers: ProviderUserInputAnswers,
  questionIds: ReadonlySet<string>,
): ProviderUserInputAnswers {
  const remapped = new Map<string, string>();
  const targetCounts = new Map<string, number>();

  for (const key of Object.keys(answers)) {
    if (questionIds.has(key)) continue;
    const unwrapped = unwrapQuotedQuestionId(key, questionIds);
    if (unwrapped === undefined || Object.hasOwn(answers, unwrapped)) continue;
    remapped.set(key, unwrapped);
    targetCounts.set(unwrapped, (targetCounts.get(unwrapped) ?? 0) + 1);
  }

  if (remapped.size === 0) return answers;

  let changed = false;
  const normalized = Object.fromEntries(
    Object.entries(answers).map(([key, value]) => {
      const target = remapped.get(key);
      if (target !== undefined && targetCounts.get(target) === 1) {
        changed = true;
        return [target, value] as const;
      }
      return [key, value] as const;
    }),
  );
  return changed ? normalized : answers;
}

const readQuestion = Effect.fn("mcp.readQuestion")(function* (input: {
  threadId?: ThreadId | undefined;
  requestId: RuntimeRequestId;
}) {
  const context = yield* readThread(input.threadId, ["runtimeRequests", "turnItems"], {
    turnItemRequestIds: [input.requestId],
  });
  const request = context.projection.runtimeRequests.find(
    (request) => request.id === input.requestId && request.kind === "user_input",
  );
  const item = context.projection.turnItems.find(
    (item) => item.type === "user_input_request" && item.requestId === input.requestId,
  );
  if (
    request === undefined ||
    request.userOnly ||
    item?.type !== "user_input_request" ||
    item.questions.some((question) => question.isSecret)
  )
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The pending user-input request was not found.",
    });
  if (request.status !== "pending")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        request.status === "resolved"
          ? "The user-input request was already answered."
          : `The user-input request is no longer pending (${request.status}).`,
    });
  return { ...context, request, item };
});
/** A field the chosen action needs. `null` counts as given, as in `beforeRunId: null`. */
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This action needs \`${name}\`.`,
        }),
      )
    : Effect.succeed(value);

const UNREAD_TEXT_LIMIT = 4_000;
export const ThreadToolkitHandlersLive = Access.toLayer(
  ThreadToolkit,
  Effect.sync(() => {
    // A queued user message should interrupt a stale reply once, without silencing the next one.
    const returned = new Map<ThreadId, ReadonlySet<MessageId>>();
    return {
      message_user: Access.actsAsCaller((input, { caller, scope, threads }) =>
        Effect.gen(function* () {
          if (caller.captain == null || !scope.capabilities.has("captain"))
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Only a captain can use this tool.",
            });
          // A failed read must not keep the captain from speaking.
          const unread = yield* threads
            .getThreadRecords(scope.threadId, ["turnItems"], {
              turnItemTypes: ["user_message"],
              turnItemStatuses: ["pending"],
            })
            .pipe(
              Effect.map(({ turnItems }) =>
                turnItems.flatMap((item) =>
                  item.type === "user_message" && item.createdBy === "user" ? [item] : [],
                ),
              ),
              Effect.orElseSucceed(() => []),
            );
          const seen = returned.get(scope.threadId);
          const fresh = unread.filter((item) => !seen?.has(item.messageId));
          if (unread.length === 0) returned.delete(scope.threadId);
          else returned.set(scope.threadId, new Set(unread.map((item) => item.messageId)));
          if (fresh.length > 0) {
            const said = fresh.map((item) => item.text).join("\n\n");
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `Not sent. The user wrote while you were working:\n\n${said.slice(0, UNREAD_TEXT_LIMIT)}\n\nAccount for this message, then call \`message_user\` again.`,
            });
          }
          if (input.question === undefined) {
            return {
              sentMessage: input.message,
              message:
                "Sent to the user. If work remains, continue it and message again only if you have something new to report; otherwise update your status if it is no longer true and end your turn without another message.",
            };
          }
          yield* threads
            .askCaptainUser({
              threadId: scope.threadId,
              commandId: yield* newCommandId(),
              question: input.question.text,
              choices: input.question.choices ?? [],
            })
            .pipe(Effect.mapError(dispatchFailure));
          return {
            sentMessage: input.message,
            message:
              "Sent to the user with your question. Continue any work that does not depend on the answer. If there is none, update your status if it is no longer true and end your turn without another message.",
          };
        }),
      ),
      user_status_update: Access.actsAsCaller((input, { caller, scope, threads }) =>
        Effect.gen(function* () {
          if (caller.captain == null || !scope.capabilities.has("captain"))
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Only a captain can use this tool.",
            });
          yield* threads
            .setCaptainStatus({
              threadId: scope.threadId,
              commandId: yield* newCommandId(),
              status: input.status.replace(/\s+/g, " "),
            })
            .pipe(Effect.mapError(dispatchFailure));
          return { message: "Status updated on the sidebar card." };
        }),
      ),

      run_scheduled_task_now: Access.writesEnvironment("Scheduled task runs", (input, { scope }) =>
        Effect.gen(function* () {
          const scheduler = yield* ScheduledTasks.ScheduledTaskService;
          if ((yield* scheduler.find(input.taskId).pipe(Effect.mapError(unavailable))) === null) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "The scheduled task was not found.",
            });
          }
          const { task, threadId = null } = yield* scheduler.runNow({ id: input.taskId }).pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: error.message,
                }),
            ),
          );
          return {
            taskId: task.id,
            threadId,
            ...(threadId === null
              ? {}
              : { link: formatThreadLink({ environmentId: scope.environmentId, threadId }) }),
            lastRunStatus:
              task.lastRunStatus === "succeeded" && (task.lastRunQueued || task.lastRunInProgress)
                ? "running"
                : task.lastRunStatus,
            ...(task.lastRunQueued ? { lastRunQueued: true } : {}),
            lastRunError: task.lastRunError,
            runCount: task.runCount,
            nextRunAt: task.nextRunAt,
          };
        }),
      ),
      t3_thread_search: Access.readsHistory((input) =>
        Effect.gen(function* () {
          const { caller, scope } = yield* readCaller();
          const threadSearch = yield* ThreadSearch.ThreadSearch;
          const { matches } = yield* threadSearch
            .searchThreads({ ...input, projectId: input.projectId ?? caller.projectId })
            .pipe(Effect.mapError(unavailable));
          return {
            currentThreadId: caller.id,
            matches: matches.map((match) => ({
              ...match,
              link: OrchestrationMcp.threadLinkFor(scope, match.threadId, match.title),
            })),
          };
        }),
      ),
      t3_thread_transfer: Access.either(
        (input) => input.action === "status",
        Access.reads((input) =>
          Effect.gen(function* () {
            const { projection } = yield* readThread(input.threadId, ["contextTransfers"]);
            return {
              transfers: projection.contextTransfers.map(
                ({ id, sourceThreadId, targetThreadId, status }) => ({
                  id,
                  sourceThreadId,
                  targetThreadId,
                  status,
                }),
              ),
            };
          }),
        ),
        Access.writesThreads(
          (input) => [
            input.threadId,
            input.action === "merge_back" ? input.targetThreadId : undefined,
          ],
          (input, { threads, thread }) =>
            Effect.gen(function* () {
              const sourcePoint = input.sourcePoint ?? { type: "latest_stable" as const };
              const commandId = yield* newCommandId();
              if (input.action === "merge_back") {
                const targetThreadId = yield* required(input.targetThreadId, "targetThreadId");
                const result = yield* threads
                  .dispatch({
                    type: "thread.merge_back",
                    commandId,
                    sourceThreadId: thread.id,
                    targetThreadId,
                    sourcePoint,
                    createdBy: "agent",
                    creationSource: "mcp",
                  })
                  .pipe(Effect.mapError(dispatchFailure));
                return { sequence: result.sequence, targetThreadId };
              }
              yield* OrchestrationMcp.resolveSpawnRuntimeMode(thread.runtimeMode, undefined);
              const targetThreadId = ThreadId.make(`${commandId}:fork`);
              const title = firstLineTitle(input.title);
              const result = yield* threads
                .dispatch({
                  type: "thread.fork",
                  commandId,
                  sourceThreadId: thread.id,
                  targetThreadId,
                  sourcePoint,
                  ...(title === undefined ? {} : { title }),
                  createdBy: "agent",
                  creationSource: "mcp",
                })
                .pipe(Effect.mapError(dispatchFailure));
              return { sequence: result.sequence, targetThreadId };
            }),
        ),
      ),
      t3_thread_configure: Access.either(
        (input) => input.modelSelection === undefined,
        Access.reads((input) =>
          Effect.gen(function* () {
            const {
              projection: { thread },
            } = yield* readThread(input.threadId);
            return {
              threadId: thread.id,
              modelSelection: thread.modelSelection,
              runtimeMode: thread.runtimeMode,
              interactionMode: thread.interactionMode,
            };
          }),
        ),
        Access.writesThread((input, { threads, thread }) =>
          Effect.gen(function* () {
            if (thread.archivedAt !== null)
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Unarchive the thread before changing its model.",
              });
            const requested = yield* required(input.modelSelection, "modelSelection");
            const { model, instanceId } = requested;
            const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
            const adapters = yield* (yield* ProviderAdapters.ProviderAdapterRegistryV2).list();
            const provider = providers.find((candidate) => candidate.instanceId === instanceId);
            if (
              provider === undefined ||
              !["codex", "claudeAgent", "githubCopilot"].includes(provider.driver) ||
              OrchestrationMcp.providerConstraints(provider, adapters.includes(instanceId)).length >
                0
            ) {
              return yield* new OrchestratorMcpFailure({
                code: "provider_unavailable",
                message: "Choose an available provider from orchestrator_capabilities.",
              });
            }
            if (
              provider.supportedRuntimeModes !== undefined &&
              !provider.supportedRuntimeModes.includes(thread.runtimeMode)
            ) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "This provider cannot keep the thread's permission mode.",
              });
            }
            const advertised = provider.models.find((candidate) => candidate.slug === model);
            if (!advertised)
              return yield* new OrchestratorMcpFailure({
                code: "model_unavailable",
                message: "Choose a model advertised by this provider in orchestrator_capabilities.",
              });
            const descriptors = advertised.capabilities?.optionDescriptors;
            const options = withLegacyUltracodeEffort(descriptors, requested.options);
            const problems = OrchestrationMcp.invalidOptionSelections(
              options ?? [],
              descriptors ?? [],
            );
            if (problems.length > 0)
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: problems.join(" "),
              });
            const modelSelection = {
              instanceId,
              model,
              ...(options === undefined ? {} : { options }),
            };
            const type = modelSelectionCommandType(thread.providerInstanceId, modelSelection);
            const result = yield* threads
              .dispatch({
                type,
                threadId: thread.id,
                commandId: yield* newCommandId(),
                modelSelection,
              })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence };
          }),
        ),
      ),
      t3_pending_request: Access.either(
        (input) => input.action !== "respond",
        Access.reads((input) =>
          Effect.gen(function* () {
            if (input.action === "list") {
              const { projection } = yield* readThread(
                input.threadId,
                ["runtimeRequests", "turnItems"],
                {
                  runtimeRequestStatuses: ["pending"],
                  turnItemStatuses: ["waiting"],
                },
              );
              // Older Codex requests marked secret questions only on the turn item.
              const answerable = new Set(
                projection.turnItems.flatMap((item) =>
                  item.type === "user_input_request" &&
                  !item.questions.some((question) => question.isSecret)
                    ? [item.requestId]
                    : [],
                ),
              );
              return {
                requestIds: projection.runtimeRequests
                  .filter(
                    (request) =>
                      request.kind === "user_input" &&
                      request.status === "pending" &&
                      !request.userOnly &&
                      answerable.has(request.id),
                  )
                  .map((request) => request.id),
              };
            }
            const requestId = yield* required(input.requestId, "requestId");
            const { item } = yield* readQuestion({ threadId: input.threadId, requestId });
            return { requestId, questions: item.questions };
          }),
        ),
        Access.writesThread((input, { threads, thread, caller, scope }) =>
          Effect.gen(function* () {
            const requestId = yield* required(input.requestId, "requestId");
            const { item } = yield* readQuestion({ threadId: thread.id, requestId });
            const answers = yield* required(input.answers, "answers");
            const questionIds = new Set(item.questions.map((question) => question.id));
            const result = yield* threads
              .dispatch({
                type: "runtime-request.respond",
                threadId: thread.id,
                commandId: yield* newCommandId(),
                requestId,
                answers: normalizeAnswerKeys(answers, questionIds),
                createdBy: "agent",
                creationSource: "mcp",
                answeredBy: {
                  threadId: caller.id,
                  environmentId: scope.environmentId,
                  title: caller.title,
                },
              })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence };
          }),
        ),
      ),
      send_to_user: Access.actsAsCaller((input) =>
        Effect.succeed({
          sentMessage: input.message,
          message: "Shown to the user. Continue without repeating it.",
        }),
      ),
      t3_submit_output: Access.actsAsCaller((input, { scope, threads, caller }) =>
        Effect.gen(function* () {
          return yield* threads
            .submitRunOutput({
              threadId: scope.threadId,
              commandId: yield* newCommandId(),
              json: input.json,
            })
            .pipe(
              withDispatchModeLimit(scope, caller),
              Effect.mapError((error) =>
                error._tag === "ThreadManagementRunOutputRejectedError"
                  ? new OrchestratorMcpFailure({
                      code: "invalid_request",
                      // The agent wrote the value, so it is told what in it did not fit.
                      message: rejectionText(error),
                    })
                  : unavailable(),
              ),
            );
        }),
      ),
      t3_queue: Access.either(
        (input) => input.action === "list" || input.action === "read",
        Access.reads((input) =>
          Effect.gen(function* () {
            const runId =
              input.action === "read"
                ? yield* required(input.queuedRunId, "queuedRunId")
                : undefined;
            const { threads, projection: queued } = yield* readThread(input.threadId, ["runs"], {
              runStatuses: ["queued"],
              ...(runId === undefined ? {} : { runIds: [runId] }),
            });
            const messageIds = queued.runs.map((run) => run.userMessageId);
            const messages =
              messageIds.length === 0
                ? []
                : (yield* threads
                    .getThreadRecords(queued.thread.id, ["messages"], { messageIds })
                    .pipe(Effect.mapError(unavailable))).messages;
            const projection = { runs: queued.runs, messages };
            if (runId !== undefined) {
              return (
                queueEntry(projection, runId, 16000) ??
                (yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "The queued message was not found.",
                }))
              );
            }
            const runs = queuedRunsInDeliveryOrder(projection);
            const cursor = input.cursor ?? 0;
            const end = cursor + (input.limit ?? 20);
            return {
              items: runs.slice(cursor, end).flatMap((run) => {
                const entry = queueEntry(projection, run.id, 1000);
                return entry === undefined ? [] : [entry];
              }),
              nextCursor: end < runs.length ? end : null,
            };
          }),
        ),
        Access.writesThread((input, access) =>
          Effect.gen(function* () {
            const runId = yield* required(input.queuedRunId, "queuedRunId");
            switch (input.action) {
              case "edit": {
                const text = yield* required(input.text, "text");
                return yield* dispatch(access, (common) => ({
                  ...common,
                  type: "queued-run.edit",
                  runId,
                  text,
                }));
              }
              case "reorder": {
                const beforeRunId = yield* required(input.beforeRunId, "beforeRunId");
                return yield* dispatch(access, (common) => ({
                  ...common,
                  type: "queued-run.reorder",
                  runId,
                  beforeRunId,
                }));
              }
              case "promote_to_steer": {
                const { targetRunId } = input;
                if (targetRunId === undefined) {
                  const steered = yield* access.threads
                    .steerQueuedRun({
                      threadId: access.thread.id,
                      commandId: yield* newCommandId(),
                      queuedRunId: runId,
                    })
                    .pipe(Effect.mapError(dispatchFailure));
                  if (steered) return { delivery: "steered" as const };
                  return yield* new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "No running turn can take this message now. It stays queued.",
                  });
                }
                return yield* dispatch(access, (common) => ({
                  ...common,
                  type: "queued-message.promote-to-steer",
                  queuedRunId: runId,
                  targetRunId,
                }));
              }
              case "cancel":
                return yield* dispatch(access, (common) => ({
                  ...common,
                  type: "queued-run.cancel",
                  runId,
                }));
              default:
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Expected a queue change.",
                });
            }
          }),
        ),
      ),
      t3_thread_group: Access.writesThread((input, { scope, threads, thread }) =>
        Effect.gen(function* () {
          if (scope.threadGroups !== true) {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Thread groups is off. You can enable it in Settings → Labs.",
            });
          }
          const current = thread.group ?? null;
          const common = {
            type: "thread.group.set" as const,
            commandId: yield* newCommandId(),
            threadId: thread.id,
            expectedGroup: current,
          };
          if (input.action === "ungroup") {
            const result = yield* threads
              .dispatch({ ...common, change: { kind: "remove" } })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence };
          }
          const group = input.group;
          if (!group) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Provide a group with an ID and name.",
            });
          }
          if (current && current.id !== group.id) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "This thread already belongs to " + current.name + ". Ungroup it before moving it.",
            });
          }
          const result = yield* threads
            .dispatch({
              ...common,
              change:
                current && !sameThreadGroup(current, group)
                  ? { kind: "rename", name: group.name, ...(group.icon && { icon: group.icon }) }
                  : { kind: "join", group },
            })
            .pipe(Effect.mapError(dispatchFailure));
          return { sequence: result.sequence };
        }),
      ),
      t3_thread_organize: Access.writesThread((input, { threads, thread, caller }) =>
        Effect.gen(function* () {
          const common = { commandId: yield* newCommandId(), threadId: thread.id };
          if (input.action === "settle") {
            return yield* threads
              .settleThread({ ...common, byOwnAgent: caller.id === thread.id })
              .pipe(Effect.mapError(unavailable));
          }
          let command: OrchestrationV2Command;
          switch (input.action) {
            case "pin": {
              const index = yield* threads
                .listActiveShellIndex()
                .pipe(Effect.orElseSucceed(() => []));
              const orderKey = topOfPinnedRunOrderKey(
                index.flatMap((entry) =>
                  entry.pinnedAt == null
                    ? []
                    : [
                        {
                          key: entry.pinOrderKey,
                          createdAt: DateTime.toEpochMillis(entry.createdAt ?? entry.pinnedAt),
                        },
                      ],
                ),
              );
              command = { ...common, type: "thread.pin", ...(orderKey ? { orderKey } : {}) };
              break;
            }
            case "snooze":
              command = {
                ...common,
                type: "thread.snooze",
                snoozedUntil: input.snoozedUntil ?? INDEFINITE_SNOOZE_UNTIL,
              };
              break;
            case "unsnooze":
            case "unsettle":
              command = { ...common, type: `thread.${input.action}`, reason: "user" };
              break;
            case "mark_unread":
              command = { ...common, type: "thread.mark-unread" };
              break;
            default:
              command = { ...common, type: `thread.${input.action}` };
          }
          const result = yield* threads.dispatch(command).pipe(Effect.mapError(dispatchFailure));
          return { sequence: result.sequence };
        }),
      ),
      t3_captain_thread: Access.writesThread((input, { threads, thread, caller, scope }) =>
        Effect.gen(function* () {
          const { id, lineage } = thread;
          if (!scope.capabilities.has("captain") || caller.captain == null) {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Only a captain can take over or give back threads.",
            });
          }
          if (input.action === "give_back" && lineage.parentThreadId !== caller.id) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "You do not run this thread, so you cannot give it back.",
            });
          }
          const result = yield* threads
            .dispatch({
              type: "thread.captain.assign",
              commandId: yield* newCommandId(),
              threadId: id,
              byCaptain: true,
              ...(input.action === "take_over"
                ? { captainThreadId: caller.id }
                : { captainThreadId: null, expectedCaptainThreadId: caller.id }),
            })
            .pipe(Effect.mapError(dispatchFailure));
          return { sequence: result.sequence };
        }),
      ),
    } satisfies Access.Handlers<typeof ThreadToolkit.tools>;
  }),
);
