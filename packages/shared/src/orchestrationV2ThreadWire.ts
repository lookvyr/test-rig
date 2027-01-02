import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2ThreadWireItem,
} from "@t3tools/contracts";

// Keep a bounded number of interleaved streaming fields, not entire events or
// attachments. A cache miss always means the server sends a new full base.
const MAX_BASES = 8;
const MAX_BASE_LENGTH = 128 * 1024;
const MIN_PREFIX_LENGTH = 96;

// V8 can compare equal slices in bulk, even for long, non-ASCII responses.
export function extendsTextPrefix(text: string, prefix: string): boolean {
  return text.length >= prefix.length && text.slice(0, prefix.length) === prefix;
}

export function threadWireTextField(event: OrchestrationV2DomainEvent) {
  if (event.type === "message.updated" && event.payload.role === "assistant") {
    const payload = event.payload;
    if (event.threadId !== payload.threadId) return;
    return {
      key: JSON.stringify([event.threadId, payload.runId, "message", payload.id]),
      streaming: payload.streaming,
      text: payload.text,
      replace: (text: string) => ({ ...event, payload: { ...payload, text } }),
    };
  }
  if (event.type !== "turn-item.updated") return;
  const payload = event.payload;
  if (event.threadId !== payload.threadId) return;
  if (
    payload.type !== "assistant_message" &&
    payload.type !== "reasoning" &&
    payload.type !== "proposed_plan"
  )
    return;
  return {
    key: JSON.stringify([event.threadId, payload.runId, payload.type, payload.id]),
    streaming: payload.streaming && payload.status === "running",
    text: payload.type === "proposed_plan" ? payload.markdown : payload.text,
    replace: (text: string) => ({
      ...event,
      payload:
        payload.type === "proposed_plan" ? { ...payload, markdown: text } : { ...payload, text },
    }),
  };
}

type Field = NonNullable<ReturnType<typeof threadWireTextField>>;

function makeBases() {
  const bases = new Map<string, { sequence: number; text: string }>();
  function remember(field: Field, sequence: number, text: string) {
    bases.delete(field.key);
    if (!field.streaming || text.length > MAX_BASE_LENGTH) return;
    if (bases.size >= MAX_BASES) {
      const first = bases.keys().next();
      if (!first.done) bases.delete(first.value);
    }
    bases.set(field.key, { sequence, text });
  }
  return { bases, remember };
}

/** Allocate per subscriber, after coalescing and wire projection. */
export function makeThreadWireEncoder() {
  const { bases, remember } = makeBases();
  return (item: OrchestrationV2ThreadStreamItem): OrchestrationV2ThreadWireItem => {
    if (item.kind !== "event") {
      if (item.kind !== "unknown-event") bases.clear();
      return item;
    }
    const field = threadWireTextField(item.event);
    if (!field) return item;
    const base = bases.get(field.key);
    remember(field, item.sequence, field.text);
    if (
      !base ||
      !field.streaming ||
      item.sequence <= base.sequence ||
      base.text.length < MIN_PREFIX_LENGTH ||
      base.text.length >= field.text.length ||
      !extendsTextPrefix(field.text, base.text)
    )
      return item;
    return {
      kind: "text-delta",
      sequence: item.sequence,
      baseSequence: base.sequence,
      baseLength: base.text.length,
      event: field.replace(field.text.slice(base.text.length)),
    };
  };
}

/** A null result requires a new authoritative snapshot. Do not advance the cursor. */
export function makeThreadWireDecoder() {
  const { bases, remember } = makeBases();
  return (item: OrchestrationV2ThreadWireItem): OrchestrationV2ThreadStreamItem | null => {
    if (item.kind !== "event" && item.kind !== "text-delta") {
      if (item.kind !== "unknown-event") bases.clear();
      return item;
    }
    const field = threadWireTextField(item.event);
    if (item.kind === "event") {
      if (field) remember(field, item.sequence, field.text);
      return item;
    }
    if (!field?.streaming || field.text.length === 0) return null;
    const base = bases.get(field.key);
    if (
      !base ||
      base.sequence !== item.baseSequence ||
      base.text.length !== item.baseLength ||
      item.sequence <= item.baseSequence
    )
      return null;
    const text = base.text + field.text;
    remember(field, item.sequence, text);
    return { kind: "event", sequence: item.sequence, event: field.replace(text) };
  };
}
