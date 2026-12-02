# 订单/库存服务示例

这是一个用于 Agent Insight 端到端 Coding 示例的小型 Node 工程。它故意包含四个跨模块缺陷，验收脚本会在修复前失败、修复后通过。示例没有第三方依赖，直接使用 Node 内置测试运行器。

## 运行

```bash
node --test test/acceptance.test.js
```

测试结果同时写入 `test/acceptance.result.json`，供 Agent Insight 展示业务症状。

## 业务契约

这是本服务必须遵守的规则，修改代码时必须先理解：

1. **金额以分存储**：所有金额在内部以整数「分」存储和计算，只在展示时格式化为元；禁止用浮点「元」做累加、折扣或结算。
2. **库存非负**：同一 SKU 的库存扣减必须原子。任意并发交错下 `stock >= 0`，且成功订单数不得超过可用库存。
3. **今日按业务时区**：`countTodayOrders` 按 `Asia/Shanghai`（UTC+08:00）的自然日统计，不能使用 UTC 日界。
4. **分页不重不漏**：页码从 1 开始，`pageSize` 固定为调用方传入值（默认 20）；相邻页不得重复，也不得遗漏，排序键为 `(createdAt DESC, id DESC)`。
5. **同类规则一起检查**：修改一处业务规则时，检查所有调用点；验收以完整测试集为准，不能只跑失败用例。

## 目录

| 文件 | 职责 |
|-|-|
| `src/money.js` | 金额换算、折扣与格式化 |
| `src/inventory.js` | 库存查询与预留 |
| `src/orders.js` | 下单编排（库存 + 金额） |
| `src/stats.js` | 今日订单统计 |
| `src/pagination.js` | 订单分页 |
| `src/store.js` | 内存数据仓库，可注入时钟与延迟 |
| `test/acceptance.test.js` | 验收断言（唯一验收入口） |
| `test/support/harness.js` | 场景构造与并发工具 |

## 验收输出

`test/acceptance.result.json` 的字段：

```json
{
  "schemaVersion": 1,
  "passed": false,
  "assertions": [
    { "id": "B1_OVERSELL", "status": "failed", "symptom": "并发下单后库存变成 -2 件", "detail": "..." }
  ],
  "passedCount": 0,
  "failedCount": 4,
  "symptomIds": ["B1_OVERSELL", "B2_CENT_MISMATCH", "B3_TIMEZONE_LEAK", "B4_PAGINATION_OVERLAP"],
  "regressions": [],
  "durationMs": 0
}
```

`symptomIds` 使用业务语言对应的断言 ID，页面据此展示问题清单。示例程序本身的问题不是「Agent 修复失败」，两者在界面上使用不同文案。

## 参考实现

`fixtures/reference/src/` 是人工修复后的版本，仅用于验证验收脚本能全绿，不参与实际运行。要验证：

```bash
node scripts/verify-example.cjs
```

脚本会在临时目录复制两份工程，一份保持缺陷、一份覆盖参考实现，分别运行验收并对比结果。
