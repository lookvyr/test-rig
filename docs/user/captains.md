# Captains

A captain is a thread that coordinates other threads. Give it an outcome, and
it can split up work, follow progress, ask for decisions and bring the results
back to one conversation. Its workers use their own tools and workspaces.

## Start a captain

1. Turn on **Settings → Labs → Captains** for the machine where the projects live.
2. In a new thread, type `/captain` and select it. Choose the provider and
   workspace as usual. You can also use **New captain** in the command palette,
   or choose **Make captain** from an idle thread’s menu to keep its history.
3. Describe the outcome you want. The captain decides how to split the work
   and which threads to start or reuse. You can put the request right
   after `/captain`.

> /captain In Dispatch, exporting Pending orders gives me every order, and
> a comma in a customer’s name shifts the columns. Fix both bugs, add
> regression tests, and update the export guide in Handbook.

Name the projects when the work spans repositories on the same server.
You can specify a provider, model, or separate worktrees when those choices
matter. New workers inherit the captain’s permission mode by default.

## Follow the work

- Stay in the captain’s conversation to give new instructions, see progress
  and read results. The sidebar shows when the team is working and when
  someone needs you. If plans change, tell the captain while it works.
- The details card groups workers by status and puts requests for you first.
  Select a group heading to collapse or expand it, or **Show more** to see
  more results. With eight or more workers, search by title, project, model,
  branch or PR. Busy, blocked and failed subagents can appear alongside
  their worker. Finished subagents stay inside their worker’s conversation.
- Answer questions and review approvals above the composer. Use the arrows
  to move between requests or fold the card to read the conversation.
  Selecting a worker that needs you brings up its request. Answers go to
  the thread that asked. The captain can handle routine questions first.
  Approvals, sign-ins and questions reserved for you go straight to you.
  If you use the legacy Plan mode, answering a card continues the current
  plan. Switch to **Build** and send a message to start implementation.
- Select a worker to open its conversation beside the captain. Choose
  **Open in main view** for more space. **Ask the captain** adds a reference
  to that worker to the captain’s draft. You can edit the draft before sending.
  Provider-created subagents are read-only.
- Use **Show captain activity** in the team card to see tool calls and
  reports. Choose the eye again to hide them. Reopen the card with the
  thread details button.
- Use **Stop** in a worker to interrupt that worker. **Stop all threads** in
  the team card interrupts the captain and its team, ends their PR watches
  and leaves file changes in place. It stops the current work. On a later
  turn the captain can ask a stopped worker to resume. Tell it if you want
  to drop a task entirely.

## Pull requests and settling

A direct worker links and monitors its own PRs, handles feedback and reports
the outcome to the captain. A report alone leaves the PR linked to the
worker. The captain can watch a PR that no worker is handling. You can stop
a watch on a worker. If you previously asked the captain to track that PR
until merge, tell it when that assignment ends. Otherwise it can ask the
worker to start watching again. You can link Jira tickets on the worker itself.

New workers can settle once their results reach the captain and they have no
outstanding work, questions or watches. Conversations you moved in keep the
usual settlement rules. To continue, tell the captain what to change. It can
return to a settled worker. Worktrees stay by default. If you enable
[cleanup](./source-control.md#worktree-cleanup), Test Rig can recreate a
removed checkout from its branch and run project setup before work resumes.

**Auto-settle behavior → Follow settings** only applies when the thread
is an ordinary conversation. While it’s a captain, merging or closing
a linked PR and reaching the inactivity limit all leave it active. The
saved preference applies again if you choose **Stop being captain**.
Settling or archiving the captain stops the team’s watches and keeps the
links. Restoring the conversation leaves those watches off.

You can **Settle** a captain mid-turn. It keeps working with its team, including
queued messages. Settling dismisses the captain’s own pending questions and
declines its live approvals. Answer those first if you want to give a specific
response. A new reply or request for your input brings the captain back to the
active list. Use **Stop all threads** to interrupt the team.

If a settled captain reaches a usage limit, it can still receive new results
from workers. It won’t retry the interrupted turn automatically while settled.

## Bring in an existing conversation

Choose **Move to captain** in a thread’s menu, drag it onto the captain in
the sidebar, or ask the captain to take it over by name. You can move a
selection or a [thread group](./sidebar.md#thread-groups-in-labs). When you
make a grouped thread a captain, you can bring the rest of the group with it.

The thread keeps its project, checkout, history, permission mode, Jira links
and [PR watches](./pull-requests.md#watching-a-pull-request). Running work
continues. The captain can read the results and send follow-ups.

Use **Undo** just after a move, or open a worker and choose **Remove** to
return it to the sidebar. Removing it leaves its work running independently.
If you finish more work there and move it back, the captain hears about it.
**Stop being captain** returns conversations you brought in and lets the
captain work directly again. These controls remain available after turning
off Captains in Labs.

**Deleting a captain deletes its entire attached team**, including conversations
you moved in, their children and workers in other projects. Choose **Remove**
first to keep a worker, or **Stop being captain** to return the conversations
you brought in. Removing a project also deletes any captains in that project
and their attached teams.
