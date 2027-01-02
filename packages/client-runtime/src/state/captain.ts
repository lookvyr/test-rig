import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  awaitsCaptainReply,
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadShell,
  type ThreadCaptain,
} from "@t3tools/contracts/orchestrationV2";
import { resolveT3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import { CAPTAIN_ROLE_ITEM_PREFIX, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { SecretRequestItem } from "../secretRequest.ts";
import type {
  ThreadPendingApproval,
  ThreadPendingUserInput,
  PendingThreadRequests,
} from "./threadRequests.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed, type ThreadSnoozeShell } from "./threadSettled.ts";

/**
 * What a thread's menus offer: true to end the role, false to take it, undefined for neither. A
 * captain can always go back, also after Labs turns the feature off.
 */
export const captainMenuState = (
  thread: Pick<EnvironmentThreadShell, "captain" | "lineage" | "source">,
  captainsEnabled: boolean,
): boolean | undefined =>
  thread.captain
    ? true
    : captainsEnabled && isListedThreadLineage(thread.lineage) && thread.source.workflowRun == null
      ? false
      : undefined;

export type ListedCaptain = Pick<EnvironmentThreadShell, "environmentId" | "id" | "title">;

type MovableThread = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "captain" | "lineage" | "source" | "archivedAt"
>;

/** Whether a captain can take this thread over. The server checks the same rules. */
const canMoveToCaptain = (thread: MovableThread) =>
  thread.captain == null &&
  isListedThreadLineage(thread.lineage) &&
  thread.source.workflowRun == null &&
  thread.archivedAt === null;

/**
 * The captains that can take over all of these threads. Captains among the threads stay where
 * they are: the open thread joins a selection, and it can be one.
 */
export function captainsFor(
  threads: ReadonlyArray<MovableThread>,
  captains: ReadonlyArray<ListedCaptain>,
): ReadonlyArray<ListedCaptain> {
  const moving = threads.filter((thread) => thread.captain == null);
  const [first] = moving;
  const movable = moving.every(
    (thread) => thread.environmentId === first?.environmentId && canMoveToCaptain(thread),
  );
  return first !== undefined && movable
    ? captains.filter((captain) => captain.environmentId === first.environmentId)
    : [];
}

/**
 * The threads of a group that this captain can take over. A group can span machines, so unlike a
 * selection it gives what fits and leaves the rest where it is.
 */
export const groupThreadsFor = <Thread extends MovableThread>(
  members: ReadonlyArray<Thread>,
  captain: Pick<ListedCaptain, "environmentId" | "id">,
): Thread[] =>
  members.filter(
    (thread) =>
      thread.environmentId === captain.environmentId &&
      thread.id !== captain.id &&
      canMoveToCaptain(thread),
  );

type GroupedThread = MovableThread &
  ThreadSnoozeShell &
  Pick<EnvironmentThreadShell, "group" | "settledOverride">;

/**
 * The other threads listed under the same group heading as `thread` that it can take over as a
 * captain. Settled threads are history, and a settled captain is offered no threads.
 */
export function groupThreadsForNewCaptain<Thread extends GroupedThread>(
  thread: GroupedThread,
  threads: ReadonlyArray<Thread>,
  now: string,
): Thread[] {
  const groupId = thread.group?.id;
  if (groupId === undefined || thread.settledOverride === "settled") return [];
  const snoozed = effectiveSnoozed(thread, { now });
  return groupThreadsFor(threads, thread).filter(
    (member) =>
      member.group?.id === groupId &&
      member.settledOverride !== "settled" &&
      effectiveSnoozed(member, { now }) === snoozed,
  );
}

export function captainMoveMenu(captains: ReadonlyArray<ListedCaptain>) {
  const choices = captains.map(({ id, title }) => ({ id: `captain:${id}` as const, title }));
  const [first] = choices;
  if (first === undefined) return null;
  const single = choices.length === 1;
  return {
    id: single ? first.id : ("captains" as const),
    title: single ? "Move to " + first.title : "Move to captain",
    choices: single ? [] : choices,
  };
}

/** The captain a menu entry of `captainMoveMenu` names. It can be gone since the menu opened. */
export const captainOfMenu = (action: string, captains: ReadonlyArray<ListedCaptain>) =>
  captains.find(({ id }) => action === `captain:${id}`);

/** Whether this captain can give the thread back: one it runs itself, not one of a thread it runs. */
export const canRemoveFromCaptain = (
  thread: Pick<OrchestrationV2ThreadShell, "lineage" | "creationSource">,
  captainThreadId: ThreadId,
): boolean =>
  thread.lineage.relationshipToParent === "subagent" &&
  thread.lineage.parentThreadId === captainThreadId &&
  thread.lineage.workflowStep !== true &&
  !isProviderNativeSubagentThread(thread);

type Row = OrchestrationV2ProjectedTurnItem;

/** Cards only the user can answer, failures, and the user's own Stop: T3 shows these, not the captain. */
const SHOWN_TYPES: ReadonlySet<Row["item"]["type"]> = new Set([
  "error",
  "run_interrupt_request",
  "secret_request",
]);

function isShownByCaptain({ item }: Row, promotedAtMs: number): boolean {
  if (DateTime.toEpochMillis(item.startedAt ?? item.updatedAt) < promotedAtMs) return true;
  switch (item.type) {
    case "user_message":
      return item.createdBy === "user";
    case "dynamic_tool":
      return item.status === "completed" && sentMessageFromToolItem(item) !== undefined;
    case "system_notice":
      // A move that was undone before the captain heard of it leaves a cancelled marker.
      return item.id.startsWith(CAPTAIN_ROLE_ITEM_PREFIX) && item.status !== "cancelled";
    // A lost session is handed to the same model again, which changes nothing for the user.
    case "handoff":
      return (
        item.fromProviderInstanceIds.some((id) => id !== item.toProviderInstanceId) ||
        item.fromModelSelections?.some(({ model }) => model !== item.toModel) === true
      );
    default:
      return SHOWN_TYPES.has(item.type);
  }
}

// Feeds reuse their last build while they get the same array, so the same rows give the same one.
const selected = new WeakMap<
  ReadonlyArray<Row>,
  { readonly promotedAt: string; readonly shown: ReadonlyArray<Row> }
>();

/**
 * The conversation a captain's user sees: everything from before the promotion, then only what the
 * user wrote and what the captain sent with `message_user`.
 */
export function selectCaptainConversation(
  rows: ReadonlyArray<Row>,
  captain: ThreadCaptain | null | undefined,
): ReadonlyArray<Row> {
  if (captain == null) return rows;
  const previous = selected.get(rows);
  if (previous?.promotedAt === captain.promotedAt) return previous.shown;
  const promotedAtMs = Date.parse(captain.promotedAt);
  const shown = rows.filter((row) => isShownByCaptain(row, promotedAtMs));
  selected.set(rows, { promotedAt: captain.promotedAt, shown });
  return shown;
}

/**
 * Whether the user's last message still has no answer below it. One from before the promotion
 * was not the captain's to answer, so the marker of a role change ends the search too. Schedules
 * and commands such as /compact want no answer.
 */
function awaitsReply(shown: ReadonlyArray<Row>): boolean {
  const last = shown.findLast(
    ({ item }) =>
      (item.type === "user_message" && awaitsCaptainReply(item)) ||
      item.type === "dynamic_tool" ||
      (item.type === "system_notice" && item.captainThread === undefined),
  );
  return last?.item.type === "user_message";
}

/** What the captain is doing to its threads: its last step since anyone spoke. Null for other work. */
function captainActivity(rows: ReadonlyArray<Row>): string | null {
  // Markers of what happened to its threads belong to no turn and can land in the middle of one.
  const runId = rows.findLast(({ item }) => item.type !== "system_notice")?.item.runId;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const { item } = rows[index]!;
    if (item.type === "system_notice") continue;
    if (item.runId !== runId) return null;
    switch (item.type) {
      case "user_message":
      case "notification":
        return null;
      case "command_execution":
      case "file_change":
      case "file_search":
      case "web_search":
        return null;
      case "dynamic_tool":
        if (sentMessageFromToolItem(item) !== undefined) return null;
        switch (resolveT3McpToolDefinition(item.toolName)?.summaryAction) {
          case "delegate":
            return "Starting a thread";
          case "thread-send":
            return "Messaging a thread";
          case "task-status":
          case "thread-read":
          case "thread-wait":
            return "Checking on a thread";
          case "task-cancel":
          case "thread-interrupt":
            return "Stopping a thread";
          default:
            return null;
        }
    }
  }
  return null;
}

export type CaptainStatus =
  /** In a turn. No label while it only writes its reply; `step` is set only while it acts on a thread. */
  | { readonly kind: "working"; readonly label: string | null; readonly step: string | null }
  /** Its turn is over, but threads it started are at work or need the user. */
  | { readonly kind: "threads"; readonly label: string; readonly needsYou: boolean }
  /** Its turn ended without an answer to the user. */
  | { readonly kind: "unanswered" };

/**
 * What stands below a captain's conversation. Its work is hidden, so this is all that says it is
 * still busy, from the user's message until the last thread is done.
 */
export function captainStatus(input: {
  readonly rows: ReadonlyArray<Row>;
  readonly shown: ReadonlyArray<Row>;
  /** The user's message is on its way and not in `rows` yet. */
  readonly sending: boolean;
  readonly working: boolean;
  readonly counts: CaptainCounts;
}): CaptainStatus | null {
  const awaiting = input.sending || awaitsReply(input.shown);
  if (input.working) {
    const step = input.sending ? null : captainActivity(input.rows);
    return { kind: "working", label: step ?? (awaiting ? null : "Working"), step };
  }
  if (awaiting) return { kind: "unanswered" };
  const label = captainCountsText(input.counts);
  return label === null
    ? null
    : { kind: "threads", label, needsYou: input.counts.asks || input.counts.needsYou > 0 };
}

/** The status in words, for clients that show a line of text and for screen readers. */
export function captainStatusText(status: CaptainStatus): string {
  if (status.kind === "unanswered") {
    return "The captain stopped without answering.";
  }
  return status.label ?? "Writing a reply";
}

type RequestOf<Kind extends string, Detail> = {
  readonly kind: Kind;
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
} & Detail;

/** Something only the user can settle, asked by a thread the captain runs. */
export type CaptainRequest =
  | RequestOf<"approval", { readonly approval: ThreadPendingApproval }>
  | RequestOf<"question", { readonly question: ThreadPendingUserInput }>
  | RequestOf<"secret", { readonly item: SecretRequestItem }>
  /** The thread waits for the user to do something elsewhere, such as finish a sign-in. */
  | RequestOf<"action", { readonly text: string | null }>;

/** A question the captain asked without waiting has its card among its threads' requests. */
const isOwnQuestion = (question: ThreadPendingUserInput) => question.responseMode === "message";

/** The questions of a captain that take its composer's place: those its turn waits for. */
export const composerQuestions = <Question extends ThreadPendingUserInput>(
  questions: ReadonlyArray<Question>,
): Question[] => questions.filter((question) => !isOwnQuestion(question));

/** Whether the captain itself, not one of its threads, asks this. */
export const isCaptainsOwn = (request: CaptainRequest, captain: ScopedThreadRef) =>
  request.thread.id === captain.threadId && request.thread.environmentId === captain.environmentId;

const sameItems = <T>(left: ReadonlyArray<T>, right: ReadonlyArray<T>) =>
  left.length === right.length && left.every((item, index) => item === right[index]);

/**
 * What a captain's threads need from the user, for its chat, its list and its sidebar card alike.
 */
export function createCaptainRequestAtoms(input: {
  readonly childThreadInputsAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly pendingRequestsAtom: (ref: ScopedThreadRef) => Atom.Atom<PendingThreadRequests | null>;
  readonly visibleTurnItemsAtom: (ref: ScopedThreadRef) => Atom.Atom<ReadonlyArray<Row>>;
}) {
  // The shell already gives the captain first refusal and holds visible questions in order.
  const requestsFamily = Atom.family((key: string) => {
    let previous: ReadonlyArray<CaptainRequest> = [];
    return Atom.make((get) => {
      const captainRef = parseThreadKey(key);
      const captain = get(input.threadShellAtom(captainRef));
      const captainRequests = get(input.pendingRequestsAtom(captainRef));
      const own =
        captain === null
          ? []
          : captainRequests === null
            ? previous.filter((request) => isCaptainsOwn(request, captainRef))
            : captainRequests.userInputs.filter(isOwnQuestion).map((question) => ({
                kind: "question" as const,
                key: `${key}:${question.requestId}`,
                thread: captain,
                question,
              }));
      // Only threads that ask for something need a detail subscription.
      const asked = get(input.childThreadInputsAtom(parseThreadKey(key))).flatMap(
        (thread): ReadonlyArray<CaptainRequest> => {
          const ref = { environmentId: thread.environmentId, threadId: thread.id };
          const of = (id: string) => ({ key: `${threadKey(ref)}:${id}`, thread });
          const pending = get(input.pendingRequestsAtom(ref));
          const wait = thread.source.pendingBackgroundTasks?.find((task) => task.needsUserAction);
          const rows =
            thread.source.pendingRuntimeRequest?.userOnly || wait
              ? get(input.visibleTurnItemsAtom(ref))
              : [];
          const requests: ReadonlyArray<CaptainRequest> = [
            ...(pending?.approvals ?? []).map((approval) => ({
              kind: "approval" as const,
              ...of(approval.requestId),
              approval,
            })),
            ...(pending?.userInputs ?? []).map((question) => ({
              kind: "question" as const,
              ...of(question.requestId),
              question,
            })),
            ...(thread.source.pendingRuntimeRequest?.userOnly !== true
              ? []
              : rows.flatMap(({ item }): ReadonlyArray<CaptainRequest> =>
                  item.status !== "waiting"
                    ? []
                    : item.type === "secret_request"
                      ? [{ kind: "secret", ...of(item.id), item }]
                      : [],
                )),
          ];
          // A detail that reloads must not take the card away.
          if (pending === null)
            return previous.filter((request) => request.thread.id === thread.id);
          if (requests.length > 0 || wait === undefined) return requests;
          // The agent's last words say what it waits for; its shell leaves them out.
          const said = rows.findLast(({ item }) => item.type === "assistant_message")?.item;
          const text = said?.type === "assistant_message" ? said.text : null;
          return [
            { kind: "action", ...of("action"), text: text?.trim() || (wait.description ?? null) },
          ];
        },
      );
      // A request keeps its place, so one that loads or arrives later cannot replace the card
      // somebody is answering.
      const byKey = new Map([...own, ...asked].map((request) => [request.key, request] as const));
      const reused = previous.flatMap((old) => {
        const request = byKey.get(old.key);
        byKey.delete(old.key);
        return request === undefined ? [] : [sameRequest(old, request) ? old : request];
      });
      reused.push(...byKey.values());
      if (sameItems(previous, reused)) return previous;
      previous = reused;
      return reused;
    }).pipe(Atom.withLabel(`captain-requests:${key}`));
  });

  const shownFamily = Atom.family((key: string) => {
    let applied: PickedCaptainRequest | undefined;
    let shown: ShownCaptainRequest = { index: 0, request: undefined, folded: false };
    return Atom.make((get) => {
      const requests = get(requestsFamily(key));
      const picked = get(pickedCaptainRequestsAtom)[key];
      let requestKey = shown.request?.key;
      let { folded } = shown;
      if (picked !== undefined && picked !== applied) {
        const target = requests.find(
          (request) => request.key === picked.key || requestThreadKey(request) === picked.key,
        );
        // A pick holds for one request. It waits only while its thread's detail loads.
        const loads = get(input.childThreadInputsAtom(parseThreadKey(key))).some(
          ({ environmentId, id }) => threadKey({ environmentId, threadId: id }) === picked.key,
        );
        if (target !== undefined || !loads) applied = picked;
        if (target !== undefined) {
          requestKey = target.key;
          folded = picked.folded;
        }
      }
      let index = requests.findIndex((request) => request.key === requestKey);
      if (index === -1) {
        index = Math.max(0, Math.min(shown.index, requests.length - 1));
        folded = false;
      }
      const request = requests[index];
      if (shown.index !== index || shown.request !== request || shown.folded !== folded) {
        shown = { index, request, folded };
      }
      return shown;
    }).pipe(Atom.withLabel(`captain-shown-request:${key}`));
  });

  return {
    /** The request the card shows. It stays until it is settled or the user picks another. */
    shownCaptainRequestAtom: (ref: ScopedThreadRef) => shownFamily(threadKey(ref)),
    /** Everything those threads ask, in full. */
    captainRequestsAtom: (ref: ScopedThreadRef) => requestsFamily(threadKey(ref)),
  };
}

interface PickedCaptainRequest {
  readonly key: string;
  readonly folded: boolean;
}

interface ShownCaptainRequest {
  readonly index: number;
  readonly request: CaptainRequest | undefined;
  readonly folded: boolean;
}

const requestThreadKey = ({ thread }: CaptainRequest) =>
  threadKey({ environmentId: thread.environmentId, threadId: thread.id });

/** What the user last did with each captain's card: its first request shows until they pick one. */
const pickedCaptainRequestsAtom = Atom.make<Readonly<Record<string, PickedCaptainRequest>>>(
  {},
).pipe(Atom.keepAlive, Atom.withLabel("captain-picked-requests"));

export const pickCaptainRequest = (
  registry: Pick<AtomRegistry.AtomRegistry, "update">,
  captain: ScopedThreadRef,
  /** The key of a request, or of a thread for the first thing it asks. */
  key: string,
  folded = false,
) =>
  registry.update(pickedCaptainRequestsAtom, (picked) => ({
    ...picked,
    [threadKey(captain)]: { key, folded },
  }));

export function captainRequestsByThread(
  requests: ReadonlyArray<CaptainRequest>,
): ReadonlyMap<string, CaptainRequest> {
  const byThread = new Map<string, CaptainRequest>();
  for (const request of requests) {
    const key = requestThreadKey(request);
    if (!byThread.has(key)) byThread.set(key, request);
  }
  return byThread;
}

/** What a request asks, for the one line its thread has in the captain's list. */
export function captainRequestText(request: CaptainRequest): string {
  switch (request.kind) {
    case "approval":
      return request.approval.detail || request.approval.requestKind;
    case "question":
      return request.question.questions[0]?.question ?? "";
    case "action":
      return (
        request.text ??
        "This thread is waiting for you to do something outside Test Rig. Open it for details."
      );
    case "secret":
      return request.item.label;
  }
}

function sameRequest(left: CaptainRequest, right: CaptainRequest): boolean {
  if (
    left.key !== right.key ||
    left.thread.title !== right.thread.title ||
    // An answer names the provider only when it differs from the thread's.
    left.thread.modelSelection.instanceId !== right.thread.modelSelection.instanceId
  ) {
    return false;
  }
  switch (left.kind) {
    case "approval":
      return right.kind === "approval" && left.approval === right.approval;
    case "question":
      return right.kind === "question" && left.question === right.question;
    case "action":
      return right.kind === "action" && left.text === right.text;
    default:
      return right.kind === left.kind && left.item === right.item;
  }
}

/** The captain running this thread directly or through another worker. */
export function createRunningCaptainAtom(input: {
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
}) {
  const family = Atom.family((key: string) =>
    Atom.make((get) => {
      const seen = new Set<string>();
      let ref = parseThreadKey(key);
      while (!seen.has(threadKey(ref))) {
        seen.add(threadKey(ref));
        const thread = get(input.threadShellAtom(ref));
        if (thread === null) return null;
        const { lineage, environmentId } = thread;
        const threadId = lineage.parentThreadId;
        const parent =
          lineage.relationshipToParent === "subagent" && threadId !== null
            ? { environmentId, threadId }
            : null;
        if (parent === null) return null;
        // The top of the tree still answers when a thread between it and this one is gone.
        for (const up of [parent, { environmentId, threadId: lineage.rootThreadId }]) {
          const shell = get(input.threadShellAtom(up));
          if (shell?.captain) return shell;
        }
        ref = parent;
      }
      return null;
    }).pipe(Atom.withLabel(`running-captain:${key}`)),
  );
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}

export interface CaptainCounts {
  /** The captain itself asks something. */
  readonly asks: boolean;
  /** Threads that need the user. */
  readonly needsYou: number;
  readonly working: number;
}

/** A thread that waits for the user is still running, so it is taken out of the working ones. */
export function captainCounts(
  captain: Pick<EnvironmentThreadShell, "id" | "runningSubagentCount" | "hasPendingUserInput">,
  needsYou: ReadonlyArray<EnvironmentThreadShell>,
): CaptainCounts {
  const held = needsYou.filter(
    (thread) =>
      thread.lineage.parentThreadId === captain.id && thread.source.activityRunStatus != null,
  ).length;
  return {
    asks: captain.hasPendingUserInput,
    needsYou: needsYou.length,
    working: Math.max(0, (captain.runningSubagentCount ?? 0) - held),
  };
}

export function captainCountsText(counts: CaptainCounts): string | null {
  const parts: string[] = [];
  if (counts.asks) parts.push("Needs your answer");
  if (counts.needsYou)
    parts.push(
      counts.needsYou === 1 ? "1 thread needs you" : counts.needsYou + " threads need you",
    );
  if (counts.working) {
    const label = counts.needsYou
      ? " working"
      : counts.working === 1
        ? " thread working"
        : " threads working";
    parts.push(counts.working + label);
  }
  return parts.join(" · ") || null;
}
