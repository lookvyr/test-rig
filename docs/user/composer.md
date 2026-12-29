# Composer drafts and stashed prompts

Switching conversations focuses the destination composer, including with
**Cmd+1–9** on macOS or **Ctrl+1–9** on Windows/Linux. Existing terminal panels
stay open. Choose a terminal tab, pane, or running-terminal indicator to type
in that terminal instead.

You can switch conversations while the first response is starting. Returning to
the conversation loads its saved messages and current activity without a reload.
Sending a follow-up after switching threads continues the existing provider
conversation and keeps its title and context.

## Markdown while editing

The composer renders headings, bullet and numbered lists, blockquotes, bold,
italic, strikethrough, and inline or fenced code as you type or paste Markdown.
Fenced code uses syntax highlighting when its language is supported. Drafts and
sent prompts remain Markdown, and copying formatted content copies Markdown.
Links, tables, and task checkboxes remain literal Markdown in the composer.

Nested lists use the same markers while editing and after sending: bullets use
filled circles, hollow circles, then squares; numbered lists use numbers,
lowercase letters, then lowercase Roman numerals. Deeper levels keep the third
marker style.

Tables in messages offer **Expand table cells** or **Collapse table cells** only
when a cell would be cut off without wrapping. The control updates as content or
the available width changes. Use **Copy table** to copy as Markdown or CSV.

**Enter sends the prompt**, including from a list or code block. **Shift+Enter**
continues the current list or inserts a line in code. Use Shift+Enter on an empty
list item to leave the list; in code, use it after two trailing blank lines to
continue below the block. **Tab** accepts a file, chat, skill, or command suggestion. To send with **Cmd+Enter** (**Ctrl+Enter** on
Windows and Linux) instead, choose it in **Settings → Chat → Send shortcut**; plain
Enter then inserts a new line. **Cmd+Enter for multiline** needs the modifier only
once the prompt has more than one line. The `/` menu also lists skills; turn that off
in **Settings → Chat → Advanced → Show skills in slash menu**.
File and skill references inside code remain literal text.

Context references use colored text and icons in the composer and messages.
Their colors adjust to the current theme; interactive references underline on
hover. The conversation stays centered whenever the thread details card has
enough room beside it.

Use **Shift+Enter** on an empty quoted line to leave a blockquote. Text typed
after leaving the quote stays outside it when you send or copy the prompt.

## Referencing another chat

Type **@** followed by part of a chat title to find it alongside file suggestions.
Chat matches come from the current environment, with the five most recently
updated matches first. The current chat and archived chats are excluded from
search. A bare **@** continues to show files.

Select a chat with **Tab** or a click to insert a reference chip. You can also
drag a sidebar chat into the composer, or select several sidebar chats and drag
them together. Click a chip to open its chat; select or backspace over it to
remove it. References survive draft reloads and stashing, and remain clickable
in sent messages.

A reference lets the current agent read that chat's history when needed. It
does not copy the full conversation, start the referenced agent, or send it a
message. References can point to another project in the same environment;
reading permission does not grant permission to change or message that chat.
An existing reference can still be read after its chat is archived. A deleted
chat's reference shows that it is unavailable, and reading it reports that it
is no longer available.

## Follow-up messages

While the agent is working, sending a follow-up steers its current turn. Type
your message to show **Steer message** beside Stop. Enter and the button do the same
thing. Follow-ups are not saved as a queue of future turns.

Send stays disabled while the turn is starting or cannot accept steering. Your
draft stays in the composer until you send it. Once the agent finishes, sending
starts a new turn. This also applies to side chats.

Stop is available while an interruptible turn is preparing or starting, as well
as while the agent is working. After an interrupted turn, **Resume thread** can
continue where the agent left off when the composer is empty and the provider
supports continuation. You can also send your own follow-up.

The interruption row identifies whether you, an agent, or the provider stopped
the run. An agent's supplied reason appears there too. If a saved command still
shows Running after it finished on the server, Stop refreshes that command's
status without removing the surrounding history.

Stop also ends pull request watches and stops delegated descendants recursively.
It discards pending wakes whose output lived only in the provider process and
holds durable automatic notifications until you resume. Server restart recovery
also discards those provider wakes and holds durable notifications.

### Messages interrupted by a restart

With **Settings → Maintenance → Continue threads after restarts** enabled,
Test Rig can send a thread's first message if a clean restart interrupted it
before the agent started. The server must come back within five minutes.
If Test Rig can't safely send an unstarted message, it keeps it in the queue
for you to review. If the thread still needs a new worktree, choose
[**Retry setup**](source-control.md#worktree-setup-progress) first.

## Reading earlier messages

**Scroll to end** appears when the latest content is below the visible conversation,
including while a new prompt is being positioned. Blank space reserved beneath a
new prompt does not count as unread content. The button disappears once the end
is visible, including after resizing the window or collapsing output.

Sending near the end brings the new prompt into view. If you are more than 300
pixels above the content end, sending preserves your reading position instead.
Choose **Scroll to end** or scroll back to the bottom to resume following replies.
This also applies to side chats. Sending from search-history results returns to
the live conversation.

## Incoming approvals and questions

A new approval or blocking question waits while you are typing in the focused
composer. It appears after 1.5 seconds without a draft edit, when you move focus
away, or after you send. Your unsent draft returns after you answer. A request
that has already appeared is not hidden again when you resume typing. This also
applies to side chats.

While a request is held, Send keeps its normal meaning: it steers the active
turn when steering is available. It does not submit your draft as a question
answer or decline a held approval. Nonblocking questions keep their separate
answer controls.

Approvals appear in the conversation rather than in the composer, and the
composer stays usable while one waits. Once an approval has appeared, sending a
message declines it and redirects the agent, or delivers your text as feedback
when the approval supports it. See Permission modes for details.

## Plans and attachments

When legacy plan mode is enabled, text feedback can refine a proposed plan.
Adding an image sends your feedback and image together as a new message. Use
**Attach images** to choose images from your computer, or paste them into the composer.

A structured question can be collapsed while you read the conversation. Expand
it to answer. If its provider process can no longer accept an answer, the
controls explain that it cannot resume instead of offering an unusable submission.

## Start fresh in a chat

In an idle chat, choose `/clear` from the slash menu or send that command by
itself. A banner confirms that your next message will start a new provider
session. Choose **Cancel** to keep the current session. Switching chats keeps
the banner with its chat until you send, cancel, or reload the app.

Earlier messages remain readable and files stay in place. The agent starts
without the prior conversation, including when you switch providers. Anything
you attach or quote in the new message still goes to the agent. A failed send
leaves the banner in place so you can retry or cancel.

## Context compaction

A fork can run `/compact` as its first message when it inherits conversation
history. A fork whose transferred context contains no history still needs a
conversation before it can compact.

The work log distinguishes compaction in progress, completed compaction, a
stopped compaction and a failed compaction. Stopping or interrupting compaction
does not count as successful completion. **Context window** in Thread details
shows the current context usage, which is separate from cumulative token usage.

For a provider that supports compaction, select **/compact** from the command
suggestions.

While a compaction runs, you can still send a message: the send button reads
**Skip compaction and send**. Sending stops the compaction, which shows as
stopped rather than failed, and your message runs next.

Claude compacts on its own as its context fills. Set **Auto-compact after** in a
Claude provider's settings to a number between `100000` and `1000000` to choose
when, for example `300000`. Leave it empty to use Claude's default, or the
`autoCompactWindow` in Claude's own settings files, including a model's
`modelSettings` entry. When that point is known, **Context window** in Thread
details says "Compacts automatically at about N tokens" and marks it on the bar. Claude
compacts about 33,000 tokens before the number you set.

**Compact idle threads** in **Settings > Providers > Advanced** decides what happens to an
idle Claude thread with at least 200,000 tokens of context. Each Claude
provider's settings can override it:

- **When you return** (the default) offers to compact when you come back after
  Claude's prompt cache has expired. A **Compact** chip with the thread's token
  count shows next to the send button. While it is on, sending summarizes the
  history first, then sends your message; the working row reads "Compacting
  for 12s" and the result is titled "Context compacted before sending". Click
  the chip to switch it to **Keep** and send with the full history. Answering
  "Don't ask again" to Claude's own compact question hides the chip too. The
  cache lasts about an hour on a Claude subscription and 5 minutes with an API
  key, Bedrock or Vertex.
- **Before the cache expires (beta)** compacts the thread shortly before its
  prompt cache expires, so coming back does not reprocess the whole
  conversation. The timing follows the cache lifetime Claude reports for the
  last request: usually 1 hour on a subscription and 5 minutes with an API key,
  or whatever your Claude prompt cache TTL setting chose. The thread shows one
  compaction status with its reason, followed by the result when it finishes.
  There is no extra `/compact` message bubble or duplicate working row. The
  thread list keeps showing your last turn: the thread does not switch to
  Working, become unread or send a notification, and **Mark unread** still
  works. Failures show their reason in the compaction status and surface like
  any failed turn. It is skipped when the
  thread is waiting on a question, approval, background work or a pending
  merge-back, and when the cache has already expired, for example after the
  computer slept. Waiting compactions do not survive a restart. When the
  window is missed, the **Compact** chip from **When you return** shows instead.
- **Never** skips idle compaction and Claude's question when you return. Claude
  still compacts automatically when the context fills, and you can still
  compact by hand.

## Goals

With Codex and Claude, send `/goal` followed by what "done" means, for example
`/goal all tests in packages/api pass`. The agent keeps working across turns
until it judges the goal met. The sidebar shows **Goal** while it works, and a
line at the end of the conversation shows the goal and its progress.

- `/goal` alone shows the current goal. `/goal clear` removes it.
- Codex also supports `/goal pause` and `/goal resume`. Stopping a Codex goal
  pauses it; the line then offers **Resume** and **Clear**.
- Stopping Claude ends the current turn, but the goal stays set. Claude checks it
  again at the end of your next message.
- A goal command runs as its own turn. Wait for the active turn to finish
  before sending one.

## Agent-prepared attachments

An upload prepared by an agent belongs to the conversation that prepared it.
That conversation can send it to an allowed target or discard the pending copy;
another conversation cannot claim or discard it by its upload ID. Discarding a
pending upload keeps any copies already delivered to messages. Older pending
uploads without ownership information must be prepared again before an agent
can send or discard them.

## Agent-prepared project launches

When an agent starts a project conversation in a new worktree, Test Rig runs
the project's automatic setup action before starting the new agent. A synchronous
setup action must succeed first. Setup failure leaves the conversation with its
original message and an error. Actions configured to run asynchronously may
continue after the agent starts. Launching in the project checkout or an existing
worktree does not run the automatic worktree setup action.

Deleting a project removes its conversations from the app and keeps the
repository files.

## Threads without a project

Choose **No project** in the new-thread project picker, click **or start without a
project** under the heading, or use **New thread without a project** in the command
palette. The shortcut is **Cmd+Alt+N** on macOS or **Ctrl+Alt+N** elsewhere. You can
also start without a project from the empty welcome screen.

Each conversation gets its own folder under `~/.test-rig/scratch`. The agent,
terminal, and file browser use that folder. The folder is ready before you open
a terminal or browse files, including before the first message. These threads have no Git branch,
worktree, checkpoints, or turn diffs. Deleting a conversation keeps its files.

Before sending, you can switch between **No project** and a project using the
heading's picker without losing the prompt. If the draft has terminals, trying
to change projects explains that you need to close them first. Changing projects
never moves or restarts a running shell. If an older draft has
terminals in its previous workspace, Test Rig keeps them running and asks you to
close them before preparing the new folder. Existing conversations cannot be
moved into a project.

This option is unavailable if the app's data directory is inside a Git repository.

## Switching providers and models

Use the model picker to continue a conversation with Codex, Claude Code, or [GitHub Copilot](./providers-copilot.md). Choosing a provider or model updates the composer; it takes effect
when you send your next message. If a turn is running, sending to a different
provider interrupts it and continues with the selected provider. Send waits
until the running turn is ready to accept a follow-up.

The new provider receives conversation context. Long histories may omit older
items from the initial handoff; the agent can retrieve them from the thread's
history. Switching back reuses the provider's conversation when possible and
supplies the intervening context.

A side chat can use any provider for its first message, then keeps that provider.
Provider-native child conversations remain read-only.

## Effort and speed

The model button names the model and its effort, such as **Opus 5.5 High**. Open
it to choose a model on the left and its effort level and other options on the
right; speed and permissions sit at the bottom. The picker stays open while you
change options, and after you pick a model focus moves to that model's levels.
Press Escape or click outside to close it. Model options in Settings use a menu
that closes after each selection.

## Drafts and stashes

Use **Cmd+Z** on macOS or **Ctrl+Z** elsewhere to undo an edit. When you
switch chats, Test Rig keeps a limited undo and redo history for the 20 most
recent drafts in this window. Answering an agent's question uses a separate
editor. Reloading restores saved drafts and starts a new undo history.

If a send fails while you're writing another message, your new draft stays in
place. Send or stash it, then choose **Restore** in the notification to recover
the unsent message. Keep the notification open until you're ready to restore.

With an empty composer, press **Up Arrow** to recall your most recent sent prompt.
This prepares an editable draft; it does not change the earlier message.

The new-thread heading gives longer project names more room and adapts to the
space left by open sidebars. Hover over a shortened name to see the full name.

Text and attachments entered while a new thread's worktree is being prepared
remain in the composer when setup finishes.

When you leave a thread with unsent text or attached context, an amber pen marks
it in the sidebar. The marker disappears when you return to that thread or clear
its composer. Changing a model or another thread setting alone does not mark a
thread as having an unsent draft.

Press **Cmd+S** on macOS or **Ctrl+S** elsewhere to stash the current prompt,
images and chat references. The stash holds 20 prompts. At capacity your draft
stays in place. Delete or restore an entry to make room. If a pasted image is
still processing, wait for its thumbnail and try again.

With an empty composer and one saved prompt, press the shortcut again to
restore it. With several prompts the shortcut opens the stash menu. You can
look through the stash while answering an agent's question. Finish the answer
before stashing or restoring a prompt.

If an image is too large or the browser cannot save the complete prompt, the
draft stays in place. Restoring appends to your draft and keeps the selected
model. If the draft cannot be saved, the prompt stays in the stash.

Stashed prompts sit behind the **Stash** tab on the composer's top edge, which
shows the count and briefly highlights when you stash. Select it to open the
stash above the composer: navigate with the arrow keys, restore with Enter, and
delete an entry with **Cmd+Backspace** (**Ctrl+Backspace** elsewhere) or its
**×** button. Escape, the stash header, or a click outside closes it. A prompt that ends
in a file, skill, or chat chip restores with that chip intact. Stashes made in
another window appear here automatically. Custom keybindings for
the stash action also use this behavior.

Choose **Undo** in the deletion notification to return a prompt to the stash.
If the stash filled up again, make room and choose **Undo** again.

## Moving between turns

When you leave a running thread, its next completion shows an unread indicator
in the sidebar, including its first reply. Opening the completed thread clears
that indicator. Switching to a different provider's thread does not mark the
background thread as read.

In a conversation with multiple turns, move the pointer beside the conversation
minimap to reveal **Previous turn** and **Next turn**. These move from your current
reading position to the adjacent user message. A control is disabled when there
is no turn in that direction; **Next turn** also stops at the end of the conversation. You can still select a minimap marker to jump
directly to a particular turn.

The controls share the minimap's side gutter and appear when there is room beside
the conversation.

## Conversation history and Find

Long conversations open with their recent turns. Choose **Load earlier turns** at
the top to read further back. Ordinary turns stay together with their tool activity;
very large turns load in smaller sections so opening a conversation stays responsive.

Press **Cmd+F** on macOS or **Ctrl+F** elsewhere to find text throughout the
conversation, including earlier turns that have not loaded yet. Previous and
next match controls move between results. Closing Find returns to the recent
conversation view.

Tool details show the input, status, and command exit code when available. Raw
tool output is omitted from the conversation details.

## Continue from an earlier response

In an idle chat, choose `/fork` from the slash menu to continue from the latest
completed reply in a new chat. Your draft and attachments stay in the original.
The shortcut appears when there is a reply you can fork from.

Choose **Fork from this response** to start a separate conversation from an
earlier response. The fork opens with history through that response; later turns
in the original conversation are excluded. Continue in the fork or use **Open
parent thread** to return to the original. Both chats remain available after
reloading.

If the provider can't copy the original session after several tries, Test Rig
starts a fresh session and shows a notice in the fork. It sends the saved
conversation through the selected reply, subject to the model's context limit.
Messages from before the last `/clear` at that point stay out of the new session.

To bring what a fork found back to its original conversation, open the fork's
**Lineage** panel and choose the merge button on the original conversation's
row, or ask the fork's agent to merge back. The merge button is available once
a run in the fork has finished. Test Rig then adds a short summary of the
fork's turns since it split off (messages, commands run and files changed) to
your next message in the original conversation, so its agent sees what the fork
learned. Merging copies no files and changes no Git state: edits the fork made
stay in its checkout. Merging again before you send that next message, from
the same fork or another one, replaces the earlier summary. Messages Test Rig or
an agent sends to the original conversation leave the summary waiting for yours.

A fork is a separate chat in the sidebar; a `/side` conversation stays inside its parent.
Forking a conversation does not create a Git worktree or isolate file changes.
Test Rig does not rewind conversations or edit sent messages; use a fork to try
another direction. Checkpoint diffs remain available for reviewing file changes.

## What the thread is doing now

Below the last message, quiet one-line notes show what the conversation is
doing between turns. Notices that need you, such as errors, a changed branch,
or a usage limit, stay above the composer.

- **Background work.** Subagents, PR watches, and commands the agent is waiting
  on read **Waiting**, for example `Waiting · Watching pull request #42`. A dev
  server or other process the agent left running reads **Running**. A subagent
  shows its latest activity. **Details** lists each task with its command and
  live output, **Open** opens a lone subagent's conversation, and **Stop** ends
  all of the background work.
- **Syncing.** While messages load or catch up, a line says so.
- **Goal.** An active `/goal` and its progress.
- **Snoozed, settled, or woke.** For example `Snoozed, 2h left · Wake now`,
  `Settled 3h ago · Un-settle`, or `Woke from snooze · Dismiss`. Sending a
  message also wakes or un-settles the conversation.

## Recovering from provider limits

When a provider stops a chat because of a usage limit, a banner shows its reported
reset time. **Resume at reset** schedules one continuation for that chat;
**Cancel auto-resume** cancels it. If the reset has already passed, choose
**Resume now**. Without a reliable reset time, send a message to retry manually.

**Snooze until reset** hides the chat until that time. Snoozing never sends a
message by itself. **Wake now** reverses the snooze without canceling a scheduled
continuation; cancel auto-resume separately if you want both off.

To apply these choices automatically, open **Settings → Threads** and enable
**Auto-resume limited threads**, **Snooze limited threads**, or both. Both settings
are off by default. Changing these defaults does not cancel choices already
scheduled in a chat; use that chat’s controls to cancel or wake it.

Recovery needs the Test Rig server running and survives a server restart. New
messages, archiving, settlement, a provider change, or canceling recovery prevent
an outdated continuation from starting. A provider failure with a missing or
already-expired reset time never starts an automatic retry loop.

Codex and Claude can report reset times for this recovery flow. Test Rig does not infer a reset time from an error message.
