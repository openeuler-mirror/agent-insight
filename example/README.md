# Agent Insight 示例应用

每个子目录放一个可独立运行的示例。下列命令从仓库根目录执行。

## 订单查询与 Trace 导入

[订单查询示例](order-lookup/run.mjs) 用本地订单数据执行一次查询，并将这次运行输出为 Agent Insight 可以导入的 JSON。只需 Node.js，无需安装依赖或配置模型。

```sh
node example/order-lookup/run.mjs > order-trace.json
```

登录已开启观测功能的 Agent Insight，打开 **观测 → Trace → 导入 Trace**，选择 `order-trace.json` 并点击「开始导入」。详情中有两个 Span：根 Span 是「查询订单 A-1024」，子 Span 是 `lookup_order`。展开子 Span 的属性可看到查询结果「已发货」。

本地启动界面可参考[观测前端说明](../apps/web/README.md)。
