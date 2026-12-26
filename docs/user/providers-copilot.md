# GitHub Copilot

GitHub Copilot is optional and starts disabled. You can use it with local Git repositories even when GitHub hosting is turned off.

## Connect the CLI

1. Install the [GitHub Copilot CLI](https://github.com/github/copilot-cli) on the machine running your Test Rig environment. Start `copilot` in a terminal and follow its sign-in instructions. The CLI manages credentials and updates.
2. In **Settings → Providers**, select **GitHub Copilot** and enable it. If Test Rig can't find `copilot`, set **Command** to the full path of the executable on that machine.
3. Refresh the provider. Check the signed-in account and available models. A GitHub login can succeed even when your account or organization doesn't allow Copilot CLI access.
4. Open a project, start a thread, and choose **GitHub Copilot** in the model picker. Copilot Free may show only **Copilot Fusion** with **Standard** effort. This uses automatic model selection. Other accounts may also offer individual models.

To change accounts, use the CLI and refresh the provider. For multiple configurations, use **Add provider** and give each instance a name and its own CLI environment variables. To stop using a provider, stop active work and turn off its switch. This leaves your CLI sign-in intact.

## Work in a thread

Use the permissions menu to control tool approvals. Copilot's managed policies still apply. Review commands and file changes in the thread, answer questions in the composer, and send a follow-up while Copilot works to steer it. Use **Stop** to interrupt a turn. Review background work separately.

You can [fork a conversation](./composer.md#continue-from-an-earlier-response) while the original thread stays open. Wait for the current reply to finish, then choose **Fork from this response** on the reply you want to continue from.

To resume a local session, keep the same environment and CLI session storage available. A pending approval or question needs a live connection to the CLI and cannot be restored after the server restarts. Copilot does not support rewinding its conversation.

Choose which Test Rig MCP servers and skills to share with Copilot in **Settings → Tools**. Copilot can also load its own tools and project instructions. For a remote connection, these files and commands belong to the remote environment.
