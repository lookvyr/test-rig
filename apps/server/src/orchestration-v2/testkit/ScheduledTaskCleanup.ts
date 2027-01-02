import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";

/** Orchestration-only tests do not launch the scheduler. */
export const cleanupSchedulesTest = Layer.mock(ScheduledTaskService)({
  deleteForThread: () => Effect.void,
});
