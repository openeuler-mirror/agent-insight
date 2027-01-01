# Development guides

[Documentation](../../README.md) · [简体中文](../../zh/develop-guide/README.md)

The development guides describe how to develop extensions for the Agent Insight platform.

## Integration and storage

| Guide | Use case |
| --- | --- |
| [Agent platform integration](develop-agent-platform.md) | Connecting a new Agent execution environment |
| [OLTP database adapter development](develop-oltp-database.md) | Replacing the transactional database with an engine the platform does not support yet |
| [OLAP database adapter development](develop-olap-database.md) | Replacing the analytical database with an engine other than ClickHouse |

## Evaluation and reliability

| Guide | Use case |
| --- | --- |
| [Preset evaluator development](develop-preset-evaluator.md) | Adding a scoring rule that ships with the platform code |
| [RAS detector development](develop-ras-detector.md) | Adding a detector to runtime RAS that recognizes and records anomalies |
| [RAS recovery strategy development](develop-ras-recovery.md) | Adding a client-side recovery action after an interruption is confirmed, and verifying its effect |
| [Fault injection method development](develop-fault-injection.md) | Adding a fault injection method to Harbor reliability experiments, or connecting a single device fault trial |
