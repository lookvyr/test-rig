import { privatePayload } from "./privatePayload.ts";
import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString, TurnItemId } from "./baseSchemas.ts";

/** The page a secret request links to, when it is an http(s) URL with a host. */
export function secretRequestPageUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.host !== "" ? url : null;
  } catch {
    return null;
  }
}

/** Metadata only. Field names identify the separate owner-only files. */
export const SecretRequestFields = Schema.Array(
  Schema.Struct({
    name: TrimmedNonEmptyString.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]{0,31}$/)),
    label: TrimmedNonEmptyString,
    placeholder: Schema.optional(TrimmedNonEmptyString),
    secret: Schema.optional(Schema.Boolean).annotate({
      description: "Set false for visible text such as an email address.",
    }),
    optional: Schema.optional(Schema.Boolean).annotate({
      description: "An optional value left blank has no entry in files.",
    }),
  }),
)
  .check(Schema.isMinLength(1), Schema.isMaxLength(8))
  .check(
    Schema.makeFilter((fields) =>
      new Set(fields.map((field) => field.name)).size === fields.length
        ? true
        : "Field names must be unique.",
    ),
  );
export type SecretRequestFields = typeof SecretRequestFields.Type;

/** Preserve passwords verbatim. Only optional blanks may be omitted. */
export function secretRequestValues(
  fields: SecretRequestFields,
  values: Readonly<Record<string, string>>,
) {
  if (Object.keys(values).some((name) => !fields.some((field) => field.name === name)))
    return undefined;
  const entries: Array<readonly [string, string]> = [];
  for (const field of fields) {
    const value = Object.hasOwn(values, field.name) ? values[field.name] : undefined;
    if (value !== undefined && value.length > 0) entries.push([field.name, value]);
    else if (field.optional !== true) return undefined;
  }
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

/**
 * The user's answer to an agent's request for a secret. A saved value is kept
 * by the server under a one-use SecretRef; the thread learns only the status.
 */
export const SecretRequestAnswerInput = privatePayload(
  Schema.Struct({
    threadId: ThreadId,
    turnItemId: TurnItemId,
    answer: Schema.Union([
      Schema.Struct({
        type: Schema.Literal("save"),
        secret: Schema.String.check(Schema.isNonEmpty()),
      }),
      Schema.Struct({
        type: Schema.Literal("save"),
        values: Schema.Record(Schema.String, Schema.String),
      }),
      Schema.Struct({ type: Schema.Literal("decline") }),
    ]),
  }),
);
export type SecretRequestAnswerInput = typeof SecretRequestAnswerInput.Type;

const SECRET_REQUEST_FAILURE_MESSAGES = {
  entry_failed:
    "Could not enter the private value. Check the tab and field, then request the value again.",
  invalid_fields: "Check the requested fields and complete each required value.",
  load_failed: "Could not load the secret request.",
  not_found: "This secret request no longer exists.",
  already_answered: "This secret request was already answered.",
  agent_stopped: "The agent that asked has stopped, so this secret can't be used.",
  store_failed: "Could not store the secret.",
  record_failed: "Saved the secret, but could not update the request.",
  invalid_ref: "That secretRef is not valid.",
  read_failed: "Could not read the secret.",
  ref_unavailable:
    "That secretRef was already used or does not exist. Ask the user again with request_secret.",
  ref_expired: "That secretRef expired. Ask the user again with request_secret.",
  consume_failed: "Could not use that secretRef. Try again.",
  not_a_file_request: 'Only a saved request with `delivery: "file"` can be written to a file.',
} as const;

/** What an agent does after a secret request ends without a value. */
export const SECRET_REQUEST_UNSAVED_NOTE = {
  declined:
    "The user declined. Don't ask for it in chat or another way; say what's blocked and go on without it.",
  cancelled:
    "The card closed with the run. Ask again with a new clientRequestId only if the secret is still needed.",
  timed_out:
    "No answer in time. Don't ask in chat; ask again with a new clientRequestId only if it is still needed.",
} as const;

export const SecretRequestFailureReason = Schema.Literals(
  Object.keys(SECRET_REQUEST_FAILURE_MESSAGES) as Array<
    keyof typeof SECRET_REQUEST_FAILURE_MESSAGES
  >,
);
export type SecretRequestFailureReason = typeof SecretRequestFailureReason.Type;

/** Answering a request or using its ref failed; the message is shown to users and agents. */
export class SecretRequestError extends Schema.TaggedError<SecretRequestError>()(
  "SecretRequestError",
  {
    reason: SecretRequestFailureReason,
  },
) {
  override get message(): string {
    return SECRET_REQUEST_FAILURE_MESSAGES[this.reason];
  }
}
