# Pull requests

Select the **Pull requests** icon next to Settings at the bottom of the sidebar
to browse pull requests for your saved projects. You can also choose **Open pull
requests** in the command palette. Your thread list stays available while you
review. To leave, select a thread or go back (the arrow next to the app name in
the desktop app, or **Command–[**).

Press **Command–Option–P** to open this view. While here, hold **Command–Option**
to show shortcut badges on the first nine pull requests in the filtered list.
Press **1–9** with those modifiers held to select the corresponding pull request.
Numbering follows the displayed order across projects and updates with the filters.

**Command–1–9** still jumps to sidebar threads. Releasing Option while holding
Command switches the PR badges to the sidebar thread badges. Release the modifiers
or switch away from the app to hide them. On Windows and Linux, use **Ctrl** in
place of Command and **Alt** in place of Option. These bindings can be changed in
**Settings → Keybindings**.

The workspace uses GitHub’s APIs with credentials from the project's environment.
Enable GitHub in Settings → Source Control and sign in with GitHub CLI, or provide
a server environment token.

Filter the queue by project, state, or your involvement. Enter a number such as
`#32226` to find that PR on GitHub across the selected projects, or paste its
GitHub URL to search just its repository. Both lookups honor the queue filters.
Other text searches the loaded rows by title, author, repository, or URL. Use **Refresh** to fetch
current information. Either refresh button in the workspace updates both the
queue and the selected review, including check results and changed files. The
workspace tells you when results are incomplete.

The queue appears before change counts finish loading, so you can open a review
right away. Small placeholders pulse gently while additions, deletions, and file
counts load. If counts are unavailable, the rows stay usable; use **Refresh** to retry.

Use the external-link button at the right of a pull request row to open it directly
in GitHub in your browser. Selecting the rest of the row opens its review in Test Rig.

After a pull request closes, refreshing removes it from the **Open** queue. Find
it under **Closed** or **All states** to continue reviewing.

Select a pull request to open its details. It shows the title, state, author,
branches, full description, check counts, and changed-file totals. Expand
**Checks** to see individual results and links to their details. Expand folders
in the file tree to see where the changes are. Drag the panel divider to resize
the review, or expand it to fill the workspace. Browsing does not check out a
branch or create a thread.

Descriptions render Markdown headings, lists, task lists, tables, and supported
HTML, including expandable sections. Fenced code blocks with a language such as
`ts`, `typescript`, or `gherkin` use the same syntax highlighting, copy button,
and line wrapping as chat. Unknown languages remain readable as plain text.
Images appear as **View image** links that you can open explicitly.

Use **Timeline** for comments and reviews, and **Code** for file diffs.
**Open in GitHub** shows the complete record, including content beyond the loaded limits.

Choose **Review** beside the GitHub link on a pull request row to prepare a worktree on its
branch and immediately open a new thread draft containing the PR link. Start
writing your instructions while the worktree prepares. Send and workspace actions
become available once the checkout is ready. If preparation fails, your prompt
stays saved and you can retry; reloading also preserves your text and resumes
preparation. An existing worktree for that PR branch is reused when available.
Starting a thread does not wait for the details panel to load and does not
automatically open that panel.

Return to your review through the normal thread list. Each new review gets its
own draft; the PR page does not designate a linked review thread.

Reviews of the same PR can share a worktree, so file changes are visible to every
thread using it. Reusing a worktree preserves local edits and local commits. A clean checkout can advance to
the latest PR head; project setup reruns only when that checkout moves. If the PR branch is checked out in the main
project checkout, switch that checkout to another branch before choosing **Review**.

When a thread's checkout has a detected GitHub PR, **Show PR details** in the
thread header opens its description, checks, and file tree. You can also add
**Pull request** from the right panel's add menu. This works for ordinary
coding threads as well as threads started from the PR page. Detection may take
a moment after checkout. By default, the panel and PR badge follow the PR detected for the thread's branch.
Pasting another PR link into a message does not change the association.

A thread can link several PRs, including PRs from other saved GitHub projects in
its environment. Choose **Link PR** in the thread menu, or in its **Pull requests**
panel. Enter a number for the thread's project or a full URL for another project.
The panel lists every linked PR and groups branch relationships into stacks,
ordered from bottom to top. GitHub-reported stacks can add their other layers
automatically. Branch relationships group PRs that are already linked.

Select a PR to browse **Summary**, **Timeline**, or **Code**. Code shows that PR's
change against its own base, including incremental changes within a stack.
Summary loads separately from the diff and conversation. Open **Code** to read
the files in one continuous diff; large changes load more files as you scroll.
Use the file tree to jump to a file, or collapse individual files and switch
between unified and split views. The choice is shared with the review panel and saved
as **Settings → Diffs & pull requests → Diff layout**. That page also sets whether files
start collapsed and offers blue and orange diff colors.
**Viewed** saves your progress on GitHub and folds that file's diff. Untick it
to expand the file again. Shift-click marks the files between your last mark
and the current file. Files updated after review show **Changed**.
Marks update immediately and save together in the background, so you can keep
reviewing. A small spinner beside Viewed indicates an unfinished save.
The refresh icon spins while the pull request reloads.
The Timeline includes commits, comments, reviews, and grouped review threads,
with resolved and outdated discussions identified separately.
Select lines in a thread's PR diff to add feedback to its composer. Feedback
includes the PR URL and revision. Switching PRs keeps saved feedback attached
to its original PR.

The linked-PR list shows check and review status, stack relationships, and
change counts. Use each PR's actions menu to unlink it or stop a watch.
**Watch for changes** is available on independent threads. A captain’s
worker starts watches through its agent. Use the back arrow to return from a PR's
details to the linked list, or the selector to switch directly to another PR.

Browsing a PR does not switch the thread's checkout. **Work on PR** prepares a
separate thread draft in a worktree for that PR; send instructions when ready.
The local **Review** pane continues to show the thread's own workspace changes,
with staging and commit controls.

Use **Unlink** beside a PR to remove only that link. Automatic discovery remembers
the dismissal; explicitly linking the PR again restores it. **Automatically link
branch and stack PRs** controls discovery separately. Manual and agent links
still work while discovery is disabled.

An open linked PR, or one whose state is unknown, keeps an ordinary thread active.
A new delegated worker can settle after reporting its result if it has no
remaining work or watches, even while a linked PR is open.
When all links are closed or merged, Test Rig checks whether the thread owns
the completed work. A PR created here, linked manually, associated with this
branch or designated as the target of a review thread can settle the thread
and its related stack, subject to settlement settings and active work. An
agent's passing reference to a different PR cannot settle your conversation.
When you ask the agent to merge and keep working, it can leave the PR
linked and skip settlement for that merge. You can still settle the thread
manually. [Captains](./captains.md#pull-requests-and-settling)
are exempt from automatic settlement, including when every linked PR has merged.

Type `@` in a review field to find a GitHub user, or `#` to find an issue or pull request in the same repository.

The review composer publishes comments, approvals, or requests for changes with
pending inline comments. Discussions support replies, editing your comments,
reactions, and resolve/unresolve. Drafts stay separate by PR, environment, and head
revision; comments on an older revision are not submitted on a newer head.

Code opens with files folded unless **Default diff file state** in **Settings → Diffs & pull requests** is Expanded. Expand a file or select it in the tree to read its diff. Switching between Summary, Timeline, and Code preserves your place and file folds. In a narrow review, the file tree sits above the code. Code supports commit selection, whitespace and test-file filters, and expanding unchanged lines. The open review refreshes when you return and periodically while
visible. GitHub changes made here refresh related review data.

PR actions include title/description editing, labels, reviewers, draft/ready,
close/reopen, merge, auto-merge, and branch updates where permitted. Host-reported
stacks offer merge through a selected layer and stack rebase, with confirmation
showing the affected layers. Rebase rewrites and pushes branch history; a failure
may leave earlier layers updated. To drop agent co-author lines and generated-by footers from
merge commit messages, turn on **Settings → Source control → Remove agent credits
when merging**; a merge queue keeps its own message, and stack merges are left as
GitHub writes them.

Pull request links for your saved GitHub projects open on GitHub by default. Turn on
**Settings → Diffs & pull requests → Open pull requests in Test Rig** to open them
here instead; Cmd-click (Ctrl-click) still opens GitHub.

In a thread, choose **Add to chat** on a comment or review discussion in Summary,
Timeline, or Code to attach the PR and the quoted conversation to your composer.

Agent shortcuts add PR context, questions, and requested fixes to the open
thread's composer alongside any text you've entered. From the project queue,
asking about a PR opens a project draft, while starting a fix prepares a worktree
for the PR branch.

## Automatically linked pull requests

When an agent creates a pull request with `gh pr create`, Test Rig links an
unambiguous result URL to the conversation that ran the command. GitHub must be
enabled. You can also use **Link pull request** or ask an agent to add several PR
URLs to a specific thread, check the list by state, or remove the merged ones.
Unlinking keeps repeated updates from that command from restoring the link.

## Asking an agent to work with GitHub

Turning off GitHub removes hosting actions from the next tool list, including
in a running conversation. A provider may cache its list, so Test Rig also
checks the setting before making requests. You can still ask the agent to list
or remove saved links and stop an existing watch. Local Git and worktrees stay
available.

With GitHub enabled, an agent can list PRs for the thread's project and read
changes, reviews, checks and GitHub PR reports. The agent sees counts for
completed checks and details for checks that need attention. It can request
all runs or the full text of a shortened bot report. Ask for a report by name
or number, or ask “What caused CI to fail on PR #42?” The agent can read the
last 200 lines of a GitHub Actions job log by default and request more
without rerunning anything. Rerunning a failed job uses CI minutes and requires
approval. A rerun puts the checks back under observation on an active watch.

For GitHub changes, use **Auto** or **Full access** outside Plan mode. The built-in
tools show an approval card with the target and proposed action. Read it and
choose **Allow once** or **Decline**. Requests expire after five minutes. The
tools recheck the active thread, project and GitHub account before acting.

- **Publishing a PR** can require several decisions. A push card identifies the
  branch, commit and any pre-push hook. Creating the PR is a separate decision,
  as is adding it to a native GitHub stack. If you decline a later step, earlier
  pushes or PRs remain on GitHub.
- **Editing and reviewing** can include titles, descriptions, labels, draft
  status, reviewer requests, replies, resolving discussions and inline comments.
  The agent must check the current revision before approving a review.
- **Merging** requires the expected PR revision. A stack merge also identifies
  the affected layers and their revisions. If the head changes, ask for a
  fresh review. Enabling **auto-merge** needs separate approval because GitHub
  can merge later pushes when its requirements are met.

### Review guides

Ask “Write a review guide for PR #42” to get a tour organized by behavior,
files and changed lines. You can request up to 20 PRs from the project's
repository at once. Each new guide uses the thread's configured Codex or
Claude model and counts against your provider quota. The approval shows the
model and revisions. Nothing is posted to GitHub.

Test Rig reads the diff and prepares a temporary read-only copy of selected
changed files. Large or binary changes can have partial coverage. Asking again
while the same revision is running joins that job. Ask to read the guide later
to see progress or the saved result. Reading a guide never starts a new job.
If the PR has moved on, the guide is marked stale. Request a new guide to cover
the current revision.

### GitHub issues

Try asking “Find open keyboard shortcut issues and link #42 to this thread.”
An agent can search the project's GitHub issues, read recent comments and
related PRs, or list saved issue links for a thread. Link titles reflect the
last time the issue was linked. Ask to read the issue for current details.

Linking or unlinking changes only Test Rig. You can list or remove saved links
even with GitHub disabled. Filing an issue, commenting, closing or reopening it
requires approval. GitHub comments are visible to everyone with access to the
issue. The tools cannot post private notes.

## Watching a pull request

Expand the agent’s PR watch tool call in the conversation to see its arguments and
result, including the pull request URL and whether watching started or was already
active. These details describe that call; the current watch controls are in the
conversation’s details panel.

Ask the agent to watch a specific PR or the PR for the thread’s branch.
The conversation’s details panel and the PR panel show an eye beside a watched
PR. Click the row to open the PR or the eye to stop watching. The PR stays
linked. While waiting, the conversation can show `Waiting · Watching pull
request #42` with **Stop**.

- **Watch the checks** keeps the thread in Working while checks run. Once
  they finish, the thread can return to your inbox. The watch still reports
  later reviews, new failures and other changes. This is the default.
- **Wait for the merge** keeps the thread in Working between updates until
  the PR merges, closes or you stop watching. Ask for this when you want
  the agent to handle the merge. Existing watches keep this behavior after
  you upgrade.

Monitoring needs the server running and awake. **Keep awake while agents
work** covers pending checks. Waiting for a reviewer after checks finish
can keep a thread in Working while still allowing the computer to sleep.

For example, ask “Watch #42. If all required reviewers approve and no new
comments arrive, merge it. Then verify the production deployment.” The agent
should check the current commit, reviews, comments and checks again before
merging. The built-in merge action asks you to approve that revision, even
in Full access. GitHub auto-merge can’t enforce a condition about new
comments. Deployment is a separate step after the PR watch ends. The agent
needs access to the deployment run for the merged commit to verify it.

Settling or archiving the conversation ends its watches. Restoring it leaves
them off. A [captain’s direct workers](./captains.md#pull-requests-and-settling)
own their watches and report back. You can stop an existing watch on a worker,
including a conversation you moved in. While attached, the worker starts new
watches through the agent. Other delegated agents report PR work to their
parent, which owns the watch. Stop watching when handing the work back.

Snoozing the conversation keeps its watch active, including when a watch update
is already queued. Wake it early through the conversation's actions menu.

Choosing **Stop** for the conversation ends its watches and recursively stops
its app-owned delegated conversations and their watches. The pull request links
remain. Start a new watch explicitly when you want monitoring to resume.

An active watch reports comments and edits from other accounts, including replies
in review threads. A newly added required check produces an update when it passes,
even if the watch never saw it running. Incomplete comment reads wait for a complete
read before advancing. Host rate limits delay reads until the retry window ends;
the watch stays enabled and a requested refresh waits for that retry.

For GitHub pull requests, watching also reports the host's aggregate review decision
and changes in merge readiness. A comment with an unchanged review decision is
reported as new comments. The first read establishes a baseline; an existing approval
or request for changes is reported as a review decision, rather than a changed decision.
Updates distinguish a changed decision, confirmation on a new commit, and a decision
the host no longer reports. Passing checks, an approving review, and readiness
are separate signals. A ready update includes the head commit and GitHub's merge
state; it does not authorize the agent to merge. Readiness follows GitHub's merge
rules, so optional checks may still be non-passing. Merge queue updates distinguish
being ready for the queue from being in it or being ready for a direct merge.

If required checks pass while other CI checks are still pending, the watch can
send a second update when those remaining checks finish successfully. For a
GitHub head that never reports checks, it sends one informational update after
at least 15 minutes, on a subsequent read. This does not mean CI passed, and the
watch continues in case checks arrive later.

Test Rig checks the PR when you start watching. For GitHub.com, it also asks
GitHub to send live updates using your existing account. These trigger a fresh
read. Threads watching the same PR share reads, and the same account can
share a subscription. A check about every two minutes continues even if
live updates are unavailable. GitHub Enterprise uses polling. Test Rig
rereads quiet conversations at least every 30 minutes to catch edits inside
review threads that a quick check can miss.

The watch reports a PR that is already ready on the first read, reports when
readiness changes again, and reassesses new commits. Unknown or unavailable status
is never treated as ready. GitHub can publish a review before recalculating merge
readiness, so related changes may arrive in successive updates.

The watch reports when a check needs maintainer action and when GitHub removes
a PR from the merge queue without merging it. After a push, Test Rig waits for
checks on the new revision before reporting success again. If a queued update
also includes a review comment, the comment still arrives without the old
commit's check results.

A merge or closure ends the watch. The final update includes the person who
merged it and the commit when available. If the watching agent just merged
or closed it, Test Rig can skip a redundant wake. If the PR reopens, you can
watch it again before the saved PR card refreshes.

Test Rig stops a watch after ten comment-only updates in a row to prevent
automated reply loops. It also stops after eight consecutive failures such as
lost access to the PR. Temporary network errors and rate limits leave the
watch enabled. You can ask the agent to start watching again.

Adding another review finding to a conversation keeps earlier findings, attachments, and unsent text. Re-adding the same finding refreshes its context without duplicating it. Findings from different pull requests remain distinct, even when the requests share a number. A partial approval no longer changes **Review required** to **Approved** while GitHub still requires more reviews.
