# Glossary

> For maintainers. Using T3 Code? See [docs/user](../user/).

This is a living glossary for Test Rig. It explains what common terms mean in this codebase.
Some source links describe retained V1 internals. The current app uses the
[V2 orchestrator](../../apps/server/src/orchestration-v2/Orchestrator.ts); legacy
contracts and events do not imply that excluded operations remain available.

## Table of contents

- [Project and workspace](#project-and-workspace)
- [Thread timeline](#thread-timeline)
- [Orchestration](#orchestration)
- [Provider runtime](#provider-runtime)
- [Checkpointing](#checkpointing)
- [Browser](#browser)

## Concepts

### Project and workspace

#### Project

The top-level workspace record in the app. In [the orchestration contracts][1], a project has a `workspaceRoot` and a title. It does not contain threads: `OrchestrationProject` and `OrchestrationThread` are separate arrays on the read model, and a project can have zero threads. See [workspace-layout.md][2].

#### Workspace root

The root filesystem path for a project. In [the orchestration model][1], it is the base directory for branches and optional worktrees. See [workspace-layout.md][2].

#### Worktree

A Git worktree used as an isolated workspace for a thread. If a thread has a `worktreePath` in [the contracts][1], it runs there instead of in the main working tree. Git operations live behind the VCS driver contract in `apps/server/src/vcs/VcsDriver.ts`, implemented by [GitVcsDriverCore.ts][3].

#### Added folder

A folder outside a project's workspace root that the user added to the project (`addedFolders`,
stored as the real path approved). Agents are granted it as an extra writable root. Repositories
inside the workspace root are discovered on disk instead and never stored. See
[WorkspaceFolders.ts](../../apps/server/src/workspace/WorkspaceFolders.ts).

#### Task folder

The folder a worktree thread works in when its project covers other repositories: a mirror of the
project with a worktree of each chosen repository, described by a `.t3-task-folder.json` record at
its root. See [TaskFolders.ts](../../apps/server/src/workspace/TaskFolders.ts).

#### Managed worktree folder

A folder whose worktrees Test Rig may remove: `ServerConfig.worktreesDir`, the `worktreesDirectory` setting, and every folder in `previousWorktreesDirectories` (server-maintained when the setting changes). Resolved by `managedWorktreesDirectories` in [worktreesDirectory.ts][25]. A worktree dev home only manages its own `worktreesDir`, because its seeded data can point at real worktrees.

#### Storage cleanup

The server service in [storageCleanup.ts][26] that removes managed worktrees by rule (`storageCleanup` settings, overridable per project through `worktreeCleanup`), deletes expired browser artifacts and rotated logs, and publishes the last full run as a `StorageCleanupReport`. Quick passes (settlement events and every minute) evaluate the time-based worktree rules; hourly and **Delete now** passes add the Git-based rules (merged, unchanged) and file retention. It owns the per-thread `worktreeCleanup` status (`pending` / `retained`) shown in the sidebar and composer. It replaces the earlier `WorktreeCleanup` service; the legacy `autoRemoveSettledWorktrees: false` setting is folded into `storageCleanup.worktreeSettledAfterDays: null` when settings load. Deleting a thread does not remove its worktree, so `worktreeOnDelete` is accepted but ignored.

#### Workspace area

A keyboard focus stop in the web client, marked with `workspaceAreaProps(name, order, label)`
from `apps/web/src/lib/workspaceFocus.ts`. F6 (`workspace.focusNext` / `workspace.focusPrevious`)
cycles the visible areas by `order` and restores each area's last focused control. Current
orders: sidebar 0, conversation / home / pull-requests 1, composer 2, details 3, panel 4,
terminal 5.

### Thread timeline

#### Thread

The main durable unit of conversation and workspace history. In [the orchestration contracts][1], a thread holds messages, activities, checkpoints, and session-related state. See [projector.ts][4].

#### Captain

An optional coordinating role on an ordinary thread. A captain can start workers or
manage existing conversations. A moved thread saves its previous lineage in
`takenOver` until it returns. See [Captains](../user/captains.md).

#### Side chat

A fork marked with `lineage.sideChat`, shown only in its parent's right panel and thread details.
It has its own conversation and runtime but shares the checkout. Its first turn receives the
parent's context (native fork or portable summary) plus a digest of parent activity since the fork
point. Closing an unused one deletes it; deleting the parent deletes it. See
[side-chat-tools.md](./side-chat-tools.md).

#### Thread opens

Per-thread open history that ranks command palette search: a decaying open count and up to
three recent palette queries that picked the thread ("picks"). Clients send it on
`thread.visit` with `opened` (and `searchQuery` for a pick); the server records it with
`recordThreadOpen` in `packages/shared/src/paletteSearch.ts`, timed by its own clock.

#### Turn

A single user-to-assistant work cycle inside a thread. It starts with user input and ends when the session leaves `running` status, which [projector.ts][4] treats as the authoritative completion signal (`settledTurnStateForSessionStatus`). Checkpoint and diff work may settle afterward without changing when the turn ended. See [the contracts][1] and [ProviderRuntimeIngestion.ts][5].

#### Activity

A user-visible log item attached to a thread. In [the contracts][1], activities cover important non-message events like approvals, tool actions, and failures. They are projected into thread state in [projector.ts][4].

### Orchestration

Orchestration is the server-side domain layer that turns runtime activity into stable app state. The main entry point is [OrchestrationEngine.ts][7], with core logic in [decider.ts][8] and [projector.ts][4].

#### Aggregate

The domain object a command or event belongs to. In [the contracts][1], that is usually `project` or `thread`. See [decider.ts][8].

#### Command

A typed request to change domain state. In [the contracts][1], commands are validated in [commandInvariants.ts][9] and turned into events by [decider.ts][8].
Examples include `thread.create`, `thread.turn.start`, and `thread.turn.interrupt` in the retained V1 contract.

#### Domain Event

A persisted fact that something already happened. In [the contracts][1], events are the source of truth, and [projector.ts][4] shows how they are applied.
Examples include `thread.created`, `thread.message-sent`, and `thread.turn-diff-completed`.

#### Decider

The pure orchestration logic that turns commands plus current state into events. The core implementation is in [decider.ts][8], with preconditions in [commandInvariants.ts][9].

#### Projection

A read-optimized view derived from events. See [projector.ts][4], [ProjectionPipeline.ts][11], and [ProjectionSnapshotQuery.ts][10].

#### Projector

The logic that applies domain events to the read model or projection tables. See [projector.ts][4] and [ProjectionPipeline.ts][11].

#### Read model

The current materialized view of orchestration state. In [the contracts][1], it holds projects, threads, messages, activities, checkpoints, and session state. See [ProjectionSnapshotQuery.ts][10] and [OrchestrationEngine.ts][7].

#### Reactor

A side-effecting service that handles follow-up work after events or runtime signals. Examples include [CheckpointReactor.ts][6], [ProviderCommandReactor.ts][12], and [ProviderRuntimeIngestion.ts][5].

#### Receipt

A typed signal emitted when an async milestone completes, such as `checkpoint.baseline.captured`, `checkpoint.diff.finalized`, or `turn.processing.quiesced`. Receipts are a test-only mechanism: the production `RuntimeReceiptBusLive` publish is a no-op and only the test layer is PubSub-backed. Do not build production behavior on them. See [RuntimeReceiptBus.ts][13] and [CheckpointReactor.ts][6].

#### Quiesced

"Quiesced" means a turn has gone quiet and stable: follow-up work such as [CheckpointReactor.ts][6] has settled. It appears in [the receipt schema][13], so in practice it is something tests wait on rather than a production signal.

### Provider runtime

The live backend agent implementation and its event stream. The main service is [ProviderService.ts][14], the adapter contract is [ProviderAdapter.ts][15], and the overview is in [providers.md][16].

#### Provider

The backend agent runtime that actually performs work. Two drivers ship built in: Codex and Claude. See [ProviderService.ts][14], [ProviderAdapter.ts][15], and [CodexAdapter.ts][17] as a representative adapter.

#### Session

The live provider-backed runtime attached to a thread. Session shape is in [the orchestration contracts][1], and lifecycle is managed in [ProviderService.ts][14].

#### Runtime mode

The safety/access mode for a thread or session. [The contracts][1] define four values: `approval-required`, `auto-accept-edits`, `auto`, and `full-access`. See [permission modes][18].

#### Interaction mode

The agent interaction style for a thread. In [the contracts][1], the values are `default` and `plan`.

#### Assistant delivery mode

Controls how assistant text reaches the thread timeline. In [the contracts][1], `streaming` updates incrementally and `buffered` accumulates text. Buffered delivery is not held until the turn completes: it spills once accumulated text would exceed 24,000 characters, and flushes at approval and user-input boundaries. See [ProviderRuntimeIngestion.ts][5].

#### Background work and awaited work

Work a provider keeps running after a turn ends, listed in a provider thread's `pendingBackgroundTasks`: subagents, background commands, monitors, and pull request watches. Work is _awaited_ when the agent will resume from it. Subagents, pull request watches, and background tasks the provider cannot name always are; a command or monitor is only when the agent marks it with `t3_background_wait`. Only awaited work holds a thread in Working, delays its completion alert, and blocks automatic settlement. A dev server left running is unawaited. See `backgroundWorkHoldsCompletion` in `packages/shared/src/orchestrationV2PendingBackgroundWork.ts`.

#### Snapshot

A point-in-time view of state. The word is used in multiple layers, including orchestration, provider, and checkpointing. See [ProjectionSnapshotQuery.ts][10], [ProviderAdapter.ts][15], and [CheckpointStore.ts][19].

### Checkpointing

Checkpointing captures workspace state over time so the app can diff turns. Conversation rewind and checkpoint-based file restoration are unsupported; fork from an earlier response to explore another direction. The main pieces are [CheckpointStore.ts][19], [CheckpointDiffQuery.ts][20], and [CheckpointReactor.ts][6].

#### Checkpoint

A saved snapshot of a thread workspace at a particular turn. In practice it is a hidden Git ref in [CheckpointStore.ts][19] plus a projected summary from [ProjectionCheckpoints.ts][21]. Capture and lifecycle work happen in [CheckpointReactor.ts][6].

#### Checkpoint ref

The durable identifier for a filesystem checkpoint, stored as a Git ref. It is typed in [the contracts][1], constructed in [Utils.ts][22], and used by [CheckpointStore.ts][19].

#### Checkpoint baseline

The starting checkpoint for diffing a thread timeline. This flow is surfaced through [RuntimeReceiptBus.ts][13], coordinated in [CheckpointReactor.ts][6], and supported by [Utils.ts][22].

#### Checkpoint diff

The patch difference between two checkpoints. Query logic lives in [CheckpointDiffQuery.ts][20], diff parsing lives in [Diffs.ts][23], and finalization is coordinated by [CheckpointReactor.ts][6].

#### Turn diff

The file patch and changed-file summary for one turn. It is usually computed in [CheckpointDiffQuery.ts][20], represented in [the contracts][1], and recorded into thread state by [projector.ts][4].

### Browser

#### Server browser

The server-side owner of every browser tab and the only engine for agent browser automation, in `apps/server/src/preview/ServerBrowser.ts`. It drives pages with Playwright: either a tab in its own headless Chromium, or a desktop-rendered tab reached through the desktop browser host.

#### Desktop browser host

The desktop side of a server-owned tab, in `apps/desktop/src/preview/DesktopBrowserHost.ts`. The desktop renders the page in a `<webview>` and shares that webview's debugger with the server over bootstrap fds 6 and 7. `CdpRelay.ts` presents the relay to Playwright as one browser page. The server end is `apps/server/src/preview/DesktopBrowserChannel.ts`.

#### Headless tab

A server-owned tab that no desktop renders, marked `headless` on its preview snapshot. Every client streams it from the server.

## Practical Shortcuts

- If you see `requested`, think "intent recorded".
- If you see `completed`, think "result applied".
- If you see `receipt`, think "async milestone signal, for tests".
- If you see `checkpoint`, think "workspace snapshot for diffs".
- If you see `quiesced`, think "all relevant follow-up work has gone idle".

## Related Docs

- [Architecture overview][24]
- [Provider architecture][16]
- [Permission modes][18]
- [Workspace layout][2]

[1]: ../../packages/contracts/src/orchestration.ts
[2]: ./workspace-layout.md
[3]: ../../apps/server/src/vcs/GitVcsDriverCore.ts
[4]: ../../apps/server/src/orchestration/projector.ts
[5]: ../../apps/server/src/orchestration/Layers/ProviderRuntimeIngestion.ts
[6]: ../../apps/server/src/orchestration/Layers/CheckpointReactor.ts
[7]: ../../apps/server/src/orchestration/Layers/OrchestrationEngine.ts
[8]: ../../apps/server/src/orchestration/decider.ts
[9]: ../../apps/server/src/orchestration/commandInvariants.ts
[10]: ../../apps/server/src/orchestration/Layers/ProjectionSnapshotQuery.ts
[11]: ../../apps/server/src/orchestration/Layers/ProjectionPipeline.ts
[12]: ../../apps/server/src/orchestration/Layers/ProviderCommandReactor.ts
[13]: ../../apps/server/src/orchestration/Services/RuntimeReceiptBus.ts
[14]: ../../apps/server/src/provider/Layers/ProviderService.ts
[15]: ../../apps/server/src/provider/Services/ProviderAdapter.ts
[16]: ./providers.md
[17]: ../../apps/server/src/provider/Layers/CodexAdapter.ts
[18]: ../user/permission-modes.md
[19]: ../../apps/server/src/checkpointing/CheckpointStore.ts
[20]: ../../apps/server/src/checkpointing/CheckpointDiffQuery.ts
[21]: ../../apps/server/src/persistence/Services/ProjectionCheckpoints.ts
[22]: ../../apps/server/src/checkpointing/Utils.ts
[23]: ../../apps/server/src/checkpointing/Diffs.ts
[24]: ./overview.md
[25]: ../../apps/server/src/worktreesDirectory.ts
[26]: ../../apps/server/src/storageCleanup.ts
