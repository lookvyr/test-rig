import { withDispatchModeLimit } from "../../dispatchAccess.ts";
import {
  type ChatAttachment,
  type CommandId,
  type ThreadId,
  MessageId,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { makeKeyedSerialExecutor } from "../../../orchestration-v2/KeyedSerialExecutor.ts";
import { requestCommandId, requestDigest } from "../../McpRequestId.ts";
import * as Upload from "../../../assets/AttachmentUpload.ts";
import * as Claims from "../../../orchestration-v2/AttachmentClaims.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import {
  newCommandId,
  readMutationCaller,
  readWritableThread,
  unavailable,
} from "../../threadAccess.ts";
import { AttachmentToolkit } from "./tools.ts";

export const assertPendingUploadOwnership = (
  attachments: ReadonlyArray<ChatAttachment>,
  threadId: ThreadId,
) =>
  Effect.forEach(
    attachments.filter(Claims.attachmentIsPendingUpload),
    (attachment) => Upload.assertPendingAttachmentOwner(attachment.id, threadId),
    { discard: true },
  ).pipe(
    Effect.mapError(
      (error) => new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
    ),
  );

export function resolveAttachmentReferences(
  requested: ReadonlyArray<ChatAttachment>,
  stored: ReadonlyArray<ChatAttachment>,
) {
  const owned = new Map(stored.map((attachment) => [attachment.id, attachment]));
  return Effect.forEach(requested, (attachment) => {
    const canonical = Claims.attachmentIsPendingUpload(attachment)
      ? attachment
      : owned.get(attachment.id);
    return canonical === undefined
      ? Effect.fail(
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Attachments must be pending uploads or already belong to the target thread.",
          }),
        )
      : Effect.succeed(canonical);
  });
}

const changedRequest = () =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "This clientRequestId was used for another send. Use a new key for a new message.",
  });

export const AttachmentHandlersLive = AttachmentToolkit.toLayer(
  Effect.gen(function* () {
    const sends = yield* makeKeyedSerialExecutor<CommandId>();
    return AttachmentToolkit.of({
      t3_attachment_prepare_upload: (input) =>
        Effect.gen(function* () {
          const { scope } = yield* readMutationCaller();
          return yield* Upload.issueAttachmentUploadUrl(input.upload, scope.threadId).pipe(
            Effect.mapError(unavailable),
          );
        }),
      t3_attachment_discard: (input) =>
        Effect.gen(function* () {
          const { scope } = yield* readMutationCaller();
          yield* Upload.deletePendingAttachment(input.attachmentId, scope.threadId).pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
            ),
          );
          return {};
        }),
      t3_thread_send_attachments: (input) =>
        Effect.gen(function* () {
          // Fresh uploads are checked against their owner. Only a reference to a
          // previously sent attachment needs the destination's message history.
          const pendingOnly = input.attachments.every(Claims.attachmentIsPendingUpload);
          const { threads, projection, scope, caller } = yield* readWritableThread(
            input.threadId,
            pendingOnly ? [] : ["messages"],
          );
          if (projection.thread.archivedAt !== null)
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Unarchive the target thread before sending attachments.",
            });
          const commandId =
            input.clientRequestId === undefined
              ? yield* newCommandId()
              : yield* requestCommandId(scope.threadId, "attachments", input.clientRequestId);
          const target = { projectId: projection.thread.projectId, threadId: projection.thread.id };
          // Hash the unclaimed ids in a fixed field order. Claiming an upload assigns a
          // fresh target id, and the original upload may no longer exist on a retry.
          const messageId =
            input.clientRequestId === undefined
              ? MessageId.make(commandId)
              : MessageId.make(
                  `message:mcp:attachments:${yield* requestDigest([
                    commandId,
                    target.threadId,
                    input.message ?? "",
                    ...input.attachments.flatMap((a) => [
                      a.type,
                      a.id,
                      a.name,
                      a.mimeType,
                      String(a.sizeBytes),
                      a.type === "file" ? (a.source?._tag ?? "") : "",
                    ]),
                  ])}`,
                );
          const request = {
            ...target,
            commandId,
            messageId,
            senderThreadId: scope.threadId,
            text: input.message ?? "",
            createdBy: "agent" as const,
            creationSource: "mcp" as const,
          };
          // Serialize the claim and the receipt check. Replaying a successful receipt
          // needs no access to the original file and cannot claim or deliver it twice.
          const run = yield* sends.withLock(
            commandId,
            Effect.gen(function* () {
              if (input.clientRequestId !== undefined) {
                const previous = yield* threads
                  .getCommandResult({
                    ...request,
                    type: "message.dispatch",
                    attachments: [],
                    dispatchMode: { type: "start_immediately" },
                  })
                  .pipe(
                    Effect.mapError((error) =>
                      error._tag === "OrchestratorCommandIdConflictError"
                        ? changedRequest()
                        : unavailable(),
                    ),
                  );
                if (Option.isSome(previous)) {
                  const records = yield* threads
                    .getProjectThreadRecords(target, ["messages"], { messageIds: [messageId] })
                    .pipe(Effect.mapError(unavailable));
                  const message = records.messages.find((candidate) => candidate.id === messageId);
                  if (message === undefined) return yield* changedRequest();
                  if (message.runId === null) return yield* unavailable();
                  const { runs } = yield* threads
                    .getProjectThreadRecords(target, ["runs"], { runIds: [message.runId] })
                    .pipe(Effect.mapError(unavailable));
                  const accepted = runs.find((candidate) => candidate.id === message.runId);
                  if (accepted === undefined) return yield* unavailable();
                  return accepted;
                }
              }
              const attachments = yield* resolveAttachmentReferences(
                input.attachments,
                pendingOnly ? [] : projection.messages.flatMap((message) => message.attachments),
              );
              yield* assertPendingUploadOwnership(attachments, scope.threadId);
              const result = yield* ThreadMessageIntake.sendToThread({
                ...request,
                attachments,
                mode: "auto",
              }).pipe(
                Effect.mapError((error) =>
                  error._tag === "AttachmentClaimError"
                    ? new OrchestratorMcpFailure({
                        code: "orchestration_error",
                        message: error.message,
                      })
                    : unavailable(),
                ),
                withDispatchModeLimit(scope, caller),
              );
              return result.run;
            }),
          );
          return { threadId: target.threadId, messageId, runId: run.id, status: run.status };
        }),
    });
  }),
);
