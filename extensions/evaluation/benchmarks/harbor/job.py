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
import tomllib
import zipfile

from benchmark import (
    DEFAULT_AGENT_TIMEOUT_SECONDS, JOB_BUNDLE_LIMIT, VERIFIED_BENCHMARK, HarborBundleLimit,
    dataset_execution_budget, dataset_task_specs, dispatch_job_bundle, has_duplicate_tasks,
    import_dataset, jiuwen_installation, is_verified_snapshot, read_json, reliability_catalog,
    run_dataset_job, task_budgets, task_extraction_limit, validate_dataset_trial, verified_task_ids,
    write_json, declared_agent_timeouts, task_directory, tree_digest, xiaoo_config_path, xiaoo_host_model_env,
)


def build_bundle(store, output, plan):
    task_limit = task_extraction_limit(plan)
    cases = plan["cases"]
    unmarked_versions = {case["datasetVersion"] for case in cases if not (case.get("hub") or case.get("benchmarkKey"))}
    verified_versions = {version for version in unmarked_versions if is_verified_snapshot(store, version)}
    cases = [{**case, "benchmarkKey": VERIFIED_BENCHMARK}
             if case["datasetVersion"] in verified_versions and not (case.get("hub") or case.get("benchmarkKey"))
             else case for case in cases]
    plan = {**plan, "cases": cases}
    if has_duplicate_tasks(cases):
        plan["bundleLayout"] = "dedup"
    versions = {case["datasetVersion"] for case in cases}
    budgets = [dataset_execution_budget(store, {
        "datasetVersion": version,
        "agentTimeoutSeconds": plan.get("agentTimeoutOverrideSeconds"),
        "taskIds": list(dict.fromkeys(case["taskId"] for case in cases if case["datasetVersion"] == version)),
    })["timeoutSeconds"] for version in versions]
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
    waves = (len(cases) + plan["executionConcurrency"] - 1) // plan["executionConcurrency"]
    return {"timeoutSeconds": 60 + max(budgets) * waves}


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
    if plan["cases"][0]["agent"] == "xiaoo" and "xiaooConfig" not in plan:
        executable = shutil.which("xiaoo")
        if not executable:
            raise ValueError("执行机没有可运行的 xiaoO 客户端")
        descriptor = work / "xiaoo-client.json"
        write_json(descriptor, {"executable": executable, "agent": "defaultagent"})
        plan["xiaooConfig"] = str(descriptor)
    path = work / "local-plan.json"
    write_json(path, plan)
    return run_dataset_job(path, harbor_cli)


def agent_timeout_summary(task_limits):
    seen = set()
    for limits in task_limits:
        seen.update(DEFAULT_AGENT_TIMEOUT_SECONDS if limit["seconds"] is None else limit["seconds"] for limit in limits)
        if len(seen) > 1:
            return {"uniformAgentTimeoutSeconds": None, "mixedAgentTimeouts": True}
    return {"uniformAgentTimeoutSeconds": next(iter(seen), None), "mixedAgentTimeouts": False}


def frozen_agent_timeout(store, tasks):
    def limits(task):
        version = task["datasetVersion"]
        if not re.fullmatch(r"[0-9a-f]{64}", version):
            raise ValueError("Invalid Harbor dataset version")
        root = store / "datasets" / version
        config = root / task_directory(task["taskId"]) / "task.toml"
        if root.is_symlink() or config.parent.is_symlink() or config.is_symlink():
            raise ValueError("Invalid linked Harbor Task")
        return declared_agent_timeouts(tomllib.loads(config.read_text(encoding="utf-8")))

    return agent_timeout_summary(limits(task) for task in tasks)


def create_manifest(args):
    imported = import_dataset(args.source, args.store)
    cases = dataset_task_specs(args.store, imported)
    benchmark_key = args.benchmark_key
    declared = [case.get("benchmarkKey") for case in cases]
    task_declared = not args.hub and VERIFIED_BENCHMARK in declared
    if task_declared and (any(key != VERIFIED_BENCHMARK for key in declared) or benchmark_key not in (None, "", VERIFIED_BENCHMARK)):
        raise ValueError("Every Task in a declared Verified subset must use the same benchmarkKey")
    if task_declared or benchmark_key == VERIFIED_BENCHMARK or args.hub and args.hub.split("@", 1)[0] == VERIFIED_BENCHMARK:
        official = verified_task_ids()
        ids = {case["taskId"].removeprefix("swe-bench/") for case in cases}
        if len(ids) != len(cases) or not ids <= official:
            raise ValueError("The source contains Task IDs outside SWE-bench Verified")
    manifest = {
        "id": args.id, "name": args.name, "adapterKey": "harbor", "evaluatorKey": "harbor",
        "revision": args.revision, "createdAt": args.created_at, "requiredArtifacts": ["harbor-trial.json"],
        **agent_timeout_summary(case["agentTimeouts"] for case in cases),
        "cases": [],
    }
    for i, case in enumerate(cases, 1):
        snapshot = {key: case[key] for key in ("taskId", "datasetVersion", "publicHash")}
        if case.get("agentTimeouts"):
            snapshot["harborAgentTimeouts"] = case["agentTimeouts"]
        if isinstance(case.get("metricDefinitions"), dict):
            snapshot["metricDefinitions"] = case["metricDefinitions"]
        if args.hub:
            snapshot["hub"] = args.hub
        elif case.get("benchmarkKey") or benchmark_key:
            snapshot["benchmarkKey"] = benchmark_key or case["benchmarkKey"]
        manifest["cases"].append({
            "id": f"harbor-{i}", "externalCaseId": case["taskId"], "input": case["input"],
            "executionPayload": None, "evaluationPayload": snapshot,
        })
    return manifest


def legacy_snapshots(store, tasks):
    result = []
    checked = {}
    for case in tasks:
        version = case["datasetVersion"]
        name = case["taskId"]
        if not isinstance(version, str) or not isinstance(name, str):
            result.append(None)
            continue
        snapshot = store / "datasets" / version if re.fullmatch(r"[0-9a-f]{64}", version) else None
        if snapshot is None or not snapshot.is_dir() or snapshot.is_symlink():
            result.append(None)
            continue
        if version not in checked:
            checked[version] = tree_digest(snapshot) == version
        try:
            task = snapshot / task_directory(name)
        except ValueError:
            result.append(None)
            continue
        result.append({"datasetVersion": version, "taskId": name, "publicHash": tree_digest(task)}
                      if checked[version] and task.is_dir() and not task.is_symlink() else None)
    return result


def check_agent(agent, model, *, reliability=False, catalog_version=None):
    if catalog_version is not None and reliability_catalog()["version"] != catalog_version:
        return {"ready": False, "issue": "DEVICE_HARBOR_RELIABILITY_VERSION_MISMATCH"}
    if agent == "xiaoo":
        mounted_secrets = xiaoo_config_path().with_name("llm_secrets.json").is_file()
        xiaoo_host_model_env(model, mounted_store=mounted_secrets)
    elif agent == "jiuwenswarm":
        jiuwen_installation()
    elif agent == "jiuwenswarm-enterprise":
        from enterprise_rail.client_config import configuration
        cfg = configuration(os.environ.get("INSIGHT_HARBOR_ENTERPRISE_AGENT"))
        if reliability:
            from enterprise_rail.bridge import RELIABILITY_VERSION, post
            ready = post(cfg["url"], cfg["clientToken"], "ready", {}, 5)
            if ready.get("reliabilityVersion") != RELIABILITY_VERSION:
                return {"ready": False, "issue": "DEVICE_HARBOR_RELIABILITY_ENTERPRISE_UPGRADE_REQUIRED"}
    return {"ready": True}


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
    verify.add_argument("--store", type=Path)
    importer = commands.add_parser("manifest")
    importer.add_argument("source", type=Path)
    importer.add_argument("store", type=Path)
    importer.add_argument("--id", required=True)
    importer.add_argument("--name", required=True)
    importer.add_argument("--revision", default="1")
    importer.add_argument("--created-at", required=True)
    importer.add_argument("--hub")
    importer.add_argument("--benchmark-key", choices=[VERIFIED_BENCHMARK])
    timeout = commands.add_parser("dataset-agent-timeout")
    timeout.add_argument("store", type=Path)
    legacy = commands.add_parser("legacy-snapshots")
    legacy.add_argument("store", type=Path)
    check = commands.add_parser("check-agent")
    check.add_argument("agent", choices=["opencode", "xiaoo", "jiuwenswarm", "jiuwenswarm-enterprise"])
    check.add_argument("model")
    check.add_argument("--reliability", action="store_true")
    check.add_argument("--catalog-version")
    commands.add_parser("reliability-catalog")
    budgets = commands.add_parser("task-budgets")
    budgets.add_argument("store", type=Path)
    xiaoo = commands.add_parser("xiaoo-model-env")
    xiaoo.add_argument("model")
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
            result = validate_dataset_trial(args.submission, json.load(sys.stdin), args.workspace, store=args.store)
            for folder in ("verifier", "reliability", "agent"):
                directory = args.workspace / folder
                if not directory.is_dir():
                    continue
                files = sorted(directory.iterdir())
                if files:
                    with zipfile.ZipFile(args.workspace / f"{folder}.zip", "x", zipfile.ZIP_DEFLATED) as archive:
                        for file in files:
                            if file.is_file() and not file.is_symlink():
                                archive.write(file, file.name)
        except (OSError, ValueError, TypeError, KeyError):
            result = {"failure": {"code": "HARBOR_RESULT_INVALID", "message": "The Harbor Trial could not be verified."}}
    elif args.command == "dataset-agent-timeout":
        result = frozen_agent_timeout(args.store, json.load(sys.stdin))
    elif args.command == "legacy-snapshots":
        result = legacy_snapshots(args.store, json.load(sys.stdin))
    elif args.command == "check-agent":
        result = check_agent(args.agent, args.model, reliability=args.reliability, catalog_version=args.catalog_version)
    elif args.command == "reliability-catalog":
        result = reliability_catalog()
    elif args.command == "task-budgets":
        result = task_budgets(args.store, json.load(sys.stdin))
    elif args.command == "xiaoo-model-env":
        mounted = xiaoo_config_path().with_name("llm_secrets.json").is_file()
        model_env = xiaoo_host_model_env(args.model, mounted_store=mounted)
        result = {"config": model_env["INSIGHT_HARBOR_MODEL_CONFIG"], "apiKey": model_env["INSIGHT_HARBOR_MODEL_API_KEY"],
                  "baseURL": model_env["INSIGHT_HARBOR_MODEL_BASE_URL"]}
    else:
        result = create_manifest(args)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
