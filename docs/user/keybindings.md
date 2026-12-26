# Keybindings

Edit keybindings from **Settings** → **Keybindings**. That page lists every command, its current
shortcut, whether it is a default or your own, and warns about conflicts.

Settings opens in a large dialog over your thread. Close it with **Escape**, the
close button, or a click outside the dialog to return to the same conversation
and unsent draft. If a menu or another dialog is open inside Settings, Escape
closes that layer first. Thread and composer shortcuts are paused while Settings
is open; settings search remains available with **/** or **Cmd+F / Ctrl+F**.
Settings fields that save when you leave them also save when you close Settings
with Escape.

The same configuration lives in `~/.test-rig/userdata/keybindings.json` on the machine running the
server, if you prefer editing it directly. Test Rig writes the built-in defaults into that file on
first run, and adds any new defaults on later startups unless a rule of yours already claims the
command or the shortcut.

The file is a JSON array of rules.

```json
[
  { "key": "mod+g", "command": "terminal.toggle" },
  { "key": "mod+shift+g", "command": "terminal.new", "when": "terminalFocus" }
]
```

Invalid rules are ignored. An invalid file is ignored entirely, and the server logs a warning.

## Command palette search

**Cmd+K / Ctrl+K** also finds actions inside submenus. For example, search for
“New thread in my-project” to start a draft in that project directly. Up to three
matching submenu actions appear under **Suggestions**. If a submenu search has
no matches, the palette searches commands, projects, threads, and messages globally.

For a saved conversation, search under **Current thread** to pin, snooze,
wake, settle, rename, or archive it. Type **Copy thread ID** to go straight to
the ID. Settling or snoozing from the palette advances to the next available
thread, just like the sidebar. The title menu keeps the conversation open.

## Rule Shape

- `key` (required): shortcut string, like `mod+j`, `ctrl+k`, `cmd+shift+d`
- `command` (required): the command ID to run
- `when` (optional): boolean expression controlling when the shortcut is active

## Key Syntax

Modifiers: `mod` (`cmd` on macOS, `ctrl` elsewhere), `cmd` / `meta`, `ctrl` / `control`, `shift`,
`alt` / `option`.

Examples: `mod+j`, `mod+shift+d`, `ctrl+l`, `cmd+k`.

## Commands

Bind `thread.toggleRead` to mark a finished run read or unread and
`thread.regenerateTitle` to request a fresh title. Both start unbound. A
running, interrupted, or cancelled turn cannot be marked unread. The title
command is unavailable while a title is being generated.

Bind `composer.increaseEffort` (**Composer: Increase Effort**) and
`composer.decreaseEffort` (**Composer: Decrease Effort**) to step through the
selected model's reasoning levels without opening the model picker. Both are
unbound by default and available in the command palette. Increase wraps from
the highest level to the lowest; decrease wraps from the lowest to the highest.
Changes are saved like selections in the model picker. Models without reasoning
levels do nothing.

Commands are IDs like `terminal.toggle`, `commandPalette.toggle`, `preview.refresh`, and
`chat.new`. Project scripts are addressable as `script.{id}.run`, for example `script.test.run`.

`filePicker.toggle` opens file search for the active project and defaults to `mod+p`.
`projectSearch.toggle` searches inside the active project's files and defaults to `mod+shift+f`.
Repeating either shortcut closes that search, and switching shortcuts replaces the open search.
`themeEditor.toggle` opens or closes the floating theme editor and defaults to
`mod+alt+shift+t`. Select a color label to spotlight the elements that use it; select the label
again to clear the spotlight. The swatch and hex field keep that color selected while you edit it.
Use **Inspect** to pick an element in the app and reveal its color token. Inspect disarms after one
successful pick; its hover glow and badge preview the element and token that click will select.
**Cancel** or `Escape` exits Inspect and clears its selection and spotlight.

The command palette searches active thread titles, projects, branches, user messages, and final
agent responses across connected environments. **Threads** shows title and metadata matches;
**In messages** shows matching excerpts below them. Message results arriving later do not move
the thread matches above. Choose a message result to open the conversation with Find at the
matching message, including older history.

Message search matches all entered words and favors words close together. It ignores letter
case and Latin accents, and accepts straight or curly apostrophes. At least one word needs three
characters; two-character CJK words are also supported. Agent-generated notices, archived
threads, and subagents stay out of message results. Independent forks remain available.
Thread search matches each word separately, in any order, at the start of a word. It ignores
letter case and accents, skips filler words such as "the" and "for", and tolerates one typo
when nothing matches exactly. Titles count most, then pull request numbers, then pull request
titles and branches, then project names. Type a pull request number (`2288`, `#2288`, or
`pr 2288`) or paste its link to find its thread. When a thread matched by something other than
its title, its second line names the field, such as **PR**, **Branch**, or **Project**. The
default worktree branch prefix (`test-rig/`) is ignored, so it does not match every thread.

Among equally strong matches, threads you used recently or open often come first; whole-word
matches still outrank partial ones. The palette also remembers which thread you chose for a
search for three weeks: typing that search again, or a longer one that starts with it, lists
that thread first. Opening the same thread repeatedly within ten minutes counts once. This
history is kept by the environment, so every client connected to it shares it. Groups are
ordered by their best match, so typing a command's name lists it above threads that only
mention it. While threads match, other groups show their best three results, and the thread
you have open is listed last.

Press **Cmd+F** on macOS or **Ctrl+F** elsewhere to find a word or phrase in the open
thread. This shortcut is configurable as `thread.find`. The compact find bar only
appears when invoked. **Enter** and **Shift+Enter** move forward and backward through
matches; the arrows wrap at either end. **Escape** closes the bar and leaves the
conversation at the selected passage.

Find searches user and assistant messages, including commentary and code. It does
not search separate tool logs, terminal output, attachment contents, or hidden
prompt context. Matching ignores ASCII letter case and repeated whitespace.
Older matches open a small section of surrounding history without loading every
intervening turn; **Scroll to end** returns to the latest conversation. Terminal
and integrated-browser focus retain their own keyboard handling.

The full command list and the current defaults are shown in **Settings** → **Keybindings**, which
always matches the build you are running. Use that rather than a copied list.

`chat.new` and `chat.newLocal` create a draft using the destination environment's
and project's model, permissions, and workspace defaults. When the project has
no configured model, the viewed conversation's model can carry into the draft.
Interaction mode can also carry forward. To keep a worktree, use the explicit
**New thread in this worktree** action in the branch toolbar. When the sidebar
is filtered to one project, `chat.new` starts there. If there’s more than one
project to choose from, `chat.new` opens the project chooser. `chat.newLocal`
keeps using the current thread or draft’s project.

`thread.stop` interrupts the running turn in the active conversation. It has no default
shortcut; assign one in **Settings** → **Keybindings**.

## Thread and panel shortcuts

With the bottom terminal focused, **Cmd+Option+Up/Down** on macOS or
**Ctrl+Alt+Up/Down** on Windows/Linux selects the previous/next terminal tab.
Tabs follow their displayed order and wrap at either end. A single tab stays
unchanged; switching tabs focuses its terminal, or the first pane in a split tab.
Find **Terminal: Previous Tab** and **Terminal: Next Tab** in **Settings** → **Keybindings**
to customize them. Existing `terminal.previousGroup` and `terminal.nextGroup` bindings continue to work. Their defaults use `when: "terminalFocus"`, so
the same keys can be assigned another action with `when: "!terminalFocus"`.
Right-panel terminals retain the separate Left/Right tab shortcuts below.

With a terminal pane focused, **Cmd+F** on macOS or **Ctrl+Shift+F** elsewhere
searches that pane’s output and scrollback. Use **Enter** and **Shift+Enter** to
step through matches. **Escape** returns focus to the shell.

**Cmd+Shift+F** on macOS or **Ctrl+Shift+F** elsewhere toggles the open right panel
between its normal width and full view, keeping the left sidebar visible. Terminal
Find takes priority when a terminal pane has focus on Windows/Linux.
With the right panel hidden and focus outside a terminal, the
same shortcut opens project search. Customize **Right Panel: Toggle Full View**
(`rightPanel.toggleMaximized`) in Settings → Keybindings.

- `mod+shift+p` (`thread.pin`) pins or unpins the active thread.
- `mod+shift+s` (`thread.settle`) settles the active thread or restores it to active. Threads that are running or waiting for input cannot be settled.
- `mod+w` (`rightPanel.close`) closes the active right-panel tab, or hides the panel if it is open with no tabs. When no panel is open, the normal window or browser close behavior applies.

These defaults yield to terminal focus: `mod+w` closes the focused terminal, and the thread shortcuts are inactive. Pin and settle apply to saved threads in environments that support those actions.

`mod+alt+arrowleft` / `mod+alt+arrowright` (`rightPanel.previous` / `rightPanel.next`) cycle through the open right-panel tabs in their displayed order, wrapping at either end. On macOS, use **Command–Option–Left/Right Arrow**; on Windows/Linux, use **Ctrl–Alt–Left/Right Arrow**. These work while the sidebar, main chat, or panel is focused, including browser pages and terminals. A hidden panel or fewer than two tabs is left unchanged. Customize them in **Settings** → **Keybindings**.

`navigation.back` (`mod+[` by default) and `navigation.forward` (`mod+]`) move
through the pages you have visited, like a browser's back and forward buttons.
They are inactive while a terminal has focus.

`mod+alt+j` (`issue.open`) opens the [Issues page](./jira.md) when Jira is enabled.

`mod+alt+p` (`pullRequest.open`) opens the Pull Requests workspace. In that view,
`mod+alt+1` through `mod+alt+9` (`pullRequest.jump.1` through `pullRequest.jump.9`)
select the first nine pull requests in the filtered, displayed order. Hold those
modifiers to see the row badges. The sidebar's `mod+1` through `mod+9` thread
shortcuts remain available; releasing Alt/Option switches the badges back to them.

**Cmd+Option+D** on macOS or **Ctrl+Alt+D** elsewhere toggles thread details
(`threadPanel.toggle`). **Cmd+Shift+T** or **Ctrl+Shift+T** reopens the most recently
closed eligible panel view (`view.reopenClosed`). Closed terminal sessions are
not restored.

With the empty right-panel launcher focused outside an editor or dialog, use
**B**, **T**, **F**, or **D** for Browser, Terminal, Files, or Review. Arrow keys
and Enter also select a launcher item.

## Move between workspace areas

Press **F6** or **Shift+F6** to move keyboard focus to the next or previous area:
the Threads sidebar, the conversation, the message input, thread details, the right
panel, and the bottom terminal. The home and Pull Requests pages are areas too.
Hidden areas are skipped, navigation wraps around, and each area returns focus to
the control you last used there. F6 also leaves a focused terminal or embedded browser
page. While a dialog is open or a menu has focus, F6 does nothing.

In a web browser, plain F6 may move to the browser's own address bar. Use **Cmd+F6** /
**Cmd+Shift+F6** on macOS or **Ctrl+F6** / **Ctrl+Shift+F6** elsewhere instead. Customize
**Focus Next Workspace Area** (`workspace.focusNext`) and **Focus Previous Workspace Area**
(`workspace.focusPrevious`) in **Settings** → **Keybindings**.

## Copying terminal output

Select terminal output and press `cmd+c` on macOS or `ctrl+shift+c` on Windows/Linux.
You can also choose **Copy** from the selection menu or right-click the selected output.
On desktop, **Edit** → **Copy** copies the focused terminal's selection.
To copy a link without selecting text first, right-click it and choose **Copy Link**.
`ctrl+c` still interrupts the running terminal command.

Right-click empty terminal space and choose **Paste** to send clipboard text
to that terminal. Closing a busy terminal asks for confirmation by default.
**Hide** keeps the sessions running. See [Terminals](terminals.md) for details.

## `when` Conditions

A `when` expression is evaluated against context keys describing the current UI state. The keys
the app supplies today are `terminalFocus`, `terminalOpen`, `previewFocus`, `previewOpen`, `rightPanelOpen`, and
`modelPickerOpen`, and `pullRequestsView`. The set is open and grows over time, so treat that as the current list rather
than a fixed one. Any key the running app does not supply evaluates to `false`.

Operators: `!` (not), `&&` (and), `||` (or), and parentheses.

Examples:

- `"when": "terminalFocus"`
- `"when": "terminalOpen && !terminalFocus"`
- `"when": "!terminalFocus"`

## Precedence

- Rules are evaluated in array order.
- For a key event, the last rule where both `key` matches and `when` evaluates to `true` wins.
- Precedence is across commands, not only within the same command. A later rule for a different
  command can take a key away from an earlier one.
