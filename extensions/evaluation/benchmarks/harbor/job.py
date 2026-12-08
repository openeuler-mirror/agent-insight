# Copyright (c) 2026 Huawei Technologies Co., Ltd.
# SPDX-License-Identifier: Apache-2.0

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import zipfile

from benchmark import (
    JOB_BUNDLE_LIMIT, HarborBundleLimit,
    dataset_execution_budget, dataset_task_specs, dispatch_job_bundle, import_dataset,
    read_json, run_dataset_job, task_extraction_limit, validate_dataset_trial, write_json,
)


def build_bundle(store, output, plan):
    task_limit = task_extraction_limit(plan)
    cases = plan["cases"]
    versions = {case["datasetVersion"] for case in cases}
    budget = max(dataset_execution_budget(store, {
        "datasetVersion": version,
        "agentTimeoutSeconds": plan["agentTimeoutOverrideSeconds"],
        "taskIds": [case["taskId"] for case in cases if case["datasetVersion"] == version],
    })["timeoutSeconds"] for version in versions)
    with tempfile.TemporaryDirectory(dir=output.parent) as staging:
        tasks = Path(staging) / "task-bundles.zip"
        with tasks.open("wb") as stream:
            dispatch_job_bundle(store, cases, stream, task_limit)
        with zipfile.ZipFile(output, "x", zipfile.ZIP_STORED) as archive:
            archive.writestr("plan.json", json.dumps(plan, ensure_ascii=False))
            archive.write(tasks, tasks.name)
        size = output.stat().st_size
        if size > JOB_BUNDLE_LIMIT:
            raise HarborBundleLimit("HARBOR_JOB_BUNDLE_TOO_LARGE", cases[-1]["taskId"], size, JOB_BUNDLE_LIMIT)
    return {"timeoutSeconds": 60 + budget * ((len(cases) + plan["executionConcurrency"] - 1) // plan["executionConcurrency"])}


def execute_bundle(archive_path, work, harbor_cli, cache):
    if archive_path.stat().st_size > JOB_BUNDLE_LIMIT:
        raise ValueError("Harbor Job bundle exceeds the transfer limit")
    limits = {"plan.json": 2 * 1024**2, "task-bundles.zip": JOB_BUNDLE_LIMIT}
    with zipfile.ZipFile(archive_path) as archive:
        members = archive.infolist()
        if len(members) != len(limits) or {member.filename for member in members} != limits.keys():
            raise ValueError("Invalid Harbor Job bundle")
        for member in members:
            if not 0 < member.file_size <= limits[member.filename] or member.compress_type != zipfile.ZIP_STORED:
                raise ValueError("Invalid Harbor Job bundle member")
            with archive.open(member) as src, (work / member.filename).open("xb") as dst:
                shutil.copyfileobj(src, dst)
    plan = read_json(work / "plan.json")
    plan["harnessCache"] = str(cache.resolve())
    for field, variable in (("opencodeConfig", "DEVICE_HARBOR_OPENCODE_CONFIG"), ("xiaooConfig", "DEVICE_HARBOR_XIAOO_CONFIG")):
        if config := os.environ.get(variable):
            plan[field] = str(Path(config).resolve(strict=True))
    path = work / "local-plan.json"
    write_json(path, plan)
    return run_dataset_job(path, harbor_cli)


def create_manifest(args):
    imported = import_dataset(args.source, args.store)
    cases = dataset_task_specs(args.store, imported)
    key = "swe-bench/swe-bench-verified"
    if args.hub and args.hub.split("@", 1)[0] == key:
        official = set(read_json(Path(__file__).with_name("swe-bench-verified-ids.json")))
        if not all(case["taskId"].removeprefix("swe-bench/") in official for case in cases):
            raise ValueError("The source contains Task IDs outside SWE-bench Verified")
    manifest = {
        "id": args.id, "name": args.name, "adapterKey": "harbor", "evaluatorKey": "harbor",
        "revision": args.revision, "createdAt": args.created_at, "requiredArtifacts": ["harbor-trial.json"],
        "cases": [],
    }
    for i, case in enumerate(cases, 1):
        snapshot = {key: case[key] for key in ("taskId", "datasetVersion", "publicHash")}
        if args.hub:
            snapshot["hub"] = args.hub
        manifest["cases"].append({
            "id": f"harbor-{i}", "externalCaseId": case["taskId"], "input": case["input"],
            "executionPayload": None, "evaluationPayload": snapshot,
        })
    return manifest


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    bundle = commands.add_parser("bundle")
    bundle.add_argument("store", type=Path)
    bundle.add_argument("output", type=Path)
    execute = commands.add_parser("execute")
    execute.add_argument("archive", type=Path)
    execute.add_argument("work", type=Path)
    execute.add_argument("harbor")
    execute.add_argument("cache", type=Path)
    verify = commands.add_parser("verify")
    verify.add_argument("submission", type=Path)
    verify.add_argument("workspace", type=Path)
    importer = commands.add_parser("manifest")
    importer.add_argument("source", type=Path)
    importer.add_argument("store", type=Path)
    importer.add_argument("--id", required=True)
    importer.add_argument("--name", required=True)
    importer.add_argument("--revision", default="1")
    importer.add_argument("--created-at", required=True)
    importer.add_argument("--hub")
    args = parser.parse_args()
    if args.command == "execute":
        sys.exit(execute_bundle(args.archive, args.work.resolve(), args.harbor, args.cache)["exitCode"])
    if args.command == "bundle":
        try:
            result = build_bundle(args.store, args.output, json.load(sys.stdin))
        except HarborBundleLimit as error:
            result = {"failure": error.details}
    elif args.command == "verify":
        try:
            result = validate_dataset_trial(args.submission, json.load(sys.stdin), args.workspace)
            files = sorted((args.workspace / "verifier").iterdir())
            if files:
                with zipfile.ZipFile(args.workspace / "verifier.zip", "x", zipfile.ZIP_DEFLATED) as archive:
                    for file in files:
                        archive.write(file, file.name)
        except (OSError, ValueError, TypeError, KeyError):
            result = {"failure": {"code": "HARBOR_RESULT_INVALID", "message": "The Harbor Trial could not be verified."}}
    else:
        result = create_manifest(args)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
