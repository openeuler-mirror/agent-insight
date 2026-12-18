# Troubleshoot by symptom

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/platform/faq.md)

| Symptom | First check | Next step |
| --- | --- | --- |
| Cannot sign in | Web URL, port, account origin and activation | Sign in on the same site using a login password |
| Package unavailable | Selected OS and framework | Verify [deployment artifacts](deploy.md) and the address seen from the target machine |
| Online device, no traces | Collector user, container and Agent restart | Run a uniquely named task and check owner, time, filters and reporting destination |
| Traces available, historical scoring only | Device connectivity and advertised capabilities | Check WebSocket forwarding, device model and enterprise Agent identity |
| Trace missing from experiments | Indexing, completion, Agent scope, dataset version | Match the execution and input to the pinned version |
| Empty version analysis | Version tag and scope | [Compare versions](../observability/view-traces.md#compare-versions) |
| `TRACE_ANALYTICAL_UNAVAILABLE` | ClickHouse access from the API, database and permissions | Check availability and migration logs. Preserve volumes |
| Model save failed | Look for the entry before retrying | Verify the API log, endpoint and original encryption key |
| `MODEL_COMPLETION_TRUNCATED` | Response budget and model limits | Raise the budget or reduce the task. The connection probe timeout is separate |
| No behavioral retest button | Candidate source and state | [Download and test locally](../optimization/skills.md) |

Record time, route, error and request IDs, and a sanitized trace ID. Check `logs/server.log` and `logs/web.log` in the source deployment directory or [Compose logs](deploy.md#sign-in-and-verify). Keep commands containing keys, environment files and credentials private.
