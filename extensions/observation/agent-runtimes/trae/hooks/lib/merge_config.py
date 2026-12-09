"""Register Agent Insight hook commands while preserving other Trae configuration."""

import json
import os
import shlex
import sys
import tempfile
from pathlib import Path


def merge(template, destination, installed):
    config = json.loads(destination.read_text(encoding="utf-8")) if destination.exists() else {"version": 1}
    hooks = config.setdefault("hooks", {})
    managed_directories = {installed, Path.home() / ".agent-insight" / "trae-hooks"}
    try:
        marker = destination.with_name("agent-insight-trae-directory.json")
        directory = json.loads(marker.read_text(encoding="utf-8")).get("directory")
        if isinstance(directory, str) and Path(directory).is_absolute():
            managed_directories.add(Path(directory) / "trae-hooks")
    except (OSError, ValueError, AttributeError):
        pass

    for name, groups in template["hooks"].items():
        existing = hooks.setdefault(name, [])
        managed = set()
        for group in groups:
            for hook in group["hooks"]:
                command = hook["command"]
                script = command.split("__HOOK_DIR__/", 1)[1].rstrip('"')
                for directory in managed_directories:
                    managed.add(command.replace("__HOOK_DIR__", str(directory)))
                    managed.add("bash " + shlex.quote(str(directory / script)))
                hook["command"] = "bash " + shlex.quote(str(installed / script))

        for group in existing[:]:
            original = group.get("hooks", [])
            preserved = [hook for hook in original if hook.get("command") not in managed]
            if preserved != original:
                if preserved:
                    group["hooks"] = preserved
                else:
                    existing.remove(group)
        existing.extend(groups)

    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False, mode="w", encoding="utf-8") as temp:
        try:
            json.dump(config, temp, indent=2, ensure_ascii=False)
            temp.write("\n")
            temp.close()
            os.replace(temp.name, destination)
        finally:
            if os.path.exists(temp.name):
                os.unlink(temp.name)


template, destination, installed = map(Path, sys.argv[1:])
try:
    merge(json.loads(template.read_text(encoding="utf-8")), destination, installed)
except (OSError, ValueError, TypeError, AttributeError, KeyError):
    print("TRAE_HOOK_CONFIG_INVALID: Unable to update the Trae hooks configuration", file=sys.stderr)
    sys.exit(1)
