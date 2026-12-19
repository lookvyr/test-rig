import {
  isListedThreadLineage,
  OrchestrationV2ThreadShell,
  sideChatParentThreadId,
} from "@t3tools/contracts";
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
import { Atom } from "effect/unstable/reactivity";

import type { EnvironmentThreadShell } from "./models.ts";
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
  if (previous.environmentId !== next.environmentId || previous.id !== next.id) return false;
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
  const scopedThread = (environmentId: EnvironmentId, thread: OrchestrationV2ThreadShell) => {
    let byEnvironment = scopedThreads.get(thread);
    if (byEnvironment === undefined) {
      byEnvironment = new Map();
      scopedThreads.set(thread, byEnvironment);
    }
    let value = byEnvironment.get(environmentId);
    if (value === undefined) {
      value = presentThreadShell(environmentId, thread);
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
      return source === null ? null : scopedThread(ref.environmentId, source);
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
        for (const ref of refs) {
          const key = threadKey(ref);
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          const thread = threads.get(ref.threadId);
          if (thread !== undefined) {
            next.push(scopedThread(ref.environmentId, thread));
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
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        next.push(scopedThread(environmentId, thread));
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
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        if (thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) continue;
        next.push(scopedThread(environmentId, thread));
      }
    }
    if (arrayElementsEqual(previousNavigationShells, next)) return previousNavigationShells;
    previousNavigationShells = next;
    return next;
  }).pipe(Atom.withLabel("environment-navigation-thread-shells"));

  // Sidebar badges reflect direct side chats only. Compute their status once per
  // environment so a tick never walks the descendant tree for every mounted row.
  type SideChatInput = "approval" | "input";
  const sideChatInputsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const statuses = new Map<ThreadId, SideChatInput>();
      for (const child of get(environmentThreadsAtom(environmentId))) {
        if (
          child.pendingRuntimeRequest === null &&
          !child.pendingBackgroundTasks?.some((task) => task.needsUserAction)
        )
          continue;
        const parent = sideChatParentThreadId(child.lineage);
        if (parent === null || parent === child.id) continue;
        const shell = scopedThread(environmentId, child);
        if (shell.hasPendingApprovals) statuses.set(parent, "approval");
        else if (shell.hasPendingUserInput && !statuses.has(parent)) statuses.set(parent, "input");
      }
      return statuses;
    }).pipe(
      Atom.withEquality<Map<ThreadId, SideChatInput>>(
        (before, after) =>
          before.size === after.size &&
          [...after].every(([parent, status]) => before.get(parent) === status),
      ),
    ),
  );
  const sideChatInputAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => get(sideChatInputsAtom(ref.environmentId)).get(ref.threadId) ?? null);
  });

  const ownedChildrenAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const children = new Map<ThreadId, Array<OrchestrationV2ThreadShell>>();
      for (const child of get(environmentThreadsAtom(environmentId))) {
        const parentId =
          sideChatParentThreadId(child.lineage) ??
          (child.lineage.relationshipToParent === "subagent" ? child.lineage.parentThreadId : null);
        if (parentId == null) continue;
        const siblings = children.get(parentId);
        if (siblings) siblings.push(child);
        else children.set(parentId, [child]);
      }
      return children;
    }),
  );
  const childThreadInputsAtomFamily = Atom.family((key: string) => {
    let previous: ReadonlyArray<EnvironmentThreadShell> = [];
    return Atom.make((get) => {
      const parent = parseThreadKey(key);
      const children = get(ownedChildrenAtom(parent.environmentId));
      const seen = new Set<ThreadId>([parent.threadId]);
      const pending = [parent.threadId];
      const next: EnvironmentThreadShell[] = [];
      for (const parentId of pending) {
        for (const child of children.get(parentId) ?? []) {
          if (seen.has(child.id)) continue;
          seen.add(child.id);
          pending.push(child.id);
          const shell = scopedThread(parent.environmentId, child);
          if (shell.hasPendingApprovals || shell.hasPendingUserInput) next.push(shell);
        }
      }
      if (arrayElementsEqual(previous, next)) return previous;
      previous = next;
      return next;
    });
  });

  return {
    environmentThreadsAtom,
    sideChatInputAtom: (ref: ScopedThreadRef) => sideChatInputAtomFamily(threadKey(ref)),
    childThreadInputsAtom: (ref: ScopedThreadRef) => childThreadInputsAtomFamily(threadKey(ref)),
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
