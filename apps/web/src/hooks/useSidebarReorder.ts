import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { groupThreadsFor } from "@t3tools/client-runtime/state/captain";
import {
  readThreadContextDrag,
  THREAD_GROUP_DRAG_TYPE,
} from "../components/chat/threadContextDrag";
import { readThreadShell } from "../state/entities";
import { readCaptains, readCaptainsFor, threadRefsOf, useMoveToCaptain } from "./useMoveToCaptain";
import type { EnvironmentId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useRef, type DragEvent, type KeyboardEvent } from "react";
import type {
  OrderedSection,
  OrderDestination,
  Placement,
  SidebarOrder,
} from "../components/Sidebar.order";
import { toastManager } from "../components/ui/toast";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";

function rowAt(target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  const row = target.closest<HTMLElement>("[data-order-section]");
  const section = row?.dataset.orderSection;
  const key = row?.dataset.orderKey;
  if (!row || !key || (section !== "active" && section !== "pinned")) return null;
  return { row, key, section, groupId: row.dataset.orderGroup } as const;
}

type DragSource = { key: string; section: OrderedSection; groupId: string | undefined };

export function useSidebarReorder(
  orders: Record<OrderedSection, SidebarOrder<EnvironmentThreadShell>>,
  groupEnvironmentId: EnvironmentId | null,
) {
  const reorderPinned = useAtomCommand(threadEnvironment.reorderPin, { reportFailure: false });
  const reorderActive = useAtomCommand(threadEnvironment.reorderActive, { reportFailure: false });
  const dragging = useRef<DragSource | null>(null);
  const marker = useRef<HTMLElement | null>(null);
  const toCaptain = useMoveToCaptain();
  const captainTargets = useRef(new Set<string>());

  function captainDrop(event: DragEvent<HTMLUListElement>) {
    if (captainTargets.current.size === 0 || !(event.target instanceof Element)) return null;
    const row = event.target.closest<HTMLElement>("[data-captain-key]");
    const key = row?.dataset.captainKey;
    if (!row || !key || !captainTargets.current.has(key)) return null;
    // Keep the edges available for ordinary reordering.
    const bounds = row.getBoundingClientRect();
    const y = (event.clientY - bounds.top) / bounds.height;
    return y > 0.2 && y < 0.8 ? { row, key } : null;
  }

  function dragMembers(event: DragEvent<HTMLUListElement>) {
    const refs = readThreadContextDrag(event.dataTransfer);
    const threads = refs.flatMap((ref) => readThreadShell(ref) ?? []);
    const groupId = event.dataTransfer.getData(THREAD_GROUP_DRAG_TYPE);
    if (groupId) {
      // The heading represents one shelf, even while folded. Membership can change mid-drag.
      const current = threads.filter((thread) => thread.group?.id === groupId);
      return readCaptains().flatMap((target) => {
        const eligible = groupThreadsFor(current, target);
        return eligible.length ? [{ target, refs: threadRefsOf(eligible) }] : [];
      });
    }
    return threads.length === refs.length
      ? readCaptainsFor(threads).map((target) => ({ target, refs }))
      : [];
  }

  function clearMarker() {
    if (marker.current) delete marker.current.dataset.placement;
    marker.current = null;
  }

  function endDrag() {
    dragging.current = null;
    captainTargets.current.clear();
    clearMarker();
  }

  async function move(source: DragSource, destination: OrderDestination) {
    // Resolve again at drop time. A thread can move to a shelf mid-drag.
    const plan = orders[source.section].move(
      source.key,
      destination,
      Date.now(),
      groupEnvironmentId
        ? (thread) =>
            (thread.environmentId === groupEnvironmentId ? thread.group?.id : undefined) ===
            source.groupId
        : undefined,
    );
    if (!plan) return;
    const reorder = source.section === "active" ? reorderActive : reorderPinned;
    const result = await reorder({
      environmentId: plan.thread.environmentId,
      input: { threadId: plan.thread.id, orderKey: plan.orderKey },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "Could not move thread",
        description: error instanceof Error ? error.message : "Please try again.",
      });
    }
  }

  function dropTarget(event: DragEvent<HTMLUListElement>) {
    const source = dragging.current;
    const target = rowAt(event.target);
    if (
      !source ||
      !target ||
      target.key === source.key ||
      source.section !== target.section ||
      source.groupId !== target.groupId
    )
      return null;
    const bounds = target.row.getBoundingClientRect();
    const placement: Placement =
      event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
    return { source, target, placement };
  }

  return {
    onDragStart(event: DragEvent<HTMLUListElement>) {
      endDrag();
      if (event.defaultPrevented) return;
      for (const { target } of dragMembers(event)) {
        captainTargets.current.add(
          scopedThreadKey(scopeThreadRef(target.environmentId, target.id)),
        );
      }
      if (event.dataTransfer.effectAllowed !== "copyMove") return;
      const source = rowAt(event.target);
      if (source)
        dragging.current = { key: source.key, section: source.section, groupId: source.groupId };
    },
    onDragOver(event: DragEvent<HTMLUListElement>) {
      const captain = captainDrop(event);
      if (captain) {
        event.preventDefault();
        event.dataTransfer.dropEffect =
          event.dataTransfer.effectAllowed === "copy" ? "copy" : "move";
        if (marker.current !== captain.row) clearMarker();
        marker.current = captain.row;
        captain.row.dataset.placement = "captain";
        return;
      }
      const drop = dropTarget(event);
      if (!drop) return clearMarker();
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      // A single DOM marker avoids invalidating every row on pointer movement.
      if (marker.current !== drop.target.row) clearMarker();
      marker.current = drop.target.row;
      if (drop.target.row.dataset.placement !== drop.placement) {
        drop.target.row.dataset.placement = drop.placement;
      }
    },
    onDragLeave(event: DragEvent<HTMLUListElement>) {
      if (
        !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
      )
        clearMarker();
    },
    onDragEnd: endDrag,
    onDrop(event: DragEvent<HTMLUListElement>) {
      const captain = captainDrop(event);
      if (captain) {
        endDrag();
        event.preventDefault();
        const move = dragMembers(event).find(
          ({ target }) =>
            scopedThreadKey(scopeThreadRef(target.environmentId, target.id)) === captain.key,
        );
        if (move) void toCaptain(move.refs, { to: move.target.id });
        return;
      }
      const drop = dropTarget(event);
      endDrag();
      if (!drop) return;
      event.preventDefault();
      void move(drop.source, { target: drop.target.key, placement: drop.placement });
    },
    onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
      if (
        !event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        (event.key !== "ArrowUp" && event.key !== "ArrowDown") ||
        !(
          event.target instanceof HTMLElement &&
          event.target.matches('[role="button"][draggable="true"]')
        )
      )
        return;
      const source = rowAt(event.target);
      if (!source) return;
      event.preventDefault();
      event.stopPropagation();
      void move(source, event.key === "ArrowUp" ? "up" : "down");
    },
  };
}
