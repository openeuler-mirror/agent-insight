# Coding Agent 实战示例

迁移来源为 [!674](https://gitcode.com/openeuler/agent-insight/pull/674) 与 [!733](https://gitcode.com/openeuler/agent-insight/pull/733)。用户自「快速开始」创建会话，复现订单与库存样例的失败，在自己的 OpenCode 客户端执行两轮修复，查看 Trace 和诊断，发布改进版 Skill，再比较验收结果。

## 职责与契约

- Web 通过版本化 REST 读取环境与会话、发起步骤、发布 Skill 版本、重置并下载资产。所有界面文案从中英文词典读取。
- Server 校验项目身份、请求结构和设备来源，将请求转为 Core 用例。Web 用户只访问自己的演示会话，设备只接收绑定给自己的运行消息。
- Core 管理会话、每次运行和命令的绑定以及步骤转换，通过现有设备命令、观测、诊断和 Skill 服务完成流程。重跑保留历史 Run。设备完成后提交确定的运行编号、验收证据以及实际 Trace 标识。
- Client 登记版本化示例能力。参数只包含平台生成的会话、运行、步骤和固定 Skill 版本。服务端在固定命令中分发示例资产与验收脚本，工作目录按会话隔离，不接收远端路径或命令字符串。

## 模块边界

- `packages/core/coding-demo/interfaces/internal/` 仅存放本模块内部契约：`CodingDemoRecords`（会话存储端口）和 `CodingDemoDeviceRuns`（主流程使用的下发、补发与回执读取端口）。
- `apps/client/src/capabilities/execution/coding-demo-opencode.ts` 与 `native-opencode-evaluation.ts` 同级，归入设备执行能力。
- 上述归属沿用[模块接口与代码评审规则](../../../docs/zh/how-to/platform/refactor-module-boundaries.md)中的 `interfaces/internal` / `capabilities/execution` 约定，并在 !762 复审中确认。

## 存储与重试

会话与运行归属请求的项目和账号。持久化的运行编号用作设备命令幂等键。平台在返回受理结果前保存运行和命令关联。页面恢复以已保存的运行结果为准。无已索引 Trace 时仍可显示验收，并说明诊断尚不能启动。

重置默认只结束会话，保留运行历史与 Trace。显式确认后才删除本会话绑定的 Trace。删除用例先读取已经提交的设备回执，即使页面暂未刷新也要按正确运行范围清理。越权、存储错误和仍处于执行中的删除不得报告成功。

升级使用重构分支的事务库版本化迁移。SQLite、PostgreSQL、openGauss 和 MariaDB 均使用 `067-coding-demo.sql` 安装会话表与设备命令能力字段。MariaDB 复用事务内的条件唯一约束，保证每个项目、工作区和账号只有一个当前会话。Skill 目录在写入事务中分配版本号，并用同一编号生成 `SKILL.md`。历史分支的 Prisma 模型和旧 Storage Core 迁移不在该分支的在线升级路径内。升级前备份事务数据、分析数据与制品，失败时按部署手册从对应备份一起恢复。

## 验收

1. 验证快速开始入口、两轮验收、诊断与优化跳转、恢复会话和双语界面。
2. 验证项目和账号隔离、设备绑定、命令重投和资产包内容。
3. 用真实事务库验证版本升级、重置默认保留 Trace 以及确认删除前的回执竞争。
