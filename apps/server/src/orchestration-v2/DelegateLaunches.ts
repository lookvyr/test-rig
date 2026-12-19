import type {
  OrchestrationV2StoredEvent,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

const OBSERVATION_MS = 30_000;
const BACKOFF_MS = 2_000;
const MAX_RECOVERY_WINDOW = 24;
const pressureCodes = new Set([
  "serverOverloaded",
  "429",
  "api_error_529",
  "overloaded",
  "rate_limit",
]);

type Failure = Extract<OrchestrationV2TurnItem, { type: "error" }>;
interface Pressure {
  limit: number;
  reducedAt: number;
  blockedUntil: number;
  nextAt: number;
}

interface Sample {
  readonly instanceId: ProviderInstanceId;
  readonly launchedAt: number;
  acceptedAt?: number;
  timedRetry?: number;
}

/**
 * Admission is decided before a durable claim. A refused launch stays pending
 * without spending an attempt, holding a worker lease or blocking another
 * provider. Accepted turns are samples for late overload signals, not permits
 * held for the lifetime of a parent waiting on its own delegates.
 */
export function makeDelegateLaunches() {
  const starts = new Map<string, RunId>();
  const samples = new Map<RunId, Sample>();
  const pressure = new Map<ProviderInstanceId, Pressure>();
  const parents = new Map<ThreadId, number>();
  let capacity = Number.POSITIVE_INFINITY;

  function credit(sample: Sample) {
    const state = pressure.get(sample.instanceId);
    if (state && sample.launchedAt >= state.blockedUntil) {
      if (++state.limit >= MAX_RECOVERY_WINDOW) pressure.delete(sample.instanceId);
    }
  }

  function expire(now: number) {
    for (const [id, sample] of samples) {
      if (sample.acceptedAt !== undefined && sample.acceptedAt + OBSERVATION_MS <= now) {
        samples.delete(id);
        credit(sample);
      }
    }
    for (const [id, at] of parents) if (at + OBSERVATION_MS <= now) parents.delete(id);
  }

  function policy(now: number, workers?: number) {
    if (workers !== undefined) capacity = Math.max(1, workers);
    expire(now);
    const blocked: ProviderInstanceId[] = [];
    let nextAt = Number.POSITIVE_INFINITY;
    for (const [id, state] of pressure) {
      const recent = Array.from(samples.values()).filter((row) => row.instanceId === id);
      let due = Math.max(state.blockedUntil, state.nextAt);
      if (recent.length >= state.limit) {
        const endings = recent
          .map((row) => (row.acceptedAt === undefined ? Infinity : row.acceptedAt + OBSERVATION_MS))
          .sort((a, b) => a - b);
        due = Math.max(due, endings[recent.length - state.limit] ?? Infinity);
      }
      if (due > now) {
        blocked.push(id);
        nextAt = Math.min(nextAt, due);
      }
    }
    // Keep the healthy worker budget. During backoff leave a slot for
    // foreground work, even when other providers have a burst queued.
    const saturated = starts.size >= (blocked.length === 0 ? capacity : Math.max(1, capacity - 1));
    return {
      blocked,
      saturated,
      nextAt: starts.size >= capacity ? Infinity : nextAt,
      parents: [...parents.keys()],
    };
  }

  function launch(
    effectId: string,
    runId: RunId,
    provider: ProviderInstanceId,
    parent: ThreadId,
    now: number,
  ) {
    starts.set(effectId, runId);
    samples.set(runId, { instanceId: provider, launchedAt: now });
    // The oldest grant wins after any parent that has not had a turn yet.
    parents.delete(parent);
    parents.set(parent, now);
    const state = pressure.get(provider);
    if (state) state.nextAt = now + Math.ceil(BACKOFF_MS / state.limit);
  }

  function release(effectId: string, acceptedAt?: number) {
    const id = starts.get(effectId);
    if (id === undefined) return false;
    starts.delete(effectId);
    const row = samples.get(id);
    if (acceptedAt === undefined) samples.delete(id);
    else if (row) row.acceptedAt = acceptedAt;
    return true;
  }

  function observeFailure(instanceId: ProviderInstanceId, item: Failure) {
    if (item.status !== "failed" && !(item.status === "running" && item.retry)) return false;
    const { failure } = item;
    if (
      failure.class !== "usage_limit" &&
      !pressureCodes.has(failure.code ?? "") &&
      !/\b(?:HTTP(?: status)?[: ]+429|429 Too Many Requests|rate limit exceeded)\b/i.test(
        failure.message,
      )
    )
      return false;
    const now = DateTime.toEpochMillis(item.updatedAt);
    expire(now);
    const sample = item.runId === null ? undefined : samples.get(item.runId);
    const reset = failure.resetAt == null ? 0 : Date.parse(failure.resetAt);
    let until = reset > now ? reset : now + BACKOFF_MS;
    if (item.retry?.retryDelayMs != null) {
      if (item.status === "running") {
        until = Math.max(reset, now + item.retry.retryDelayMs);
        if (sample) sample.timedRetry = item.retry.attempt;
      } else if (sample?.timedRetry === item.retry.attempt) {
        // A terminal error may repeat the previous retry frame.
        until = Math.max(reset, now);
      }
    }
    const current = pressure.get(instanceId);
    const recent = Array.from(samples.values()).filter(
      (row) => row.instanceId === instanceId,
    ).length;
    const reduce = !current || now - current.reducedAt >= OBSERVATION_MS;
    const blockedUntil = Math.max(current?.blockedUntil ?? 0, until);
    const previous = current?.limit ?? MAX_RECOVERY_WINDOW;
    pressure.set(instanceId, {
      limit: reduce ? Math.max(1, Math.min(previous - 1, recent - 2)) : previous,
      reducedAt: reduce ? now : (current?.reducedAt ?? now),
      blockedUntil,
      nextAt: Math.max(blockedUntil, current?.nextAt ?? 0),
    });
    return true;
  }

  function observe(events: ReadonlyArray<OrchestrationV2StoredEvent>) {
    let changed = false;
    // A batch may put run.updated before its error. Read pressure first.
    for (const { event } of events) {
      if (event.type !== "turn-item.updated" || event.payload.type !== "error") continue;
      const id =
        event.providerInstanceId ??
        (event.payload.runId === null ? undefined : samples.get(event.payload.runId)?.instanceId);
      if (id !== undefined && observeFailure(id, event.payload)) changed = true;
    }
    for (const { event } of events) {
      if (
        event.type !== "run.updated" ||
        !["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(
          event.payload.status,
        )
      )
        continue;
      const sample = samples.get(event.payload.id);
      if (!sample) continue;
      samples.delete(event.payload.id);
      const state = pressure.get(sample.instanceId);
      if (!state) continue;
      changed = true;
      if (event.payload.status === "completed") credit(sample);
    }
    return changed;
  }
  return { policy, launch, release, observe };
}
