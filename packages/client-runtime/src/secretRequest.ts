import {
  secretRequestValues,
  type OrchestrationV2TurnItem,
  type SecretRequestAnswerInput,
} from "@t3tools/contracts";

export type SecretRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "secret_request" }
>;

/** Shown under the field: the one promise the card makes about the value. */
export const SECRET_REQUEST_PRIVACY_NOTE = "Kept out of chat; shared with the page when used";
/** A `file` request lets the agent's commands read the value, so its card must not promise more. */
export const SECRET_REQUEST_FILE_PRIVACY_NOTE =
  "Kept out of chat, in a private file this agent's commands can read for 24 hours";
export const secretRequestPrivacyNote = (item: Pick<SecretRequestItem, "delivery" | "fields">) =>
  item.fields !== undefined
    ? "Kept out of chat. Each value goes in a private file this agent's commands can read for 24 hours."
    : item.delivery === "file"
      ? SECRET_REQUEST_FILE_PRIVACY_NOTE
      : SECRET_REQUEST_PRIVACY_NOTE;
export const SECRET_REQUEST_DEFAULT_PLACEHOLDER = "Paste the secret";

/** What a secret request card shows: the form while pending, otherwise a one-line outcome. */
export type SecretRequestDisplay =
  | { readonly kind: "pending" }
  | { readonly kind: "pending-elsewhere"; readonly label: string }
  | {
      readonly kind: "answered";
      readonly outcome: "saved" | "declined" | "ended";
      readonly label: string;
    };

const SAVED_DISPLAY = {
  kind: "answered",
  outcome: "saved",
  label: "Saved for one use",
} as const satisfies SecretRequestDisplay;
const DECLINED_DISPLAY: SecretRequestDisplay = {
  kind: "answered",
  outcome: "declined",
  label: "Declined",
};
const ENDED_DISPLAY: SecretRequestDisplay = {
  kind: "answered",
  outcome: "ended",
  label: "Request ended",
};
const PENDING_DISPLAY: SecretRequestDisplay = { kind: "pending" };
const PENDING_ELSEWHERE_DISPLAY: SecretRequestDisplay = {
  kind: "pending-elsewhere",
  label: "Waiting for an answer in the original thread",
};

/**
 * `visibility` is the projected row's: a request inherited from another
 * thread (a fork) can only be answered where it was asked.
 */
export function secretRequestDisplay(
  item: Pick<SecretRequestItem, "secretStatus" | "delivery" | "fields">,
  visibility: "local" | "inherited" | "synthetic",
): SecretRequestDisplay {
  switch (item.secretStatus) {
    case "pending":
      return visibility === "local" ? PENDING_DISPLAY : PENDING_ELSEWHERE_DISPLAY;
    case "saved":
      return item.delivery === "file"
        ? {
            ...SAVED_DISPLAY,
            label: item.fields === undefined ? "Saved privately" : "Saved in private files",
          }
        : SAVED_DISPLAY;
    case "declined":
      return DECLINED_DISPLAY;
    case "cancelled":
      return ENDED_DISPLAY;
  }
}

/**
 * Builds the RPC payload for an answer. A save with a blank value returns null,
 * since the server rejects it; callers keep Save disabled instead.
 */
export function secretRequestAnswerInput(
  item: Pick<SecretRequestItem, "id" | "threadId" | "fields" | "delivery">,
  answer: SecretRequestAnswerInput["answer"],
): SecretRequestAnswerInput | null {
  if (answer.type === "decline") {
    return { threadId: item.threadId, turnItemId: item.id, answer: { type: "decline" } };
  }
  if ("values" in answer) {
    if (item.fields === undefined || item.delivery !== "file") return null;
    const values = secretRequestValues(item.fields, answer.values);
    return values === undefined
      ? null
      : { threadId: item.threadId, turnItemId: item.id, answer: { type: "save", values } };
  }
  if (item.fields !== undefined) return null;
  const secret = answer.secret;
  if (secret.length === 0) return null;
  return { threadId: item.threadId, turnItemId: item.id, answer: { type: "save", secret } };
}

/** Failures whose message is written for the user and never echoes the request payload. */
const USER_FACING_FAILURE_TAGS = new Set(["SecretRequestError", "EnvironmentAuthorizationError"]);

/**
 * Inline error copy for a failed answer. Only known server errors pass their
 * message through: anything else (transport or encoding failures) gets the
 * generic copy, so the typed value can never surface in the UI.
 */
export function secretRequestFailureMessage(failure: unknown): string {
  if (
    typeof failure === "object" &&
    failure !== null &&
    "_tag" in failure &&
    typeof failure._tag === "string" &&
    USER_FACING_FAILURE_TAGS.has(failure._tag) &&
    "message" in failure &&
    typeof failure.message === "string" &&
    failure.message.trim().length > 0
  ) {
    return failure.message;
  }
  return "Could not answer the request. Try again.";
}
