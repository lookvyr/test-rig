import * as Semaphore from "effect/Semaphore";

// Leave SQLite readers available to the UI while several agents inspect long histories.
const historyReads = Semaphore.makeUnsafe(2);
export const withHistoryRead = historyReads.withPermits(1);
