#!/usr/bin/env python3
"""validate_fault_modes.py — 检查故障模式（fm）是否合法。信号词表每次现场取自信号注册表（scripts/signals/）。

查四件事，任何一件有错即退出码 1：
  1. 信号注册表   scripts/signals/*.py 能否加载、SPEC 是否合法、requires 是否指向未注册的信号或成环
  2. 单个模式文件 schema / 必填字段 / 未知字段 / 目录位置 / [diagnosis] / [[bounds]] / [level] / [timeline] / [[timeline.nodes]]
  3. 模式 ↔ 信号  signals 只能填已注册且可路由的信号 id；每个可路由信号至少被一个模式接住（孤儿信号）
  4. 跨文件       分界指向的模式存在、不指向自己；单边分界只警告，不算失败

用法：
  python3 scripts/validate_fault_modes.py                       # 整个模式库（默认 references/fault-modes/）
  python3 scripts/validate_fault_modes.py --fm-dir DIR          # 指定模式库目录
  python3 scripts/validate_fault_modes.py path/to/x.toml ...    # 只报这些文件的问题（跨文件检查仍以整库为上下文）
  python3 scripts/validate_fault_modes.py --all-warnings        # 逐条列出单边分界

新增或删除一个信号、一个模式之后都要跑：被删掉的信号若还被某个模式的 signals 引用，这里会点名那个文件。
`fault_modes.py check` 等价于不带参数的本命令。退出码：0 通过；1 有错误。
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))

import fault_mode_registry  # noqa: E402
import signal_engine  # noqa: E402


def run_check(fm_dir: Path, only: Optional[List[Path]] = None, all_warnings: bool = False) -> int:
    """执行检查并打印结果。返回退出码：0 通过；1 有错误。fault_modes.py check 也走这里（同一份实现）。"""
    errs, warns = fault_mode_registry.lint(fm_dir, only=only)
    reg = signal_engine.load_signals()
    if reg.errors:
        print(f"信号注册表：{len(reg.ordered())} 个信号可读，{len(reg.errors)} 处错误（见下）；"
              f"词表不完整，模式里的 signals 只能按已加载的信号核对。")
    else:
        print(f"信号注册表：{len(reg.ordered())} 个信号（{len(reg.routable_ids())} 个可路由），"
              f"来自 scripts/signals/*.py。")
    if only:
        scope = f"指定 {len(only)} 个文件（以 {fm_dir} 为上下文）"
    else:
        scope = f"{len(fault_mode_registry.load_patterns(fm_dir))} 个模式"
    one_sided = [w for w in warns if "单边引用" in w]
    other = [w for w in warns if "单边引用" not in w]
    if errs:
        print(f"校验未通过（{scope}，{len(errs)} 个问题）：", file=sys.stderr)
        for e in errs:
            print("  ✗ " + e, file=sys.stderr)
    else:
        print(f"校验通过（{scope}）：结构完整，引用的信号都已注册。")
    for w in other:
        print("  ⚠ " + w, file=sys.stderr)
    if one_sided:
        if all_warnings:
            for w in one_sided:
                print("  ⚠ " + w, file=sys.stderr)
        else:
            # 逐条列会把真正的错误淹掉，默认只给数量
            print(f"  ⚠ 分界单边引用 {len(one_sided)} 对（A 列了 B、B 没回指 A）——不影响使用；"
                  f"逐条看加 --all-warnings", file=sys.stderr)
    return 1 if errs else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("files", nargs="*", help="只检查这些 .toml 文件；不给则检查整个模式库")
    ap.add_argument("--fm-dir", help="模式库目录（默认 references/fault-modes/）")
    ap.add_argument("--all-warnings", action="store_true", help="逐条列出单边分界警告")
    a = ap.parse_args()
    fm_dir = Path(a.fm_dir) if a.fm_dir else fault_mode_registry.default_fm_dir()
    return run_check(fm_dir, [Path(f) for f in a.files] or None, a.all_warnings)


if __name__ == "__main__":
    raise SystemExit(main())
