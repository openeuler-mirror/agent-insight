#!/usr/bin/env python3
# Copyright (c) 2026 Huawei Technologies Co., Ltd.
# Licensed under the Apache License, Version 2.0.

import base64
import fcntl
import json
import os
from pathlib import Path
import re
import shlex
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
ARRAY_TOKEN = re.compile(
    r'(?P<gap>\s+|#[^\r\n]*)|(?P<comma>,)|(?P<end>\])|'
    r'(?P<value>"""(?:\\.|(?!""").)*"""|\'\'\'(?:(?!\'\'\').)*\'\'\'|"(?:\\.|[^"\\\r\n])*"|\'[^\'\r\n]*\')',
    re.DOTALL,
)


def managed_plugin(path, hooks):
    if path.name != "plugin.json" or path.parent.name != "xiaoo-trace-collector":
        return False
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(manifest, list):
            return False
        actual = set()
        for entry in manifest:
            command = shlex.split(entry["command"])
            if len(command) != 4 or command[0] != "exec":
                return False
            python = Path(command[1])
            runtime = Path(command[2]).resolve()
            if runtime == path.with_name("hooker_main.py") and command[1] == "python3":
                prefix = "insight_xiaoo_"
            elif runtime == path.with_name("collector.py") and python.is_absolute() and re.fullmatch(r"python(?:3(?:\.\d+)?)?", python.name):
                prefix = "agent_insight_xiaoo_"
            else:
                return False
            if entry["id"] != prefix + command[3]:
                return False
            actual.add((entry["hook_point"], command[3]))
        expected = {(hook, kind) for kind, hook in hooks.items()}
        previous = {(hook, kind) for hook, kind in expected if kind not in ("tool_pre", "llm_complete_pre")}
        return len(actual) == len(manifest) and actual in (expected, previous)
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        return False


def detach_plugins(document, plugins, removed, expected):
    for array in LIST.finditer(document):
        position = array.end()
        values = []
        while token := ARRAY_TOKEN.match(document, position):
            position = token.end()
            if token.lastgroup == "end":
                break
            if token.lastgroup == "value":
                values.append([token, None])
            elif token.lastgroup == "comma" and values:
                values[-1][1] = token
        try:
            if [tomllib.loads("value = " + entry.group())["value"] for entry, _ in values] != plugins:
                continue
        except tomllib.TOMLDecodeError:
            continue
        edits = [token.span() for index in removed for token in values[index] if token is not None]
        candidate = document
        for start, end in sorted(edits, reverse=True):
            candidate = candidate[:start] + candidate[end:]
        if is_expected(candidate, expected):
            return candidate
    raise ValueError("Could not detach old xiaoO hooker.plugins safely from config.toml.")


def add_plugin(document, plugin, hooks):
    parsed = tomllib.loads(document)
    hooker = parsed.get("hooker", {})
    if not isinstance(hooker, dict):
        raise ValueError("xiaoO hooker must be a TOML table.")
    plugins = hooker.get("plugins", [])
    if not isinstance(plugins, list) or not all(isinstance(item, str) for item in plugins):
        raise ValueError("xiaoO hooker.plugins must be a list of plugin paths.")
    removed = []
    selected = False
    for index, existing in enumerate(plugins):
        try:
            path = Path(existing)
            if not path.is_absolute():
                continue
            path = path.resolve()
            if path == Path(plugin):
                if selected:
                    removed.append(index)
                selected = True
            elif managed_plugin(path, hooks):
                removed.append(index)
        except (OSError, RuntimeError, ValueError):
            continue

    if removed:
        retained = [item for index, item in enumerate(plugins) if index not in removed]
        document = detach_plugins(document, plugins, removed, dict(parsed, hooker=dict(hooker, plugins=retained)))
        plugins = retained
    if selected:
        return document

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
        updated = add_plugin(original, str(plugin), collector.HOOKS)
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
