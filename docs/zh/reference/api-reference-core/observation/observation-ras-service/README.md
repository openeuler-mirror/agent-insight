# observation-ras-service

定义记录和汇总任务 RAS 事件的契约。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [ObservationRasService](interfaces/ObservationRasService.md) | 记录 RAS 事件并按任务汇总。 |
| [RasEvent](interfaces/RasEvent.md) | 已存储的 RAS 事件。 |
| [RasEventInput](interfaces/RasEventInput.md) | 按任务上报时的原样表示的一个 RAS 事件。 |
| [RasTaskFaultSummary](interfaces/RasTaskFaultSummary.md) | 一个任务的异常计数。 |
| [RasTaskSummary](interfaces/RasTaskSummary.md) | 一个任务的 RAS 汇总状态。 |
| [RasTaskTrace](interfaces/RasTaskTrace.md) | 上报过 RAS 事件的任务及其匹配到的执行。 |
