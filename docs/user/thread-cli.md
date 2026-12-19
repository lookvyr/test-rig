# Manage local threads from the terminal

Use the **thread** commands in the Test Rig CLI to start work, follow a run or
collect a result in a script. Open Test Rig first. Run the commands on the same
machine, with the same Test Rig home as the app. If you chose a different
data directory, pass `--base-dir` to each command.

## Start a conversation

From a folder in an existing Test Rig project, run the following commands
in a POSIX shell. The first creates an idle Auto thread. The second sends
its first message and prints the answer when it finishes.

```sh
thread=$(test-rig thread start . --title "Review changes")
test-rig thread send "$thread" "Summarize the local changes" --wait
test-rig thread show "$thread" --messages 4
```

To start work immediately, include a message with `start`. Use `-` as the
message to read from standard input.

```sh
test-rig thread start . "Explain this project" --generate-title --wait
test-rig thread start . "Check the release notes" --worktree main --branch review-notes
```

The second command creates a Git worktree based on `main`. Without
`--worktree`, work starts in the project folder. The project argument can
also be a project ID.

## Follow an existing thread

| Command                                             | What you get                                                                                       |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `test-rig thread list`                              | Visible threads for this project, newest first. Use `--project` with another folder or project ID. |
| `test-rig thread show "$thread"`                    | The latest run and ten recent messages. Use `--messages 0` to omit messages.                       |
| `test-rig thread configure "$thread"`               | Current provider instance, model and options.                                                      |
| `test-rig thread send "$thread" "Review the tests"` | The delivery status and run ID. A busy thread normally queues the request.                         |
| `test-rig thread wait "$thread" --run "$run"`       | The result for a specific recent run. Omit `--run` for the latest one.                             |

To change the model, use `configure` with both `--provider` and `--model`.
Use an instance ID and model available in Test Rig. Repeat `--option key=value`
for model options. This leaves the thread’s permission mode alone.

## Script a result

All six commands support `--json`. For structured results, use
`--output-schema` with a local JSON Schema file when starting a run or sending
a message. With `--wait`, the CLI prints the submitted data. Adding `--json`
returns an object with the status, IDs and result.

```sh
test-rig thread start . "Count passing tests" --output-schema result.schema.json --wait --json
```

Waiting defaults to 30 minutes. Set `--timeout` in seconds. A timeout ends the
wait and leaves work running. Check the run with `show` or resume waiting
before sending the same request again.

Exit code **2** means Test Rig needs a response. A plain message can answer
a single eligible question. Open the app to review approvals, enter private
information or respond to a group of questions. Other errors return **1**.

## Access and privacy

Commands use the local app’s loopback connection. Each invocation obtains a
short-lived session with read access, adding permission to operate threads
for changes. Test Rig revokes it when the command exits normally. The CLI
does not accept an outside MCP endpoint or a remote server address. A local
command can still start real provider work or send a message to a Full access
thread. Treat scripts with access to your Test Rig home accordingly.

Avoid secrets in arguments and shell history. Command output can contain
conversation text and project details. Review it before sharing.
