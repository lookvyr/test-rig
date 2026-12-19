import * as Effect from "effect/Effect";
import * as Migrator from "effect/unstable/sql/Migrator";
import { migrationEntries } from "./Migrations.ts";
import prerequisites from "./Migrations/040_ForkV2Prerequisites.ts";
import v2 from "./Migrations/041_OrchestrationV2.ts";
import indexes from "./Migrations/042_V2ProjectionIndexes.ts";
import nightlyDependencies from "./Migrations/043_NightlyV2Dependencies.ts";
import threadSnapshotIndexes from "./Migrations/044_ThreadSnapshotWindowIndexes.ts";
import dropUnusedV1Projections from "./Migrations/045_DropUnusedV1Projections.ts";
import threadMessageSearch from "./Migrations/046_ThreadMessageSearch.ts";
import activeTurnItemIndexes from "./Migrations/047_ActiveTurnItemIndexes.ts";
import scheduledTaskFreshSession from "./Migrations/048_ScheduledTaskFreshSession.ts";
import projectAddedFolders from "./Migrations/049_ProjectAddedFolders.ts";
import pendingSettleScripts from "./Migrations/050_PendingSettleScripts.ts";
import threadGroupIndex from "./Migrations/051_ThreadGroupIndex.ts";
import runRestartContinuationIndex from "./Migrations/220_RunRestartContinuationIndex.ts";
import backgroundWorkIndexes from "./Migrations/230_BackgroundWorkIndexes.ts";
import scheduledTaskDelivery from "./Migrations/250_ScheduledTaskDelivery.ts";
import threadNotificationIndex from "./Migrations/251_ThreadNotificationIndex.ts";
import projectOrganization from "./Migrations/270_ProjectOrganization.ts";
// V1 retains its historical ledger. Only the snapshot-backed V2 layer runs these entries.
export const runV2Migrations = Effect.fn("runV2Migrations")(function* () {
  return yield* Migrator.make({})({
    loader: Migrator.fromRecord(
      Object.fromEntries([
        ...migrationEntries.map(([id, name, migration]) => [`${id}_${name}`, migration]),
        ["40_ForkV2Prerequisites", prerequisites],
        ["41_OrchestrationV2", v2],
        ["42_V2ProjectionIndexes", indexes],
        ["43_NightlyV2Dependencies", nightlyDependencies],
        ["44_ThreadSnapshotWindowIndexes", threadSnapshotIndexes],
        ["45_DropUnusedV1Projections", dropUnusedV1Projections],
        ["46_ThreadMessageSearch", threadMessageSearch],
        ["47_ActiveTurnItemIndexes", activeTurnItemIndexes],
        ["48_ScheduledTaskFreshSession", scheduledTaskFreshSession],
        ["49_ProjectAddedFolders", projectAddedFolders],
        ["50_PendingSettleScripts", pendingSettleScripts],
        ["51_ThreadGroupIndex", threadGroupIndex],
        ["220_RunRestartContinuationIndex", runRestartContinuationIndex],
        ["230_BackgroundWorkIndexes", backgroundWorkIndexes],
        ["250_ScheduledTaskDelivery", scheduledTaskDelivery],
        ["251_ThreadNotificationIndex", threadNotificationIndex],
        ["270_ProjectOrganization", projectOrganization],
      ]),
    ),
  });
});
