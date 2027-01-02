# Captains and the local preparation work

[Captains](../user/captains.md) build on the coordination, delivery and watch
services prepared in Test Rig. The original comparison started at Test Rig
`c194d31379` and the [common base](https://github.com/pingdotgg/t3code/tree/6cadd6aeecf0a98843c777144a0c96f13f7c4ad4)
of [upstream PR 67294](https://github.com/pingdotgg/t3code/pull/67294).
The [port record](upstream-ports.md#captains) lists the merged changes.
[The fork boundary](../../FORK.md) applies throughout.

## What ordinary threads can use now

- **Tools and instructions.** Reject unknown fields before a tool acts,
  including nested targets. Keep valid option maps and supported encoded
  inputs. Replaying accepted delegation returns the same handle across
  catalog changes. Reusing a message key with different content fails.
  Advertise only applicable instructions, check the caller again when the
  tool runs and refresh credentials when a provider session changes.
- **Worker ownership.** Resolve Stop against current work on the server.
  An idle parent can still own active children. A targeted Stop for an old
  run cannot interrupt its replacement. Preserve siblings and independent
  forks, dismiss canceled requests and suppress stale result delivery.
  Serialize competing lifecycle changes and reconcile delivery with the
  current run and session across a restart, a steer or a scheduled turn.
  Retain history and attachments visible through nested forks when deleting
  their ancestors. Release them when the last dependent fork goes away.
- **Provider sessions.** Reconcile provider configuration on launch and
  resume, retain instructions through compaction and prevent a native goal
  from competing with a pending worker or PR wake. Preserve real approval
  requests in Auto. Order native continuations within each thread. When a
  tool call arrives ahead of its run, recheck the caller and its credentials
  after activation. When Codex records a mid-turn prompt, close the partial
  reply before processing the new answer. Preserve independent asynchronous
  messages. A provider denial is distinct from a pending approval.
  See [blocked actions](../user/delegated-agents.md#when-auto-blocks-a-child).
- **History and requests.** Keep successful user-facing tool messages in
  history, search, Find and handoffs. Use the asking worker’s identity
  for questions and approvals even outside the loaded page. An answer to an
  ordinary question can start a new turn when its native callback is gone.
  Expire lost secret requests and approvals. Migration 057 backfills output
  flags and adds indexes for delegated-task reads.
- **PR watches.** The default `checks` watch can stop holding a thread in
  Working while continuing to monitor. `merged` holds it until the PR ends
  or monitoring stops. Migration 058 preserves the old behavior for existing
  watches. A saved Test Rig watch without a baseline, head or timer starts
  its missing-checks timer on its first readable commit. Confirm a passing
  summary against fresh details. Order starts against stops, guard queued
  notices by watch and revision, and keep comment progress separate from CI
  progress. Distinguish held, missing, retried and incomplete checks.
  Keep GitHub review and readiness notices and recheck before merging.
  See [watch behavior](../user/pull-requests.md#watching-a-pull-request).
- **GitHub reads.** Share GitHub.com event subscriptions by account and PR.
  A hint requests a fresh read. Use only the existing GitHub credential,
  directly against GitHub, while hosting is enabled. Continue periodic
  reads when streams fail or are unavailable, including on Enterprise.
  Keep the per-project authorization check. Initial tool responses can
  omit finished runs and collapsed bot reports. Cursors recover details.
  GitHub’s review decision and historical reviews are separate signals.
  Upstream’s explicit list of current approvers is supplied by GitLab.

These changes use the existing provider SDKs, Effect and database history.
Keep the local integration switches, one-time approvals for GitHub and Jira
writes, and local diagnostics. Exclude cross-machine orchestration, Connect,
new cloud sign-ins, relays and external telemetry.

## Shared services

The local [PR watch service](../../apps/server/src/pullRequest/PullRequestWatchService.ts)
owns start and stop ordering for each thread and PR. Pass it the effect that
resolves the authorized caller and target. This lets it order calls before a
slow lookup can let an earlier start undo a later stop. It checks ownership,
reads the baseline, dispatches under the caller's limits and reports the
saved state. The [MCP handler](../../apps/server/src/mcp/toolkits/pullRequests/handlers.ts)
parses input and tells the agent what to do next. Ordinary delegates still
report PRs to their parent. The tool list and direct calls distinguish a
delegated task from an existing thread the user moved to a captain.

Each MCP handler declares its access through
[McpToolAccess](../../apps/server/src/mcp/McpToolAccess.ts). Register the
toolkit together with its checked handlers. For tools that both read and
write, select the rule from the actual action. Wait for any pending provider
wake before taking the thread lock and recheck ownership inside it. Preserve
the separate GitHub and Jira write approvals.

The [registration test](../../apps/server/src/mcp/toolkits/worktree/registration.test.ts)
checks the tools the server actually advertises, their activity labels and
direct calls with restricted credentials. The [provider tests](../../apps/server/src/provider/AgentContextBudget.test.ts)
measure the built-in instructions for Claude, Codex and Copilot. Review
changes to the [context baseline](../../apps/server/src/provider/agentContextBudget.json)
when adding tools or instructions. The byte counts exclude user content,
additional MCP servers and workspace-specific prompts.

## How Captains work in Test Rig

- **Scope.** The Labs setting enables new captains and moves on one server.
  A browser connected to that server uses the same controls as the desktop
  renderer. Projects can differ. Credentials and commands stay on that
  server. Switching off the setting leaves existing captains, removal and
  demotion available.
- **Role.** A role change checks for work it could disrupt, detaches the
  previous provider configuration and preserves the conversation. The
  [captain brief](../../apps/server/src/orchestration-v2/captain.ts) tells the
  provider to coordinate and delegate. The server checks the
  [tool list](../../apps/server/src/mcp/captainTools.ts) at discovery and
  dispatch. Codex uses a read-only sandbox and may still offer native
  subagents. Claude gets the supplied MCP tools. Opt-in Copilot disables
  repository hooks, config discovery and skills. Workers keep normal
  provider tools, project access and the existing Auto and Full access rules.
- **Ownership.** A move records the thread's original lineage in `takenOver`.
  Permission mode, project, checkout, Jira links and PR watch ownership stay
  with it. Direct workers watch their own PRs. A watch can keep a result
  pending until checks finish, a merge arrives or someone stops the watch.
  Undo and removal restore original lineage. Demotion returns moved threads
  and keeps tasks the parent started. Deleting a captain deletes all attached
  descendants, including moved families in other projects. The same cascade
  applies when deleting the captain’s project. Archive retains the relationship.
  Settling and archiving end team watches.
- **Settlement.** A worker the captain started can settle after delivery
  when it has no remaining work. A moved conversation follows ordinary
  settlement rules. Captains are exempt from automatic settlement. Worktree
  cleanup is optional and can inherit a settled parent’s eligibility for
  idle workers. A follow-up recreates a missing managed checkout and runs
  project setup. Synchronous setup must succeed before the agent starts.
- **Delivery.** Workers report to their current parent. A captain has a
  chance to handle an ordinary question before the client surfaces it.
  Approvals, secrets and user-only requests bypass that delay. The
  [reply reactor](../../apps/server/src/orchestration-v2/CaptainReplyReactor.ts)
  combines moves, steers early messages once a turn can accept them, and
  asks once for a missing reply. Routine reports leave a settled captain
  settled. A new reply or request for the user brings it back. Manual
  settlement preserves ongoing turns, queued work and restart recovery,
  declines live requests and skips worktree settle scripts. A thread that
  finishes work while away counts as a new assignment on return. Provider
  cleanup checks each worker's attachment under that worker's lock so a
  shared Codex session keeps delivering its results.

## Checking changes

Exercise promotion, group moves, undo, worker input, Stop all, settlement,
return and deletion across two projects. Include a captain sharing a Codex
process with an active worker and a worker with a different provider.
Compare the compact conversation with Activity and verify the original
thread is searchable after return. Check tool discovery and direct calls,
including Jira and PR watches, after ownership changes. Keep live provider
checks in a separate home with disposable projects.

## Evidence from the preparation pass

The isolated web client used the real server, SQLite and MCP tools. Scripted
tests covered approvals, denials and GitHub events. Separate signed-in Codex
and Claude sessions exercised delegation in both directions, inherited Auto,
explicit Full access, Stop, manual permission changes and a pending worker
question across a server restart. A message sent by Claude survived a switch
to Codex. Both messages survived reload and were searchable.

Two threads watched the same live GitHub PR with different durations. The
account lacked access to GitHub's optional event stream. Fallback reads
reported the existing conflict. Stopping one watch left the other active.
Live push delivery, provider circuit breakers, Jira writes, merges, deployments
and the desktop shell remain unverified.
