# Coordinating threads

Ask an agent to find, inspect, or manage another Test Rig conversation on this server.
For example, “Find the checkout thread on the refunds branch, read its latest test
results and pin it.” Search checks titles, branches, pull requests and project names
along with messages. It starts in the current project. Name the other project to
search there. Pinning puts the thread above existing pins and keeps their order.

For ongoing coordination, [make a thread a captain](./captains.md). The
captain can manage several workers and bring their decisions back to you.

## Reading progress

An agent can read messages or inspect activity, including commands, output, file
operations, workflow IDs, and who sent a follow-up. A normal read starts with the
latest ten entries and one recent run. Entries are shortened to 500 characters by
default. The agent can page back or retrieve the rest of a long entry without
repeating the task. Large responses can contain fewer rows.

A thread waiting for input can need a question answered or an approval from you.
Ask the agent to check the question and answer from your instructions where
appropriate. Approvals still need your decision. A provider-managed subagent is
read-only. Send instructions through its parent.

## Sending and organizing work

- Ask the agent to send a follow-up now, or queue it for the next turn. It can
  inspect, edit, reorder or cancel queued messages, or move one into a running turn.
  Editing preserves attachments. A wait follows a promoted message or a restarted
  turn to the work that answers it.
- A live follow-up can reach the provider before the provider confirms reading it.
  An unconfirmed send is not a reason to repeat the request. Check the reply if
  Test Rig reports that delivery was interrupted. Test Rig can retry a message
  the provider explicitly discarded after the host turn completes.
- Name a thread and ask to change its provider, model or supported model options.
  Its existing permission and interaction modes stay in place.
- Ask to fork from the latest stable point of a named conversation. The new thread
  starts with that context and waits for a message. A related idle thread in the
  same project can receive context back. This operation transfers conversation
  context only and leaves Git branches and files alone.

See [permission modes](./permission-modes.md) and [delegated agents](./delegated-agents.md).
