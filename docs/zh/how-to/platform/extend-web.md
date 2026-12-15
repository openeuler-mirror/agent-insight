# 扩展 Web 页面

[文档中心](../../../README.md) · [English](../../../en/how-to/platform/extend-web.md)

以链路追踪进入协作图为例。一个入口涉及页面路由、菜单选中状态、接口调用、语言和组件样式。动手前先看 [Web 约束](../../../../apps/web/AGENTS.md)和[模块边界](refactor-module-boundaries.md)。

## 依次定位

| 改动 | 示例 | 检查 |
| --- | --- | --- |
| 页面和布局 | [观测路由](../../../../apps/web/src/app/%28main%29/%28observation%29/observe/) | `(main)` 下按模块归组，公开地址仍为 `/observe/collaborations`。保留直接打开、刷新和返回行为 |
| 导航 | [侧栏](../../../../apps/web/src/components/shell/sidebar-navigation.ts) | 协作图属于链路追踪的 `matchPrefixes`，子页面沿用父菜单选中态 |
| 页面交互 | [查询入口](../../../../apps/web/src/components/observation/TraceSearch.tsx)和[协作图](../../../../apps/web/src/components/observation/CollaborationExplorer.tsx) | 分开处理列表、详情、筛选和分页。切换查询时取消过时请求，避免旧结果覆盖新页面 |
| 接口 | [Web 请求封装](../../../../apps/web/src/lib/api/collaborations.ts)与[服务契约](../../../../apps/server/rest-interfaces/) | 请求参数、响应校验和错误映射放在客户端封装。服务契约留在服务端。页面不直接加载 Core 或数据库 |

## 样式和语言

- 从 [UI 组件](../../../../apps/web/src/components/ui/)选择按钮、输入框、弹窗和分页。查 [globals.css](../../../../apps/web/src/app/globals.css) 的 `:root` 与深色主题变量。表格底部放分页，长弹窗内部滚动。检查窄屏、键盘焦点和高对比度状态。
- 在[中文](../../../../apps/web/src/i18n/zh.json)和[英文](../../../../apps/web/src/i18n/en.json)词典维护同名键和相同插值参数。客户端在 [I18nProvider](../../../../apps/web/src/i18n/provider.tsx) 下使用 `useI18n()` 的 `t`。覆盖列头、空状态、操作反馈、错误、提示与无障碍名称。用户输入、ID 和原始日志保留原文。
- 保留 [API 错误](../../../../apps/web/src/lib/errors/api-request.ts)的错误编号、请求编号和重试标志。区分用户主动取消、无权限、无数据和服务不可用。不要将失败响应渲染成空列表。

## 验收

```sh
node --import tsx --test test/UT/apps/web/shared/*.test.ts test/UT/apps/web/foundation/client-install.test.ts test/UT/apps/web/foundation/client-ras-config.test.ts test/UT/apps/web/foundation/fault-history-client.test.ts
```

这些测试覆盖词典、错误映射与部分配置请求。页面改动还需在浏览器从真实入口点击，分别测试直达链接、切换语言和主题、翻页、返回、失效会话及失败重试。记录使用的账号角色和数据范围，截图前移除凭据。
