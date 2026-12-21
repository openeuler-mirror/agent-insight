# Accounts, model registration and web search

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/platform/settings.md)

## Accounts

Administrators create or import users under account management. Copy the username and activation password at creation and deliver privately. Users set a personal password when prompted. Each user should copy their own collector command so traces are attributed correctly.

| Credential | Purpose |
| --- | --- |
| Login password | Browser session |
| Installation key | Personal collector setup and eligible device registration |
| Device credential | Reconnection and task delivery |
| Model API key | Access to the provider, separately configured on the platform and the Agent |

## Platform models

1. Sign in as the task owner. Choose **Model Registry → New Model** and a provider. For custom endpoints specify the protocol and exact model ID. Model registrations belong to the signing-in account, so each member manages their own models and cannot see another account's entries.
2. Enter the provider’s key and required headers. Avoid duplicate authentication headers. Choose **Test & Save**. Verify the saved entry and default selection.
3. Enable a model for the full Skill evaluation. Built-in OpenCode needs streaming. Diagnostic tools also require tool calls. Test a real task after the connection check.
4. Remote OpenCode uses device settings. Registering a platform model leaves those settings unchanged. Use the [local gateway](../observability/inference-gateway.md) for request correlation.

The API resolves and checks the target address before saving, testing or calling a model. Link-local, multicast, reserved and cloud metadata addresses are always rejected. Loopback and private-network addresses are available only to platform administrators; members use publicly reachable addresses. Inside a container, `127.0.0.1` addresses that container and is a loopback address. Project custom prices remain administrator-maintained.

For a custom model, you can set **Maximum output tokens** (1 to 32768) under **Advanced settings**. The smaller of the model and task limits applies. For example, a model limit of 8192 reduces a request for 16384 tokens to 8192, while a connection test still requests 24. Clear the field and save to remove the limit. The platform ignores limits saved in older registry entries.

When neither the model nor the task specifies a limit, OpenAI-compatible requests use the provider default and Anthropic Messages requests use 16384 tokens. If your custom endpoint supports fewer tokens, enter its supported limit.

![Provider settings](../../../images/model-config.en.png)

## Platform usage

Usage statistics are restricted to platform administrators. The API enables stored statistics with `AGENT_INSIGHT_USAGE_ENABLED=1`. Open `/usage` as an administrator and compare the summary and feature details over the same period. Distinguish disabled statistics, lack of permission and an empty period. Use the dashboard for model tokens and costs.

## Web search and secrets

Under **Configuration → Web Search**, check available services and settings. Test network access from the API environment separately from model connectivity.

Preserve `PLATFORM_SETTINGS_ENCRYPTION_KEY` across deployments and replicas. A newly generated key cannot decrypt earlier credentials. See [backup and restore](backup-and-restore.md).
