"""Prepare an immutable Harbor dataset snapshot for the platform to publish."""

import argparse
import fcntl
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile

from benchmark import mirror_settings, read_json, validate_metric_definitions
from job import create_manifest, frozen_agent_timeout

HUB = re.compile(r"[a-zA-Z0-9][\w.-]*/([a-zA-Z0-9][\w.-]*)(?:@[a-zA-Z0-9][\w.:-]*)?", re.ASCII)


def source_identity(entry):
    label = "hub" if "hub" in entry else "source"
    return {"kind": label, "value": entry[label]}


def verify_manifest(manifest, store):
    cases = manifest["cases"]
    if not 1 <= len(cases) <= 2000 or any(len(case["input"].encode()) > 24 * 1024 for case in cases):
        raise ValueError("Harbor dataset exceeds the Benchmark manifest limits")
    if len(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode()) > 8 * 1024**2:
        raise ValueError("Harbor manifest exceeds its size limit")
    for case in cases:
        if "metricDefinitions" in case["evaluationPayload"]:
            validate_metric_definitions(case["externalCaseId"], case["evaluationPayload"]["metricDefinitions"])
    for version in {case["evaluationPayload"]["datasetVersion"] for case in cases}:
        if not re.fullmatch(r"[0-9a-f]{64}", version) or not (store / "datasets" / version).is_dir():
            raise ValueError("Published Harbor dataset snapshot is missing")


def platform_harbor(store, configured):
    if configured:
        return configured
    env = {**os.environ, **mirror_settings({})["env"], "LITELLM_LOCAL_MODEL_COST_MAP": "True"}

    def usable(cli):
        try:
            result = subprocess.run([cli, "datasets", "download", "--help"], env=env, capture_output=True, timeout=5)
            return result.returncode == 0 and b"--export" in result.stdout
        except (OSError, subprocess.TimeoutExpired):
            return False

    if usable("harbor"):
        return "harbor"
    root = store / "platform-runtime"
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (root / "bootstrap.lock").open("a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        selected = root / "harbor-0.27.0"
        if selected.is_symlink() and usable(selected):
            return str(selected)
        stage = Path(tempfile.mkdtemp(prefix="runtime-", dir=root))
        python = stage / "bin" / "python"
        try:
            if uv := shutil.which("uv"):
                commands = [[uv, "venv", "--python", "3.12", stage], [uv, "pip", "install", "--python", python, "harbor==0.27.0"]]
            elif sys.version_info >= (3, 12):
                commands = [[sys.executable, "-m", "venv", stage], [python, "-m", "pip", "install", "harbor==0.27.0"]]
            else:
                raise ValueError("Harbor Hub import requires uv or Python 3.12 to prepare the platform CLI")
            for command in commands:
                subprocess.run(command, check=True, env=env, timeout=180, stdout=subprocess.DEVNULL)
            cli = stage / "bin" / "harbor"
            if not usable(cli):
                raise ValueError("Platform Harbor CLI does not support dataset export")
            link = stage / "harbor-link"
            link.symlink_to(cli)
            link.replace(selected)
        except BaseException:
            shutil.rmtree(stage)
            raise
        return str(selected)


def import_one(store, entry, cli):
    identity = source_identity(entry)
    dataset_id = entry["id"]
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", dataset_id):
        raise ValueError("Invalid Harbor Benchmark identifier")
    hub = entry.get("hub")
    package = HUB.fullmatch(hub) if hub else None
    if hub and not package:
        raise ValueError("Invalid Harbor Hub reference")
    legacy = store / "manifests" / f"{dataset_id}.json"
    if legacy.exists():
        saved = read_json(legacy)
        verify_manifest(saved["manifest"], store)
        if saved["source"] != identity:
            raise ValueError("Harbor dataset ID is already registered with another source")
        manifest = saved["manifest"]
        if manifest.get("uniformAgentTimeoutSeconds") is None:
            manifest.update(frozen_agent_timeout(store, (case["evaluationPayload"] for case in manifest["cases"])))
        return {"state": "ready", "manifest": manifest}

    with tempfile.TemporaryDirectory(prefix="insight-harbor-hub-") as work:
        if package:
            subprocess.run([platform_harbor(store, cli), "datasets", "download", hub, "--export", "--output-dir", work],
                           check=True, timeout=600, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            source = Path(work) / package[1]
            if source.is_symlink() or not source.is_dir():
                raise ValueError("Harbor Hub export did not produce the dataset directory")
        else:
            source = Path(entry["source"])
        manifest = create_manifest(argparse.Namespace(source=source, store=store, hub=hub, benchmark_key=entry.get("benchmarkKey"), id=dataset_id,
            name=entry["name"], revision="1", created_at=datetime.now(timezone.utc).isoformat()))
    verify_manifest(manifest, store)
    return {"state": "ready", "manifest": manifest}


def interrupted(_signal, _frame):
    raise KeyboardInterrupt


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupted)
    print(json.dumps(import_one(Path(sys.argv[1]).resolve(), json.load(sys.stdin), sys.argv[2] if len(sys.argv) > 2 else None), ensure_ascii=False))
