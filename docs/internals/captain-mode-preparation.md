# Captain mode preparation

This intake covers ordinary threads and delegated tasks. It leaves Captain,
its tools and the ability to move existing threads for the feature port.

The comparison started at Test Rig `c194d31379`. The reference is the
[common base](https://github.com/pingdotgg/t3code/tree/6cadd6aeecf0a98843c777144a0c96f13f7c4ad4)
of [upstream PR 67294](https://github.com/pingdotgg/t3code/pull/67294) at
[96a48f2c94](https://github.com/pingdotgg/t3code/tree/96a48f2c94717031e0bf63f903262e187891014a).
Compare the eventual merge and its parents again. Use the local behavior in
[the fork boundary](../../FORK.md) when the implementations differ.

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

## Shared services for the port

The local [PR watch service](../../apps/server/src/pullRequest/PullRequestWatchService.ts)
owns start and stop ordering for each thread and PR. Pass it the effect that
resolves the authorized caller and target. This lets it order calls before a
slow lookup can let an earlier start undo a later stop. It checks ownership,
reads the baseline, dispatches under the caller's limits and reports the
saved state. The [MCP handler](../../apps/server/src/mcp/toolkits/pullRequests/handlers.ts)
parses input and tells the agent what to do next. Ordinary delegates still
report PRs to their parent. Update the service and tool discovery together
when the server can identify adopted workers.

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

## Decisions for the feature port

1. Bring promotion, demotion, launch, assignment, return and cleanup together
   behind Labs. Keep return and demotion available after disabling the flag.
   Allow Claude and Codex Captains. Keep Copilot opt-in. Test the effective
   tool list at launch, resume, compaction and provider change, including
   inherited CLI servers and hooks. Codex can still offer native subagents.
   Use upstream instructions for that limitation and verify the other limits.
2. Follow the [coordinator tool list](https://github.com/pingdotgg/t3code/blob/96a48f2c94717031e0bf63f903262e187891014a/apps/server/src/mcp/captainTools.ts).
   Delegate implementation and PR operations. Keep the user conversation
   concise with inspectable activity, durable replies and visible pending
   sends. Surface human decisions, secrets, sign-ins and approvals immediately.
   The [short delay](https://github.com/pingdotgg/t3code/blob/96a48f2c94717031e0bf63f903262e187891014a/packages/client-runtime/src/state/captain.ts#L276-L360)
   applies only while the Captain appears to be answering an ordinary question.
3. A newly delegated child inherits its parent’s permissions by default.
   Test Rig allows an Auto parent to request Full access explicitly. Retain
   the existing Auto and Full access choices for spawned work. A follow-up
   can start a new turn on the same child. It does not promote the child.
4. Allow user-directed moves across projects on one local server. A clear
   instruction is sufficient. Ask about ambiguous targets. Preserve undo.
   Continue clearly authorized unfinished work while respecting Stop,
   previous holds and unanswered decisions. Keep the worker’s project,
   permissions, Jira scope, PR links, history, schedules and worktree.
5. An existing user thread retains its watches and can start and stop them
   while managed. Check the tool list and direct dispatch after adoption,
   restart and return. New delegates report the PR URL, head, checks and
   reviews to the parent. Avoid duplicate watches. Verify that return,
   demotion, deletion and archive preserve original threads and descendants.
6. Cover menus, slash commands, palette, drag, undo, status, worker model,
   direct messages, Stop and Stop all in web and desktop. Preserve issue and
   PR links per thread. The [worker panel](https://github.com/pingdotgg/t3code/blob/96a48f2c94717031e0bf63f903262e187891014a/apps/web/src/components/chat/CaptainThreadsPanel.tsx#L479-L535)
   shows worker details and open PRs. There is no combined Jira board.

## Verification when the feature lands

Replay the [upstream Captain stories](https://github.com/pingdotgg/t3code/blob/96a48f2c94717031e0bf63f903262e187891014a/apps/server/stories/Captain.story.ts)
against local contracts. Race reassignment with delivery, Stop, restart,
archive, project removal and pending human input from two clients. Test
a moved Jira-linked worker with its own active PR watch and a new delegate
reporting a different PR. Run separate signed-in Claude and Codex sessions.
Check live GitHub subscription availability and cleanup, a head change during
approval, and a separately verified deployment of the actual merged commit.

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
