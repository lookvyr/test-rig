# Launching threads and moving work

## Choose where work happens

| What you want                                          | What happens                                                                                                                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start another conversation on the branch you are using | **New on branch** opens a fresh draft in the same checkout. Both conversations see the same files, including uncommitted changes. Test Rig checks the live branch first.        |
| Start an independent review                            | Ask your agent to open a thread for the review and tell you when it finishes. The original conversation stays open.                                                             |
| Keep edits separate                                    | Ask for a fresh worktree. It starts from a commit. Uncommitted changes stay in the original checkout.                                                                           |
| Move the current conversation                          | Ask the agent to hand off this thread to a new worktree. The thread keeps its history and resumes in the new folder. Ask it to pause if you want to inspect the checkout first. |

Agents can launch independent threads from Auto or Full access outside Plan mode.
A launch normally inherits the caller's model and permissions. Fast mode requires
an explicit choice for the new thread.

## Launch and follow up

For a separate conversation, the agent calls `t3_thread_launch`. Provide a
`title` and optionally a `message` or pending uploads. A launch without a prompt
or files opens an idle thread. With content, `generateTitle: true` requests an
automatic title and uses the first line of `title` as the fallback.

For example, this request starts a local review in a separate checkout based on
a committed feature branch.

```json
{
  "title": "Review the settings change",
  "message": "Check the tests and report gaps. Leave the files unchanged.",
  "clientRequestId": "review-settings-1",
  "notifyOnCompletion": true,
  "workspaceStrategy": {
    "type": "worktree",
    "baseRef": "feature/settings",
    "startFromOrigin": false
  }
}
```

- Keep the same `clientRequestId` when retrying a lost response from the same
  caller. `t3_thread_list` accepts that key too. For a launch in Scratch or
  another project, include `allProjects: true` or the destination `projectId`
  in the lookup. A missing result can mean the request is still in progress.
  Use a fresh key for different work.
- `t3_thread_list` shows active conversations by default. Use `archived: true`
  for archived conversations only, including when looking up a launch by key.
  Use `excludeLocalSubagents: true` to hide child agents. Title searches ignore
  case and Latin accents, so `cafe` matches `Café`.
- `notifyOnCompletion` queues a status message after the first run and its
  delegated work finish. This is best effort for 24 hours. A restart may drop
  the notice, and stopping or archiving the caller can suppress it. The
  returned thread link, `t3_thread_read` and `t3_thread_wait` are available for
  follow-up.
- For a dedicated GitHub review, include the pull request URL in
  `reviewPullRequest` and put review instructions in `message`. The launch needs
  GitHub enabled and pull request access. The review marker is tied to that PR.
- `t3_thread_send_attachments` can retry a send with its own `clientRequestId`.
  Keep the target, message, files and options unchanged. A changed request is
  rejected. The caller must own the uploads.

For a follow-up, `t3_thread_send` normally starts an idle thread or steers a
running turn when possible. Use `mode: "queue"` for later work. A queued message
hasn't reached the running turn. If it needs that information now, the agent
can ask `t3_queue` to promote the message to a steer. If the provider can't take
it without interruption, it stays queued. A steer with `read: true` confirms
the provider read the message. Use `t3_thread_wait` to check completion.

Retry a lost send with its original key and text. Reusing that key with
different text is rejected, even if you edited the queued message afterward.

## Worktrees

Omitting `workspaceStrategy` on an independent launch uses the project's main
checkout. A new worktree can use the remote default branch or fall back to a
local base. The project's origin preference applies unless overridden.
Use `startFromOrigin: false` with an explicit local base to stack changes.

`t3_worktree_status` checks the current thread's branch with Git.
`t3_worktree_list` can inspect a permitted thread by ID. To reuse an existing
worktree, supply its registered absolute path with `type: "existing_worktree"`.
Test Rig checks the path against the project's Git worktrees.

`t3_worktree_handoff` moves the current thread into a managed worktree.
Specify `branch` and optionally `baseRef`. The new binding and continuation
are recorded together. `continuationPrompt` gives the next turn specific
instructions. To wait for user input, send `resume: false` without a prompt.
Use `runSetupScript: false` to skip the project's setup action. Automatic setup
requires Auto or Full access outside Plan mode.

## Models and projects

`orchestrator_capabilities` lists available instances, models and options. Use
`refresh: true` to check enabled provider instances on this environment again. When
switching providers without choosing a model, the agent prefers a visible
favorite and then the first visible model. Desktop favorites and visibility
come from this machine's model picker. Browser-only preferences stored in
local browser storage are unavailable to the server. Explicit selections are
checked against the provider's advertised models and options before launch.

Use `t3_project_update` with `pinned` or `archived` to
[organize projects](projects.md#pin-archive-and-restore). To keep unrelated
folders intact use `addFolders` and `removeFolders`. On create or update,
`trackedFolders` supplies the full list of extra folders using absolute paths
and names. On update, an empty list removes all extra folder references.
Files remain on disk. The agent cannot delete the built-in Scratch project,
even with `force`.
