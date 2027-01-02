import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

export function makeWorktreeLease() {
  const leases = new Map<string, { semaphore: Semaphore.Semaphore; users: number }>();

  /** Serializes checkout removal with provider startup and terminal access to that checkout. */
  return <A, E, R>(cwd: string, effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const lease = leases.get(cwd) ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 };
      leases.set(cwd, lease);
      lease.users++;
      return lease.semaphore.withPermit(effect).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            lease.users--;
            if (lease.users === 0) leases.delete(cwd);
          }),
        ),
      );
    });
}

export const withWorktreeLease = makeWorktreeLease();
