# Workflows

A workflow coordinates several steps on one Test Rig server. It can run code,
ask agents for structured results, wait for a decision and pick up where it
left off after a restart. For one prompt on a timer, use a
[scheduled task](./scheduled-tasks.md).

## Enable and open Workflows

Choose the server under **Settings → Labs** and turn on **Workflows**.
On a headless server you can set `"workflowsEnabled": true` in its settings.
The feature starts off. The server runs workflows while it is awake, even
when the client is closed. Turning it off suspends runs. Re-enable it on the
same server to continue.

Open **Workflows** in the sidebar or choose **Open workflows** in the command
palette. The web and desktop clients can use a directly paired server.
The selected environment owns the files, projects, agents and history.

**Only enable files you trust.** Workflow code runs with the server owner's
filesystem and network access. It can use enabled integrations to write to
GitHub or Jira without a separate prompt. Review code and imported helpers
before saving them. Enabling the feature and reading or editing workflow
source in the app require terminal access.

## Try a decision

Under **Definitions**, create `release.ts`. You can also edit files in
`~/.test-rig/workflows/` on the server. A custom Test Rig home has its own
`workflows` folder. `TEST_RIG_WORKFLOWS` overrides that folder.

```ts
const { workflow, title, step, ask, stop } = T3;

export default workflow(
  "release-check",
  { version: 1, payload: Schema.Struct({ name: Schema.String, failures: Schema.Number }) },
  Effect.fn(function* ({ name, failures }) {
    yield* title(`Release ${name}`);
    const ready = yield* step("tests", { returns: Schema.Boolean }, Effect.succeed(failures === 0));
    if (!ready) return yield* stop("Tests failed");
    const answer = yield* ask("approve", {
      title: `Ready to release ${name}?`,
      data: { body: "All checks passed. Approval records this release decision locally." },
      humanOnly: true,
      choices: ["Approve", "Hold"],
      timeout: "1 day",
    });
    if (Option.isNone(answer) || answer.value.choice !== "Approve") return yield* stop("Held");
    return { approved: name };
  }),
);
```

On the machine running Test Rig, start a run with the local CLI.

```sh
test-rig workflow start release-check --input '{"name":"1.2","failures":0}' --key release-1.2
```

Open **Needs you**. Select **Approve** or **Hold**, or press a number and
then Enter. The example records a decision without publishing anything.
Repeated starts with the same key return the same run, even across versions.
Use a different key and `"failures":1` to try the early exit.

For help writing workflows, copy the [Test Rig Workflows skill](../../skills/test-rig-workflows/SKILL.md)
into your agent's skills directory as `test-rig-workflows/SKILL.md`. Tell it
which project to use, what should start the run, what output you expect and
which actions need your approval.

## Follow a run

**All runs** shows progress, results, errors and history. Open a step to
inspect its agent, steer it, or open the full thread. A new workflow agent
stays out of the normal thread list. An existing thread you continue keeps
its normal place. Use `title`, `tags` and `subject` to find related runs by
name, tag, thread, issue, pull request or URL.

- `agent` uses a registered project and its default model unless you select
  another configured model. Choose Codex, Claude Code or enabled GitHub
  Copilot. New agents use Auto or Full access. Use a separate worktree when
  several agents may edit the same repository.
- `returns` specifies a schema for an agent's result. Ask the agent to call
  `t3_submit_output` when it has the result. If it must finish a turn while
  waiting for other work, set `quiet` long enough for that work and ask it
  to submit on the later turn. Without `returns`, the step uses the final
  message of the turn.
- `ask` can show links and choices that require an explanation. To show the
  exact draft or change under review, put the Markdown in `data.body`.
  Other fields in `data` are available to workflow clients.
  Use `humanOnly: true` when you want the answer to come through the app.
  Ordinary questions can also be answered or withdrawn by a workflow client.
  Check for the exact affirmative answer **before** the action. Timing out
  returns `None`. An approval at the end cannot undo an earlier write.
- Use `invoke` for a child workflow. Use `concurrency` to cap simultaneous
  runs, or `within("builders", { limit: 1 }, …)` to serialize work on a
  shared resource. The inbox shows waiting runs as queued.

## Start automatically

- `every("1 hour")` runs on an interval of at least one minute.
  `daily("09:00", { weekdays: [1, 2, 3, 4, 5] })` uses the server's local
  time, with Sunday numbered zero.
- `webhook("build")` creates a secret path. Run `test-rig workflow hooks`
  and give the sender that path on your server. Anyone with the URL who
  can reach the server can start that workflow. Keep the path private,
  check sender signatures when available and treat payloads as untrusted.
  Workflows do not open a network port or provide a relay. A loopback
  server is reachable only on that machine. See [Remote access](./remote-access.md).
  A hook accepts GET, POST, PUT and PATCH, up to 1 MiB and 60 starts a
  minute. A repeated delivery ID or custom key prevents duplicate runs.
  Cookies and authorization headers are stripped. Other headers, the query
  and body may be recorded in run history.
- `issues.opened` and `pullRequests.opened` check for new items roughly
  once a minute from first registration. Use filters to narrow the queue.
  Use `pullRequests.wait` for GitHub checks, merge or closure. Inspect the
  final state since a closed pull request can end a checks wait.

## GitHub and Jira

Use the server's configured GitHub integration for issues and pull requests.
For a fork, [choose the GitHub repository](./source-control.md#choose-the-github-repository-for-a-fork)
that owns the issues and pull requests your workflow should use.

[Jira Cloud](./jira.md) requires an enabled connection and permission for
agent operations on the chosen project. Specify `tracker: "jira"` for a
Jira trigger, list or create operation on a GitHub project. Specify `scope`
when creating an issue across multiple connected Jira project keys.

A trusted definition can create and comment on issues, change their state,
comment on pull requests and perform supported pull request actions directly.
Agents using their own built-in tools still need their usual write approvals.
Disabling GitHub hosting leaves the separate Copilot setting alone.

## Edit and recover

The server reloads valid edits and keeps the last working definition when a
file fails to load. Use letters, numbers, dots, underscores and dashes in
`.ts` filenames. Put shared helpers in subfolders. Keep older versions defined
while their runs are unfinished. Give changed step sequences a new version.
Removing an active version retires its runs until you restore it.

If a file fails to load at startup, its schedules and issue and pull request
triggers keep their progress. Other workflows continue to run. When you restore
a retired version, its waiting runs receive any timeouts that came due.

**Resume** retries the failed step. By default failed code steps can resume
after 5, 20 and 80 minutes. An exhausted agent step needs a manual resume.

A tracker refusal follows the step's normal retry or fallback rules. If Test
Rig loses the reply, check the external item before resuming. **Resume can
repeat that request.** Cancel the run if the change already happened.
If a saved request changed, restore its original inputs before resuming or
cancel the run and reconcile the change manually.

Cancellation stops ongoing work and can run `onEnd` cleanup. It does not
reverse completed actions. Check the cleanup step for skipped tracker writes.
Use idempotency keys for your own external actions. **Skipped runs kept** in Labs limits skipped
history per workflow.

## Local commands

```sh
test-rig workflow list [--status paused] [--tag <tag>] [--subject <url-or-id>]
test-rig workflow show <run> --json
test-rig workflow questions [--kind <kind>]
test-rig workflow signal '{"choice":"yes"}' --run <run> --wait <name>
test-rig workflow signal '<json>' --workflow <name> --channel <channel>
test-rig workflow withdraw --run <run> --wait <name> [--reason '<why>']
test-rig workflow resume <run>
test-rig workflow cancel <run> [--reason '<why>']
test-rig workflow store list [prefix]
test-rig workflow store set <key> '<json>'
test-rig workflow store delete <key>
```

The CLI connects to a running server on loopback. For a separate MCP client
use `test-rig auth session issue --workflow-access read --json` and the
server's `/mcp/workflows` endpoint. Choose `operate` only for clients allowed
to start or change runs, manage stored values and retrieve secret hook paths.
The workflow-only token expires in five minutes by default. Keep it private.
