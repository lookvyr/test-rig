# Terminals

Open the bottom terminal panel with **Cmd+J** on macOS or **Ctrl+J** on Windows/Linux.
Its terminal tabs sit above the output. Select a tab to focus that terminal; **+**
opens another terminal in the current checkout. Session names, including setup
and project actions, appear on their tabs.

Choose a conversation's running-terminal indicator in the sidebar to open and
focus its existing terminal, including when it is already visible. If it belongs
to a split pane or the right panel, that layout is preserved. Opening an empty
bottom panel also reuses an existing session, preferring one with a running process.

With a terminal focused, **Cmd+Option+Up/Down** on macOS or **Ctrl+Alt+Up/Down** on
Windows/Linux switches to the previous or next terminal tab. The selection wraps
at either end. Customize these as **Terminal: Previous Tab** and **Terminal: Next
Tab** in Settings → Keybindings.

The split buttons create side-by-side or stacked panes inside the current tab.
Each pane has its own label and close button.

## Hide or close

Choose **Hide** to keep a command running in the background. Hover over the
button to see the configured shortcut. **Cmd/Ctrl+J** toggles the bottom panel.
**Cmd+Option+B** on macOS or **Ctrl+Alt+B** on Windows/Linux toggles the right
panel. Reopening a panel restores its sessions.

A pane’s **×** or **Cmd/Ctrl+W** closes just that pane. A tab’s **×** closes
all its panes. Closing stops the processes and clears the terminal history.
If a command is running or its status can’t be checked, Test Rig asks once
before closing any selected panes. **Cancel** keeps them all open. Idle and
exited shells close without prompting.

To disable the prompt, turn off **Settings → General → Confirmations → Confirm
closing busy terminals**. This preference applies to this device.

## Find in terminal

Focus a pane and press **Cmd+F** on macOS or **Ctrl+Shift+F** on Windows/Linux.
You can also right-click empty terminal space and choose **Find in terminal…**.
Find searches that pane’s scrollback and visible output, starting at the newest
match. Matches ignore letter case and can span a visually wrapped line.

Press **Enter** for the next match or **Shift+Enter** for the previous one. The
arrows wrap at either end. **Escape** clears the highlights and returns focus to
the shell. **Ctrl+F** remains available to the shell.

## Open a path or web link

Hold **Cmd** on macOS or **Ctrl** on Windows/Linux and click a local path to
open it in your preferred editor. Locations such as `src/日本/main.ts:12:4`
include the line and column. Paths with spaces work in Node stack traces,
inside quotes, and with shell escapes such as `./my\ script.sh`.
HTTP and HTTPS links open as web pages. Remote file URLs and network shares
are excluded from automatic path detection.
