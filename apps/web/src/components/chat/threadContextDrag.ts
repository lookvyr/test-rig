import { ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

// Dragging outside the sidebar always carries scoped references to the composer.
export const THREAD_GROUP_DRAG_TYPE = "application/x-test-rig-thread-group";
export const THREAD_CONTEXT_DRAG_TYPE = "application/x-test-rig-thread-context";
const decodeRefs = Schema.decodeUnknownOption(Schema.Array(ScopedThreadRef));

export function readThreadContextDrag(dataTransfer: Pick<DataTransfer, "getData">) {
  try {
    const decoded = decodeRefs(JSON.parse(dataTransfer.getData(THREAD_CONTEXT_DRAG_TYPE)));
    return decoded._tag === "Some" ? decoded.value : [];
  } catch {
    return [];
  }
}
