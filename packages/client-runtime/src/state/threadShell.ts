import {
  isListedThreadLineage,
  OrchestrationV2ThreadShell,
  isProviderNativeSubagentThread,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import type {
  EnvironmentId,
  OrchestrationV2ShellSnapshot,
  ProjectId,
  ScopedProjectRef,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentThreadShell, PendingSubagentRequest } from "./models.ts";
import { presentThreadShell, threadRuntimeIsActive } from "./models.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import {
  arrayElementsEqual,
  parseProjectRefCollectionKey,
  parseThreadKey,
  projectRefCollectionKey,
  threadKey,
  threadRefsEqual,
} from "./entities.ts";

const EMPTY_THREADS: ReadonlyArray<OrchestrationV2ThreadShell> = Object.freeze([]);
const EMPTY_SCOPED_THREAD_REFS: ReadonlyArray<ScopedThreadRef> = Object.freeze([]);
const EMPTY_THREAD_INDEX: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> = new Map();
const EMPTY_THREAD_REFS_BY_PROJECT: ReadonlyMap<
  ProjectId,
  ReadonlyArray<ScopedThreadRef>
> = new Map();

const isLive = (thread: OrchestrationV2ThreadShell) =>
  thread.activityRunStatus !== undefined
    ? thread.activityRunStatus !== null
    : ["preparing", "starting", "running", "waiting"].includes(thread.status);

const isWorker = (thread: OrchestrationV2ThreadShell) =>
  thread.lineage.relationshipToParent === "subagent" &&
  !thread.lineage.sideChat &&
  !thread.lineage.workflowStep &&
  !thread.archivedAt &&
  !thread.deletedAt;

// A captain keeps its own threads. Of the threads they run, only surface work still in
// progress, failures and requests. A fork, side chat or workflow breaks the ownership chain.
function inCaptainRoster(
  child: OrchestrationV2ThreadShell,
  captainId: ThreadId,
  threads: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>,
) {
  if (!isWorker(child)) return false;
  let owner = child.lineage.parentThreadId;
  if (owner === captainId) return true;
  if (
    !isLive(child) &&
    child.status !== "failed" &&
    child.status !== "queued" &&
    !child.pendingRuntimeRequest &&
    !child.runningSubagentCount &&
    !backgroundWorkHoldsCompletion(child.pendingBackgroundTasks ?? [])
  )
    return false;
  const seen = new Set<ThreadId>([child.id]);
  while (owner !== null && !seen.has(owner)) {
    const parent = threads.get(owner);
    if (!parent || !isWorker(parent)) return false;
    seen.add(owner);
    owner = parent.lineage.parentThreadId;
    if (owner === captainId) return true;
  }
  return false;
}

// A child question wakes its parent in a later commit. Wait for that run or an
// explicit stop. Older servers without request times cannot signal a pending wake.
function awaitingParent(parent: OrchestrationV2ThreadShell, askedAt: DateTime.Utc) {
  if (parent.status === "queued") return true;
  if (parent.latestRunRequestedAt === undefined) return false;
  const since = DateTime.toEpochMillis(askedAt);
  if (parent.latestRunRequestedAt && DateTime.toEpochMillis(parent.latestRunRequestedAt) >= since)
    return false;
  const stopped = parent.status === "interrupted" || parent.status === "cancelled";
  return !(
    (stopped || parent.captain != null) &&
    parent.latestRunCompletedAt &&
    DateTime.toEpochMillis(parent.latestRunCompletedAt) >= since
  );
}

interface ChildRequest {
  readonly threadId: ThreadId;
  readonly kind: NonNullable<OrchestrationV2ThreadShell["pendingRuntimeRequest"]>["kind"];
  readonly id: string;
  readonly userOnly: boolean;
}

const requestPriority = (request: ChildRequest) =>
  request.kind !== "user_input" ? 2 : request.userOnly ? 1 : 0;

/** Collect each ancestor's actionable children once for lists, chat and notifications. */
export function pendingSubagentRequestsByThread(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  now?: number,
  onDeadline?: (at: number) => void,
  previous?: ReadonlyMap<ThreadId, ReadonlyArray<ChildRequest>>,
): ReadonlyMap<ThreadId, ReadonlyArray<ChildRequest>> {
  const requests = new Map<ThreadId, ChildRequest[]>();
  let byId: Map<ThreadId, OrchestrationV2ThreadShell> | undefined;
  for (const child of threads) {
    if (
      isListedThreadLineage(child.lineage) ||
      child.archivedAt ||
      child.deletedAt ||
      isProviderNativeSubagentThread(child)
    )
      continue;
    const pending = child.pendingRuntimeRequest;
    const direct = child.lineage.sideChat === true;
    // A worker may have stopped while its question was still open. The worker
    // is hidden under the captain, so it still needs an entry point for the user.
    let captainQuestion = false;
    if (pending?.kind === "user_input" && child.lineage.parentThreadId !== null) {
      byId ??= new Map(threads.map((thread) => [thread.id, thread]));
      captainQuestion = !!byId.get(child.lineage.parentThreadId)?.captain;
    }
    const action = child.pendingBackgroundTasks?.find((task) => task.needsUserAction);
    const live =
      pending &&
      pending.kind !== "auth_refresh" &&
      (direct ||
        captainQuestion ||
        isLive(child) ||
        pending.userOnly ||
        (pending.kind === "user_input"
          ? pending.blocking === false
          : (child.runningSubagentCount ?? 0) > 0));
    if (!live && !action) continue;
    const request: ChildRequest = live
      ? {
          threadId: child.id,
          kind: pending.kind,
          id: pending.id,
          userOnly: direct || !!pending.userOnly || !!action,
        }
      : { threadId: child.id, kind: "user_input", id: action!.taskId, userOnly: true };
    const question = request.kind === "user_input" && !request.userOnly ? pending : null;
    byId ??= new Map(threads.map((thread) => [thread.id, thread]));
    const seen = new Set<ThreadId>([child.id]);
    let id = child.lineage.parentThreadId;
    const owner = id === null ? undefined : byId.get(id);
    const answering =
      question && owner && (isLive(owner) || awaitingParent(owner, question.createdAt));
    let heldForAgent = false;
    while (id !== null && !seen.has(id)) {
      const parent = byId.get(id);
      if (
        !parent ||
        parent.archivedAt ||
        parent.deletedAt ||
        isProviderNativeSubagentThread(parent)
      )
        break;
      // Ordinary ancestors leave a question to the agent answering it. Keep walking:
      // a captain shows the whole team's open questions after the direct parent's grace period.
      if (question && parent.captain) {
        if (answering) {
          const visible = previous?.get(id)?.some((entry) => entry.threadId === child.id);
          const deadline = DateTime.toEpochMillis(question.createdAt) + 30_000;
          if (!visible && (now === undefined || now < deadline)) {
            onDeadline?.(deadline);
            break;
          }
        }
        heldForAgent = false;
      } else if (question && (answering || isLive(parent))) {
        heldForAgent = true;
      }
      if (!heldForAgent) {
        const entries = requests.get(id);
        if (entries) entries.push(request);
        else requests.set(id, [request]);
      }
      if (isListedThreadLineage(parent.lineage)) break;
      seen.add(id);
      id = parent.lineage.parentThreadId;
    }
  }
  for (const entries of requests.values()) {
    entries.sort((a, b) => requestPriority(b) - requestPriority(a));
  }
  return requests;
}

const pendingRequestKind = (
  entries: ReadonlyArray<ChildRequest> | undefined,
): PendingSubagentRequest | null =>
  entries === undefined ? null : entries[0]?.kind === "user_input" ? "user_input" : "approval";

const quietFields = OrchestrationV2ThreadShell.mapFields(Struct.omit(["opens"]));
const sameIdleShell = Schema.toEquivalence(quietFields);
const sameStreamingShell = Schema.toEquivalence(
  quietFields.mapFields(
    Struct.omit(["updatedAt", "itemCount", "visibleItemCount", "latestVisibleMessage"]),
  ),
);

// Search reads live opens. Lists can hold through recorded opens and, while a run
// streams, through changes to counts, timestamps and latest message. First content,
// visit marks, requests, snooze wakes and completion still reach the list immediately.
function sameQuietThreadShell(
  previous: EnvironmentThreadShell,
  next: EnvironmentThreadShell,
): boolean {
  if (
    previous.environmentId !== next.environmentId ||
    previous.id !== next.id ||
    previous.pendingSubagentRequest !== next.pendingSubagentRequest
  )
    return false;
  const before = previous.source;
  const after = next.source;
  if (!threadRuntimeIsActive(next.runtime)) {
    return sameIdleShell(before, after);
  }
  return (
    before.itemCount > 0 === after.itemCount > 0 &&
    before.visibleItemCount > 0 === after.visibleItemCount > 0 &&
    sameStreamingShell(before, after)
  );
}

export function createEnvironmentThreadShellAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
}) {
  // Point reads and aggregate lists share values without keeping an atom alive
  // for every listed thread. Replaced source objects can be collected.
  const scopedThreads = new WeakMap<
    OrchestrationV2ThreadShell,
    Map<EnvironmentId, EnvironmentThreadShell>
  >();
  const scopedThread = (
    environmentId: EnvironmentId,
    thread: OrchestrationV2ThreadShell,
    requests: ReturnType<typeof pendingSubagentRequestsByThread>,
  ) => {
    const request = pendingRequestKind(requests.get(thread.id));
    let byEnvironment = scopedThreads.get(thread);
    if (byEnvironment === undefined) {
      byEnvironment = new Map();
      scopedThreads.set(thread, byEnvironment);
    }
    let value = byEnvironment.get(environmentId);
    if (value === undefined || value.pendingSubagentRequest !== request) {
      value = presentThreadShell(environmentId, thread, request);
      byEnvironment.set(environmentId, value);
    }
    return value;
  };

  const environmentThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): ReadonlyArray<OrchestrationV2ThreadShell> =>
        get(input.snapshotAtom(environmentId))?.threads ?? EMPTY_THREADS,
    ).pipe(Atom.withLabel(`environment-threads:${environmentId}`)),
  );

  const pendingRequestsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const threads = get(environmentThreadsAtom(environmentId));
      // @effect-diagnostics-next-line globalDate:off - Shell request deadlines follow the local display clock.
      const now = Date.now();
      let earliest = Infinity;
      const previous = Option.getOrUndefined(
        get.self<ReturnType<typeof pendingSubagentRequestsByThread>>(),
      );
      const requests = pendingSubagentRequestsByThread(
        threads,
        now,
        (at) => {
          earliest = Math.min(earliest, at);
        },
        previous,
      );
      if (earliest !== Infinity) {
        // @effect-diagnostics-next-line globalTimers:off - Refresh this registry exactly at the next question deadline.
        const timer = setTimeout(() => get.refreshSelf(), earliest - now);
        get.addFinalizer(() => clearTimeout(timer));
      }
      return requests;
    }),
  );

  const environmentThreadIndexAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> => {
      const threads = get(environmentThreadsAtom(environmentId));
      if (threads.length === 0) {
        return EMPTY_THREAD_INDEX;
      }
      return new Map(threads.map((thread) => [thread.id, thread] as const));
    }).pipe(Atom.withLabel(`environment-thread-index:${environmentId}`)),
  );

  const environmentThreadRefsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<ScopedThreadRef> = [];
    return Atom.make((get) => {
      const next = get(environmentThreadsAtom(environmentId)).map((thread) => ({
        environmentId,
        threadId: thread.id,
      }));
      if (threadRefsEqual(previous, next)) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-thread-refs:${environmentId}`));
  });

  const environmentThreadRefsByProjectAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyMap<
      ProjectId,
      ReadonlyArray<ScopedThreadRef>
    > = EMPTY_THREAD_REFS_BY_PROJECT;
    return Atom.make((get) => {
      const grouped = new Map<ProjectId, ScopedThreadRef[]>();
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        const refs = grouped.get(thread.projectId);
        const ref = { environmentId, threadId: thread.id };
        if (refs === undefined) {
          grouped.set(thread.projectId, [ref]);
        } else {
          refs.push(ref);
        }
      }
      if (grouped.size === 0) {
        previous = EMPTY_THREAD_REFS_BY_PROJECT;
        return previous;
      }
      const next = new Map<ProjectId, ReadonlyArray<ScopedThreadRef>>();
      for (const [projectId, refs] of grouped) {
        const previousRefs = previous.get(projectId);
        next.set(
          projectId,
          previousRefs !== undefined && threadRefsEqual(previousRefs, refs) ? previousRefs : refs,
        );
      }
      const previousProjectIds = [...previous.keys()];
      if (
        next.size === previous.size &&
        [...next].every(
          ([projectId, refs], index) =>
            previousProjectIds[index] === projectId && previous.get(projectId) === refs,
        )
      ) {
        return previous;
      }
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-refs-by-project:${environmentId}`));
  });

  const threadShellAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const source = get(environmentThreadIndexAtom(ref.environmentId)).get(ref.threadId) ?? null;
      return source === null
        ? null
        : scopedThread(ref.environmentId, source, get(pendingRequestsAtom(ref.environmentId)));
    }).pipe(Atom.withLabel(`environment-thread-shell:${key}`));
  });

  const quietThreadShellAtomFamily = Atom.family((key: string) => {
    let previous: EnvironmentThreadShell | null = null;
    return Atom.make((get) => {
      const next = get(threadShellAtomFamily(key));
      if (previous !== null && next !== null && sameQuietThreadShell(previous, next)) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-quiet-thread-shell:${key}`));
  });

  const threadShellsForProjectRefsAtomFamily = Atom.family((key: string) => {
    const projectRefs = parseProjectRefCollectionKey(key);
    let previous: ReadonlyArray<EnvironmentThreadShell> = [];
    return Atom.make((get) => {
      const next: EnvironmentThreadShell[] = [];
      const seen = new Set<string>();
      for (const projectRef of projectRefs) {
        const refs =
          get(environmentThreadRefsByProjectAtom(projectRef.environmentId)).get(
            projectRef.projectId,
          ) ?? EMPTY_SCOPED_THREAD_REFS;
        if (refs.length === 0) continue;
        const threads = get(environmentThreadIndexAtom(projectRef.environmentId));
        const requests = get(pendingRequestsAtom(projectRef.environmentId));
        for (const ref of refs) {
          const key = threadKey(ref);
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          const thread = threads.get(ref.threadId);
          if (thread !== undefined) {
            next.push(scopedThread(ref.environmentId, thread, requests));
          }
        }
      }
      if (arrayElementsEqual(previous, next)) {
        return previous;
      }
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-shells-for-projects:${key}`));
  });

  let previousThreadRefs: ReadonlyArray<ScopedThreadRef> = [];
  const threadRefsAtom = Atom.make((get) => {
    const refs: ScopedThreadRef[] = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      refs.push(...get(environmentThreadRefsAtom(environmentId)));
    }
    if (threadRefsEqual(previousThreadRefs, refs)) {
      return previousThreadRefs;
    }
    previousThreadRefs = refs;
    return refs;
  }).pipe(Atom.withLabel("environment-thread-refs"));

  const threadShellsAtom = Atom.make((get): ReadonlyArray<EnvironmentThreadShell> => {
    const next: EnvironmentThreadShell[] = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const requests = get(pendingRequestsAtom(environmentId));
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        next.push(scopedThread(environmentId, thread, requests));
      }
    }
    return next;
  }).pipe(
    Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
    Atom.withLabel("environment-thread-shell-list"),
  );

  // Keep both lists so a streaming row is compared only on its own ticks. Using
  // get.self ties the previous values to this subscription, even across registries.
  const quietRows = Atom.make((get) => {
    const live = get(threadShellsAtom);
    const previous = Option.getOrNull(get.self<{ live: typeof live; quiet: typeof live }>());
    if (!previous?.live.length) return { live, quiet: live };
    const quiet = live.map((row, index) => {
      const held = previous.quiet[index];
      if (held === undefined) return row;
      if (previous.live[index] === row) return held;
      return sameQuietThreadShell(held, row) ? held : row;
    });
    return { live, quiet };
  });
  const quietThreadShellsAtom = Atom.make((get) => get(quietRows).quiet).pipe(
    Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
    Atom.withLabel("environment-quiet-thread-shell-list"),
  );

  let previousNavigationShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const navigationThreadShellsAtom = Atom.make((get) => {
    const next: EnvironmentThreadShell[] = [];
    for (const environmentId of get(input.catalogValueAtom).entries.keys()) {
      const requests = get(pendingRequestsAtom(environmentId));
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        if (
          thread.archivedAt !== null ||
          thread.deletedAt !== null ||
          !isListedThreadLineage(thread.lineage)
        )
          continue;
        next.push(scopedThread(environmentId, thread, requests));
      }
    }
    if (arrayElementsEqual(previousNavigationShells, next)) return previousNavigationShells;
    previousNavigationShells = next;
    return next;
  }).pipe(Atom.withLabel("environment-navigation-thread-shells"));

  const childThreadInputsAtomFamily = Atom.family((key: string) => {
    const parent = parseThreadKey(key);
    return Atom.make((get) => {
      const requests = get(pendingRequestsAtom(parent.environmentId));
      const children = requests.get(parent.threadId);
      if (children === undefined) return [];
      const threads = get(environmentThreadIndexAtom(parent.environmentId));
      const next = children.flatMap(({ threadId }) => {
        const thread = threads.get(threadId);
        return thread ? [scopedThread(parent.environmentId, thread, requests)] : [];
      });
      // Keep priority order for badges and ordinary threads. In the captain's
      // carousel, an arriving approval must never replace a card under the pointer.
      if (!threads.get(parent.threadId)?.captain || next.length < 2) return next;
      const previous = Option.getOrUndefined(get.self<ReadonlyArray<EnvironmentThreadShell>>());
      if (!previous?.length) return next;
      const incoming = new Map(next.map((row) => [row.id, row]));
      const known: EnvironmentThreadShell[] = [];
      for (const { id } of previous) {
        const row = incoming.get(id);
        if (row && incoming.delete(id)) known.push(row);
      }
      return [...known, ...incoming.values()];
    }).pipe(Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>));
  });

  // Subscribe to summaries only. A roster never loads any worker transcripts.
  const captainWorkersAtomFamily = Atom.family((key: string) => {
    const parent = parseThreadKey(key);
    return Atom.make((get) => {
      const requests = get(pendingRequestsAtom(parent.environmentId));
      const index = get(environmentThreadIndexAtom(parent.environmentId));
      return get(environmentThreadsAtom(parent.environmentId))
        .filter((child) => inCaptainRoster(child, parent.threadId, index))
        .map((child) => scopedThread(parent.environmentId, child, requests));
    }).pipe(
      Atom.withEquality(
        (a: ReadonlyArray<EnvironmentThreadShell>, b: ReadonlyArray<EnvironmentThreadShell>) =>
          a.length === b.length && a.every((row, i) => sameQuietThreadShell(row, b[i]!)),
      ),
    );
  });

  const noInputs = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);
  return {
    environmentThreadsAtom,
    captainWorkersAtom: (ref: ScopedThreadRef | null) =>
      ref === null ? noInputs : captainWorkersAtomFamily(threadKey(ref)),
    childThreadInputsAtom: (ref: ScopedThreadRef | null) =>
      ref === null ? noInputs : childThreadInputsAtomFamily(threadKey(ref)),
    environmentThreadIndexAtom,
    environmentThreadRefsAtom,
    environmentThreadRefsByProjectAtom,
    threadRefsAtom,
    threadShellsAtom,
    quietThreadShellsAtom,
    navigationThreadShellsAtom,
    threadShellsForProjectRefsAtom: (refs: ReadonlyArray<ScopedProjectRef>) =>
      threadShellsForProjectRefsAtomFamily(projectRefCollectionKey(refs)),
    threadShellAtom: (ref: ScopedThreadRef) => threadShellAtomFamily(threadKey(ref)),
    quietThreadShellAtom: (ref: ScopedThreadRef) => quietThreadShellAtomFamily(threadKey(ref)),
  };
}
