# 基础能力 API

内容整理自 `apps/server/rest-interfaces/foundation/` 下的 OpenAPI 契约，与契约不一致时以契约为准。

基础能力 API 按子模块组织：模型配置与单价、文档解析与制品上传、设备登记与客户端安装、设备命令通道、RAS 能力与集中配置、受管故障注入、个人快速开始引导、平台用量统计，以及平台后台任务与 Agent 交互回复。

## 模块约定

认证、请求体、幂等键、分页、错误体和 HTTP 状态码的对应关系属于平台通用约定，各模块一致，见 [REST API 通用约定](../conventions.md)。基础能力 API 的模块约定如下：

- **路径分布**：按子模块分布在 `/v1/platform/...`、`/v1/projects/{projectId}/platform/...`、`/v1/projects/{projectId}/clients/...`、`/v1/access/admin/usage/...` 和 `/install`。
- **分组**：资源页按子模块分组，页面文件名以子模块英文短名开头。

## 资源

| 分组 | 资源 | 路径 | 用途 | 对象 |
| --- | --- | --- | --- | --- |
| Agent 运行时 | [Agent 交互回复与后台任务](agent-runtime.md) | `v1/platform` | 回复 Agent 的提问或授权请求，并查询后台任务状态 | [InteractionReply](agent-runtime.md#interactionreply交互回复请求对象)、[BackgroundTask](agent-runtime.md#backgroundtask后台任务对象)、[BackgroundTasks](agent-runtime.md#backgroundtasks后台任务列表对象) |
| 通用能力 | [文档解析](document-parsing.md) | `v1/projects/{projectId}/platform/document-parsing` | 提取 PDF 或文本文件的正文 | — |
| 设备管理 | [客户端安装](client-install.md) | `—` | 下载客户端安装脚本和安装资产，生成一次性安装令牌 | — |
| 设备管理 | [设备注册与状态上报](device-registration.md) | `v1/projects/{projectId}/platform/reliability/clients` | 设备用安装令牌换取身份，上报心跳并确认配置加载结果 | [Capabilities](device-registration.md#capabilities设备能力声明对象)、[DeviceRegistration](device-registration.md#deviceregistration设备登记请求对象)、[ExecutionCapability](device-registration.md#executioncapability执行能力对象)、[HostInfo](device-registration.md#hostinfo主机信息对象)、[PlatformCapability](device-registration.md#platformcapability平台能力对象)、[RegisteredDevice](device-registration.md#registereddevice已登记设备对象)、[Heartbeat](device-registration.md#heartbeat设备心跳对象)、[ConfigLoad](device-registration.md#configload配置加载结果对象)、[ConfigSnapshot](device-registration.md#configsnapshot配置快照对象) |
| 设备管理 | [设备命令与消息](device-commands.md) | `v1/projects/{projectId}/clients/{clientId}` | 登记投递给设备的命令，建立命令 WebSocket，并查询消息状态 | [CommandEnvelope](device-commands.md#commandenvelope命令消息信封对象)、[Delivery](device-commands.md#delivery消息投递状态对象)、[Artifact](device-commands.md#artifact产物对象)、[Command](device-commands.md#command设备命令对象)、[ExecutionInput](device-commands.md#executioninput执行输入对象)、[ExecutionResult](device-commands.md#executionresult执行结果对象)、[SourceTrial](device-commands.md#sourcetrial评测来源记录对象) |
| 设备管理 | [客户端管理](client-management.md) | `v1/platform/reliability` | 查询客户端，维护平台级 RAS 配置覆盖并通知设备同步 | [Client](client-management.md#client客户端对象)、[ClientPage](client-management.md#clientpage客户端分页对象)、[RasField](client-management.md#rasfieldras-配置字段对象)、[RasScalar](client-management.md#rasscalarras-标量值对象)、[RasSchema](client-management.md#rasschemaras-配置-schema-对象)、[RasSection](client-management.md#rassectionras-配置分组对象)、[RasConfig](client-management.md#rasconfig客户端-ras-配置对象)、[RasDeliveryError](client-management.md#rasdeliveryerrorras-投递错误对象)、[RasConfigMutation](client-management.md#rasconfigmutationras-配置变更结果对象)、[RasSyncResult](client-management.md#rassyncresult配置同步结果对象) |
| 设备管理 | [RAS 能力与集中配置](ras-capabilities.md) | `v1` | 读取 RAS 能力目录，读取和保存账号的 RAS 集中配置 | [RasCatalog](ras-capabilities.md#rascatalogras-能力目录对象)、[RasSubmode](ras-capabilities.md#rassubmoderas-子模式对象)、[RasCapabilityConfig](ras-capabilities.md#rascapabilityconfigras-检测与恢复配置对象)、[RasCapabilityEnvelope](ras-capabilities.md#rascapabilityenveloperas-集中配置对象) |
| 故障注入 | [受管测试任务](fault-injection-tasks.md) | `v1/platform/fault-injection` | 创建、查询、停止、删除和重跑受管可靠性测试任务 | [FaultTaskSummary](fault-injection-tasks.md#faulttasksummary受管测试任务摘要对象)、[FaultTaskDetail](fault-injection-tasks.md#faulttaskdetail受管测试任务详情对象) |
| 故障注入 | [故障目录与运行环境](fault-injection-catalog.md) | `v1/platform/fault-injection` | 读取故障目录、在线 Worker 的 Agent 和模型、运行证据，并下载 Worker 安装脚本 | [WorkerReadiness](fault-injection-catalog.md#workerreadiness测试-worker-就绪状态对象) |
| 模型配置 | [模型配置](model-config.md) | `v1/projects/{projectId}/platform/model-config` | 查询、注册、编辑和移除模型，设置默认模型与联网搜索，并测试连接 | [ModelSettings](model-config.md#modelsettings模型设置对象)、[ModelSummary](model-config.md#modelsummary模型摘要对象)、[ModelRegistration](model-config.md#modelregistration模型登记请求对象)、[ModelSettingsChange](model-config.md#modelsettingschange模型设置变更请求对象)、[ModelConnectionInput](model-config.md#modelconnectioninput模型连接参数对象)、[ModelConnectionResult](model-config.md#modelconnectionresult模型连接测试结果对象)、[TestModelConnection](model-config.md#testmodelconnection模型连接测试请求对象) |
| 模型配置 | [模型单价](model-pricing.md) | `v1/platform/modelconfig/pricing` | 读取模型单价，由管理员批量替换自定义单价 | [ModelPrice](model-pricing.md#modelprice模型单价项对象)、[ModelPricing](model-pricing.md#modelpricing模型单价对象)、[ObservedModel](model-pricing.md#observedmodel观测到的模型对象) |
| 快速开始 | [个人引导](quickstart-guide.md) | `v1/platform/guide` | 读取和更新当前用户的引导进度 | [QuickstartGuideState](quickstart-guide.md#quickstartguidestate引导进度对象)、[QuickstartGuideUpdate](quickstart-guide.md#quickstartguideupdate引导进度更新请求对象) |
| 制品存储 | [产物上传](artifact-upload.md) | `v1/projects/{projectId}/artifacts` | 上传已获授权的业务产物 | — |
| 用量统计 | [平台用量统计](usage-admin.md) | `v1/access` | 读取平台用量统计，并记录客户端的操作事件 | [UsageAccessResponse](usage-admin.md#usageaccessresponse用量统计权限对象)、[UsageSummaryResponse](usage-admin.md#usagesummaryresponse用量统计汇总对象)、[UsageFeatureResponse](usage-admin.md#usagefeatureresponse功能用量统计对象)、[ClientUsageEvent](usage-admin.md#clientusageevent客户端用量事件对象) |

## 端点一览

| 方法 | 路径（相对基础路径） | 说明 | 资源 |
| --- | --- | --- | --- |
| `POST` | `v1/platform/agent/respond` | [回复 Agent 提问或授权请求](agent-runtime.md#回复-agent-提问或授权请求) | [Agent 交互回复与后台任务](agent-runtime.md) |
| `GET` | `v1/platform/background-tasks` | [查询后台任务状态](agent-runtime.md#查询后台任务状态) | [Agent 交互回复与后台任务](agent-runtime.md) |
| `POST` | `v1/projects/{projectId}/platform/document-parsing` | [提取 PDF 或文本文件的正文](document-parsing.md#提取-pdf-或文本文件的正文) | [文档解析](document-parsing.md) |
| `GET` | `install` | [下载客户端安装脚本](client-install.md#下载客户端安装脚本) | [客户端安装](client-install.md) |
| `GET` | `v1/platform/installers/{installerKey}` | [下载指定操作系统及框架的客户端安装脚本](client-install.md#下载指定操作系统及框架的客户端安装脚本) | [客户端安装](client-install.md) |
| `POST` | `v1/platform/installers/{installerKey}` | [获取当前账号的客户端安装权限和可用资产](client-install.md#获取当前账号的客户端安装权限和可用资产) | [客户端安装](client-install.md) |
| `GET` | `v1/platform/install-assets/{assetKey}` | [下载已注册的安装资产或采集器资源](client-install.md#下载已注册的安装资产或采集器资源) | [客户端安装](client-install.md) |
| `POST` | `v1/platform/reliability/install-tokens` | [为当前账号生成短时一次性安装令牌](client-install.md#为当前账号生成短时一次性安装令牌) | [客户端安装](client-install.md) |
| `POST` | `v1/projects/{projectId}/platform/reliability/clients/register` | [一次性令牌换取设备身份](device-registration.md#一次性令牌换取设备身份) | [设备注册与状态上报](device-registration.md) |
| `POST` | `v1/projects/{projectId}/platform/reliability/clients/heartbeat` | [记录设备在线时间和运行状态](device-registration.md#记录设备在线时间和运行状态) | [设备注册与状态上报](device-registration.md) |
| `POST` | `v1/projects/{projectId}/platform/reliability/clients/config-loads` | [确认设备加载的 RAS 配置结果](device-registration.md#确认设备加载的-ras-配置结果) | [设备注册与状态上报](device-registration.md) |
| `GET` | `v1/projects/{projectId}/platform/reliability/clients/config-snapshots/{configRef}` | [读取仅对当前设备可用的配置快照](device-registration.md#读取仅对当前设备可用的配置快照) | [设备注册与状态上报](device-registration.md) |
| `POST` | `v1/projects/{projectId}/clients/{clientId}/commands` | [登记投递给指定设备的命令](device-commands.md#登记投递给指定设备的命令) | [设备命令与消息](device-commands.md) |
| `GET` | `v1/projects/{projectId}/clients/{clientId}/commands` | [建立设备命令 WebSocket](device-commands.md#建立设备命令-websocket) | [设备命令与消息](device-commands.md) |
| `GET` | `v1/projects/{projectId}/clients/{clientId}/messages/{messageId}` | [查询设备消息状态](device-commands.md#查询设备消息状态) | [设备命令与消息](device-commands.md) |
| `GET` | `v1/platform/reliability/clients` | [查询调用者有权查看的客户端](client-management.md#查询调用者有权查看的客户端) | [客户端管理](client-management.md) |
| `GET` | `v1/platform/reliability/config-schemas/{platform}` | [读取平台内置 RAS 配置 Schema](client-management.md#读取平台内置-ras-配置-schema) | [客户端管理](client-management.md) |
| `GET` | `v1/platform/reliability/clients/{clientId}/config` | [读取客户端当前生效配置及投递状态](client-management.md#读取客户端当前生效配置及投递状态) | [客户端管理](client-management.md) |
| `PUT` | `v1/platform/reliability/clients/{clientId}/config` | [保存客户端的平台覆盖设置](client-management.md#保存客户端的平台覆盖设置) | [客户端管理](client-management.md) |
| `DELETE` | `v1/platform/reliability/clients/{clientId}/config` | [移除平台配置覆盖并恢复默认](client-management.md#移除平台配置覆盖并恢复默认) | [客户端管理](client-management.md) |
| `POST` | `v1/platform/reliability/clients/{clientId}/config/sync` | [通知设备同步已保存的平台配置](client-management.md#通知设备同步已保存的平台配置) | [客户端管理](client-management.md) |
| `GET` | `v1/platform/agent-ras/catalog` | [读取 RAS 检测与恢复能力目录](ras-capabilities.md#读取-ras-检测与恢复能力目录) | [RAS 能力与集中配置](ras-capabilities.md) |
| `GET` | `v1/platform/agent-ras/config` | [读取或导出账号的 RAS 集中配置](ras-capabilities.md#读取或导出账号的-ras-集中配置) | [RAS 能力与集中配置](ras-capabilities.md) |
| `PUT` | `v1/platform/agent-ras/config` | [保存账号的 RAS 集中配置](ras-capabilities.md#保存账号的-ras-集中配置) | [RAS 能力与集中配置](ras-capabilities.md) |
| `GET` | `v1/projects/{projectId}/platform/ras-config` | [领取项目对应的 RAS 集中配置](ras-capabilities.md#领取项目对应的-ras-集中配置) | [RAS 能力与集中配置](ras-capabilities.md) |
| `GET` | `v1/platform/fault-injection/tasks` | [按状态读取受管测试任务](fault-injection-tasks.md#按状态读取受管测试任务) | [受管测试任务](fault-injection-tasks.md) |
| `POST` | `v1/platform/fault-injection/tasks` | [登记受管测试及预选测试场景](fault-injection-tasks.md#登记受管测试及预选测试场景) | [受管测试任务](fault-injection-tasks.md) |
| `GET` | `v1/platform/fault-injection/task/{taskId}` | [读取受管测试任务及其运行](fault-injection-tasks.md#读取受管测试任务及其运行) | [受管测试任务](fault-injection-tasks.md) |
| `POST` | `v1/platform/fault-injection/task/{taskId}/rerun` | [按原始配置创建另一轮测试](fault-injection-tasks.md#按原始配置创建另一轮测试) | [受管测试任务](fault-injection-tasks.md) |
| `POST` | `v1/platform/fault-injection/tasks/delete` | [批量删除已选测试任务和关联记录](fault-injection-tasks.md#批量删除已选测试任务和关联记录) | [受管测试任务](fault-injection-tasks.md) |
| `POST` | `v1/platform/fault-injection/tasks/stop` | [停止已选测试任务](fault-injection-tasks.md#停止已选测试任务) | [受管测试任务](fault-injection-tasks.md) |
| `GET` | `v1/platform/fault-injection/faults` | [读取可用于受管可靠性测试的故障目录](fault-injection-catalog.md#读取可用于受管可靠性测试的故障目录) | [故障目录与运行环境](fault-injection-catalog.md) |
| `GET` | `v1/platform/fault-injection/faults/{name}/skill` | [查看指定故障的内置 Skill 说明](fault-injection-catalog.md#查看指定故障的内置-skill-说明) | [故障目录与运行环境](fault-injection-catalog.md) |
| `GET` | `v1/platform/fault-injection/health` | [读取测试 Worker 就绪情况](fault-injection-catalog.md#读取测试-worker-就绪情况) | [故障目录与运行环境](fault-injection-catalog.md) |
| `GET` | `v1/platform/fault-injection/platforms/{platform}/agents` | [读取在线 Worker 上可用的 Agent](fault-injection-catalog.md#读取在线-worker-上可用的-agent) | [故障目录与运行环境](fault-injection-catalog.md) |
| `GET` | `v1/platform/fault-injection/platforms/{platform}/models` | [读取在线 Worker 上可用的模型](fault-injection-catalog.md#读取在线-worker-上可用的模型) | [故障目录与运行环境](fault-injection-catalog.md) |
| `GET` | `v1/platform/fault-injection/runs/{runId}/trace` | [读取受管测试的运行证据及可靠性标记](fault-injection-catalog.md#读取受管测试的运行证据及可靠性标记) | [故障目录与运行环境](fault-injection-catalog.md) |
| `GET` | `v1/platform/fault-injection/setup` | [下载受管测试 Worker 安装脚本](fault-injection-catalog.md#下载受管测试-worker-安装脚本) | [故障目录与运行环境](fault-injection-catalog.md) |
| `GET` | `v1/projects/{projectId}/platform/model-config` | [查询模型配置](model-config.md#查询模型配置) | [模型配置](model-config.md) |
| `POST` | `v1/projects/{projectId}/platform/model-config` | [管理模型配置](model-config.md#管理模型配置) | [模型配置](model-config.md) |
| `POST` | `v1/projects/{projectId}/platform/model-config/test` | [测试已保存的模型或表单中的连接参数](model-config.md#测试已保存的模型或表单中的连接参数) | [模型配置](model-config.md) |
| `GET` | `v1/platform/modelconfig/pricing` | [查询modelconfig单价配置](model-pricing.md#查询modelconfig单价配置) | [模型单价](model-pricing.md) |
| `PUT` | `v1/platform/modelconfig/pricing` | [管理员批量替换自定义模型单价](model-pricing.md#管理员批量替换自定义模型单价) | [模型单价](model-pricing.md) |
| `GET` | `v1/platform/guide` | [读取当前用户的引导进度](quickstart-guide.md#读取当前用户的引导进度) | [个人引导](quickstart-guide.md) |
| `POST` | `v1/platform/guide` | [更新个人引导的步骤、完成状态或显示偏好](quickstart-guide.md#更新个人引导的步骤完成状态或显示偏好) | [个人引导](quickstart-guide.md) |
| `POST` | `v1/projects/{projectId}/artifacts` | [上传已获授权的业务产物](artifact-upload.md#上传已获授权的业务产物) | [产物上传](artifact-upload.md) |
| `GET` | `v1/access/admin/usage/access` | [读取统计启用状态及当前身份的管理员资格](usage-admin.md#读取统计启用状态及当前身份的管理员资格) | [平台用量统计](usage-admin.md) |
| `GET` | `v1/access/admin/usage/summary` | [读取平台有效使用统计](usage-admin.md#读取平台有效使用统计) | [平台用量统计](usage-admin.md) |
| `GET` | `v1/access/admin/usage/features/{featureKey}` | [读取单项功能的使用趋势与行为分布](usage-admin.md#读取单项功能的使用趋势与行为分布) | [平台用量统计](usage-admin.md) |
| `POST` | `v1/access/usage/events` | [记录客户端语义操作事件](usage-admin.md#记录客户端语义操作事件) | [平台用量统计](usage-admin.md) |

## 参考

- [基础能力 API 通用对象](common.md)：下列对象被多个端点引用，统一在这里说明。各资源页遇到这些对象时链接到这里。
- [REST API 通用约定](../conventions.md)：认证、请求体、幂等键、分页、错误体，以及 HTTP 状态码与错误分类的对应关系
