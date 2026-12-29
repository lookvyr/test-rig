import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import { migrationEntries, type RunMigrationsOptions } from "./Migrations.ts";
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
import runRestartContinuationIndex from "./Migrations/052_RunRestartContinuationIndex.ts";
import backgroundWorkIndexes from "./Migrations/053_BackgroundWorkIndexes.ts";
import scheduledTaskDelivery from "./Migrations/054_ScheduledTaskDelivery.ts";
import threadNotificationIndex from "./Migrations/055_ThreadNotificationIndex.ts";
import projectOrganization from "./Migrations/056_ProjectOrganization.ts";
import threadHistoryReads from "./Migrations/057_ThreadHistoryReads.ts";
import pullRequestWatches from "./Migrations/058_PullRequestWatches.ts";
import workflows from "./Migrations/059_Workflows.ts";

// V1 retains its historical ledger. Only the snapshot-backed V2 layer runs these entries.
const v2Entries = [
  ...migrationEntries.map(([id, name, migration]) => [`${id}_${name}`, migration] as const),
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
  ["052_RunRestartContinuationIndex", runRestartContinuationIndex],
  ["053_BackgroundWorkIndexes", backgroundWorkIndexes],
  ["054_ScheduledTaskDelivery", scheduledTaskDelivery],
  ["055_ThreadNotificationIndex", threadNotificationIndex],
  ["056_ProjectOrganization", projectOrganization],
  ["057_ThreadHistoryReads", threadHistoryReads],
  ["058_PullRequestWatches", pullRequestWatches],
  ["059_Workflows", workflows],
] as const;

export const V2_MIGRATION_HEAD = Math.max(...v2Entries.map(([key]) => Number.parseInt(key, 10)));

export const runV2Migrations = Effect.fn("runV2Migrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  const entries = v2Entries.filter(
    ([key]) =>
      toMigrationInclusive === undefined || Number.parseInt(key, 10) <= toMigrationInclusive,
  );
  return yield* Migrator.make({})({
    loader: Migrator.fromRecord(Object.fromEntries(entries)),
  });
});
