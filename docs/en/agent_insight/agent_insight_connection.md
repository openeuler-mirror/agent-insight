# Logging In and Connecting the Agent

This chapter describes the first login and how to report agent runtime data through AcTrail. The **Client Installation** page provides the AcTrail Linux connection command.

## First Login

1. Open the platform address provided by the administrator, for example, `http://<server-address>:3000/trace`.
2. On the login page, enter your email address, for example, `user@example.com`.
3. Click **Sign In**.
4. Confirm that the **Trace Analysis** page opens.

When the email address is used for the first time, the platform creates an account and assigns an ingestion API key. Entering the same email address again uses the existing account. Use the same account for subsequent connections and queries.

In standalone mode, the email address is used as the account identifier. The platform does not verify email ownership and does not include password or email verification code flows. For shared deployments, the administrator must configure access control. Whether enterprise mode is enabled is configured by the administrator. After it is enabled, log in through the enterprise login entry.

## Connection Prerequisites

AcTrail and the target agent are an external collection environment that users install and manage separately. After the RPM installation of the Agent Insight platform is complete, confirm the following conditions on the Linux host where AcTrail actually runs:

- The target agent is installed and can execute tasks properly.
- AcTrail is installed and started, and the `actraild` executable can be found.
- The official AcTrail `otel-http` plugin is installed, and its version supports the full request and tool result export configuration.
- Bash, curl, and Node.js 20 or later are installed.
- The current user can manage AcTrail plugins and configurations with root or `sudo` permissions. When you use `sudo`, confirm that `sudo node --version` can also be executed. Configuring Node.js only in the nvm environment of a regular user may not meet this condition.
- The client can access the platform address that the browser displays.

The connection command on the page is used to configure the reporting plugin of an existing AcTrail.

## Configuring Data Reporting

1. Log in to the platform with the account to which these traces should belong.
2. In the left navigation pane, choose **Configuration > Client Installation**.
3. Check the current account, the platform address, and **Your API Key** on the right.
4. On the **Linux** command card, click **Copy**.
5. In the terminal of the Linux host where AcTrail runs, execute the copied command.

   The command on the page already contains the API key of the current account, so you do not need to replace the placeholders again. The command has the following form:

   ```bash
   curl -sSf "http://<platform-address>:3000/api/ingest/setup?key=<your-account-API_KEY>&yes=1&frameworks=actrail" | bash
   ```

   The example shows only the format. Use your own command from the page when you actually execute it. When the platform and clients are deployed separately, the platform address must be an address that clients can access. Do not mistakenly use `localhost`, which points to the client itself.

6. Complete the permission operations as prompted in the terminal.
7. Confirm that the terminal displays `AcTrail data integration configuration completed`.

The script may update and restart the AcTrail daemon to apply the collection configuration. After the script completes, the plugin instance name is `agent-insight.otel-http`, and the plugin configuration is located at `~/.agent-insight/actrail/otel-http.config.toml`. Data is sent to `/api/ingest/otel/v1/traces` on the platform.

The connection command that contains the API key and the plugin configuration must be managed as credentials. Do not copy them to public documents or public issue reports.

## Non-Default AcTrail Installation Directory

When you use a custom directory, set the corresponding variables before executing the command on the page. Set only the items that differ from the actual environment:

```bash
export ACTRAILD_BIN='/path/to/actraild'
export ACTRAIL_OPERATOR_CONFIG='/path/to/actraild.conf'
export ACTRAIL_PLUGIN_DIR='/path/to/plugins'
```

- `ACTRAILD_BIN`: Path to the `actraild` executable.
- `ACTRAIL_OPERATOR_CONFIG`: Path to the daemon configuration file. The default is `/etc/actrail/actraild.conf`.
- `ACTRAIL_PLUGIN_DIR`: Plugin root directory that contains the `otel-http` subdirectory.

If the plugin directory is not explicitly set, the script searches `~/.actrail/plugins/otel-http/`, `/usr/share/actrail/plugins/otel-http/`, and `/etc/actrail/plugins/otel-http/` in sequence.

## Verifying the Connection Result

1. Following the usual AcTrail usage, start a real agent task with `actrailctl launch`.
2. Return to Agent Insight and choose **Runtime Observability > Trace Analysis**.
3. Select a time range that covers the task execution time.
4. Find the trace that corresponds to this task.
5. Open the trace details.
6. Check the agent, LLM, and tool nodes as well as the input, output, and other information to ensure that they match this task.

Running only the connection script does not generate a real service trace. The existing sample data on the page also cannot replace this connection verification.

## FAQs

| Symptom | Handling Method |
| --- | --- |
| Node.js is reported as not found. | Install Node.js 20 or later on the host where AcTrail runs, and confirm that `node --version` can be executed. |
| `actraild` is reported as not found. | First complete the AcTrail installation and check `PATH`, or set `ACTRAILD_BIN`. |
| The `otel-http` plugin is reported as not found. | Install an AcTrail version that contains this official plugin, or set the correct `ACTRAIL_PLUGIN_DIR`. |
| The full request or tool result export configuration is reported as unsupported. | Upgrade AcTrail as prompted, and then run the connection command again. |
| Root permissions are reported as required. | Run the command with an account that has the required permissions, or configure available `sudo` permissions. |
| The configuration is complete, but no trace appears in the list. | Confirm that the plugin is loaded, the platform address is accessible, the API key belongs to the current account, and a task has actually been executed. Clear irrelevant filters and query again. |
| The original traces cannot be found after switching accounts. | View data with the account to which the reporting command belongs. To change the owner, copy and run the connection command again from the new account page. |
