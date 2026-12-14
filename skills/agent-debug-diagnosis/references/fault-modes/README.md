# references/fault-modes/ — 故障模式库

三级分类（大类 → 维度 → 子类），文件系统即模式注册表。维度映射见 `assets/fault-dimensions.json`。体系说明与字段定义见 `schema.md`（分类体系 + 脚本接口 + 字段表 + 新增/修改指引）；模式清单用 `fault_modes.py list` 现查。

```bash
python3 scripts/fault_modes.py list | brief --cat internal | show <fm_id> | rules | routing | signals
python3 scripts/validate_fault_modes.py
```

- 新增模式：加一个 `external|internal/<sub>/<fm_id>.toml`（字段见 `schema.md`），不改脚本
- 改完校验：`python3 scripts/validate_fault_modes.py`（清单、路由、信号词表都由脚本现场从文件算出，无需同步任何视图文件）
