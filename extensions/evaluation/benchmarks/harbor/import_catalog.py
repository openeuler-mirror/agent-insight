"""Prepare an immutable Harbor dataset snapshot for the platform to publish."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile

from benchmark import read_json, validate_metric_definitions
from job import create_manifest, frozen_agent_timeout
from platform_runtime import prepare_harbor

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
            subprocess.run([cli or prepare_harbor(store)[1], "datasets", "download", hub, "--export", "--output-dir", work],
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
