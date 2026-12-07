# Agent Insight 实战教程

> 定位：跟做教程，面向会使用命令行的开发者——手册查定义，教程跟操作；每篇围绕一个可复现任务，附步骤说明、界面截图与完成检查。

## 篇目

| 篇 | 标题 | 说明 | 状态 |
|---|---|---|---|
| 00 | [安装部署实战](./00-environment-setup.md) | 从零搭建环境到第一条 Trace：基础环境、服务端安装（npm / Docker）、模型注册、OpenCode 接入 | 已发布 |
| 01 | [链路追踪实战](./01-trace-observability.md) | 用 mini-dev V0 实现简单需求并观测：读懂链路树、Token 用量与耗时状态 | 已发布 |
| 02 | [智能诊断实战](./02-intelligent-diagnosis.md) | 从"看起来正常"的 Trace 发起智能诊断，逐条核对发现、关联证据与改进建议 | 已发布 |
| 03 | [Skill 修复实战](./03-diagnosis-driven-fix.md) | 按诊断建议产出 V1：同一任务复测，新旧 Trace 对比证明修复生效，上传平台 | 已发布 |
| 04 | [评测设计实战](./04-evaluation-driven-gap.md) | 需求升级为完整版后设计考卷：评测集、自建评估器与实验，量化 V1 的交付缺口 | 已发布 |
| 05 | [Skill 优化实战](./05-evaluation-driven-optimization.md) | 用附加诉求驱动平台 Skill 优化产出 V2，固定条件复测，从 0 分到 100 分 | 已发布 |

## 环境准备

首次搭建环境请先完成[安装部署实战](./00-environment-setup.md)。之后每次开始实践，按下面三步重新打开环境：

1. Windows 用户执行如下命令打开 Ubuntu；Mac 用户直接打开终端：

```
wsl -d Ubuntu-24.04
```

2. 启动 Agent Insight 服务：

```
npx agent-insight start
```

3. 重复步骤 1，打开另一个终端，启动 OpenCode：

```
cd "$HOME/work/opencode-practice"
opencode
```

开始前的三项确认：

- 已完成安装部署与接入，当前平台账号能看到本次运行的 Trace；
- 平台已配置可用模型并设为默认，评测设计实战的实验使用默认平台评测模型；
- 从链路追踪实战开始。它保存的 Trace 编号，智能诊断与后续各篇都要使用。

> **Warning**
> 实践期间保持设备唤醒、网络连接和 WSL 环境运行。不要在采集与实验执行过程中关闭 WSL 或重启电脑。

## 素材

- [24 点评测集](./assets/24point-evalset.json)：评测设计实战批量导入的理想输出评测集（1 条数据项，含复杂需求任务输入与六项功能基准）。

