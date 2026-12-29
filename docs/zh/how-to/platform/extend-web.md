# 扩展 Web 页面

[文档中心](../../../README.md) · [English](../../../en/how-to/platform/extend-web.md)

以链路追踪进入协作图为例。一个入口涉及页面路由、菜单选中状态、接口调用、语言和组件样式。动手前先看 [Web 约束](../../../../apps/web/AGENTS.md)和[模块边界](refactor-module-boundaries.md)。

## 文件归属

先按职责选择技术层，再按业务归属选择目录。以下路径均以 `apps/web/src/` 为起点。

| 职责 | 位置 | 示例 |
| --- | --- | --- |
| 路由、页面组合、布局入口 | `app/(main)/(<业务域>)/`、`app/(main)/layout.tsx` | 观测页组合搜索和详情，路由组不改变公开 URL |
| 公共组件 | `components/shared/{layout,ui,feedback}/` | 布局与导航、基础控件、空态和错误提示 |
| 业务组件 | `components/modules/<业务域>/` | 观测时间轴、实验报告、诊断任务、Skill 管理与优化、用量统计 |
| 公共辅助能力 | `lib/shared/` | 通用工具放根层，浏览器能力归 `client/`，Web 服务端逻辑归 `server/`，请求错误归 `errors/` |
| 业务辅助逻辑 | `lib/modules/<业务域>/` | Trace 树转换、评测表单和报告展示计算、诊断导航、Skill 文件差异、模型供应商目录 |
| 通用 HTTP 处理 | `lib/api/shared/` | JSON 请求、响应错误处理和服务端事件流（SSE）解析 |
| REST 客户端 | `lib/api/modules/<契约归属>/` | 按 Server 契约构造请求、校验响应和转换协议 |
| 双语文案 | `i18n/` | 中英文词典、翻译与语言选择 |

业务域与主路由组使用相同名称。观测归 `observation`，评测归 `evaluation`，诊断归 `diagnosis`，优化归 `optimization`，平台管理归 `platform`。Skill 管理中心的组件放在 `components/modules/optimization/library/`。Skill 优化页面组件放在 `components/modules/optimization/`，对应的状态和数据转换放在 `lib/modules/optimization/`。通用的实验报告进度归评测。用量统计归平台管理。

- 有明确业务语义的组件即使被多个页面使用，仍归所属业务域。通用控件只接收展示数据和回调。例如依赖诊断词典的分页器留在诊断模块。
- 组件可调用 `lib/`。私有样式、状态和交互可与组件同放。`lib/` 不导入页面或组件。`components/shared/` 和 `lib/shared/` 不依赖业务页面、`components/modules/` 或 `lib/modules/`。公共布局可调用登录、会话、设备安装和用量等 API 客户端。跨业务的页面组合由页面或工作台组织。
- 目录迁移应同步更新静态导入、动态加载、类型引用、样式引用、测试读取路径和文档链接。保留客户端与服务端边界、导入顺序和公开 URL。纯迁移与业务规则调整分开评审。

## REST 客户端归属

先在 [Server 契约目录](../../../../apps/server/rest-interfaces/) 找到接口所属模块，再把同一模块路径放在 `lib/api/modules/` 下。页面可以调用不同模块的客户端。例如平台用量页面使用 [用量客户端](../../../../apps/web/src/lib/api/modules/foundation/usage/usage.ts)，对应 [用量契约](../../../../apps/server/rest-interfaces/foundation/usage/usage-admin.openapi.json)。

- 观测、评测、诊断和优化分别归 `observation/`、`evaluation/`、`diagnosis/` 和 `optimization/`。例如批量评测的 URL 含 `diagnosis/batch-tasks`，其客户端随契约归 `evaluation/`。
- 账号和会话归 `project-auth/`。设备管理、模型配置、运行时、快速入门和用量分别归 `foundation/` 下对应的子模块。
- `lib/api/shared/` 只处理通用协议，不依赖 `lib/api/modules/`。现有示例客户端 `lib/api/coding-demo.ts` 保留原路径。

## 依次定位

| 改动 | 示例 | 检查 |
| --- | --- | --- |
| 页面和布局 | [观测路由](../../../../apps/web/src/app/%28main%29/%28observation%29/observe/) | `(main)` 下按模块归组，公开地址仍为 `/observe/collaborations`。保留直接打开、刷新和返回行为 |
| 导航 | [侧栏](../../../../apps/web/src/components/shared/layout/sidebar-navigation.ts) | 协作图属于链路追踪的 `matchPrefixes`，子页面沿用父菜单选中态 |
| 页面交互 | [查询入口](../../../../apps/web/src/components/modules/observation/TraceSearch.tsx)和[协作图](../../../../apps/web/src/components/modules/observation/CollaborationExplorer.tsx) | 分开处理列表、详情、筛选和分页。切换查询时取消过时请求，避免旧结果覆盖新页面 |
| 接口 | [Web 请求封装](../../../../apps/web/src/lib/api/modules/observation/collaborations.ts)与[服务契约](../../../../apps/server/rest-interfaces/) | 请求参数、响应校验和错误映射放在客户端封装。服务契约留在服务端。页面不直接加载 Core 或数据库 |

## 样式和语言

- 从 [UI 组件](../../../../apps/web/src/components/shared/ui/)复用按钮、输入框和弹窗。查 [globals.css](../../../../apps/web/src/app/globals.css) 的 `:root` 与深色主题变量。表格底部放分页，长弹窗内部滚动。检查窄屏、键盘焦点和高对比度状态。
- 在[中文](../../../../apps/web/src/i18n/zh.json)和[英文](../../../../apps/web/src/i18n/en.json)词典维护同名键和相同插值参数。客户端在 [I18nProvider](../../../../apps/web/src/i18n/provider.tsx) 下使用 `useI18n()` 的 `t`。覆盖列头、空状态、操作反馈、错误、提示与无障碍名称。用户输入、ID 和原始日志保留原文。
- 保留 [API 错误](../../../../apps/web/src/lib/shared/errors/api-request.ts)的错误编号、请求编号和重试标志。区分用户主动取消、无权限、无数据和服务不可用。不要将失败响应渲染成空列表。

## 验收

```sh
node --import tsx --test test/UT/apps/web/shared/*.test.ts test/UT/apps/web/foundation/client-install.test.ts test/UT/apps/web/foundation/client-ras-config.test.ts test/UT/apps/web/foundation/fault-history-client.test.ts
```

这些测试覆盖词典、错误映射与部分配置请求。页面改动还需在浏览器从真实入口点击，分别测试直达链接、切换语言和主题、翻页、返回、失效会话及失败重试。记录使用的账号角色和数据范围，截图前移除凭据。
