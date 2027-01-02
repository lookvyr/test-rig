# Delegated agents

Ask the agent in a conversation to delegate a focused task, such as a code review
or investigation. Test Rig can run app-owned delegated agents using Codex
or Claude, including a different provider or model from the parent.
Provider-native subagents are a separate workflow and follow their provider's
context and workspace behavior.

Delegated conversations stay with the parent in **Agents**. They start without
the parent's sidebar group, pin, or linked pull requests. A live native
background agent can also delegate after its foreground turn ends, while it
still owns the latest run. Stop prevents further delegation from that run.

A [captain](./captains.md) can coordinate these workers and take over existing
conversations. Open the captain’s thread details to inspect its team.

## Questions

A delegated child's question notifies its parent. The parent can answer from your
instructions or ask you for the missing information. If the parent is waiting
for the child, a blocking question ends that wait so it can respond; completion
still delivers the child's result afterward. Questions the child asks while it
continues working also notify the parent. Approval requests still need your
approval. Pending child approvals appear above the parent conversation’s composer,
where you can review the request and approve or decline it without switching
conversations. A busy parent receives child questions during its turn when its
provider supports steering without interrupting tools; otherwise the notice waits
for the next turn.

When a child needs a secret, a sign-in, or an answer the parent couldn’t
provide, choose **Open thread** above the parent’s composer to go to that
child. Only you can answer a question marked for you, including one that asks
for a secret. When another thread answers, select **Answered by** in the
question’s history to open that thread.

Answering or dismissing a question cancels a parent notification that has not
started yet. Canceling or interrupting a delegated task dismisses its unanswered
async questions, so answering an old question cannot restart canceled work.

After a restart, an ordinary question can outlive the provider session that
asked it. Your answer then starts a new turn in the same conversation.
If the session handling a secret or an approval is gone, the agent needs to
ask again. Never put a secret in a chat reply. Stopping a child dismisses its
pending approvals.

## When Auto blocks a child

If an approval is waiting, review it above the parent’s composer. Approving
that request leaves the child in Auto. A decision already made by Auto can
instead appear as a blocked action in the child’s conversation. Claude marks
an unresolved block **Needs you**. For Codex, check the explanation on the
command or the interrupted turn.

If the provider stops the turn after repeated denials, open the child in
**Agents** and send a follow-up with instructions for how to proceed. You can
stay in Auto or select the model name, open **Permissions** and choose
**Full access** before sending. The child keeps its conversation. A denial
doesn’t restart the turn or change permissions by itself. Built-in GitHub
and Jira actions that need confirmation still ask in Full access.

## Workspace

In the same project, delegated agents share the parent's current checkout by default,
including its branch, worktree, and uncommitted changes. Edits made by either
agent are visible to the other immediately. Give parallel agents distinct files
or tasks when they will edit the same checkout.

Ask for a delegated agent in its own worktree when the task needs a separate
checkout. It starts from the parent's current local Git commit. Uncommitted
changes are not copied. New worktrees run the project’s setup action when
permissions allow. Synchronous setup finishes before the child starts. A folder without
a Git commit cannot create an isolated child.

You can ask the parent to delegate to another project on the same Test Rig
server. Name the project and say whether you want a separate worktree. For
example, “Have Claude check the release notes in Docs in its own worktree and
report back here.”

By default the child uses the other project's root folder, including its
uncommitted edits. A new worktree starts from that project's default branch
when available. A Scratch child gets a folder of its own. The parent's branch,
issue links and pull requests stay with the parent. The child uses the
destination project's tools and setup. Its questions and results come back
to the parent as usual. Hover over the agent in the conversation to see its
project and workspace.

Stopping preparation closes its setup terminal and removes the newly created
checkout. Once the child has started, Stop preserves its worktree and edits.
Failed setup preserves the bound checkout for inspection. If cleanup fails, its
path stays attached so you can find it. Retrying an accepted request with the
same `clientRequestId` returns the original task even if the provider no longer
lists its model. To start a new attempt after failure, use a fresh key and an
available model.
A child whose preparation failed or was stopped cannot resume through an ordinary
follow-up, which could otherwise bypass setup or use the shared checkout.

Separate top-level conversations can also use new or existing worktrees when
you ask for an independent conversation.

## Context and results

App-owned delegated agents start with the task prompt supplied by the parent.
Parent conversation history and attachments are not copied automatically, and
there is no include-history toggle. Ask the parent to include the relevant
requirements, findings, and file locations in that brief. A leading slash
command stays at the start of the prompt even when the parent assigns a role.

This controls the child's initial context, not which conversations it can read.
Existing project conversation access still applies. Context attached to the
parent from another project is not automatically granted to the child.

The child normally inherits the parent's provider, model, permissions, and
interaction mode. You can ask a parent in Auto to start a child with Full access
or a parent with Full access to start a child in Auto. Test Rig never switches
an inherited Auto request to Full access automatically. Provider restrictions
and Plan mode still apply.

App-owned children start at normal speed, even when the parent uses Fast mode.
Fast mode or another service tier must be explicitly requested for that child.
Other model options, such as reasoning effort, inherit when the model is unchanged.

Results return to the parent conversation. Returning findings does not merge
the child's conversation history or perform a Git merge. Shared-checkout edits
are already present; changes made in a separate worktree need a separate Git
integration step.

If a follow-up finishes without an answer, Test Rig can still show the last
report for that same task. If a provider fails after giving an answer, the
error appears alongside those findings. A held user follow-up keeps the result
open until you resume it or cancel the task.

A queued user message keeps its place ahead of newer task results. If the
provider fails to accept a completion notice, Test Rig can retry after five
seconds and once more after thirty seconds. Accepting the notice or stopping
the parent ends those retries.

For a Claude parent, automatic results wait for the current turn to finish so
delivery does not interrupt its tools. You can still explicitly steer the parent
while it works.

Open the child from its task row in the conversation, or from the right panel's
Agents tab. Thread details also lists agents in **Lineage**, alongside forks and
the parent conversation, with the agent title, model, status, elapsed time,
hover details, and Stop controls. Both Lineage and the full Agents tab group
completed agents under Previous agents. Inside the child,
use Open parent thread, or the parent's name in the header breadcrumb, to return
to the conversation that delegated the work.

When Test Rig shares its Codex home with the Codex desktop app, a completed
delegated Codex chat is archived in Codex after its result reaches the parent
and the chat goes idle or Test Rig shuts down normally. You can still open it
from the parent in Test Rig. Continuing the chat restores it in Codex.

Working children remain visible after the parent finishes its response, including
while you send a follow-up. Claude's native background children retain their tool
activity and results as they finish.
When a direct native Codex child finishes after its parent has ended its turn,
its result can automatically resume the parent. A parent already working receives
the result through Codex instead of starting another turn. Stopped parents stay
stopped, and grandchildren report to their own parent.

Delegated children can open and inspect their own integrated browser tabs while
you keep the parent conversation selected, including in the desktop app.
Background subagents can continue using conversation tools after the parent
response ends, while their original provider account still owns the work.
Stopping the work, archiving the conversation, or switching accounts ends that
access.

When automatic continuation after updates is enabled, a restart can resume a
conversation that was waiting on a native subagent, including a command running
inside that subagent. The agent receives the interrupted subagent’s identifier
so it can resume or restart the work. A command running directly in an already
finished conversation does not trigger an automatic continuation.

Completion updates identify the child and show its result preview. Open the
update to visit that child. The update keeps its reported outcome and time even
if the child starts more work.

If a child receives a follow-up, its existing row in Thread details updates to
show the new work. Its status, elapsed time, and preview follow the new run
instead of the original completed task. In the full Agents tab it returns to
the active list.

When a parent stops waiting after a timeout, the delegated task can still be
running. Ask the parent to inspect or cancel that task instead of launching a
duplicate. For an independent assessment, ask for a new delegated agent.
For discussion, clarification, or revision checks, continue with the existing
agent so it retains the conversation history.

When you configure multiple accounts for the same provider, agent hover cards
name the account, and provider-managed subagent status bars show its badge.
Configured account colors also appear in these indicators.
For app-owned children, hover cards also show saved effort and fast speed when
those settings match the child's model and account. Provider-native children
do not inherit these labels from the parent's settings.

## Waiting and launch limits

When Claude marks a background task as needing a human step, such as signing
in, the conversation shows **Waiting for you**. In **Settings → Maintenance**,
**Keep awake while agents work** also covers awaited background tasks, running
subagents and pending pull request checks. This can use more battery.

If a local provider reports overload or a rate limit, Test Rig delays new
delegated starts for that provider. Waiting parents take turns, and successful
starts gradually restore capacity. You can still stop queued work.

## Stopping delegated work

Stopping the parent stops its app-owned delegated children and their delegated
children recursively. It also ends those conversations' pull request watches
and prevents pending delegated results from automatically waking them again.
If a Codex goal was waiting for a result, Stop keeps it from resuming on its own.
Independent historical forks are not part of this cancellation tree.

To stop one child, use its Stop button in the Agents tab's Lineage list, open
the child and choose Stop, or ask the parent to cancel that task. The button
appears when you hover or focus an active app-owned child and stays visible on
touch devices. Stopping one child also stops its descendants; the parent and
siblings continue working.

Cancelling an already completed task also stops later work in its child
conversation. Its published result remains available. Provider-native subagents
follow their provider's interruption behavior and do not have this Lineage
shortcut.

A user Stop holds queued messages for Resume. Asking the parent to cancel one
task also removes that task's queued turns, including held requests from its
parent. An abandoned task without a surviving run can be cancelled too.

Finish or cancel active delegated work before archiving its parent. Deleting
a parent conversation or removing its project also deletes its app-owned
children, including archived descendants and children in other projects.
Removing only the child's project cancels its active task and leaves the
parent conversation available. Independent forks stay available. Removing
a worktree is a separate decision.

## Follow-ups

Ask the parent to send a follow-up to an existing delegated child when you want
to continue with its conversation history. A new follow-up turn gets its own
tracked task and returns its result to the parent. The original task keeps its
published result. An update that steers a running task stays with that task.
If a child returns while a background command is still running, its later result
is tracked as a follow-up and reported to the parent. Monitor progress updates
do not create follow-up tasks.

For an independent review round, ask for a new delegated agent. If you ask models
to discuss a question and converge on a recommendation, the parent can continue
with the same delegated participants without asking permission for each reply.

Agents can read effective snooze state and all linked pull requests through
conversation list and read tools. An agent can snooze a conversation indefinitely
by omitting the wake time. A timer, a message from you, a new failure, an
approval or a question can wake it. Completed work stays quiet.

## Claude workflows

When Claude runs a workflow with its Workflow tool, the workflow appears as one
subagent in **Lineage**, named after the workflow. Expand it to
see each phase with its agents and how long they took; hover an agent for its
model, status and result. Phases appear as the workflow reaches them, and a
finished phase stays collapsed to one line until you open it. **Script** shows the workflow script
Claude ran. Each agent in a workflow has a chat of its own: click its row to
read its prompt, thinking, tool calls and reply. Claude does not stream a
workflow agent's work, so its chat fills in as each progress update arrives.

While a workflow runs, the square button on its row stops it, even after the
turn that launched it has ended; the conversation's turn keeps going. Stopping
the turn, or a turn that fails, also stops the workflows it launched.
