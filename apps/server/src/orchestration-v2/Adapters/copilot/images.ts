import type { ChatAttachment } from "@t3tools/contracts";
import { isProviderNativeImageAttachment } from "../../AttachmentPrompt.ts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

/** The images among `attachments`, in the form Copilot takes them with a prompt. */
export const copilotImages = <E>(input: {
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly resolveAttachmentPath: (attachment: ChatAttachment) => string | null;
  readonly fileSystem: FileSystem.FileSystem;
  readonly unreadable: (attachmentId: string, cause?: unknown) => E;
}) =>
  Effect.forEach(
    input.attachments.filter(isProviderNativeImageAttachment),
    Effect.fnUntraced(function* (attachment) {
      const file = input.resolveAttachmentPath(attachment);
      if (file === null) return yield* Effect.fail(input.unreadable(attachment.id));
      const bytes = yield* input.fileSystem
        .readFile(file)
        .pipe(Effect.mapError((cause) => input.unreadable(attachment.id, cause)));
      return {
        type: "blob" as const,
        data: Buffer.from(bytes).toString("base64"),
        mimeType: attachment.mimeType,
        displayName: attachment.name,
      };
    }),
  );
