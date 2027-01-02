# Sidebar

The sidebar in web and desktop shows a flat thread list,
with active work shown as cards and settled threads as compact rows.

## Customizing the sidebar and theme

In an Auto or Full access thread outside Plan mode, ask the agent to change
the app’s appearance. For example, ask “Use the Ocean theme in dark mode” or
“Let long thread titles wrap and move the branch name above the title.”

A custom layout changes active, working and pinned cards. Status and actions
remain available at the top. Snoozed and settled threads keep their compact
rows. Choose **Settings → Appearance → Reset sidebar layout** to restore the
standard cards for the environment.

The agent can choose a built-in theme or publish a color palette. It can use
hex colors for individual parts of the interface, or generate a coordinated
palette from background and accent colors. It cannot add custom CSS, background
images or external resources. The environment stores up to 16 published
palettes. Ask the agent to update an existing palette to reuse its slot.

The web app and desktop apply the new selection once when this is their main
environment. Connecting another environment as a peer leaves your appearance
alone. Choose another theme or mode in **Settings → Appearance** at any time.
The agent sees the environment’s selections, which can differ from your local
choices.

## Header and footer

Use **Filter by project** beside the search box to choose one or more projects.
The filter applies to threads, section counts and search results, including older
settled threads. The button shows the selected project’s icon or the number of
selected projects. The sidebar remembers your selection on this device. Choose
**All projects** to clear it.

When you select one project, **New thread** starts a draft there even if you’re
reading a different project’s thread. With multiple projects selected, you’ll
get a project chooser. Each project in the filter has an actions button for its
name, grouping rule and removal. **Settings → Projects** also includes the
project’s new-thread defaults.

In the desktop app, back and forward arrows next to the app name move through the
pages you have visited, like a browser. They are dimmed when there is nowhere to
go. **Command–[** and **Command–]** on macOS, or **Ctrl+[** and **Ctrl+]**
elsewhere, do the same in both web and desktop.

The bottom of the sidebar has icon buttons for **Settings** and **Pull
requests**. A provider update notice appears to their right when one is
available.

## Search threads

Search by title, branch, project, linked pull request or message text. If you
use several environments, you can also search by environment name. Search
includes collapsed sections. Message matches show a snippet labeled **You** or
**Agent**. Selecting a snippet opens **Find in thread** at that message.

Use **↑** and **↓** to highlight a result and **Enter** to open it. The query
stays in the sidebar so you can check other results. Right-click a result or
press **Shift+F10** to open its actions without switching threads. Drag a result
into the composer to mention that thread. Press **Escape** in the search box or
use **Clear thread search** to return to the list.

## Sections

Drag one thread above or below another in Active or Pinned. A line shows
where it will land. You can also focus a thread and press **Alt+↑** or
**Alt+↓** (**Option** on Mac). Your order is saved. Move within the same
section to keep pins unchanged. Dragging into the composer still adds a thread
reference. With Working enabled, a thread that finishes or needs your
attention comes back to the top. You can move it again once it returns.

Below the active cards, the **Working**, **Snoozed**, and **Settled** sections
each show their thread count. Select a section heading to expand or collapse it.
Every section starts collapsed, and the sidebar remembers which ones you opened
on this device. When the list is short, the section headings sit at the bottom of
the sidebar, leaving active and pinned threads at the top.

The new design is on by default. It uses quieter read titles, clearer status
colors, and shorter cards for threads without a branch. Turn off **New design**
in **Settings → Labs** to return to the classic layout.

Working threads are dimmer than ready threads, and threads waiting on background
work use quieter titles. Hover or focus a row to brighten it. The open thread, selected threads, unread results,
and threads needing an approval or answer stay prominent.

**Needs you** appears when a task needs you to sign in or take another action.
If Claude finishes with an action still blocked by Auto, the thread shows
**Needs you** until you open it. The conversation explains what was blocked.
An approval request still has its own **Approval** label.

A scheduled check that has nothing to report leaves your earlier unread result
in place. **Mark unread** applies to the last result the agent reported.

New threads in a repository show their branch even if you never open **Changes**.
Opening a thread with a missing branch label fills it from that thread's current
checkout. Existing branch associations stay unchanged.

A branching-arrow icon before the branch name marks active threads attached to
a worktree, and search results show it too. Compact rows for settled threads
leave it out; hover over any thread to see its worktree name under the branch.
Threads using the project's main checkout and threads started with **No project**
have no worktree icon.

By default, settling a thread removes its worktree. If the worktree can't be
removed, for example because it has uncommitted changes, the icon turns
amber, including on settled rows. Hover over it to see why. Once you commit or
discard the changes, the worktree is removed within a minute and the icon goes
away. The thread stays associated with its worktree after removal; a new prompt
can recreate it.

Repository grouping keeps each fork separate from its upstream repository and from other forks. Checkouts of the same fork can still group together, using that fork's repository name.

## Thread groups in Labs

Turn on **Settings → Labs → Thread groups** for this machine. Right-click a
thread, choose **Add to group → New group**, and enter a name. You can select
several threads first, including threads in different projects on this server.
A thread can belong to one group at a time. Grouping does not move its files,
change its project, or include its side chats or delegated tasks.

A heading appears in each section with members of the group. Select the heading
to collapse or expand it. Threads awaiting approval, an answer or a decision
on a plan stay visible in the group. You can reorder members within their group
in Active and Pinned. Use **Move to group** to move a member or take it out.

Open the heading's **…** menu to take an action on eligible members across
sections. Review the list before confirming. It shows the loaded threads the
action will change and marks projects outside your filter. **Rename group**
and **Ungroup** also apply to archived and older members. Ungrouping keeps
the threads, their pins and their worktrees.

Choose **New draft in group** and a project from the menu to write a separate
draft. Return through the same menu to resume it. Your regular project draft
stays separate. The new thread joins the group when sent. Use **Remove group**
in the draft to send it without a group.

Choose an icon and color when creating or renaming a group. To reset its
icon, select **Default**.

Try asking the agent to “start two independent threads in this group to
check the API and the UI.” A new independent thread joins the conversation's
group. The first launch from an ungrouped conversation creates a group for
both. Visible forks follow the same rule. Agents can find other groups on
this server by name and ID, and can move a member by removing it first.
A thread joining a fully snoozed group can inherit its latest wake time.
Pinned threads and those already snoozed keep their own settings.

Turning off Thread groups hides the headings and keeps membership. Turn it
back on to restore the groups. Membership changes are limited to the primary
server and cannot move threads between machines.

## Generated titles

In **Settings → Threads → Text generation → Advanced**, use **Thread title instructions**
to ask for shorter titles, a particular language, or a naming convention. With
**All projects** selected at the top of the page, you edit the default; select a
project there to give it its own instructions. The instructions apply to new and
regenerated titles with any supported provider. Use the row's reset control to
inherit the default again.

## Working section

Busy threads fold into the collapsed **Working** section. Expand **Working** to
see them all. The thread you have open stays visible even when the section is
collapsed, and sidebar search still finds every thread in it.

Threads return to the top of the main list when they finish, fail, or need an
approval, answer, or plan review, including requests from delegated children.
A thread waiting on a background agent, another conversation, a command or a
monitor shows **Waiting** with the elapsed time. A [PR watch](pull-requests.md#watching-a-pull-request)
normally keeps the thread in Working while checks run. If the agent is
responsible for merging, the thread can stay there through the merge.
A thread can return to your inbox and still receive later PR updates.

A dev server or other process left running appears as **Running** with
**Stop** below the last message. The thread can still finish. Pinned,
snoozed and settled threads keep their own sections. Changing the sidebar
layout leaves the work running.

The Working section is on by default. To keep busy threads in the main list,
turn off **Working section** in **Settings → General**. The choice is saved on this
client and works in both web and desktop.

## Agent conversations

When a provider starts a subagent, open its conversation from the parent thread's
agent activity. Subagent conversations stay out of the main sidebar; independent
threads and forks remain visible. The child shows its messages, tools, model, effort, and current
status, with a link back to its parent. Provider-owned child conversations show
status controls in place of a composer; answer their approvals and questions in
the parent. Completed agents stay completed when a late completion update arrives.

Side chats do not appear in the sidebar; find them under **Side chats** in thread details.
See [Side chats](./side-chats.md) for how their context and lifetime work.

## Thread menus

Right-click a row or search result to act on that thread. You can keep reading
the open conversation while you copy another thread's ID, branch, or workspace
path from **Copy**. The submenu only shows values the thread has. **New on
branch** checks the actual checkout before opening the draft. It reuses the
thread’s worktree when there is one. If the checkout has moved, switch back
to the saved branch and try again. **Link PR** is available when GitHub is enabled.

Click the open conversation's title for more actions, including **Find in
thread**, **Auto-settle behavior**, and **Project settings**. You can rename
the thread from its title or its regular sidebar row. Search results have no
inline editor.

When several rows are selected, each action shows how many threads it can
change. **Unpin** acts on pinned threads, **Settle** skips settled threads and
work that needs to finish, and **Mark unread** requires a finished run. Stops
and cancellations do not count as unread completions. **Snooze** appears when
the whole selection can snooze. If Unpin confirmation is on, one prompt covers
the selected pins.

In a web menu, use Up and Down to move, Home and End to jump to the first or
last action, and Right to open a submenu. Enter or Space chooses the focused
item. Left or Escape returns to the parent menu. Escape again closes it.

## Thread notifications

In **Settings → General → Notifications**, choose how this device alerts you
when work finishes, fails, or needs input or approval. Both controls start off.
Test Rig must be open and connected to receive alerts.

- **Thread notifications** can show system notifications in the background,
  play sounds, or do both. Allow notifications when your browser or desktop
  requests permission. System notifications show the thread title. Sounds
  can also play in the foreground.
- **In-app notifications** shows an alert while you work in another thread.
  Choose **Open thread** to jump to the conversation.

Alerts follow the sidebar project filter. Snoozing a thread silences routine
completion alerts. Requests for help and failures can still get your attention.

## Settle, snooze, and archive

Older settled threads load as you expand the Settled section and choose **Show
more**. Its count includes threads that have not loaded yet. Search, thread
mentions, and direct links can still find and open those older conversations.

**Settle** moves a thread out of Active. **Un-settle** brings it back. In the
thread title menu, choose **Auto-settle behavior → Never** to disable automatic
settlement for this thread or **Follow settings** to restore it.

You can [settle a captain](./captains.md#pull-requests-and-settling) while it works.
Captains are excluded from automatic settlement.

If you ask an agent to settle its own thread, settlement waits until its current
turn completes successfully. A failed or interrupted turn leaves the thread active,
as does a queued message waiting for a response. The pending request expires after
24 hours or if the server restarts before the turn ends.

In **Settings → Threads → Auto-settle**, automatic settlement defaults to three days of inactivity,
with settlement after a pull request merges enabled. These server preferences
apply to both web and desktop clients. Closed pull requests can also settle
threads. Work in progress, pending questions or approvals, and background work the
agent is waiting on prevent automatic settlement. A running command in a thread
terminal, including a dev server, also keeps the thread active. An idle shell
allows automatic settlement. You can still settle the thread manually.
If Test Rig can't parse `settings.json`, automatic settlement and worktree cleanup
pause until you repair the file.

Disabling auto-settle on a thread prevents automatic settlement. Turn on **Keep threads with a pull request** to stop inactivity from settling any
thread that has a pull request; merged and closed pull requests still settle as
configured.

To be asked before unpinning a thread, turn on **Settings → General → Unpin
confirmation**.

[Worktree cleanup](./source-control.md#worktree-cleanup) runs separately from
settlement. An idle worker can inherit its parent’s eligibility for cleanup.
[Captain workers](./captains.md#pull-requests-and-settling) can settle as soon
as they deliver their results.

Choose **Snooze → Indefinitely** to hide a thread without setting a timer.
The ∞ symbol marks it in Snoozed. Choose **Custom…** for a date and time
or a duration. Both choices work for a selection of threads. **Wake thread**
or sending a message brings a thread back. A pin survives snoozing.

To change the choices in the snooze menu, open **Settings → Threads → Snooze
options**, or choose **Edit snooze options** in the Custom snooze dialog. Each
option is a duration, such as 3 hours, or a time on a day, such as 9:00 PM
tomorrow. A weekday means the next one after today. Menus list the options
soonest first and hide a today option after its time passes. You can keep up to
eight timed options. **Indefinitely** and **Custom…** are always available.

Snoozing keeps watches and scheduled work running. Routine completions,
notifications and subagent results arrive quietly. A new failure, approval or
question can bring the thread back early. Send or discard queued messages
from you before snoozing.

**Archive thread** removes a stopped thread from the usual list while keeping
its history. Open **Settings → Archive** to unarchive it. Archive is separate
from settling or deleting a thread.

In **Settings → Archive**, search archived threads by title, branch, project or
path. Results keep the archive’s order. Use **Unarchive** to restore a thread
to the sidebar. **Delete** permanently clears its history and follows your
deletion-confirmation preference.

## Resizing

Drag the sidebar edge to change its width. Releasing saves that width. Collapsing
the sidebar during a drag cancels the unsaved change; the restored width still
fits the current window.
