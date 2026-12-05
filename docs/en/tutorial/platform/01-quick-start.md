---
title: "Your first Trace"
description: "Sign in, register a model and Agent, install a client, and inspect a real Trace."
keywords: ["Agent Insight", "getting started", "Agent registration", "trace collection"]
changefreq: "monthly"
---

This tutorial completes the first Agent Insight workflow: configure a model, connect an Agent, and inspect its real execution. The sidebar **Quick start (快速开始)** groups available entry points into onboarding, observability, evaluation, diagnosis, and optimization. The steps below cover onboarding.

You will finish with a registered Agent, a usable model configuration, and a real uploaded Trace. UI labels are shown with their Chinese names where useful.

Run `bash scripts/deploy-docker.sh up` for a three-container PostgreSQL and ClickHouse installation. External database settings and network SQLite examples are in the [deployment guide](../../how-to/platform/deploy-docker.md).

## Prerequisites

- Access to the deployed dashboard, for example `http://localhost:3000` or your self-hosted address.
- A usable model API Key, such as OpenAI, DeepSeek, or another supported provider.
- An Agent environment to connect, with runtimes prepared according to that framework's installation guide.

If the dashboard is not deployed, follow [Docker deployment](../../how-to/platform/deploy-docker.md) first. If a service already exists, use the administrator's address.

## Recommended path

1. Sign in and confirm the Workspace.
2. Configure a model under **Model registration (模型注册)**.
3. Register an Agent under **Observability → Agents (运行观测 → Agent 概览)**.
4. Complete **Settings → Client installation (配置 → 客户端安装)**.
5. Trigger a real execution and locate its Trace.

For a custom code integration, first check [Trace HTTP ingestion](../../reference/observability/trace-ingestion.md) and the framework guide for protocol and identity requirements.

Agent RAS on Linux, WSL, or macOS needs Python 3.10+, pip, and shared libpython. OpenCode 1.x installation enables RAS by default; `AGENT_INSIGHT_RAS=0` skips it. Native Windows does not enable in-process RAS; use WSL for OpenCode and the installation command. See [framework compatibility](../../reference/observability/client-compatibility.md) for version-specific behavior.

## Step 1: Sign in and confirm the Workspace

Open the dashboard and sign in using the configured deployment mode:

- Default `LOGIN_MODE=standalone` uses an account and password. Follow these steps to **sign in for the first time and set a password**.

  1. **Get the initial password.** On a fresh deployment, the administrator username is `admin`. If the service started with a valid `AGENT_INSIGHT_ADMIN_PASSWORD`, use that password. Otherwise, the service generates a temporary password on startup and writes it to `$AGENT_INSIGHT_HOME/.admin_activation_password` on the machine running the service. For a source deployment or the default Docker bind mount, run the following command on the deployment host.

     ```sh
     cat ~/.agent-insight/.admin_activation_password
     ```

     With a named Docker volume, read it inside the container. Replace `agent-insight` with the container name.

     ```sh
     docker exec agent-insight sh -c 'cat "${AGENT_INSIGHT_HOME:-/data/agent-insight}/.admin_activation_password"'
     ```

     For a regular account, use the username and one-time activation credential from the administrator who created it under **Settings → Accounts**.

  2. **Sign in.** Open `/login` at the deployment address. Enter the username and put the initial password or activation credential in the **Password** field. Select **Sign In**.
  3. **Set a new password.** On the **Set Password** page, enter and confirm a new password, then select **Save** to enter the Workspace. Use this new password for future sign-ins.

  Existing users without a password can set one using a valid sign-in credential already stored in their browser. If that credential is unavailable, ask an administrator to reset the password.
- `LOGIN_MODE=idaas_oauth`: choose unified identity login and authenticate through IDaaS. Its unique UUID becomes the local account and data owner. The sidebar prefers an account alias when provided, otherwise the UUID. Signing out and back in returns to unified authorization.
- Legacy `ORGANIZATION_MODE=true`: keep using the existing organization gateway and Cookie flow; this is different from IDaaS OAuth.

If refreshing encounters a network error or a temporary server failure, stored credentials are retained, but authentication is not considered successful. Refresh after connectivity returns to verify your identity again. An explicit authentication rejection (401/403) requires signing in again.

![Dashboard showing Agent counts, calls, and average latency](../../../images/home.png)

With `scripts/develop_start.sh`, IDaaS mode checks status for readiness without creating an `admin` Key. Existing client Keys remain intact; obtain a missing Key from installation guidance after first login.

The OpenCode upload Key must belong to the account currently viewing data, for both ordinary and reliability Traces. If local keyless development explicitly uses `AGENT_INSIGHT_DEFAULT_INGEST_USER`, match the actual `User.username`: email in standalone mode or UUID in IDaaS mode, not an unrelated `admin` alias.

Confirm that the sidebar includes Quick start, Observability, Agents, Evaluation, Diagnosis, Optimization, and Settings. Use distinct Agents for development, staging, and production when maintaining several environments.

## Step 2: Register a model

Open **Settings → Model registration (配置 → 模型注册)**:

1. Choose register/add model.
2. Select the provider.
3. Enter the API Key and required endpoint.
4. Choose **Test connection and save (测试连接并保存)**.

![Model configuration showing providers and registered models](../../../images/llm.png)

This supplies the model dependency for generation, diagnosis, and evaluation. If connection testing fails, resolve it before proceeding; many analysis and Skill workflows require a working model. See the [model test API](../../reference/platform/model-connection-test.md) for deadline and error semantics.

## Step 3: Register an Agent

Open **Observability → Agents (运行观测 → Agent 概览)**, register an Agent, enter its name and requested details, then save and open its detail page.

![Registration dialog with platform, Agent name, and description fields](../../../images/agent_signup.png)

Use the name of the Agent actually used by the client so execution data can be shown correctly. OpenCode's default Agent names include `plan` and `build`.

## Step 4: Install the client

Open **Settings → Client installation (配置 → 客户端安装)**:

1. Select one or more Agent frameworks. For a Python application, choose **LangChain / LangGraph** for the Langfuse environment variables or **LlamaIndex Trace Collector** for its installer and registration code. Either option clears the Agent selection. Select it again to return to the Agent installer.
2. Copy the generated Linux curl command.

![Client installation page with commands for different operating systems](../../../images/install_guide.png)

3. Run it in Bash/Zsh on the Linux host where that Agent runs.
4. Check the configuration result. The command includes the current account Key, so it need not be entered again.

![Terminal showing installation and startup of OpenCode collection components](../../../images/install_client.png)

The installation command writes the platform address and Key. Shared collector updates, framework differences, and OpenCode 1.x/2.x migration are covered in [client compatibility](../../reference/observability/client-compatibility.md). Use that reference and the framework guide when capabilities are missing or Trace ingestion times out.

## Step 5: Verify a Trace

Send a real, simple request through the Agent, for example OpenCode:

![OpenCode conversation used to trigger Trace collection](../../../images/opencode_example.png)

Return to **Observability → Traces (运行观测 → 链路追踪)** and locate the new record.

![Trace details showing the call timeline and message content](../../../images/example_trace.png)

Confirm a new Trace appears, basic status/duration/Token information is available, and its detail page can expand the Trace tree and Spans. Tools and child Agents should appear when the execution used them. To review the conversation, open the Span list filters and select both **User** and **LLM**; click **All** to restore every type. For long sessions, **Jump to bottom** starts following refreshed content; scroll upward to pause and read history. Start by proving that data arrives and the main steps are readable; complete field coverage is a later check.

To locate a specific window, choose **Time → Custom time range**, enter a start and/or end date and time in the displayed browser time zone, and select **Apply**. Bounds include the selected second and apply to both the list and statistics. Cancel discards edits; choosing a preset clears the custom bounds. See the [Trace filtering guide (Chinese)](../../../zh/how-to/observability/view-traces.md#2-筛选区).

If nothing appears after about 30 seconds, check the collector log (`~/.agent-insight/logs/opencode_uploader.log` for OpenCode), client-to-server connectivity, selected Workspace, and whether the client Key belongs to the viewing account. Continue with the [FAQ, Chinese](../../../zh/how-to/platform/faq.md) if needed.

## Continue

- [Run your first evaluation](../evaluation/01-first-experiment.md).
- [Platform overview, Chinese](../../../zh/explanation/platform/product-overview.md) and [core concepts, Chinese](../../../zh/explanation/platform/core-concepts.md).
- [Model registration, Chinese](../../../zh/how-to/platform/settings/model-registry.md) and [client installation, Chinese](../../../zh/how-to/platform/settings/access-control.md).
- [Observability, Chinese](../../../zh/explanation/observability/overview.md), [evaluation, Chinese](../../../zh/explanation/evaluation/overview.md), and [Skill workbench, Chinese](../../../zh/explanation/optimization/skills/workbench-overview.md).

[中文权威版本](../../../zh/tutorial/platform/01-quick-start.md)
