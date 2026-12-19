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

  function clearMarker() {
    if (marker.current) delete marker.current.dataset.placement;
    marker.current = null;
  }

  function endDrag() {
    dragging.current = null;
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
      if (event.defaultPrevented || event.dataTransfer.effectAllowed !== "copyMove") return;
      const source = rowAt(event.target);
      if (source)
        dragging.current = { key: source.key, section: source.section, groupId: source.groupId };
    },
    onDragOver(event: DragEvent<HTMLUListElement>) {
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
