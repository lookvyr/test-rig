# Selected upstream ports

## Captains

Adapted [Captains](https://github.com/pingdotgg/t3code/pull/67294)
for projects on a single Test Rig server, with the
[Capy credit](https://github.com/pingdotgg/t3code/pull/71044),
[group moves and undo](https://github.com/pingdotgg/t3code/pull/71072),
[stable sidebar order](https://github.com/pingdotgg/t3code/pull/71104),
[startup message delivery](https://github.com/pingdotgg/t3code/pull/71123)
and [settlement behavior](https://github.com/pingdotgg/t3code/pull/71162).
The port preserves local permissions, Jira and historical forks. Direct
workers monitor their own PRs. The [linked machine extension](https://github.com/pingdotgg/t3code/pull/71131)
depends on server linking and peer claims, which Test Rig omits.

Follow-ups include [working captains](https://github.com/pingdotgg/t3code/pull/71290),
[returning workers](https://github.com/pingdotgg/t3code/pull/71300),
[PR updates behind queued work](https://github.com/pingdotgg/t3code/pull/71167),
[nested worker visibility](https://github.com/pingdotgg/t3code/pull/71614),
[stable folds](https://github.com/pingdotgg/t3code/pull/71699),
[screen reader turn announcements](https://github.com/pingdotgg/t3code/pull/71743),
[failure times](https://github.com/pingdotgg/t3code/pull/71395),
[steered background work](https://github.com/pingdotgg/t3code/pull/71854),
[refused follow-ups](https://github.com/pingdotgg/t3code/pull/71878),
[scratch delegation](https://github.com/pingdotgg/t3code/pull/71893),
[recovery after worker deletion](https://github.com/pingdotgg/t3code/pull/71918)
and [deduplicating comments after restarting a PR watch](https://github.com/pingdotgg/t3code/pull/71930).
The captain’s status line tracks the active run because Test Rig’s timeline
hides the captain’s internal work. Only the most detailed announcement level
reads individual steps.
[Reports after usage limits](https://github.com/pingdotgg/t3code/pull/71266)
already reach idle captains here, so a regression test covers that case.
[Suggested replies](https://github.com/pingdotgg/t3code/pull/71353) depend
on a separate prompt suggestion service absent from Test Rig.
The [captain details card](https://github.com/pingdotgg/t3code/pull/67294)
replaces the workspace panel while coordinating. A worker opens beside the
captain, with files and diffs scoped to the worker’s checkout. The shared
request card shows questions and approvals above the composer. The roster
keeps Test Rig’s broader search and batch undo. The system brief describes
one server, with local project selection, mid-turn updates and worker-owned
PR watches. A worker can stay open after a merge without dropping its PR
link. A finished worker can settle after delivering its result. Worktree
cleanup now defaults to retaining settled checkouts and honors saved settings.

See [using Captains](../user/captains.md) and
[ownership and delivery](captain-mode-preparation.md#how-captains-work-in-test-rig).

## Nightly 7137

Adapted five changes from [nightly 7137](https://github.com/pingdotgg/t3code/releases/tag/v0.1.19-nightly.20270101.7137).

- [Retired Workflow waits](https://github.com/pingdotgg/t3code/pull/68958)
  and [trigger recovery](https://github.com/pingdotgg/t3code/pull/68959)
  isolate unavailable definitions during a sweep. Startup retains schedule
  and issue cursors when a definition cannot load. A successful reload
  still prunes triggers the author removed. After a restart, a timed wait
  or durable sleep resumes work once provider recovery has finished.
- [Fast-forward pulls](https://github.com/pingdotgg/t3code/pull/70736)
  add Git's `--no-overwrite-ignore` for manual and automatic pulls. The
  command preserves branch merge options without changing repository config.
- [Streaming text](https://github.com/pingdotgg/t3code/pull/68853) uses the
  existing bounded event sink and coalescer. Verify the prefix before sizing
  the appended JSON string, count split surrogate pairs once, and serialize
  each envelope separately. The wire format and ACK limits are unchanged.
- [Fork context](https://github.com/pingdotgg/t3code/pull/70529) resolves the
  inherited runs from the source run ordinal at each ancestor. The covering
  index skips later payloads. Stored markers and runless imports still pass
  through the existing visibility rules for historical forks.
- [Cross-project delegation](https://github.com/pingdotgg/t3code/pull/70330)
  accepts `target.projectId` on the same server. Receipt replay precedes
  destination checks. The child keeps its parent for questions, cancellation
  and results, and uses its own project for workspace preparation. Project
  removal and delegation into that project share a lock. Removal follows
  nested children across project boundaries and leaves independent forks alone.
  Test Rig keeps its local permission, Jira and PR watch policies. See
  [delegated agents](../user/delegated-agents.md).

## GitHub default repository

Adapted [the initial default selection](https://github.com/pingdotgg/t3code/commit/3126806749f82b60a2e5dfab7ed6ccbf390e324d)
and [parent repository matching](https://github.com/pingdotgg/t3code/commit/56e58a9866528e11119da38e450676947fae6b40)
from nightly 6978. The project resolver follows a single `gh repo set-default`
selection. A named parent must have a fetch remote on the same host. Missing
or conflicting selections retain the existing remote order. Workflow checks
still require the URL to belong to the selected project repository.

Test Rig reads the local Git configuration only when several fetch remotes
can change the result. The resolver clears inherited Git repository selectors
for its probes and keeps its existing cache and refresh behavior.

## Workflows

Ported from [nightly 6978](https://github.com/pingdotgg/t3code/tree/aeb0d6df6cba49907edc7dab83446dcfb1b85174/apps/server/src/workflows)
on top of the [prerequisites](#workflows-prerequisites). See the
[user guide](../user/workflows.md) and the [authoring skill](../../skills/test-rig-workflows/SKILL.md).

- Kept upstream's Effect engine, replay and step journals, TypeScript loader,
  scheduling, queueing, inbox, editor, agent pane and CLI protocol. Migration
  `059_Workflows` creates the final tables in the existing V2 database.
  The Labs switch starts or suspends the runtime within the owning server.
- The V2 launch adapter uses stable message IDs to recover a turn that was
  dispatched before the step could record its thread. Only an active matching
  step can adopt an interrupted turn. New step threads carry server-assigned
  lineage. Continuing an ordinary thread leaves it visible. A user fork clears
  the workflow origin. Client commands cannot claim that origin. Compact
  snapshots keep 25 recent workflow threads independently of the settled
  shelf, plus live, pinned, snoozed and needed ancestor rows. Older agent
  transcripts load from the thread family. Idle compaction skips step threads.
- The dashboard shares the existing web and desktop environment connections.
  Read and operation scopes cover runs. Terminal access protects source and
  enablement. The local CLI uses short-lived, workflow-only sessions at
  `/mcp/workflows`. The thread MCP catalog remains separate. Webhooks go
  directly to the environment HTTP server at a secret path.
- The forge adapter shares GitHub and Jira services with Test Rig. A trusted
  workflow can write directly. The agent tool path still checks confirmations.
  A built-in write claims its position and request fingerprint atomically in
  each step. An inner retry of the same request reuses the saved outcome.
  A definite refusal releases that request for normal step error handling.
  If a reply is lost, the run holds for inspection before a manual retry.
  Cancellation cleanup uses negative positions in the same journal, checks
  for identical requests already sent by normal cleanup and records warnings
  when it skips an unconfirmed mutation.
  `humanOnly` questions reject programmatic signals and withdrawal, including
  signals buffered before a question opens.
- No T3 Connect, linked-machine execution, other issue trackers or Git hosts,
  new provider harnesses, account service or telemetry. GitHub Copilot remains
  independently opt-in. Workflow files are executable Node code with the
  server owner's access.

## Workflows prerequisites

Based on [nightly 6978](https://github.com/pingdotgg/t3code/tree/aeb0d6df6cba49907edc7dab83446dcfb1b85174).

- Followed the [stable Effect migration](https://github.com/pingdotgg/t3code/pull/16138)
  and [4.2 upgrade](https://github.com/pingdotgg/t3code/pull/47767). Test Rig keeps
  the browser and Bun clients and its existing contract imports. Server and shared
  code now use one Node SQLite driver with per-execution integer and row modes.
- Adapted [server ownership](https://github.com/pingdotgg/t3code/blob/aeb0d6df6cba49907edc7dab83446dcfb1b85174/apps/server/src/serverOwnership.ts)
  for local servers and offline migrations. The server holds the lock from before
  database initialization until shutdown. CLI clients can still attach to it.
- Ported [restart-aware interruption](https://github.com/pingdotgg/t3code/pull/46465)
  with the [dispatch lock check](https://github.com/pingdotgg/t3code/pull/65324).
  Only server callers targeting a specific run can follow its continuation.
  The ordinary Stop action retains Test Rig's descendant and watch handling.
- Adapted recovery for [unsent prompts](https://github.com/pingdotgg/t3code/pull/60406),
  [worktree setup](https://github.com/pingdotgg/t3code/pull/63090) and
  [first messages](https://github.com/pingdotgg/t3code/pull/65465). The composer
  can retry the saved launch after interrupted setup. Test Rig already preserves
  [typed answers across restarts](https://github.com/pingdotgg/t3code/pull/66995).
  Added [cycle checks](https://github.com/pingdotgg/t3code/pull/61444) for output schemas.
- Shared the upstream [schedule calculation](https://github.com/pingdotgg/t3code/blob/aeb0d6df6cba49907edc7dab83446dcfb1b85174/apps/server/src/scheduledTasks/Schedule.ts)
  and [directory replacement watcher](https://github.com/pingdotgg/t3code/blob/aeb0d6df6cba49907edc7dab83446dcfb1b85174/apps/server/src/watchDirectoryReplacements.ts).
  Scheduled tasks keep their own delivery path. No cloud, relay or SSH services
  are required.

## Captain prerequisites

[Captain preparation](captain-mode-preparation.md) records the changes to
delegation and watches that preceded the feature.

Adapted the common base's
[PR watch service](https://github.com/pingdotgg/t3code/blob/6cadd6aeecf0a98843c777144a0c96f13f7c4ad4/apps/server/src/pullRequest/PullRequestWatchService.ts)
and [MCP access declarations](https://github.com/pingdotgg/t3code/blob/6cadd6aeecf0a98843c777144a0c96f13f7c4ad4/apps/server/src/mcp/McpToolAccess.ts)
to local thread ownership and provider sessions. Keep the Test Rig Auto
and Full access rules and omit linked-environment forwarding. Use the
[action input](https://github.com/pingdotgg/t3code/blob/6cadd6aeecf0a98843c777144a0c96f13f7c4ad4/packages/client-runtime/src/work-log/presentation.ts#L1093-L1097)
to distinguish reads from edits in grouped activity.

## Native fork recovery

Adapted [#27729](https://github.com/pingdotgg/t3code/commit/c3e5bfc027176c17c7d16e0d758eed120656e7b9).
After the last native fork attempt fails, the turn worker uses the same saved
history as a cross-provider fork. It records the handoff, transfer resolution
and notice with the transition to running so stopping a turn during recovery
leaves the fork pending.

Test Rig also lets Copilot fork an open parent without resuming it. For an
earlier reply the adapter reads the persisted journal and stops the copy
before the next root turn. Resuming a session still checks for another writer.

## Jira Cloud issue tracking

Adapted from T3 Code [nightly 6803](https://github.com/pingdotgg/t3code/tree/5c6524073417bfa8456eb7e0cd3c0f6e41f031fd/packages/issue-tracker-jira/src/server)
and its Issues, project settings and thread surfaces. The Atlassian Document
Format converter, its tests and the Jira icon come from upstream. Test Rig
checks the Markdown round trip before offering edits to rich text. Fields
with unsupported content or lossy formatting stay read-only.
See [Jira Cloud](../user/jira.md) for setup.

- The environment owns one server secret containing accounts and project
  bindings. The configuration stream projects public account metadata and
  bindings. Reconnecting or changing a mapping replaces its binding ID so
  an old editor or approval cannot silently target a new credential or field.
- The Jira service checks the environment flag and project on use. Its
  server-side REST adapter validates the tenant and issue key. Write paths
  recheck the issue ID, update time, permissions and transition options.
  Recent writes use Jira's [search reconciliation](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/)
  to keep immediately refreshed lists consistent.
- The existing issue link command persists a thread's link and title.
  Thread shells carry that metadata through both projection paths. Status
  checks batch up to 100 active tickets across connected projects. Discussion
  and ticket bodies stay out of shell snapshots.
- The native issue toolkit shares GitHub tool names. The project opt-in
  gates Jira operations at invocation even when a provider cached the tool
  list. Native Jira writes use the local one-time approval path. Agents
  discover the saved links on demand.
- Test Rig adds a per-Jira-project text field mapping, parent and related
  issue navigation and separate environment and agent controls. This port
  excludes the experimental workflow platform and automatic transitions.

## Codex delegated thread archiving

Adapts [#34829](https://github.com/pingdotgg/t3code/pull/34829). At idle cleanup
or graceful shutdown, Codex archives completed app-owned children whose results
reached their parents. Continuing restores the native thread. Forking restores
it for the fork request and archives the idle source again afterward.

## November 5 nightly intake

This batch adapts local-core changes through T3 Code `v0.1.8-nightly.20261105.4234`.

- Parents can respond to a delegated child's approval in the child's environment. A child question can reach a busy parent when its provider supports steering without interrupting tools. [Parent approvals](https://github.com/pingdotgg/t3code/pull/28516), [environment routing](https://github.com/pingdotgg/t3code/pull/28592), [busy-parent delivery](https://github.com/pingdotgg/t3code/pull/29909).
- Run preparation reads the target run and message. Sidebar snapshots select eligible threads before building their summaries, and shell updates read changed threads in batches. A new migration indexes active turn items. Startup also skips the project and thread reads that previously fed a disabled analytics event. [Run lookup](https://github.com/pingdotgg/t3code/pull/27105), [shell snapshots](https://github.com/pingdotgg/t3code/pull/27106), [batched updates](https://github.com/pingdotgg/t3code/pull/29101), [recovery indexes](https://github.com/pingdotgg/t3code/pull/27099).
- Test Rig serializes commits with branch switches in the same checkout. GitHub refresh runs in the background after turn completion. [Checkout races](https://github.com/pingdotgg/t3code/pull/24473), [GitHub refresh](https://github.com/pingdotgg/t3code/pull/28431).
- Tool updates reuse unchanged timeline entries. Work rows cache repeated checks, and the composer serializes each immutable draft document once. [Timeline](https://github.com/pingdotgg/t3code/pull/26727), [work rows](https://github.com/pingdotgg/t3code/pull/29971), [composer](https://github.com/pingdotgg/t3code/pull/26720).
- Codex shadow homes share thread-writer locks. Existing shadow lock directories require an explicit move after stopping Codex. Claude subprocesses drop inherited host session markers and Electron's Node-mode flag before applying the instance's explicit settings. [Codex locks](https://github.com/pingdotgg/t3code/pull/26286), [Claude sessions](https://github.com/pingdotgg/t3code/pull/29169), [Electron environment](https://github.com/pingdotgg/t3code/pull/29413).
- Thread updates carry at most 200 files per checkpoint plus aggregate totals. The full diff reads the complete checkpoint. Client subscriptions can resume on a new session after a stream defect. Browser tabs release their resources after failed setup or first navigation. [Checkpoint payloads](https://github.com/pingdotgg/t3code/pull/27110), [stream recovery](https://github.com/pingdotgg/t3code/pull/31071), [failed setup](https://github.com/pingdotgg/t3code/pull/29885), [failed navigation](https://github.com/pingdotgg/t3code/pull/29865).

In a local synthetic SQLite database with 1,500 active threads and 15,000 completed items, both sidebar implementations returned the same 125 thread summaries with both omission options enabled. Over 25 alternating warm runs per implementation, median snapshot time fell from 24.1 ms to 7.9 ms. This comparison measures the store and snapshot loader. It excludes project enrichment, transport and rendering.

## November 2 thread Servers list

Completes [#22542](https://github.com/pingdotgg/t3code/pull/22542). The October 31 browser
port already brought its server half: agent attribution through `TEST_RIG_THREAD_ID`,
`trackAgent`, `preview.stopLocalServer`, and Stop in the browser's empty state. This adds
upstream's `ThreadServersPanel` to the thread details card and makes `useThreadDiscoveredPorts`
include servers the thread's agent started. Adapted: opening uses `orchestration:operate` and
Stop uses `terminal:operate` through `useEnvironmentScope`, since Test Rig has no client RPC
permission atoms. Upstream's `localServerStop` capability is not added; a Windows host answers
Stop with the existing `unsupported` error, as the browser's list already does. The card's
measurement key includes the server count, so the section appearing resizes it.

## October 31 server-owned browser

Brings Test Rig's browser to nightly `v0.1.6-nightly.20261031.3977`. The October 7
port took only the server-side half of
[#15328](https://github.com/pingdotgg/t3code/pull/15328): headless Chromium as a
fallback automation host behind desktop renderer hosts. This port completes it.
The server owns every tab and is the only automation engine. The desktop shares
each `<webview>`'s debugger with the server through `DesktopBrowserHost` and
`CdpRelay` over bootstrap fds 6 and 7, and the server's Playwright drives it.
Renderer automation hosts, the desktop's injected Playwright runtime, and
`PreviewKeyboard` are removed, along with the `previewAutomation.*`,
`preview.navigate`, and `preview.refresh` RPCs. About 180 upstream browser PRs
since the October 3 baseline arrive with the taken files. These include
reattaching a dropped debugger, bounding oversized CDP events, isolating tabs for
threads that share a provider session, queued-action deadlines, sign-in and
captcha fixes, file pickers, downloads, and owned-listener port discovery with
**Stop** ([#16687](https://github.com/pingdotgg/t3code/pull/16687),
[#27893](https://github.com/pingdotgg/t3code/pull/27893),
[#22542](https://github.com/pingdotgg/t3code/pull/22542)).

Kept or adapted for Test Rig:

- **Shared control.** Upstream's take/release control is not ported.
  `SessionControl` orders human and agent work without an exclusive owner. Human
  input (except hovers) expires the agent's refs. Agents wait for viewer
  navigations outside the queue. File pickers, downloads, and popups go to the
  operating viewer whose input ran most recently.
- **Agent tools.** Click, type, press, scroll, hover, select, drag, and upload
  merge into `preview_act`
  ([#25423](https://github.com/pingdotgg/t3code/pull/25423)). `preview_close` is
  dropped for `t3_preview_close`. `preview_type_secret` stays separate for
  private secret cards. Upstream's tool-icon status probe is not ported.
- **Partitions.** Browser partition names keep the Test Rig prefixes and the
  original UTF-8 digest, so saved profile logins survive. A regression test pins
  them.
- **Shortcuts.** The renderer publishes the user's keybindings for forwarded
  commands (`setForwardedShortcuts`). The desktop replays a matching chord in the
  app window instead of upstream's per-command menu action, so existing handlers
  and `when` clauses apply. Settings (`mod+,`) is forwarded as its menu action.
- **Search.** Upstream's search engine choice is ported with Google, Test Rig's
  earlier engine, as the default. Test Rig keeps its own address-bar parser.
- **Reveals.** `ServerBrowserSessions` presents reveals unless the open panel
  already shows the tab: the floating player only for tabs this desktop renders
  itself, since it cannot show a streamed tab; otherwise the panel. Upstream
  skips any tab with a panel tab, even when the panel is closed. `preview_open` without `open` leaves the choice to
  the client, as upstream now does, and unrevealed agent tabs stay out of the
  panel until revealed.
- **Visibility.** Desktop-rendered tabs have no stream viewers, so the desktop
  reports the server tabs it shows (`preview.reportShownTabs`, per connection)
  and the server counts them as visible. `preview_open` waits briefly (1.5 s at
  most) after a reveal for a client to show the tab, so its `visible` describes
  the shown tab. Upstream reports these tabs as hidden.
- **Scopes and identity.** `preview:operate` maps to `orchestration:operate`.
  Environment variables, the AppArmor profile, and setup commands use `TEST_RIG`
  and `test-rig`.
- **Toolchain.** The desktop stays on Electron 41. `ClipboardItem` and
  `colorSpace` capture options are replaced. Two upstream components were
  rewritten slightly so the Babel React Compiler 1.0 compiles them; uncompiled,
  the server-browser stream reconnected on every render.

Excluded: macOS passkeys, browser cookie import, renderer-history telemetry, the
agent-scope launcher for `t3 service protect`, device/simulator surfaces,
upstream's recent-URL and favicon stores, and the side-chat right-panel refactors
that taken upstream web files assume. Desktop favicon capture still runs and
reaches tab state.

## October 16 browser media

The browser recording transfer and retention flow is adapted from nightly
`v0.1.1-nightly.20261016.3218`, commit
[`e58a4857130a93cc58b45dd6ebee14cf08df04ec`](https://github.com/pingdotgg/t3code/commit/e58a4857130a93cc58b45dd6ebee14cf08df04ec).
Completed recordings are transferred to the owning environment and promoted from
pending uploads to retained thread files before the tool returns their paths.
The port preserves Test Rig's screenshot Markdown output and adds matching
recording Markdown guidance.

Direct video URL embeds also follow nightly's behavior through Test Rig's shared
media resolver. Intrinsic video sizing, shared screenshot previews, visible media
actions, and discoverable desktop capture controls are Test Rig improvements
using its existing player, expanded viewer, and asset access APIs.

## October 7 pretrial batch

Selected against upstream `14fe0158ed`, adapted to Orchestrator V2 on Test Rig's
`codex/orchestration-v2` branch. Each item received an independent Astra review.

| Upstream change                                          | Retained scope                                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [#14595](https://github.com/pingdotgg/t3code/pull/14595) | Preserve composer caret on refocus and file-chip insertion.                                            |
| [#11500](https://github.com/pingdotgg/t3code/pull/11500) | Keep partial workspace search results when scans time out.                                             |
| [#16878](https://github.com/pingdotgg/t3code/pull/16878) | Keep active child cards visible after the parent finishes.                                             |
| [#16260](https://github.com/pingdotgg/t3code/pull/16260) | Serialize shared Codex initialization.                                                                 |
| [#15571](https://github.com/pingdotgg/t3code/pull/15571) | Clean up interrupted provider startup and credential ownership.                                        |
| [#16917](https://github.com/pingdotgg/t3code/pull/16917) | Unload idle Codex threads while retaining the shared runtime.                                          |
| [#16486](https://github.com/pingdotgg/t3code/pull/16486) | Preserve late Claude native-child frames and terminal tool states.                                     |
| [#16897](https://github.com/pingdotgg/t3code/pull/16897) | Fresh Claude prompt UUIDs and completed-without-start handling.                                        |
| [#15834](https://github.com/pingdotgg/t3code/pull/15834) | Protect hidden nonignored untracked files during worktree removal. Ignored files still permit removal. |
| [#16771](https://github.com/pingdotgg/t3code/pull/16771) | Bound large untracked-file indexing during status refresh.                                             |
| [#15666](https://github.com/pingdotgg/t3code/pull/15666) | Passive sidebar subscriptions retain local status without remote polling leases.                       |
| [#15266](https://github.com/pingdotgg/t3code/pull/15266) | Virtualize palette results and debounce search-derived filtering.                                      |
| [#16652](https://github.com/pingdotgg/t3code/pull/16652) | Strip unused image bodies before persistence and serve retained images outside chat projections.       |

The image port includes the minimal signed-image serving dependency from
[#16199](https://github.com/pingdotgg/t3code/pull/16199), using the existing asset
route and wire projector. Codex MCP results retain image content alongside
structured metadata. It does not introduce a separate detail-fetch architecture.

See [verification evidence and limits](pretrial-batch-2026-10-07.md).

## Earlier selected ports

These changes were selected from T3 Code nightly
`v0.0.39-nightly.20260904.1278` and adapted to Test Rig's existing implementation.

| Upstream change                                                                                     | Test Rig scope                                                                                                              |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [#8630](https://github.com/pingdotgg/t3code/pull/8630)                                              | Avoid saving confirmed file contents again when closing an editor.                                                          |
| [#9197](https://github.com/pingdotgg/t3code/pull/9197)                                              | Transfer composer contents when a draft becomes a canonical thread.                                                         |
| [#8605](https://github.com/pingdotgg/t3code/pull/8605)                                              | Buffer incomplete Codex input lines as fragments.                                                                           |
| [#3902](https://github.com/pingdotgg/t3code/pull/3902)                                              | Allow five minutes for worktree removal, preserving existing error handling.                                                |
| [#9644](https://github.com/pingdotgg/t3code/pull/9644)                                              | Restore a single ready stash entry with the existing stash shortcut.                                                        |
| [#9658](https://github.com/pingdotgg/t3code/pull/9658)                                              | Show unsent-content markers in both sidebar layouts and sidebar search.                                                     |
| [Pin shortcut](https://github.com/pingdotgg/t3code/commit/4c51b4c9b6a85d96a22e0df41d5cfd2d8fc9901d) | Toggle pinning through existing thread actions and capability checks.                                                       |
| [#8089](https://github.com/pingdotgg/t3code/pull/8089)                                              | Settle or restore the active thread from the keyboard.                                                                      |
| [#9363](https://github.com/pingdotgg/t3code/pull/9363)                                              | Close the active right-panel tab with the close shortcut.                                                                   |
| [#2403](https://github.com/pingdotgg/t3code/pull/2403)                                              | Copy repository-relative diff paths using the existing clipboard hook.                                                      |
| [#8804](https://github.com/pingdotgg/t3code/pull/8804)                                              | Include local instruction files only in repository-conventions writing mode, preserving separate custom instruction fields. |
| [#8751](https://github.com/pingdotgg/t3code/pull/8751)                                              | Allow a local worktree base when origin has no matching branch.                                                             |

Test Rig also removes the built-in PR description section headings. Explicit writing
instructions and enabled repository templates still determine the body structure.

Batch 3 adapts [#8968](https://github.com/pingdotgg/t3code/pull/8968) to preserve
file-tree paths and stable diff identities across refreshes, and
[#7490](https://github.com/pingdotgg/t3code/pull/7490) to reload the selected text
file from the Files refresh button. Both workspace panels also refresh on the
active thread's completed-turn projection, including interrupted or failed turns.
The editable file surface preserves its visible line when refreshed contents reset
the renderer's line-height measurements.

[#9125](https://github.com/pingdotgg/t3code/pull/9125) retries cached missing PRs
after turns through the existing status broadcaster. Remote cache writes are
serialized per workspace; known PRs, lookup failure backoff, background policy,
and hosting-integration switches remain effective. Local remote-tracking refs
identify branches pushed under their own name while still tracking the default
branch. Saved-branch PR lookup and automatic pulling are outside this port.

[#9068](https://github.com/pingdotgg/t3code/pull/9068) retains the Electron debugger
object for each browser-preview control session, preventing garbage collection
from detaching active control and allowing cleanup after its webview is destroyed.
The regression test uses Test Rig's existing tab-close lifecycle.

[#8889](https://github.com/pingdotgg/t3code/pull/8889) adds an expand/collapse-all
control to the Files tree using its existing model and native directory handles.

[#10670](https://github.com/pingdotgg/t3code/pull/10670) shares the desktop native
context menu with embedded browser tabs and targets the clicked contents and
frame. A later Test Rig change routes desktop popup links into new integrated
browser tabs; the original context-menu port did not include that behavior.

[#10501](https://github.com/pingdotgg/t3code/pull/10501) adapts browser snapshots
for agent use. Since the November 11 catch-up below, the bounding follows
upstream's current `boundSnapshotMetadata`. `save=true` writes a PNG under the
environment's `browser-artifacts` directory and returns `screenshotPath` and
`screenshotMarkdown`. Test Rig displays those saved screenshots through its
existing signed asset API, scoped to generated PNG names and the connected
message environment. `preview_evaluate` returns an object containing `value` so
arrays, scalars, objects, and null are valid MCP structured results.

### November 11 browser tool catch-up

The server-owned browser port moved element refs into the ARIA tree, which the
older #10501 layer dropped, so `preview_snapshot` returned no refs. This catch-up
ports the agent-facing browser changes upstream made through November 10:
snapshot bounding (20 KB, tree passed through, page text kept beside large trees
[#33745](https://github.com/pingdotgg/t3code/pull/33745), emoji-safe cuts
[#29600](https://github.com/pingdotgg/t3code/pull/29600)), screenshots off by
default, full-resolution saved screenshots
([#28255](https://github.com/pingdotgg/t3code/pull/28255)), `preview_open`
`target` ([#28027](https://github.com/pingdotgg/t3code/pull/28027)), top-level
await and by-value results in `preview_evaluate`
([#31925](https://github.com/pingdotgg/t3code/pull/31925),
[#22948](https://github.com/pingdotgg/t3code/pull/22948)), click timeouts that
name the target ([#23489](https://github.com/pingdotgg/t3code/pull/23489)),
invalid URL and locator guidance
([#23396](https://github.com/pingdotgg/t3code/pull/23396)), ambiguous selectors
([#34205](https://github.com/pingdotgg/t3code/pull/34205)), no `data:` URL echo
([#22302](https://github.com/pingdotgg/t3code/pull/22302)), and upstream's
shorter browser instructions and tool descriptions.

Test Rig differs from upstream here:

- **Compact tree.** `AriaTree.compactAriaTree` keeps controls with refs,
  headings, grouping containers, and the text beside unnamed controls; it drops
  prose (already in `visibleText`), link URLs, structural refs, and
  `[cursor=pointer]`. `fullTree=true` returns the whole tree. Bounding boxes are
  not requested.
- **Logs.** Snapshots list console errors and warnings, failed or 4xx/5xx
  requests, and actions that did not succeed, each only once: a tab remembers
  what an earlier snapshot returned. Empty lists are left out.
- **Images.** With `includeImage=true` the result has no `structuredContent`,
  because Codex reads only `structuredContent` when present and drops the image.
- **Saved screenshots** return `url`, `screenshotPath`, and `screenshotMarkdown`
  only.
- `PreviewSnapshotBudget.test.ts` pins the size of a typical app snapshot and of
  the browser tool definitions.

Not ported: WebMCP page tools
([#26570](https://github.com/pingdotgg/t3code/pull/26570)); Test Rig has no page
tools. Desktop and panel browser fixes outside the agent tools stay for a later
browser port.

[#10689](https://github.com/pingdotgg/t3code/pull/10689) gives provider sessions a
full inactivity window after a turn settles. Cleanup uses the newer of the
runtime binding's last activity and the projected session timestamp, retaining
the active-turn guard. Tests drive sweep completion with a clock receipt.

[#4308](https://github.com/pingdotgg/t3code/pull/4308) adds the unbound `thread.stop`
command through the existing interrupt action. Settings lists commands without
default bindings. The main conversation shortcut yields while a side chat has
focus.

[#8531](https://github.com/pingdotgg/t3code/pull/8531) adds previous/next turn
controls to the existing minimap, preserving Test Rig's composer inset and
virtualized scrolling.

September 14 reliability batch:

- [#11324](https://github.com/pingdotgg/t3code/pull/11324) caches bounded image
  thumbnails for composer attachments, including annotated browser screenshots.
  Expanded previews and provider attachments retain their original images.
- [#10777](https://github.com/pingdotgg/t3code/pull/10777) releases consumed global
  event-replay pages with stream pagination, preserving ordering, limits, and
  repeatable reads without adding upstream's other replay services.
- [#11291](https://github.com/pingdotgg/t3code/pull/11291) makes the startup error
  screen's retry action invalidate router loaders after the backend recovers.
- [#7599](https://github.com/pingdotgg/t3code/pull/7599) bounds concurrent desktop
  backend shutdown to five seconds per instance so hung cleanup cannot block quit.

September 17 composer prototype:

- Adapted [#12160](https://github.com/pingdotgg/t3code/pull/12160) at
  `d359e94cabca4722029359c77d60cb6d13da1e59`: Tiptap replaces Lexical while
  keeping Markdown drafts, the composer handle, and Test Rig's file, skill,
  and terminal chips. The local document adapter extends the upstream inline
  parser and cursor mapping to headings, ordinary lists, quotes, and fenced code.
  Enter always submits; Shift-Enter continues blocks. Syntax coloring reuses
  the existing local highlighter. Upstream citations, generalized context records,
  and the rich/plain setting are not included. Links, tables, and task checkboxes
  remain literal. The code mark permits nested formatting, addressing the issue
  identified in [#12290](https://github.com/pingdotgg/t3code/pull/12290).

## Threads without a project

Adapted [#13612](https://github.com/pingdotgg/t3code/pull/13612): one lazily created
project rooted at the environment's scratch directory, with a separate folder
per thread carried in `worktreePath`. Contracts and authorization advertise
`projects.ensureScratch` only alongside `scratchWorkspaceRoot`. No database
migration or provider changes are needed.

Test Rig uses the first 24 hex characters of a hash of the complete thread ID for
short, stable folder names across retries, omits upstream's custom icon and mobile changes, and preserves existing
drafts when changing the unsent draft's project. Development verification needs
an explicit `--home-dir` outside a Git checkout.
