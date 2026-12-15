# Copyright (c) 2026 Huawei Technologies Co., Ltd.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""CLI for installing/uninstalling the collector into QwenPaw."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from dataclasses import fields
from pathlib import Path
from typing import Sequence

from .config import (
    CollectorConfig, connection, default_trace_endpoint, ensure_spool_dir,
    environment_connection, load_config, save_config, write_private,
)

PLUGIN_DIR_NAME = "agent-insight-qwenpaw"


def _qwenpaw_plugins_dir() -> Path:
    working = os.getenv("QWENPAW_WORKING_DIR")
    if working:
        return Path(working).expanduser() / "plugins"
    try:
        from qwenpaw.config.utils import get_plugins_dir  # type: ignore[import-not-found]

        return Path(get_plugins_dir())
    except Exception:  # noqa: BLE001
        return Path.home() / ".qwenpaw" / "plugins"


def _target_dir(plugins_dir: Path) -> Path:
    return plugins_dir / PLUGIN_DIR_NAME


def _copy_plugin(target: Path) -> None:
    pkg_dir = Path(__file__).resolve().parent
    assets_dir = pkg_dir / "_plugin_assets"
    files = [
        (source, target / "qwenpaw_insight" / source.relative_to(pkg_dir))
        for source in pkg_dir.rglob("*")
        if source.is_file() and not source.is_symlink() and source.suffix in (".py", ".json")
    ]
    files += [(assets_dir / name, target / name) for name in ("backend.py", "plugin.json")]
    for source, destination in files:
        if source.resolve() == destination.resolve():
            continue
        destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        write_private(destination, source.read_bytes())


def _config_from_plugin_dir(target: Path) -> CollectorConfig | None:
    """Read the installed plugin's config.json, or None when not installed."""
    config_path = target / "config.json"
    if not config_path.exists():
        return None
    try:
        raw = json.loads(config_path.read_text(encoding="utf-8-sig"))
        if isinstance(raw, dict):
            valid = {field.name for field in fields(CollectorConfig)}
            kwargs = {key: value for key, value in raw.items() if key in valid}
            if kwargs:
                return CollectorConfig(**kwargs)
    except (OSError, ValueError, TypeError):
        pass
    return CollectorConfig()


def cmd_install(args: argparse.Namespace) -> int:
    plugins_dir = Path(args.plugins_dir) if args.plugins_dir else _qwenpaw_plugins_dir()
    target = _target_dir(plugins_dir)
    config_path = target / "config.json"
    try:
        managed = target / "qwenpaw_insight"
        if any(path.is_symlink() for path in (target, managed, managed / "_plugin_assets", config_path)):
            raise ValueError("QwenPaw collector paths must not be symbolic links.")
        existing = json.loads(config_path.read_text(encoding="utf-8-sig")) if config_path.exists() else {}
        if not isinstance(existing, dict):
            raise ValueError("QwenPaw collector config.json must contain an object.")
        preferred = environment_connection(os.environ)
        if args.endpoint or args.host or args.api_key:
            endpoint = args.endpoint or default_trace_endpoint(args.host) or (preferred[0] if preferred else "")
            key = args.api_key or os.getenv("AGENT_INSIGHT_CAPTURE_TOKEN") or os.getenv("AGENT_INSIGHT_API_KEY")
            preferred = connection(endpoint, key)
            if preferred is None:
                raise ValueError("Specify a valid OTLP Trace endpoint and reporting key together.")
        if args.require_credentials and preferred is None:
            raise ValueError("A valid project OTLP Trace endpoint and reporting key are required.")
        config = load_config(path=config_path)
        if preferred:
            config.endpoint, config.api_key = preferred
        ensure_spool_dir(config)
        _copy_plugin(target)
        save_config(config, config_path, existing=existing)
    except json.JSONDecodeError:
        print("QwenPaw collector config.json is invalid. The existing configuration was preserved.", file=sys.stderr)
        return 1
    except (OSError, TypeError, ValueError) as error:
        print(f"QwenPaw collector installation failed: {error}", file=sys.stderr)
        return 1

    print(f"Installed QwenPaw AgentInsight collector to: {target}")
    print(f"OTLP endpoint: {config.endpoint or '(not configured)'}")
    print(f"Spool directory: {config.spool_dir}")
    print("Restart QwenPaw to load the AgentInsight hook plugin.")
    return 0


def cmd_uninstall(args: argparse.Namespace) -> int:
    plugins_dir = Path(args.plugins_dir) if args.plugins_dir else _qwenpaw_plugins_dir()
    target = _target_dir(plugins_dir)
    config = _config_from_plugin_dir(target)
    cleanup_config = config or load_config()
    removed = False
    if target.exists():
        try:
            shutil.rmtree(target)
            removed = True
        except OSError as exc:
            print(f"Warning: could not remove plugin directory {target}: {exc}")
    if config is not None and not args.keep_spool:
        spool = Path(config.spool_dir).expanduser()
        if spool.exists():
            try:
                shutil.rmtree(spool)
                removed = True
            except OSError as exc:
                print(f"Warning: could not remove spool directory {spool}: {exc}")
    if args.remove_log:
        log = Path(cleanup_config.log_file).expanduser()
        if log.exists():
            log.unlink(missing_ok=True)
            removed = True
    print(f"Uninstalled collector from: {target}")
    if not removed:
        print("Nothing to remove; plugin was not installed.")
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    config = load_config(path=_target_dir(_qwenpaw_plugins_dir()) / "config.json")
    fields = config.to_dict()
    fields.pop("plugin_config", None)
    fields["api_key"] = "(configured)" if config.api_key else ""
    print(json.dumps(fields, ensure_ascii=False, indent=2))
    return 0


def cmd_flush(args: argparse.Namespace) -> int:
    config = load_config(path=_target_dir(_qwenpaw_plugins_dir()) / "config.json")
    print(f"Spool directory: {config.spool_dir}")
    print("Flush is performed automatically on session end and process exit.")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="agent-insight-qwenpaw")
    sub = parser.add_subparsers(dest="command", required=True)

    install = sub.add_parser("install", help="Install the collector into QwenPaw")
    install.add_argument("--host", help="AgentInsight server host, e.g. http://localhost:3000")
    install.add_argument("--endpoint", help="Full OTLP traces endpoint")
    install.add_argument("--api-key", help="AgentInsight API key")
    install.add_argument("--plugins-dir", help="QwenPaw plugins directory override")
    install.add_argument("--require-credentials", action="store_true", help=argparse.SUPPRESS)
    install.set_defaults(func=cmd_install)

    uninstall = sub.add_parser("uninstall", help="Remove the collector from QwenPaw")
    uninstall.add_argument("--plugins-dir", help="QwenPaw plugins directory override")
    uninstall.add_argument("--keep-spool", action="store_true", help="Keep the spool directory")
    uninstall.add_argument("--remove-log", action="store_true", help="Also remove the plugin log file")
    uninstall.set_defaults(func=cmd_uninstall)

    sub.add_parser("status", help="Show collector configuration").set_defaults(func=cmd_status)
    sub.add_parser("flush", help="Show spool/flush information").set_defaults(func=cmd_flush)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
