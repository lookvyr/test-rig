# Source control

Use **Thread details** in the chat header, next to the terminal and right panel
buttons, for editor or Finder access, project actions, Changes, linked PR
details, PR watches, [Jira issues](./jira.md), servers, automations, lineage,
and the context window.
Branch, worktree,
and linked PR context appear below the composer of a new thread. To keep them
there after the first message, turn on **Settings** → **Appearance** →
**Composer context**. On wide windows, details sit
beside the conversation. On narrower windows, the same controls open in a
popover. Hiding the wide details card is remembered for that conversation.

To choose what the card shows, right-click it, or open **Settings** →
**Appearance** → **Thread details**. **Reset to default** brings every item
back. If you hide everything, the card offers **Choose what to show**.

When the window is short, the card first drops the environment row, then the
editor row, along with servers, automations, and lineage. Long lists such as
servers, automations, and lineage scroll inside the card instead of pushing
other rows out. **Servers** shows four servers at a time; use **Show more**
for the rest.

**Lineage** shows the conversations related to this one: its parent, forks, and
subagents, with each agent's title, model, status, and elapsed time. Select a
row to open that conversation, hover for details, or use an agent's Stop button
to interrupt an app-owned child. The full Agents panel remains available.

**Context window** shows how much of the model's context the conversation uses.
Hover it for exact token counts and when the provider compacts automatically.

**Open PR details** appears when the conversation has a linked PR and opens the
existing PR sidebar. A watched PR takes its place as its own row: click it to
open PR details, or click its eye to stop watching.

**Changes** shows uncommitted addition
and deletion totals, including untracked files. When the checkout is clean, it
shows the committed branch totals instead. Clicking it opens the matching
**Uncommitted** or **Branch** view. You can inspect existing changes in a new chat
before sending its first message.

**Changes** opens the review panel, where the existing stacked/split diffs,
changed-file tree, and comparison controls remain available. Details and review
can be opened independently. Changes fade in together once the initial review
data is available; reduced-motion settings disable the fade. Resizing the right
panel leaves room to type;
extra composer controls move into **More composer controls** when space is tight.

Git is the only supported version control system. Test Rig uses Git for local repository work and connects to GitHub for pull requests, repository lookup, cloning, and publishing.

Git and hosting providers are separate. Disabling the GitHub integration stops Test Rig from checking credentials or making requests to that provider. It does not disable Git commands against remotes already configured in a repository.

## GitHub integration

Open **Settings** → **Source Control** to enable or disable GitHub. GitHub is the only supported hosting integration. Git URLs from other hosts can still be cloned, fetched, and pushed using generic Git.

| Provider | Default | Authentication                        |
| -------- | ------- | ------------------------------------- |
| GitHub   | Enabled | Environment token or GitHub CLI login |

When an integration is disabled:

- Test Rig does not run its discovery or authentication checks.
- Provider-specific clone, publish, and pull-request actions are unavailable.
- Provider requests fail before Test Rig invokes the provider CLI or API.

Enable an integration before using any of its features. Test Rig scans it after the setting changes. Use the rescan button in **Settings** → **Source Control** after installing a CLI, signing in, or changing credentials.

Settings belong to the server environment that owns the repository. If you use more than one environment, configure each one separately.

## Choose the GitHub repository for a fork

If your fork is `origin` and its parent is `upstream`, run `gh repo set-default origin`
in the checkout on the server machine to use the fork for issues, pull requests
and workflows. Check the selection with `gh repo set-default --view`. Both Git
remotes stay in place.

Test Rig uses the selected repository when a fetch remote matches it. Without
a unique matching default, Test Rig prefers `upstream`, then `origin`. Run
`gh repo set-default --unset` to restore that behavior. If the project is
already open, the change takes effect when Test Rig refreshes its repository
information.

## Corporate certificates

Test Rig's server and desktop app automatically include the operating system's
trusted certificates for HTTPS requests. On managed machines using Zscaler or
another HTTPS inspection service, its CA must be installed and trusted in the
server machine's operating system (Keychain on macOS, the Windows certificate
store, or the system CA store on Linux). Restart Test Rig after the trust store
changes.

Existing `NODE_EXTRA_CA_CERTS` configuration is also preserved. Certificate and
hostname validation remain enabled. Git and provider CLIs use their own network
configuration; this setting applies to requests made by Test Rig itself.

## Pull request base branches

Pull requests target a branch, even when their worktree started at a commit, tag,
or other revision. Test Rig keeps a valid configured target branch; otherwise it
uses the normal target-branch selection.

## Generated writing defaults

Generating a commit message keeps your existing staged and unstaged selections intact. The general Git commit workflow stages its selected changes when the commit runs. A failed or cancelled message-generation step leaves staging unchanged, including partially staged files.

Open **Settings** → **Source Control** to choose a writing style for generated commit messages and change requests. You can also add separate instructions for commit messages, change request titles, and change request descriptions. They follow the project selected at the top of the page: **All projects** edits the defaults, and a selected project gets its own overrides.

Repository conventions includes recent commit subjects and local `AGENTS.md` instructions. When Claude is the selected writer, it also includes local `CLAUDE.md` instructions. Test Rig adds these files to its writing prompt only when Repository conventions is selected.

PR descriptions have no built-in section headings. Your writing instructions determine the structure; without a requested structure, Test Rig asks for concise prose. **Follow change request templates** is independent of the writing style: when enabled and a template is found, that template supplies the structure.

Additional writing instructions fine-tune the selected style and take precedence when the two conflict. When following a repository change request template, description instructions can change the writing inside the template but do not replace its structure.

## Projects with several repositories

In a [project with several repositories](multi-repo-projects.md), a turn's changed files cover
every repository, each under its own folder, and the Diff pane's repository picker chooses which
repository its Git views read. Thread details list each changed repository with its own commit,
push and pull request actions.

## Git is separate

Git status, diffs, branches, worktrees, checkpoints, fetches, pulls, and pushes do not depend on a hosting-provider switch. They use the repository's configured Git remotes and credentials.

When an agent creates or switches branches in the current checkout, the composer's branch indicator updates after the command finishes, without waiting for the whole turn to end. These local status updates do not fetch from Git remotes.

After creating or switching branches outside Test Rig, open the branch selector and choose **Refresh branches**. The list and **current** badge update while the selector stays open, and your search text is preserved.

When you publish a feature branch that tracks a differently named base branch, Test Rig remembers that base before updating upstream tracking. This also applies when you choose a remote explicitly; an explicitly selected base is preserved.

To keep a project's default branch current, turn on **Settings → Source control →
Automatically pull**. When a background refresh finds the default branch behind its
remote, Test Rig pulls it, but only on a checkout with no local commits or uncommitted
changes. Other branches are never pulled automatically, and a fetch interval of `0`
turns automatic pulls off along with background fetches.

When your checkout is clean and only behind its upstream, open **Changes**
and choose **Pull** in the Review panel.
Manual and automatic pulls stop if an incoming file would replace a local
ignored file, such as `.env`. Move your local copy aside before pulling again.

Test Rig refreshes remote branch status in the background. The default fetch interval is 30 seconds. Change it in **Settings** → **Maintenance** → **Background activity**: choose **Advanced**, then set **Git fetch interval**. Set the interval to `0` if Git should contact remotes only after an explicit action.

The background-activity policy can pause a scheduled fetch while the machine is locked, on battery, or in another restricted state. The fetch interval controls how often a refresh becomes eligible to run.

After a turn finishes on a feature branch, Test Rig checks again for a newly created pull request. If the agent switched branches in the project checkout, the completing thread follows that branch so its pull request indicator can appear. This requires that no other thread is actively using the same checkout. This follows the hosting-integration and background-activity settings and does not trigger an extra Git fetch.

## Refreshing workspace views

The review panel uses the selected thread's checkout, including projects stored outside the folder where Test Rig was built or started. Its header identifies the project and current branch.

Choose the changes to inspect:

- **Uncommitted** combines staged, unstaged, and untracked files that Git does not ignore.
- **Unstaged** compares the working files with the Git index, including untracked files.
- **Staged** shows exactly what is currently in the Git index.
- **Branch** compares committed changes with the merge base of a branch you choose. You can choose a base even when automatic detection cannot find one.
- **Committed** shows a selected commit. Choose from recent commits or enter a commit SHA or ref. Merge commits compare against their first parent.
- **Latest turn** follows the newest completed turn. **Turn** keeps a particular turn selected. Turn reviews compare checkpoint snapshots; they are not a claim that every change was authored by the agent.

Use **Show changed files** to search paths and navigate the changed-file tree. The diff lists files in the same order as the tree, folders first. The tree stays beside the diff in a wide panel and opens over it in a narrow panel. Drag its left edge to adjust its width; your preferred width is remembered. Arrow keys browse files; clicking a file or pressing Enter opens it and keeps the tree open at any panel width. Use **Hide changed files** to close the tree. **Previous changed file** and **Next changed file** move back and forth between diffs in either stacked or split view. Selecting a collapsed file expands it.

A turn’s changed-files card lists up to 200 files while showing the totals for the entire turn. For larger changes, use **more files in the full diff** to review the complete file list.

Small reviews show a continuous diff. Large Git reviews show one file at a time while keeping the complete changed-file list available. A file that exceeds the preview limit is marked individually. Split/stacked views, line wrapping, whitespace filtering, syntax colors, and line comments remain available.

Use **Stage** or **Unstage** beside a file to change its index state. In Uncommitted, a partially staged file offers both actions. Staging a file includes all its current changes; hunk selection is not available here.

In **Uncommitted**, the bulk button shows **Stage all** when nothing is staged, **Unstage all** when everything is staged, or **Stage remaining** when staged and unstaged changes coexist. In that mixed state, the adjacent arrow also offers **Unstage all**. These actions cover the repository's staged or unstaged changes, including files outside the file navigator's search results. The **Unstaged** and **Staged** views keep **Stage all** and **Unstage all**, respectively, for their own scope.

The review header's **Commit** action commits only staged changes. Its confirmation lists the staged files, and later unstaged edits in those files remain untouched. This differs from the general chat Git menu, which still offers its existing file-selection workflow. After committing, **Push** sends existing commits to the configured remote.

The Files panel and current workspace diff refresh after the agent finishes a file edit or shell command, and when a turn's snapshot is captured. Refreshes keep the file tree's expanded folders and the review's selected scope, scroll position, and collapsed files. The Files refresh button also reloads the open file. Refreshes wait for pending edits in the file editor to finish saving. Use the refresh button for files changed outside the agent's turn, including commands run directly in a terminal.

Files loads folders as you open them, including ignored and empty folders. Search finds indexed paths without loading the whole tree; if results are limited, refine the search. A failed folder or file refresh keeps its previous contents visible and offers retry.

CSV and TSV files open as a table. Use **Show source** to edit their text and **Show table** to return to the table; a link to a specific line opens source. Tables show up to 100 rows and 30 columns, with a notice when more content is available in source. Audio and video files play in the Files panel, and images refresh when the agent changes them.

Use **Expand all folders** beside the Files search button to open every folder in the tree. Once all folders are expanded, the button becomes **Collapse all folders**. Collapsing folders keeps your selected file open.

## Copy a diff file path

Use the copy button beside a filename in the diff panel to copy its repository-relative path. Renamed files use the new path; deleted files use their former path.

## Worktree branch names

Choose how new worktree branches are named under **Settings** → **Worktrees** →
**Branches** → **Worktree branch naming**:

- **Static prefix:** generate a descriptive name from your first message under a fixed prefix,
  such as `test-rig/fix-login`. Leave the prefix empty for `fix-login`.
- **Semantic prefix:** choose a prefix that describes the work, such as `feat/add-search`,
  `fix/login-timeout`, or `refactor/auth`.
- **Custom instructions:** tell the model your naming convention. It returns the complete name;
  Test Rig adds no prefix or collision suffix and preserves capitalization.

Choose **All projects** at the top of the page to edit the defaults, or select a project
there to override its naming settings. Projects inherit each value until you change it. Use a row’s reset control to
remove its project override and inherit again. Changing a default preserves project overrides.
If a grouped project’s checkouts have different values, the field shows **Mixed**; editing
it applies the value to those checkouts in the selected environment.

The default prefix is `test-rig`. The old Test Rig branch-prefix setting is no longer used;
configure your preferred prefix here.

Worktree creation and the agent do not wait for name generation. A temporary branch is renamed
when naming finishes; its folder keeps the temporary name. Automatically generated static or
semantic names receive a numeric suffix if already taken. If generation or renaming fails
(including an invalid or already-taken custom name), the temporary branch remains usable.

Names you explicitly choose are preserved. Changing these settings does not rename existing
branches or folders or affect synthetic branches for cross-repository pull requests.

If a plain `test-rig` branch already exists, automatic worktree creation uses a flat temporary branch name so that Git can create it. An explicitly requested conflicting branch name is reported as a failure.

The configured submodule mode applies to new chat worktrees, pull-request worktrees, and moves into a worktree. `none` leaves submodules unpopulated, `top-level` initializes their first level, and `recursive` includes nested submodules. Project overrides take precedence over the environment default.

When **Start from origin** is enabled for a new worktree, Test Rig fetches origin and uses the selected branch there. If origin or that branch is absent, it uses the selected local branch. A fetch failure is reported instead of silently using stale local state.

## Worktree setup progress

When a new worktree is prepared, the conversation shows its setup progress.
The action marked **Run automatically on worktree creation** runs in that new
worktree. Starting a chat in the project checkout or an existing worktree does
not run this action.
Expand **Details** to inspect the stages and output. If a setup action fails,
the failed outcome remains visible; **Open terminal** opens its terminal when
one is available. An asynchronous setup action can continue while the agent
works.

Setup can be cancelled while it is still cancellable. **Work locally** is offered
when the conversation can continue in the project checkout instead. The cancelled
attempt stays in the history, and the original message runs again in that checkout.

If setup fails or stops before the new worktree is ready, **Retry setup** above
the composer tries the original worktree settings again. Follow-up messages wait
in the queue until setup succeeds. This keeps the agent from accidentally running
in your project checkout.

If a restart left a named checkout behind, Test Rig can reuse it when the branch
still points to the original commit and the checkout is clean. If you changed
the checkout, inspect those changes before retrying.

Imported setup scripts retain their configured choice to wait for completion or
run alongside the agent. Editing a script preserves that choice.

## Actions when a thread settles

An action marked **Run when a thread settles** runs in the thread's own
worktree, for example to delete build output. Test Rig skips the project
checkout and captains, which can keep working after settlement. Only one
action per project can hold this role.

If threads share a worktree or task folder, the action waits for the last
active thread and runs once for the shared checkout. Forks, side chats and
subagents sharing a parent's worktree leave the action to the parent. Idle
side chats follow the parent's settlement. Running commands, turns and
pending approvals keep the checkout in use.

Test Rig keeps the checkout while the action waits or runs. If you restart
Test Rig before the command starts, it checks the owners again. Resuming
the original thread or moving it to a different worktree cancels its queued
action.

An action marked **Stop when the thread settles** has its terminal and the
processes it started closed when the thread settles, which suits a dev server
started for that thread. Settling also closes shells that sit at an idle prompt;
other running commands stay open until you close them.

A project's `t3.json` can declare both choices on a script with `runOnSettle`
and `stopOnSettle`, and they carry over when you import it.

## Move a conversation into a worktree

Ask the agent to move the current conversation into a new worktree, specifying
the new branch and base branch when needed. The conversation stays in the same
chat. Its current turn ends, and a requested continuation starts in the new
worktree with the earlier conversation available. The timeline marks a completed
move as **Moved to worktree**. Setup and continuation failures remain visible,
and pressing **Stop** still shows a user interruption.

The move starts the project's action marked **Run automatically on worktree
creation** in the new worktree. Project-specific actions override environment
defaults. Setup runs in the background; the continuation does not wait for it,
even if the action is configured to run synchronously for new chats. Check the
setup terminal before depending on its output. A setup launch failure does not
undo a completed move.

A conversation already attached to a worktree rejects another move. The new
worktree starts from the selected Git base; uncommitted files in the original
checkout are not copied into it.

## Worktree location

**Settings** → **Worktrees** → **Worktree location** sets the folder where new worktrees are created, such as `~/worktrees`. Leave it empty to use the Test Rig home folder. Use a dedicated folder inside your home folder; your home folder itself and its parents are not accepted, because cleanup treats everything in the worktree folder as Test Rig's. Changing it does not move existing worktrees. Cleanup keeps managing worktrees in earlier locations.

## Fast worktree checkout on macOS

Fast worktree checkout is a beta. Turn it on in **Settings** → **Labs** → **Fast worktree checkout**; the row appears only on a Mac. Test Rig then keeps a few recent checkouts of each repository in the `caches` folder of the Test Rig home folder. A new worktree is cloned from one of them with APFS copy-on-write, which is about twice as fast as writing every file and makes the first `git status` in it fast as well. Turning it off deletes the cache.

The first worktree of a repository uses Git's normal checkout and fills the cache. It needs Git 2.42 or newer. Git's normal checkout is also used for worktrees on a different drive from the Test Rig home folder, sparse checkouts, repositories whose attributes use filters such as Git LFS, and repositories whose checkout settings changed.

## Worktree cleanup

**Settings** → **Worktrees** → **Cleanup** decides when Test Rig removes unused managed worktrees. **Delete settled worktrees** is off by default. If you enable it, choose how many days to keep a settled checkout. Zero days makes it eligible immediately. Previously saved cleanup rules still apply.

Each rule can be turned on separately:

- **Delete settled worktrees** removes a worktree after the selected number of days. An idle worker can follow the settlement of its parent. Active work and pinned threads protect their checkouts.
- **Delete merged worktrees** removes a worktree once its pull request is merged and its commits reached the remote.
- **Delete inactive worktrees** removes a worktree after its threads have been inactive for this many days, settled or not.
- **Delete unchanged worktrees**, under **Advanced**, removes a worktree with no commits beyond the default branch, once every thread using it has settled.

Settled and inactive rules apply within about a minute. Merged and unchanged worktrees are checked about once an hour, and when you press **Delete now** in **Settings** → **Maintenance**.

The branch and conversation stay available. Sending a new prompt or assigning more work to the same worker recreates the checkout from its branch. The project’s setup script runs again when permissions allow. If a setup script that must finish before the agent starts fails, the next turn retries it.

**Keep worktrees with local changes**, under **Advanced**, decides which files protect a worktree:

- **Uncommitted changes** (the default): staged changes, unstaged changes, and untracked files prevent removal. Ignored files and directories, including `.env`, `.husky/_/`, `node_modules`, and build outputs, are deleted with the worktree.
- **Any local files**: ignored files also prevent removal, except `node_modules`.
- **Edited tracked files**: only staged or unstaged edits to tracked files prevent removal. Untracked and ignored files, including `.env`, are deleted.

Deleted files are not restored from the branch when the checkout is recreated; use the project's setup script to recreate any needed local configuration and generated files.

Running agents, checkpoints, terminal jobs, pins, snoozes, and other threads sharing the checkout prevent removal. Idle sessions and terminals close during cleanup.

When you choose to delete a thread's worktree, Test Rig checks again after
confirmation. It keeps the checkout if another thread, including an archived
thread, or a project uses it or a folder inside it. This also covers linked
folders and other repositories in the same task folder. Cancelling setup
keeps a checkout that another thread has started using.

With **Edited tracked files**, untracked files stay in place if Git refuses
removal, for example when the worktree is locked.

When cleanup is waiting or keeps a checkout, a small worktree icon in the sidebar shows the reason on hover. The same explanation appears above that thread's composer. Cleanup retries automatically. Turn every rule off to keep worktrees until you remove them yourself.

## Storage cleanup

**Settings** → **Maintenance** → **Artifacts and logs** can delete saved browser captures and rotated log files after a number of days. Both are off by default. Current logs are never deleted.

**Delete now** runs every cleanup rule immediately. **Last run** lists what the most recent full cleanup removed or kept, and why.

## Available provider actions

With the matching integration enabled and authenticated, Test Rig can:

- Look up and clone a hosted repository.
- Publish a local repository and add its remote.
- Create a pull request or merge request from the current branch.
- Find an existing pull request or merge request and open it in the browser.
- Check out a change request for local review.

You can always clone by pasting a full Git URL. This uses Git directly rather than provider discovery.

## Set up GitHub

Test Rig uses GitHub’s GraphQL and REST APIs directly. It can reuse a GitHub CLI login or use a token from the server environment.

To reuse a login, install GitHub CLI 2.81.0 or newer and sign in on the machine running the Test Rig environment:

```bash
brew install gh
gh auth login
```

Alternatively, start the environment with `GH_TOKEN` (or `GITHUB_TOKEN`) set. This does not require GitHub CLI. For GitHub Enterprise Server, set `GH_HOST` to your GitHub hostname and use `GH_ENTERPRISE_TOKEN` (or `GITHUB_ENTERPRISE_TOKEN`). Tokens need permission to access the repositories and actions you use.

Existing CLI credentials are cached for up to five minutes; a changed CLI login takes effect after that cache expires. Restarting the environment applies new environment variables.

GitHub is enabled by default. Open **Settings** → **Source Control** to check its status or turn it off.

## Troubleshooting

- A disabled provider has no authentication status. Enable it before rescanning.
- If a CLI is installed but the status is unavailable, make sure it is on the server process's `PATH`, then restart Test Rig and rescan.
- If a provider reports that it is not authenticated, run its login command on the machine hosting the environment. Signing in on the browser device does not configure the server.
- If GitHub says it could not verify sign-in status, update `gh` to 2.81.0 or newer and rescan.
- Provider authentication and Git remote authentication are separate. A provider CLI can be signed in while an SSH or HTTPS Git remote still needs its own credentials.
- If background fetches prompt for credentials or a security key, set the Git fetch interval to `0` and use explicit Git actions.

Provider documentation:

- [GitHub CLI](https://cli.github.com/)

Browse GitHub pull requests across your projects from **Pull requests** above
Settings. See [Pull requests](./pull-requests.md) for starting review threads and
viewing PR details alongside a conversation.
