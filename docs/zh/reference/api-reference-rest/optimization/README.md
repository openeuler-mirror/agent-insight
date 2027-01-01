# 优化 API

内容整理自 `apps/server/rest-interfaces/optimization/` 下的 OpenAPI 契约，与契约不一致时以契约为准。

优化 API 管理项目内的 Skill 目录及其版本，并围绕 Skill 提供三类能力：读取 Skill 的版本文件、使用统计和运行记录；基于故障诊断报告创建优化候选，经复测或人工验证后发布为新版本；以对话方式生成 Skill 文件并发布。生成会话的参考资料和工作区文件通过独立的接口管理。

## 模块约定

认证、请求体、幂等键、分页、错误体和 HTTP 状态码的对应关系属于平台通用约定，各模块一致，见 [REST API 通用约定](../conventions.md)。优化 API 的模块约定如下：

- **基础路径**：`/v1/projects/{projectId}/optimization/...`。
- **联调开关**：设置 `OPTIMIZATION_WORKSPACE_MOCK=1` 时，Skill 目录、优化记录和生成会话接口返回当前项目调用者的模拟工作区数据；创建模拟优化候选还需同时设置 `DIAGNOSIS_WORKSPACE_MOCK=1`。开启 `PLATFORM_AGENT_RUNTIME_MOCK` 后，可在生成消息开头输入 `[mock:question]` 或 `[mock:permission]` 验证互动追问。各接口的联调范围以契约中的 `x-mock-scope` 标注为准。
- **生成会话标识**：参考资料、工作区文件和停止生成接口通过查询参数或请求体中的 `threadId` 指定生成会话，取值为会话编号；下载会话 ZIP 的路径参数 `sessionId` 含义相同。
- **生成事件流**：生成对话接口以 Server-Sent Events 返回事件，每条 `data` 是一个包含 `mode` 和可选 `payload` 的 JSON 对象，事件种类见生成会话页。

## 资源

| 资源 | 路径 | 用途 | 对象 |
| --- | --- | --- | --- |
| [Skill 目录](skills.md) | `skills` | 搜索和读取 Skill、版本文件、版本使用统计与运行记录 | [SkillCatalog](skills.md#skillcatalogskill-列表对象)、[SkillSummary](skills.md#skillsummaryskill-摘要对象)、[SkillVersionFiles](skills.md#skillversionfiles版本文件对象)、[SkillVersionStatistics](skills.md#skillversionstatistics版本使用统计对象)、[SkillLog](skills.md#skilllog运行记录对象) |
| [Skill 管理](skill-management.md) | `skills` | 上传、删除 Skill 和版本，激活版本并更新启用标记 | [SkillDirectory](skill-management.md#skilldirectory上传目录对象)、[SkillVersionRef](skill-management.md#skillversionref版本引用对象) |
| [版本操作](skill-versions.md) | `skills/{name}/versions/{version}` | 登记版本的外部验证结果，下载版本，解析版本流程 | [FlowState](skill-versions.md#flowstate流程解析状态对象)、[ParsedFlow](skill-versions.md#parsedflow流程解析结果对象) |
| [发布与企业同步](skill-publishing.md) | `skills` | 把生成会话中的 Skill 发布为版本，同步企业 Skill 库 | [EnterpriseSyncStatus](skill-publishing.md#enterprisesyncstatus企业同步状态对象)、[EnterpriseSyncResult](skill-publishing.md#enterprisesyncresult企业同步结果对象) |
| [优化候选](candidates.md) | `candidates` | 基于诊断报告创建优化候选并提交复测 | — |
| [优化记录](optimization-records.md) | `skill-workbench/skills/{name}/optimizations` | 按 Skill 版本读取优化记录，并对候选执行确认、复测、发布或放弃 | [Candidate](optimization-records.md#candidate候选记录对象)、[SourceFinding](optimization-records.md#sourcefinding诊断优化点对象)、[RetestOutcome](optimization-records.md#retestoutcome复测结果对象) |
| [生成会话](skill-sessions.md) | `—` | 创建和管理 Skill 生成会话，以事件流对话生成 Skill 文件 | [GeneratorSession](skill-sessions.md#generatorsession生成会话对象)、[GeneratorSessionSummary](skill-sessions.md#generatorsessionsummary会话摘要对象) |
| [生成附件](generator-attachments.md) | `skill-generator/attachments` | 上传、列出和删除生成会话的参考资料 | [AttachmentRequest](generator-attachments.md#attachmentrequest上传参考资料请求对象)、[Attachment](generator-attachments.md#attachment参考资料对象) |
| [工作区文件](generator-files.md) | `skill-generator/files` | 浏览、读取、保存和下载生成会话的工作区文件 | [FileInfo](generator-files.md#fileinfo文件信息对象) |

## 端点一览

| 方法 | 路径（相对基础路径） | 说明 | 资源 |
| --- | --- | --- | --- |
| `GET` | `skills` | [列出 Skill](skills.md#列出-skill) | [Skill 目录](skills.md) |
| `GET` | `skills/by-name` | [按名称读取 Skill](skills.md#按名称读取-skill) | [Skill 目录](skills.md) |
| `GET` | `skills/{name}/versions` | [列出版本使用统计](skills.md#列出版本使用统计) | [Skill 目录](skills.md) |
| `GET` | `skills/{name}/versions/{version}` | [读取版本文件](skills.md#读取版本文件) | [Skill 目录](skills.md) |
| `GET` | `skills/{name}/versions/{version}/files/{path}` | [预览版本文件](skills.md#预览版本文件) | [Skill 目录](skills.md) |
| `GET` | `skills/logs` | [列出运行记录](skills.md#列出运行记录) | [Skill 目录](skills.md) |
| `DELETE` | `skills` | [删除 Skill](skill-management.md#删除-skill) | [Skill 管理](skill-management.md) |
| `POST` | `skills/upload` | [上传 Skill 文件夹](skill-management.md#上传-skill-文件夹) | [Skill 管理](skill-management.md) |
| `POST` | `skills/{name}/activate` | [激活版本](skill-management.md#激活版本) | [Skill 管理](skill-management.md) |
| `POST` | `skills/{name}/toggle` | [更新启用标记](skill-management.md#更新启用标记) | [Skill 管理](skill-management.md) |
| `POST` | `skills/{name}/versions` | [创建文本版本](skill-management.md#创建文本版本) | [Skill 管理](skill-management.md) |
| `DELETE` | `skills/{name}/versions/{version}` | [删除版本](skill-management.md#删除版本) | [Skill 管理](skill-management.md) |
| `POST` | `skills/{name}/versions/{version}/verification` | [登记外部验证结果](skill-versions.md#登记外部验证结果) | [版本操作](skill-versions.md) |
| `GET` | `skills/{name}/versions/{version}/download` | [下载版本](skill-versions.md#下载版本) | [版本操作](skill-versions.md) |
| `GET` | `skills/{name}/versions/{version}/parse-flow` | [读取流程解析结果](skill-versions.md#读取流程解析结果) | [版本操作](skill-versions.md) |
| `POST` | `skills/{name}/versions/{version}/parse-flow` | [重新解析流程](skill-versions.md#重新解析流程) | [版本操作](skill-versions.md) |
| `POST` | `skills/publish` | [发布生成的 Skill](skill-publishing.md#发布生成的-skill) | [发布与企业同步](skill-publishing.md) |
| `GET` | `skills/sync-enterprise` | [读取企业同步状态](skill-publishing.md#读取企业同步状态) | [发布与企业同步](skill-publishing.md) |
| `POST` | `skills/sync-enterprise` | [同步企业 Skill](skill-publishing.md#同步企业-skill) | [发布与企业同步](skill-publishing.md) |
| `POST` | `candidates` | [创建优化候选](candidates.md#创建优化候选) | [优化候选](candidates.md) |
| `POST` | `candidates/{candidateId}/retests` | [提交复测](candidates.md#提交复测) | [优化候选](candidates.md) |
| `GET` | `skill-workbench/skills/{name}/optimizations` | [列出优化记录](optimization-records.md#列出优化记录) | [优化记录](optimization-records.md) |
| `POST` | `skill-workbench/skills/{name}/optimizations/{recordId}/confirm-manual` | [确认人工验证](optimization-records.md#确认人工验证) | [优化记录](optimization-records.md) |
| `POST` | `skill-workbench/skills/{name}/optimizations/{recordId}/retest` | [复测候选](optimization-records.md#复测候选) | [优化记录](optimization-records.md) |
| `POST` | `skill-workbench/skills/{name}/optimizations/{recordId}/publish` | [发布候选](optimization-records.md#发布候选) | [优化记录](optimization-records.md) |
| `POST` | `skill-workbench/skills/{name}/optimizations/{recordId}/abandon` | [放弃候选](optimization-records.md#放弃候选) | [优化记录](optimization-records.md) |
| `GET` | `skill-sessions` | [列出生成会话](skill-sessions.md#列出生成会话) | [生成会话](skill-sessions.md) |
| `POST` | `skill-generator/sessions` | [创建生成会话](skill-sessions.md#创建生成会话) | [生成会话](skill-sessions.md) |
| `GET` | `skill-generator/sessions/{id}` | [读取生成会话](skill-sessions.md#读取生成会话) | [生成会话](skill-sessions.md) |
| `PATCH` | `skill-generator/sessions/{id}` | [更新会话标题](skill-sessions.md#更新会话标题) | [生成会话](skill-sessions.md) |
| `DELETE` | `skill-generator/sessions/{id}` | [删除生成会话](skill-sessions.md#删除生成会话) | [生成会话](skill-sessions.md) |
| `POST` | `skill-generator/chat` | [发起生成对话](skill-sessions.md#发起生成对话) | [生成会话](skill-sessions.md) |
| `POST` | `skill-generator/chat/stop` | [停止生成](skill-sessions.md#停止生成) | [生成会话](skill-sessions.md) |
| `GET` | `skill-generator/download/{sessionId}` | [下载会话 ZIP](skill-sessions.md#下载会话-zip) | [生成会话](skill-sessions.md) |
| `GET` | `skill-generator/attachments` | [列出参考资料](generator-attachments.md#列出参考资料) | [生成附件](generator-attachments.md) |
| `POST` | `skill-generator/attachments` | [上传参考资料](generator-attachments.md#上传参考资料) | [生成附件](generator-attachments.md) |
| `DELETE` | `skill-generator/attachments` | [删除参考资料](generator-attachments.md#删除参考资料) | [生成附件](generator-attachments.md) |
| `GET` | `skill-generator/files/list` | [列出目录内容](generator-files.md#列出目录内容) | [工作区文件](generator-files.md) |
| `GET` | `skill-generator/files/info` | [读取文件信息](generator-files.md#读取文件信息) | [工作区文件](generator-files.md) |
| `GET` | `skill-generator/files/content` | [读取文件内容](generator-files.md#读取文件内容) | [工作区文件](generator-files.md) |
| `PUT` | `skill-generator/files/content` | [保存文件内容](generator-files.md#保存文件内容) | [工作区文件](generator-files.md) |
| `GET` | `skill-generator/files/download` | [下载文件](generator-files.md#下载文件) | [工作区文件](generator-files.md) |

## 参考

- [优化 API 通用对象](common.md)：下列对象被多个端点引用，统一在这里说明。各资源页遇到这些对象时链接到这里。
- [REST API 通用约定](../conventions.md)：认证、请求体、幂等键、分页、错误体，以及 HTTP 状态码与错误分类的对应关系
