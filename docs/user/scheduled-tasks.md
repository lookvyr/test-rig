# Scheduled tasks

Open **Settings → Scheduled Tasks** and choose **New task**. Select a project or
**No project**, enter the prompt and choose a destination. A task can run once,
at a fixed time on selected weekdays, or at intervals of at least one minute.
Test Rig only runs tasks while the selected server is running and awake.
Closing the browser leaves a separately running server active.

For multi-step jobs that need several agents, an approval or a saved result
between steps, see [Workflows](./workflows.md).

## Choose a destination

| Destination                      | What happens                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| **New thread each run**          | Each run starts its own conversation with the saved workspace, model and permissions.               |
| **Continue one thread**          | The agent can refer to the earlier conversation on each run.                                        |
| **Fresh sessions in one thread** | Each run starts a separate session without earlier context. The thread and workspace stay together. |

For either reusable destination, choose an existing thread in the project or
let the first run create one. Later runs follow that thread’s current workspace,
provider, model, project and permissions. With **No project**, Test Rig creates a
folder for each new thread.

New threads use the project’s default permissions unless you choose another
mode. Editing a saved task preserves its permissions. Open a thread’s details
panel to see its automations, pause or resume a task, edit it or run it now.
**Sent by automation** on a prompt links to the task while it exists.

## When the thread is busy

Tasks queue by default. For **Continue one thread**, choose **Steer when safe**
to let the prompt join an active turn if the provider can take it without
interrupting tools or restarting. Otherwise the prompt waits. The scheduler
leaves a queue held by **Stop** alone.

Before posting another recurring prompt to a thread, the scheduler checks for
an earlier queued copy. It also checks for unread steers and background work a
fresh session is waiting on. A task set to steer can move its queued prompt
into the running turn when that becomes safe. Separate threads can still run
concurrently. **Run now** deliberately requests another run.

## Optional shell check

Turn on **Run a shell check first** in the editor and enter a command you
trust. The command runs unattended on the selected server. For example,
`test -f ready.txt` on macOS or Linux allows the agent to run only when a
marker file exists. Do not paste secrets into a task or command.

The check runs in the bound thread’s workspace, a selected checkout, or the
project folder before a new worktree is created. If a thread’s worktree has
been cleaned up, the check can run in the project folder. The agent starts only
if the command exits with code 0 within 60 seconds. A nonzero exit skips this
occurrence. A timeout or launch error appears on the task. **Run now** skips
the check. Agents cannot configure a shell command through `schedule_task`.

## Read the result

The list follows the latest run through **Dispatching**, **Queued** or
**Running**, then **Completed** or **Failed**. A failure can include an error
from the agent or a stopped turn. An older server may only report **Sent**.
Open the receiving thread to inspect the work. A manual run returns after
dispatch, while the turn may still be queued or running.

Ask an agent to create, list, edit, pause or delete a task. `list_scheduled_tasks`
defaults to the current project. Use `projectId` to read another project and
`scheduledTaskId` to retrieve the prompt. A bulk listing leaves prompts out.
`run_scheduled_task_now` returns the receiving thread and its link on dispatch.
The caller needs Auto or Full access outside Plan mode.

## Timing, recovery and retention

- Fixed times use the server’s timezone. A run up to ten minutes late can
  still start. Test Rig reports a missed time and checks for a later slot
  that is still on time.
- An overdue interval runs once and keeps the original cadence. For example,
  a ten-minute task due at 09:10 that fires at 09:13 is next due at 09:20.
  A manual run starts a new interval unless you reschedule it during dispatch.
- A **Once** task uses the date and time you select in your own timezone.
  If the server is asleep, the task runs when it resumes. A manual run before
  the due time leaves the scheduled run intact. A successful run started at
  or after the due time removes the spent task and keeps the conversation.
  A failed task remains available to inspect or reschedule.
- After a restart, Test Rig checks saved delivery receipts before retrying
  interrupted slots and resumes watching unfinished turns.

Pausing prevents future automatic runs. **Run now** works even while paused.
Deleting removes the schedule. To stop work the conversation already accepted,
use **Stop** in the thread.
