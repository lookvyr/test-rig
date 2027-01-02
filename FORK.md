# Test Rig Fork Boundary

## Product definition

Test Rig is a single-user, local-first desktop application that provides a UI
over approved coding harnesses: Codex, Claude Code, and optional GitHub Copilot. It removes
unneeded cloud services and providers while retaining enough of T3 Code's local
core to adopt, adapt, or learn from valuable upstream work selectively. Full
upstream parity is not a goal.

This document defines the stable product boundary. It is not a claim that every
exclusion has already been removed from the pinned baseline, and it is not a
work backlog. Linear owns actionable work and current status.

## Upstream baseline and relationship

Test Rig began from T3 Code release tag `v0.0.32`, commit
`239ef1c54df2f657912ccb5b8e25193d49d90417`, with its full history preserved.

For local agent development, match upstream behavior and implementation unless
a documented fork boundary or explicit product decision calls for a difference.
Include nearby prerequisites, tests and relevant refactors. Flag a possible
boundary conflict before crossing it, and call out proposed dependency upgrades.
Stable releases remain the usual intake points. Feature preparation may target
a specific upstream base commit before the feature merges.

For each cohesive upstream change, Test Rig may choose one of three paths:

- **Direct port:** apply the change substantially as upstream shipped it when
  its behavior and dependencies fit this boundary.
- **Adapted port:** preserve the useful behavior while changing its interfaces,
  dependencies, or presentation to fit Test Rig.
- **Independent implementation:** use upstream as a design reference, or do not
  use it, when a Test Rig-native solution is smaller or clearer.

Ports should include the relevant contracts, tests, and migrations rather than
only their visible UI. Historical migrations are preserved and are never
rewritten or renumbered. Bidirectional database compatibility with stock T3
Code is not a goal.

## Retained local product

The desktop application is the primary product surface. `apps/web` remains
because it is the desktop renderer. The loopback server remains an
authenticated local backend, not merely a UI helper: it owns threads,
orchestration, provider processes, terminals, filesystem access, Git workflows,
and project state.

Test Rig supports these executable providers:

- Codex
- Claude Code
- GitHub Copilot (disabled by default, Microsoft SDK with a locally installed CLI)

The local product also retains terminals, filesystem operations, Git workflows,
GitHub hosting integration, worktrees and checkpoints, project scripts,
permission-mode selection, browser and MCP integrations, local secrets, and
resource diagnostics. GitHub is the only supported hosting integration and is
enabled by default. GitLab, Azure DevOps, and Bitbucket integrations are excluded.
Disabling GitHub hosting must stop its discovery, authentication, enrichment, and operations.
The Copilot harness and GitHub hosting have independent switches and authentication.
Passive remote identity normalization and legacy link decoding remain to preserve
generic Git behavior and readable stored history. This integration boundary does
not restrict explicit generic Git operations against user-configured remotes.
Automatic Git remote refresh is retained so local repository status stays
current; it may contact remotes the user configured in Git independently of a
hosting integration toggle.
Jira Cloud is an optional issue tracker. It starts disabled independently of
GitHub. Enabling Jira allows manual issue management and validated thread
links for connected projects. Additional native agent operations require a
separate per-project opt-in. The Atlassian MCP configuration stays independent.

Workflows is an opt-in Labs feature on each server. Trusted local TypeScript
runs on the server that owns the definition. Directly paired clients may view
and manage it within their scopes. Incoming webhook URLs point to that server.
No hosted relay, linked execution environment or cloud identity is involved.
Enabling Workflows or editing definitions requires terminal-level access.
Approved provider harnesses, explicit Git actions, enabled hosting and issue
tracking integrations, browser/MCP tools, and other explicit user-directed
actions may use the network.

Steering is the default for interactive follow-up messages. The current composer
waits until steering is available before enabling Send. Queuing a follow-up for a
later turn is permitted as an optional behavior, and server support may remain;
exposing that option in the UI is deferred. As of October 30, 2026, this replaces
the earlier exclusion of interactive message queuing. Internal deferred work,
scheduled tasks, notifications, and delegated-result queues remain supported.

## Architecture to protect

Selective simplification must preserve these seams unless a later explicit
decision replaces them:

- The provider-driver abstraction and approved provider adapters.
- Effect/RPC contracts shared across process boundaries.
- Event-sourced orchestration, including provider-neutral command, event,
  projection, reactor, and receipt semantics.
- Provider-neutral checkpoint and worktree behavior.
- The client runtime shared by applicable clients.
- The desktop shell, web renderer, and local server process boundaries.
- Database history and migrations, including readable legacy rows and provider
  slugs that must fail closed when their provider is unavailable.
- Existing local secrets and authentication architecture, which also supports
  session signing, asset signing, and approved provider secrets.
- Generic local connection and authentication abstractions needed by the local
  product.

Complexity that is specific to a provider belongs at its adapter boundary. An
excluded system should be removed as a narrow vertical slice and verified
before another slice is removed; shared local infrastructure must not be
deleted merely because a cloud feature also consumes it.

## Excluded product edges

The following are outside Test Rig's product boundary:

- Desktop-managed SSH discovery, authentication prompts, remote server launch,
  package bootstrapping, and tunnel management. Direct pairing with a server the
  user starts remains supported, as do Git-over-SSH and the local WSL backend.
- Jujutsu discovery, executable integration, and selectable UI. Git is the only
  supported VCS; legacy `jj` configuration remains readable and fails closed.
- T3 Connect, including its server routes, lifecycle, UI, and packaging.
- Clerk account flows. Electron responsibilities currently coupled to Clerk,
  such as single-instance and second-instance handling, must remain locally
  owned when Clerk is removed.
- Managed relay and cloudflared infrastructure, mobile push, and Tailscale
  integration.
- OpenCode, Cursor, and Grok coding-harness providers. Exclusion applies to executable
  server registration and selectable UI, not merely visual hiding; unrelated
  editor integration is a separate concern.
- ACP provider integration and its runtime package. The implementation has been
  removed; it is not a dormant extension point.
- PostHog analytics and identity collection, and outbound OTLP export.
- Hosted/public web deployment and the mobile and marketing surfaces and build
  targets.
- Inherited CI, release, and publication automation, including GitHub Actions,
  npm publication, GitHub Releases, release notifications, and automated
  version commits. Package-backed server installation and self-update are also
  excluded from the source-only product.
- Usage/pricing UI and custom-gateway usage integration.
- Upstream desktop auto-update feeds.
- Conversation rewind, editing sent messages by truncating history, and restoring
  workspace files through chat checkpoints. Fork from an earlier response to
  explore a different direction; checkpoint capture and diffs remain available.

Automatic ancillary requests to PostHog, OTLP collectors, upstream desktop
update feeds, LiteLLM pricing tables, Google favicon services, and npm-registry
provider enrichment are hard-disabled. This does not prohibit user-triggered
provider maintenance or other explicit network actions through retained local
capabilities. Local NDJSON observability and local resource diagnostics remain.

An exclusion must be enforced at the owning server, process, or packaging
boundary. Missing configuration or hidden UI is not sufficient when a route,
lifecycle, executable provider, or outbound client remains reachable.

## Orchestration permissions

Auto and Full access are peers for orchestration. Either can launch, steer
and control the other's threads and scheduled tasks. Live callers in either
mode outside Plan may make the app changes allowed by the tool. This is the
November 23, 2026 decision in `4552661de`. Preserve it when porting upstream
permission checks.

New work defaults to Auto. Spawned threads, delegates and scheduled work use
Auto or Full access only. Manual modes may not spawn work. Provider restrictions
and review still apply. In particular, Claude in Auto pre-approves read-only
Test Rig tools and reviews writes through its classifier. Reading a delegated
result with `task_status` or `t3_thread_read` can acknowledge its notification.
Both calls stay pre-approved as reads. Children inherit the
parent's mode by default. An Auto denial or interrupted turn does not silently
promote a child to Full access. Keep the separate one-time confirmations for
agent tool writes to GitHub and Jira, including in Full access.

A trusted workflow definition can call its own issue and pull request functions
without a second prompt. These calls honor the GitHub switch and Jira's
connection, project and agent-operation settings. Use `ask` with
`humanOnly: true` and check the answer before a write that needs a person.
A timeout or any other choice must leave the write unexecuted. This exception
does not change the tools available to a workflow agent.

## Stop behavior

As of October 7, 2026, Stop follows upstream's cascading behavior: it stops the
conversation's app-owned delegated children recursively, ends their pull request
watches, and suppresses pending delegated-result wakeups. A child can also be
stopped directly from the Agents list; this stops its descendants without
stopping its parent or siblings. Independent historical forks remain independent.
This replaces the earlier nonrecursive Stop decision recorded in the V2 audits.
The server resolves current work for a conversation Stop, even when the
parent is idle. A Stop targeting a specific run must reject a stale run ID.

## Pull request watches

Direct workers of a captain own their pull request watches and report
the outcomes to the captain. The same rule applies to conversations moved
under it. Users can stop a worker's active watch. Only the worker can start
one while it belongs to a captain. Other delegated tasks report PRs to their
parent, which owns the watches. Settling or archiving a captain ends the
team's watches. Restoring the conversation leaves them off.

New watches default to `checks`. They can leave Working once checks finish
and still wake on later news. Use `merged` when responsible for merging or
waiting for a merge. Existing watches retain that behavior on upgrade.
Preserve approval-decision and merge-readiness notifications. Neither setting
authorizes a merge. GitHub.com watch subscriptions can use the project's
existing GitHub credentials directly with GitHub while hosting is enabled.
Keep polling available and do not add a relay or another sign-in.

## Independent identity and state

Test Rig's identity is independent of T3 Code:

- Product name: Test Rig
- Bundle/application ID: `com.lookvyr.testrig`
- Production state root: `~/.test-rig`
- State override: `TEST_RIG_HOME`
- URL schemes: `test-rig://` and `test-rig-dev://`

Test Rig must ignore ambient `T3CODE_HOME` and must not fall back to T3 legacy
paths. Its Electron profile, caches, logs, browser partitions, updater state,
database, worktrees, and runtime directories are Test Rig-specific so both
applications can run concurrently without collisions. Provider-owned Codex,
Claude Code, and Copilot authentication homes remain intentionally shared.

## Decision log

| Decision                             | Rationale                                                                                                                                                                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop-first and local-first        | The desktop workflow is the product; the web code is retained as its renderer and the authenticated loopback server owns the local core.                                                                                        |
| Three approved providers             | Codex and Claude Code remain enabled by default. Copilot is opt-in and uses its native SDK.                                                                                                                                     |
| Explicit source-control integrations | GitHub is the only supported hosting integration and is enabled by default. Other hosting integrations are removed. Generic Git, including automatic remote refresh, remains independent of hosting-provider integration state. |
| Remove cloud product edges           | A personally owned tool used with company repositories must not make data egress to unapproved services accidentally enableable.                                                                                                |
| Build and verify from source         | Local build, test, and desktop artifact commands remain; inherited CI and publication automation do not. Future automation will be purpose-built.                                                                               |
| Preserve architectural seams         | Contracts, orchestration, drivers, checkpoints, client runtime, migrations, and local auth make the local product coherent and keep valuable upstream work portable.                                                            |
| Selective upstream intake            | Direct, adapted, and independent implementations are all valid; product fit matters more than complete parity.                                                                                                                  |
| Independent state identity           | Test Rig and T3 Code must coexist without sharing application state, while provider-owned authentication remains reusable.                                                                                                      |

## Boundary smoke tests

Use the smallest focused checks appropriate to a changed vertical slice:

- [ ] The desktop shell starts with the local web renderer and a loopback-bound,
      authenticated server.
- [ ] A disposable repository can create and resume a thread, run terminal and
      filesystem operations, use Git and worktrees, capture checkpoint diffs,
      and fork from an earlier response.
- [ ] Codex and Claude Code can each be selected and complete a
      representative local turn with their existing provider-owned authentication.
- [ ] Copilot stays dormant until enabled. With a locally authenticated CLI it can
      discover models, run, stop, resume, and fork independently of GitHub hosting.
- [ ] OpenCode, Cursor, and Grok cannot be selected or executed through UI, RPC, persisted
      legacy configuration, or direct server requests; legacy data remains
      readable and fails closed.
- [ ] T3 Connect, Clerk account flows, relay/cloudflared, mobile push, and
      Tailscale have no reachable server lifecycle or route and no shipped client
      entry point.
- [ ] With automatic egress monitored or denied, startup and an idle session
      make no request to PostHog, OTLP, update feeds, LiteLLM pricing, Google
      favicons, or npm-registry enrichment.
- [ ] Local NDJSON observability, resource diagnostics, browser/MCP actions,
      explicit Git actions, enabled GitHub hosting integration, and approved
      provider networking still work; disabled hosting integrations make no
      discovery, authentication, enrichment, or operation request.
- [ ] `TEST_RIG_HOME` and `~/.test-rig` contain Test Rig state; ambient
      `T3CODE_HOME` is ignored; T3 Code and Test Rig can run concurrently without
      Electron, port, URL-scheme, database, worktree, cache, or log collisions.
- [ ] A database carrying historical migrations and excluded-provider rows
      upgrades without rewriting history or corrupting unavailable settings.
- [ ] Focused desktop, server, web-renderer, contract, and provider tests pass
      for the boundaries touched by the change.
- [ ] No inherited GitHub Actions workflow, npm/GitHub release publisher,
      package-backed service lifecycle, or self-update path is present;
      local source builds and desktop artifact generation still work.

## License and attribution

Test Rig is derived from T3 Code, which is licensed under the MIT License and
copyright T3 Tools Inc. The repository's `LICENSE` file is authoritative and
its copyright and permission notice must remain included in copies or
substantial portions of the upstream software. Existing third-party notices
and attribution must also be preserved when their covered code remains.
