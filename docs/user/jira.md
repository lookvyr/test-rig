# Jira Cloud

Link a Jira story to a conversation to keep its status, description, acceptance
criteria and comments beside the work. You can manage issues yourself while
your agent continues to use Atlassian MCP.

## Connect a project

1. In **Settings → Source control → Issue tracking**, turn on **Jira Cloud**.
   It starts off and works independently of GitHub.
2. Enter your site (for example, `team.atlassian.net`), Atlassian email and an
   [API token without scopes](https://id.atlassian.com/manage-profile/security/api-tokens).
   Select **Connect Jira**. Each environment saves its own credentials in its
   server's secret store. A remote environment uses the credentials saved there.
3. Choose **Connect project**. Pick a Test Rig project and account, then add
   the Jira projects you want to work in. The first is the default for new
   issues. Use **Make default** to change it. You can connect the same Jira
   project to several Test Rig projects.
4. If your team keeps acceptance criteria in a custom field, choose the field
   for that Jira project. The picker includes short text and paragraph fields.
   Check the field number if several names match.
5. Leave **Native Jira agent tools** off if you use Atlassian MCP for ticket
   research. Select **Save connection**.

Use **Add or reconnect account** to replace an expired token for the same
account or to add another account. Turning Jira off stops native requests and
keeps accounts, project connections and links. **Remove** drops one project
connection. **Disconnect** removes the saved account and its connections.
Existing thread links survive both actions. You can still unlink them with
Jira enabled.

## Work from a thread

Open **Thread details → Link Jira issue** in a saved thread, or choose
**Issues** from the right panel. Search by text, enter a key like `APP-42`
or paste the issue's Jira URL. A board URL with a selected issue works too.
Select a result's title to preview it. Use the plus button to link it. You
can link several issues to a thread and use the same issue in more than one
thread.

Select the issue key in the sidebar to reopen the ticket. For multiple links,
select the badge to choose a ticket. **Manage issues** lets you add or remove
links. Unlinking leaves the Jira issue unchanged.

- Use the status menu to see transitions Jira offers for that issue. A workflow
  that requires extra fields on a transition may need **Open in Jira**.
- Use the assignee and label controls to update the ticket. The pencils edit
  the title, description and mapped acceptance criteria. Paragraph fields
  support Markdown. A field can be absent on some issue types. Content that
  Test Rig cannot safely write back, such as mentions or attachments, stays
  read-only.
- Select a parent, subtask or linked issue to inspect it. The back arrow
  returns to the previous issue. Browsing leaves your thread links alone.
- **Comments** shows recent discussion and lets you post a comment.
  Service Management issues default to an internal note. Choose **Customer
  reply** deliberately to send a public reply. **History** shows recent changes.
- Switching threads or panels keeps unsaved edits and comments in memory.
  Reopen the ticket to pick up where you left off. **Cancel** discards a draft.
  Closing or reloading the app clears all drafts.
- If someone changes a ticket while you're editing, refresh the ticket. If your
  field changed, compare the latest text with your draft before choosing **Keep
  my draft** and saving, or cancel to keep the Jira version.

## Browse across projects

Choose **Issues** at the bottom of the sidebar, **Open issues** in the command
palette, or **Command–Option–J** on macOS (**Ctrl–Alt–J** elsewhere). Search
by text, key or URL. Filter by state, involvement, labels or assignee. **Views**
saves the current search and filters on this device.

Choose **New issue** to select the destination and issue type. Escape and
clicking outside the form keep your draft in memory for that Jira project.
Reopen **New issue** to continue, or choose **Cancel** to discard it.
Switching projects on the same account carries over the title, description
and labels unless the destination already has a draft. Choose the issue type
and assignee for the new project.
Test Rig offers issue types that can be created without a parent. Use Jira for
project-specific required fields that the form doesn't offer.

Open a ticket and choose **Link thread** to associate it with an existing
conversation. Select a linked thread's title to resume it.

## Choose what the agent can do

The integration never changes your Atlassian MCP configuration. Linking saves
the issue's key, URL and title with the thread. Test Rig asks agents to link
issues they work on. It does not automatically add the description, acceptance
criteria or comments to every prompt.

| With Jira connected | Native Jira actions available to the agent                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| Extra tools off     | `list_thread_issues`, `link_issue`, `unlink_issue`                                                      |
| Extra tools on      | All three above plus `list_issues`, `read_issue`, `create_issue`, `comment_on_issue`, `set_issue_state` |

Linking checks Jira to validate the ticket. Listing or removing saved links
uses local state. The extra tools are opt-in per Test Rig project. Creating,
commenting and transitioning through the native agent tools require your
approval. Manual controls work with either setting.

GitHub uses the same issue tool names. With GitHub enabled you may still see
those tools even when Jira access is limited to links. Ask for Jira explicitly
when searching or creating issues. For example, “Use Atlassian MCP to read
APP-42 and link it to this thread” works with the extra native Jira tools off.
