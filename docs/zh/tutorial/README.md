# 第一条 Trace

[文档中心](../../README.md) · [English](../../en/tutorial/README.md)

先按[部署指南](../how-to/platform/deploy.md)启动平台，使用 **执行任务的机器能访问的地址** 登录。默认 Web 端口是 4311。如果你已经有账号，无需在本机再装一套服务端。

## 无模型体验

在仓库根目录执行以下命令。只需 Node.js，不会向模型服务发送请求。

```sh
node example/order-lookup/run.mjs > order-trace.json
```

打开 **运行观测 → 链路追踪 → 导入 Trace**，选择生成的 JSON，点击「开始导入」。搜索 `A-1024`，进入详情查找 `lookup_order` 和返回值「已发货」。这个例子用来检查导入和浏览。要验证自动采集和任务下发，请继续下一节。

## 接入 OpenCode

1. 确认在终端可以用自己的 OpenCode 完成任务。在 **配置 → 客户端安装** 选择 OpenCode，复制安装命令，在同一用户、同一环境下执行。参见[系统要求与路径](../how-to/platform/client-install.md)。
2. 重启正在运行的 OpenCode，执行 `opencode run '只回答 AI-DEMO-17'`。
3. 打开 **链路追踪**，按 `AI-DEMO-17` 搜索并打开记录。看到用户输入和模型回复后，再看 **配置 → 客户端配置** 中设备是否在线。两项检查分别验证采集和远程执行。
4. [第一次实验](../how-to/evaluation/experiments.md)直接选这条 Trace，标注 `AI-DEMO-17` 并选择完全精确匹配。若模型额外输出了标点或解释，回到明细检查实际输出。

## 下一步

- [订单实战](order-workflow.md)从一个脚本错误走到复评。
- [Coding Agent 示例](../how-to/platform/coding-demo.md)在支持沙箱的设备上完成两轮修复。
- [常见问题](../how-to/platform/faq.md)按失败环节排查。
