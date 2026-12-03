#!/usr/bin/env python3
# Copyright (c) 2026 Huawei Technologies Co., Ltd.
# Licensed under the Apache License, Version 2.0.

import base64
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import sys
import types

try:
    import tomllib
except ModuleNotFoundError:
    sys.exit("The xiaoO installer requires Python 3.11 or newer.")


HOOKER = r"""(?:hooker|"hooker"|'hooker')"""
PLUGINS = r"""(?:plugins|"plugins"|'plugins')"""
TABLE = re.compile(r"^[ \t]*\[[ \t]*" + HOOKER + r"[ \t]*\][ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)", re.MULTILINE)
LIST = re.compile(r"^[ \t]*(?:" + HOOKER + r"[ \t]*\.[ \t]*)?" + PLUGINS + r"[ \t]*=[ \t]*\[", re.MULTILINE)


def add_plugin(document, plugin):
    parsed = tomllib.loads(document)
    hooker = parsed.get("hooker", {})
    if not isinstance(hooker, dict):
        raise ValueError("xiaoO hooker must be a TOML table.")
    plugins = hooker.get("plugins", [])
    if not isinstance(plugins, list) or not all(isinstance(item, str) for item in plugins):
        raise ValueError("xiaoO hooker.plugins must be a list of plugin paths.")
    for existing in plugins:
        try:
            path = Path(existing)
            if path.is_absolute() and path.resolve() == Path(plugin):
                return document
        except (OSError, RuntimeError, ValueError):
            continue

    expected = dict(parsed, hooker=dict(hooker, plugins=[plugin, *plugins]))
    quoted = json.dumps(plugin, ensure_ascii=False)
    newline = "\r\n" if "\r\n" in document else "\n"
    if "plugins" in hooker:
        for array in LIST.finditer(document):
            position = array.end()
            separator = "," if plugins else ""
            candidate = document[:position] + quoted + separator + document[position:]
            if is_expected(candidate, expected):
                return candidate
    else:
        definition = f"plugins = [{quoted}]{newline}"
        for table in TABLE.finditer(document):
            position = table.end()
            separator = "" if document[:position].endswith("\n") else newline
            candidate = document[:position] + separator + definition + document[position:]
            if is_expected(candidate, expected):
                return candidate
        separated = document + (newline if document else "")
        candidate = separated + "[hooker]" + newline + definition
        if is_expected(candidate, expected):
            return candidate
    raise ValueError("Could not add xiaoO hooker.plugins safely to config.toml.")


def is_expected(candidate, expected):
    try:
        return tomllib.loads(candidate) == expected
    except tomllib.TOMLDecodeError:
        return False


def write_atomic(path, contents, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            os.fchmod(handle.fileno(), mode)
            handle.write(contents)
            handle.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def install(archive):
    source = base64.b64decode(archive, validate=True)
    collector = types.ModuleType("xiaoo_collector")
    exec(compile(source, "xiaoo-collector.py", "exec"), collector.__dict__)
    endpoint = os.environ.get("AGENT_INSIGHT_OTLP_TRACES_URL")
    token = os.environ.get("AGENT_INSIGHT_CAPTURE_TOKEN") or os.environ.get("AGENT_INSIGHT_API_KEY")
    if not collector.validated_destination(endpoint, token):
        raise ValueError("A valid project OTLP Trace endpoint and account capture key are required.")

    insight = Path(os.environ.get("AGENT_INSIGHT_HOME") or (Path.home() / ".agent-insight"))
    destination = (insight / "xiaoo-trace-collector").resolve()
    xdg = Path(os.environ.get("XDG_CONFIG_HOME") or (Path.home() / ".config"))
    config = (xdg / "xiaoo" / "config.toml").resolve()
    config.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    plugin = destination / "plugin.json"
    runtime = destination / "collector.py"
    lock_path = config.with_name(".agent-insight-xiaoo-install.lock")
    with os.fdopen(os.open(lock_path, os.O_CREAT | os.O_WRONLY, 0o600), "wb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        original = config.read_bytes().decode("utf-8") if config.exists() else ""
        updated = add_plugin(original, str(plugin))
        destination.mkdir(mode=0o700, parents=True, exist_ok=True)
        write_atomic(runtime, source)
        write_atomic(destination / "connection.json", json.dumps({"endpoint": endpoint, "token": token}).encode() + b"\n")
        write_atomic(plugin, json.dumps(collector.hook_manifest(runtime), indent=2).encode() + b"\n")
        if updated != original:
            mode = stat.S_IMODE(config.stat().st_mode) if config.exists() else 0o600
            write_atomic(config, updated.encode(), mode)
    print("xiaoO Trace Hooks configured. Restart xiaoO to start reporting.")


def setup(archive):
    try:
        install(archive)
    except tomllib.TOMLDecodeError:
        sys.exit("xiaoO config.toml is not valid TOML. Configuration was preserved.")
    except ValueError as error:
        sys.exit(str(error))
