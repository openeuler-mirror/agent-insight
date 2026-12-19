"""Import original Harbor Tasks, run client Trials and receive their results."""
import argparse
import asyncio
import base64
import errno
import zipfile
import hashlib
import json
import os
import math
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tarfile
import sys
import tempfile
import tomllib
import uuid
from datetime import date, datetime, time as local_time
from functools import cache, cached_property
from urllib.parse import urlsplit

if __package__:
    from . import benchmark_skill
    from .harness_cache import (
        CUSTOM_AGENTS, HARNESSES, JIUWEN_AGENT, JIUWEN_ENTERPRISE_AGENT, OPENCODE_MOUNTED_IMPORT,
        XIAOO_AGENT, DockerPlatformProbe, docker_output, harness_arguments, jiuwen_installation,
        jiuwen_task_image, mounted_jiuwen_arguments, mounted_opencode_arguments, mounted_xiaoo_arguments, read_only_mount,
    )
    from .opencode_profile import COMMAND_PROMPT, stage_opencode_profile
    from .reliability import catalog as reliability_catalog, requested_rules
    from .reliability.evidence import CONTRACT, EVIDENCE_FILES, hook_summary, read_lines, summarize
else:
    import benchmark_skill
    from harness_cache import (
        CUSTOM_AGENTS, HARNESSES, JIUWEN_AGENT, JIUWEN_ENTERPRISE_AGENT, OPENCODE_MOUNTED_IMPORT,
        XIAOO_AGENT, DockerPlatformProbe, docker_output, harness_arguments, jiuwen_installation,
        jiuwen_task_image, mounted_jiuwen_arguments, mounted_opencode_arguments, mounted_xiaoo_arguments, read_only_mount,
    )
    from opencode_profile import COMMAND_PROMPT, stage_opencode_profile
    from reliability import catalog as reliability_catalog, requested_rules
    from reliability.evidence import CONTRACT, EVIDENCE_FILES, hook_summary, read_lines, summarize

RELIABLE_OPENCODE_MOUNTED_IMPORT = "reliability.agents:ReliableOpenCodeMounted"
RELIABLE_XIAOO_MOUNTED_IMPORT = "reliability.agents:ReliableXiaoOMounted"
RELIABLE_JIUWEN_IMPORT = "reliability.agents:ReliableJiuwenSwarm"
RELIABLE_JIUWEN_ENTERPRISE_IMPORT = "jiuwen_enterprise_agent:ReliableJiuwenEnterprise"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, value):
    with path.open("x", encoding="utf-8") as stream:
        json.dump(value, stream, ensure_ascii=False, allow_nan=False)


def identifier(value):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", value):
        raise ValueError("Invalid identifier")
    return value


def task_identifier(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}(?:/[A-Za-z0-9][A-Za-z0-9_.-]{0,127})?", value
    ):
        raise ValueError("Invalid Task identifier")
    return value


def task_directory(value):
    name = task_identifier(value)
    return "_" + hashlib.sha256(name.encode()).hexdigest() if "/" in name else name


VERIFIED_BENCHMARK = "swe-bench/swe-bench-verified"


@cache
def verified_task_ids():
    return frozenset(read_json(Path(__file__).with_name("swe-bench-verified-ids.json")))


def is_verified_snapshot(store, version):
    if not re.fullmatch(r"[0-9a-f]{64}", version):
        return False
    root = store / "datasets" / version
    if root.is_symlink():
        return False
    official = verified_task_ids()
    names = {task_directory("swe-bench/" + task_id): task_id for task_id in official}
    try:
        tasks = [path for path in root.iterdir() if path.name != ".harbor"]
        if len(tasks) != len(official) or {names.get(path.name, path.name) for path in tasks} != official:
            return False
        # The frozen directory stores all Tasks. The experiment may have selected only one.
        for task in tasks:
            config_path = task / "task.toml"
            if task.is_symlink() or config_path.is_symlink():
                return False
            config = tomllib.loads(config_path.read_text(encoding="utf-8"))
            if "benchmarkKey" in config.get("metadata", {}).get("insight", {}):
                return False
    except (OSError, ValueError):
        return False
    return True


def trial_task_matches(actual, task_id):
    # Harbor uses the staged directory name when a Task has no [task].name.
    return actual == task_id or actual == task_directory(task_id)


def tree_entries(root):
    entries = []
    for path in sorted(root.rglob("*")):
        mode = path.lstat().st_mode
        if stat.S_ISDIR(mode):
            continue
        if not stat.S_ISREG(mode):
            raise ValueError(f"Unsupported file in Harbor package: {path.name}")
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        entries.append([path.relative_to(root).as_posix(), bool(mode & 0o111), digest])
    return entries


def tree_digest(root):
    return hashlib.sha256(json.dumps(tree_entries(root), separators=(",", ":")).encode()).hexdigest()


def exported_task_digest(entries):
    # A Harbor export contains the files selected at publication. Hash those paths and bytes
    # in the order used by Harbor's Packager, independently of Insight's tree digest.
    digest = hashlib.sha256()
    for name, _, content_hash in sorted(entries, key=lambda entry: entry[0]):
        digest.update(f"{name}\0{content_hash}\n".encode())
    return f"sha256:{digest.hexdigest()}"


def manifest_package_name(value):
    if not isinstance(value, str) or "/" not in value or ".." in value:
        raise ValueError("Harbor dataset.toml requires a package name in org/name form")
    return task_identifier(value)


def freeze_dataset_file(source, target):
    if source.is_symlink() or not source.is_file() or target.exists():
        raise ValueError(f"Missing, linked or duplicate Harbor dataset file: {source.name}")
    shutil.copy2(source, target, follow_symlinks=False)
    if target.is_symlink():
        raise ValueError(f"Linked Harbor dataset file: {source.name}")
    return target


def dataset_manifest_tasks(source, metadata):
    metadata.mkdir()
    manifest_file = freeze_dataset_file(source / "dataset.toml", metadata / "dataset.toml")
    manifest = tomllib.loads(manifest_file.read_text(encoding="utf-8"))
    if manifest.get("schema_version", "1.0") != "1.0":
        raise ValueError("Unsupported Harbor dataset.toml schema version")
    dataset = manifest.get("dataset")
    manifest_package_name(dataset.get("name") if isinstance(dataset, dict) else None)
    tasks = manifest.get("tasks")
    if not isinstance(tasks, list) or not tasks:
        raise ValueError("Harbor dataset.toml must list at least one Task")
    candidates = []
    short_names = set()
    for task in tasks:
        if not isinstance(task, dict):
            raise ValueError("Invalid Task entry in Harbor dataset.toml")
        name = manifest_package_name(task.get("name"))
        digest = task.get("digest")
        if not isinstance(digest, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise ValueError(f"Invalid Harbor digest for Task {name}")
        short_name = name.split("/")[1]
        if short_name.casefold() in short_names:
            raise ValueError(f"Duplicate Task export directory in Harbor dataset.toml: {short_name}")
        short_names.add(short_name.casefold())
        candidates.append((source / short_name, name, digest))

    files = manifest.get("files", [])
    if not isinstance(files, list):
        raise ValueError("Invalid files list in Harbor dataset.toml")
    for entry in files:
        name = entry.get("path") if isinstance(entry, dict) else None
        if (not isinstance(name, str) or name in {"", ".", "..", "dataset.toml"}
                or any(char in name for char in ("/", "\\", "\0"))):
            raise ValueError("Invalid file path in Harbor dataset.toml")
        path = freeze_dataset_file(source / name, metadata / name)
        expected = entry.get("digest", "")
        if expected != "":
            with path.open("rb") as stream:
                actual = hashlib.file_digest(stream, "sha256").hexdigest()
            if expected != f"sha256:{actual}":
                raise ValueError(f"Harbor digest mismatch for dataset file {name}")
    return candidates


DEFAULT_AGENT_TIMEOUT_SECONDS = 600


def declared_agent_timeouts(config):
    def timeout(agent):
        if agent is None:
            return None
        if not isinstance(agent, dict):
            raise ValueError("Invalid Harbor agent configuration")
        value = agent.get("timeout_sec")
        if value is not None and (type(value) not in (int, float) or not math.isfinite(value) or value <= 0):
            raise ValueError("Invalid Harbor agent timeout")
        return value

    task_timeout = timeout(config.get("agent"))
    steps = config.get("steps")
    if not isinstance(steps, list) or not steps:
        return [{"seconds": task_timeout}]
    return [
        {"step": step["name"], "seconds": timeout(step.get("agent")) or task_timeout}
        for step in steps if isinstance(step, dict) and isinstance(step.get("name"), str)
    ]


def toml_inline_value(value):
    # Emit values returned by tomllib, including mixed arrays and quoted metadata keys.
    if isinstance(value, dict):
        return "{ " + ", ".join(f"{toml_inline_value(k)} = {toml_inline_value(v)}" for k, v in value.items()) + " }"
    if isinstance(value, list):
        return "[" + ", ".join(toml_inline_value(item) for item in value) + "]"
    if isinstance(value, (date, local_time)):
        return value.isoformat()
    if isinstance(value, float):
        return repr(value)
    return json.dumps(value, ensure_ascii=False).replace(chr(127), r"\u007f")


def task_config_with_timeout_fallback(task):
    """Return a runtime-only task.toml when at least one agent phase has no limit."""
    source = (task / "task.toml").read_text(encoding="utf-8")
    config = tomllib.loads(source)
    if all(limit["seconds"] is not None for limit in declared_agent_timeouts(config)):
        return None
    if "agent" not in config:
        return f"{source}\n[agent]\ntimeout_sec = {DEFAULT_AGENT_TIMEOUT_SECONDS}\n"

    config["agent"].setdefault("timeout_sec", DEFAULT_AGENT_TIMEOUT_SECONDS)
    return "".join(f"{toml_inline_value(key)} = {toml_inline_value(value)}\n" for key, value in config.items())


def validate_metric_definitions(task, definitions):
    def invalid(detail):
        raise ValueError(f"{task}: invalid metadata.insight.metrics: {detail}")

    if not isinstance(definitions, dict):
        invalid("expected a table")
    fields = {"label", "format", "trueLabel", "falseLabel", "trueValue", "falseValue", "unit", "scale", "precision"}
    for name, metric in definitions.items():
        if not isinstance(metric, dict) or metric.keys() - fields:
            invalid(f"{name}: expected a metric table with supported fields")
        if not isinstance(metric.get("label"), str) or not metric["label"].strip():
            invalid(f"{name}: missing label")
        if metric.get("format", "number") not in ("number", "percentage", "boolean"):
            invalid(f"{name}: unsupported format")
        for key in ("trueLabel", "falseLabel", "unit"):
            if key in metric and not isinstance(metric[key], str):
                invalid(f"{name}: {key} must be a string")
        for key in ("scale", "trueValue", "falseValue"):
            if key not in metric or (key != "scale" and isinstance(metric[key], bool)):
                continue
            if type(metric[key]) not in (int, float) or not math.isfinite(metric[key]):
                invalid(f"{name}: invalid {key}")
        if metric.get("format") == "boolean":
            yes, no = metric.get("trueValue"), metric.get("falseValue")
            if yes is None or no is None or (isinstance(yes, bool) == isinstance(no, bool) and yes == no):
                invalid(f"{name}: expected distinct trueValue and falseValue")
        if "precision" in metric and (type(metric["precision"]) is not int or not 0 <= metric["precision"] <= 20):
            invalid(f"{name}: precision must be an integer from 0 to 20")


def import_dataset(source, store):
    source = source.resolve(strict=True)
    if store.is_relative_to(source):
        raise ValueError("Platform storage must be outside the source directory")
    manifest = source / "dataset.toml"
    has_manifest = manifest.exists() or manifest.is_symlink()
    packages = store / "datasets"
    packages.mkdir(parents=True, exist_ok=True)
    cases = []
    with tempfile.TemporaryDirectory(dir=packages) as staging:
        snapshot = Path(staging) / "tasks"
        snapshot.mkdir()
        staged_task = Path(staging) / "task"
        if has_manifest:
            candidates = dataset_manifest_tasks(source, snapshot / ".harbor")
        else:
            tasks = [source] if (source / "task.toml").is_file() else sorted(
                p for p in source.iterdir() if (p / "task.toml").is_file()
            )
            candidates = [(task, None, None) for task in tasks]
        if not candidates:
            raise ValueError("No Harbor tasks found")
        for task, manifest_name, digest in candidates:
            label = manifest_name or task.name
            config_path = task / "task.toml"
            if task.is_symlink() or config_path.is_symlink():
                raise ValueError(f"Linked Harbor Task: {label}")
            if not config_path.is_file():
                raise ValueError(f"Missing exported Harbor Task: {label}")
            shutil.copytree(task, staged_task, symlinks=True)
            entries = tree_entries(staged_task)
            config = tomllib.loads((staged_task / "task.toml").read_text(encoding="utf-8"))
            name = task_identifier(config.get("task", {}).get("name", label))
            if manifest_name is not None and name != manifest_name:
                raise ValueError(f"Exported Task name differs from Harbor dataset.toml: {manifest_name}")
            if digest is not None and exported_task_digest(entries) != digest:
                raise ValueError(f"Harbor digest mismatch for Task {name}")
            target = snapshot / task_directory(name)
            if target.exists():
                raise ValueError(f"Duplicate Task identifier in dataset: {name}")
            instruction = (staged_task / "instruction.md").read_text(encoding="utf-8")
            if not instruction.strip():
                raise ValueError(f"{name}: empty Harbor task instruction")
            insight = config.get("metadata", {}).get("insight", {})
            metrics = insight.get("metrics")
            if metrics is not None:
                validate_metric_definitions(name, metrics)
            cases.append({"taskId": name, "input": instruction,
                          "agentTimeouts": declared_agent_timeouts(config),
                          **({"benchmarkKey": insight["benchmarkKey"]} if "benchmarkKey" in insight else {}),
                          **({"metricDefinitions": metrics} if metrics is not None else {})})
            staged_task.rename(target)
        version = tree_digest(snapshot)
        destination = packages / version
        try:
            snapshot.rename(destination)
        except OSError:
            if not destination.is_dir() or tree_digest(destination) != version:
                raise
    if not has_manifest:
        cases.sort(key=lambda case: case["taskId"])
    return {"datasetVersion": version, "sourceSha256": version, "caseCount": len(cases), "cases": cases}


def task_path(store, version, name, *, public_hash=None):
    if not re.fullmatch("[0-9a-f]{64}", version):
        raise ValueError("Invalid dataset version")
    root = store / "datasets" / version
    if public_hash is not None:
        if not re.fullmatch(r"[a-f0-9]{64}", public_hash):
            raise ValueError("Invalid Harbor Task snapshot digest")
    elif tree_digest(root) != version:
        raise ValueError("Dataset contents differ from imported version")
    return (root / task_directory(name)).resolve(strict=True)


def dataset_task_specs(store, plan):
    version = plan["datasetVersion"]
    if not re.fullmatch(r"[a-f0-9]{64}", version):
        raise ValueError("Invalid Harbor dataset snapshot version")
    root = store / "datasets" / version
    if not root.is_dir() or tree_digest(root) != version:
        raise ValueError("Harbor dataset contents differ from the imported snapshot")
    return [
        {**case, "datasetVersion": version, "publicHash": tree_digest(root / task_directory(case["taskId"]))}
        for case in plan["cases"]
    ]


def dataset_execution_budget(store, plan):
    version = plan["datasetVersion"]
    if not re.fullmatch(r"[0-9a-f]{64}", version):
        raise ValueError("Invalid Harbor dataset snapshot version")
    root = (store / "datasets" / version).resolve(strict=True)
    override = plan.get("agentTimeoutSeconds")
    if override is not None and (type(override) is not int or not 1 <= override <= 86400):
        raise ValueError("Invalid Harbor agent timeout")

    def timeout(config, key, default):
        value = config.get(key, default)
        if value is None:
            return None
        if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
            raise ValueError("Invalid Harbor phase timeout")
        return value

    longest_trial = 0
    for name in plan["taskIds"]:
        task_file = (root / task_directory(name) / "task.toml").resolve(strict=True)
        if not task_file.is_relative_to(root):
            raise ValueError("Harbor Task is outside the dataset snapshot")
        config = tomllib.loads(task_file.read_text(encoding="utf-8"))
        build_seconds = timeout(config.get("environment", {}), "build_timeout_sec", 600)
        verifier_seconds = timeout(config.get("verifier", {}), "timeout_sec", 600)
        steps = config.get("steps") or [{}]
        task_seconds = timeout(config.get("agent", {}), "timeout_sec", DEFAULT_AGENT_TIMEOUT_SECONDS)
        execution_seconds = 0
        for step in steps:
            agent_seconds = override or timeout(step.get("agent", {}), "timeout_sec", task_seconds)
            execution_seconds += agent_seconds + timeout(step.get("verifier", {}), "timeout_sec", verifier_seconds)
        # Harbor's bundled agents may spend up to 1200s in setup. Leave a separate cleanup window.
        longest_trial = max(longest_trial, build_seconds + 1200 + execution_seconds + 120)
    return {"timeoutSeconds": math.ceil(longest_trial)}


def graded_agent_issue(result):
    problem = result.get("exception_info")
    if not isinstance(problem, dict):
        return None
    policy = problem.get("policy")
    if not isinstance(policy, dict) or policy.get("has_valid_reward") is not True or policy.get("should_grade") is not True:
        return None
    agent = result.get("agent_execution") or {}
    verifier = result.get("verifier") or {}
    try:
        started, ended, occurred, grading, graded, finished = map(datetime.fromisoformat, (
            agent.get("started_at"), agent.get("finished_at"), problem.get("occurred_at"),
            verifier.get("started_at"), verifier.get("finished_at"), result.get("finished_at"),
        ))
        # The exception can be recorded just after the agent's finally block closes its timer.
        if not (started <= ended <= grading and started <= occurred < grading <= graded <= finished):
            return None
    except (AttributeError, TypeError, ValueError):
        return None
    if re.fullmatch(r"Command timed out after [0-9]+ seconds", str(problem.get("exception_message"))):
        return "tool_timeout"
    return "interrupted"


MAX_ANSWER_TIMEOUT_SECONDS = 3600


def task_budgets(store, cases):
    """Return the longest declared answer timeout, bounded by the device input contract.

    The Job deadline independently budgets environment setup, verification and cleanup.
    """
    if not isinstance(cases, list) or not cases:
        raise ValueError("At least one Harbor task is required")
    seen = set()
    verified_versions = set()
    required = 0.0
    for item in cases:
        if not isinstance(item, dict):
            raise ValueError("Invalid Harbor task budget request")
        version = item["datasetVersion"]
        name = item["taskId"]
        if (version, name) in seen:
            continue
        seen.add((version, name))
        root = store / "datasets" / version
        if version not in verified_versions:
            if not re.fullmatch(r"[0-9a-f]{64}", version):
                raise ValueError("Invalid dataset version")
            if tree_digest(root) != version:
                raise ValueError("Dataset contents differ from imported version")
            verified_versions.add(version)
        config = tomllib.loads((root / task_directory(name) / "task.toml").read_text(encoding="utf-8"))
        for entry in declared_agent_timeouts(config):
            if entry["seconds"] is not None:
                required = max(required, entry["seconds"])
    return {"requiredTimeoutSeconds": min(MAX_ANSWER_TIMEOUT_SECONDS, math.ceil(required))}


def graded_failure(result):
    """Whether a trial's exception still left a valid reward, by Harbor's own error policy.

    Harbor grades and keeps the reward after errors such as ``AgentTimeoutError`` or
    ``NonZeroAgentExitCodeError`` (``policy.has_valid_reward``); result.json carries that policy.
    """
    problem = result.get("exception_info") or {}
    return bool(problem) and (problem.get("policy") or {}).get("has_valid_reward") is True


def watchdog_graded_failure(result, evidence_dir):
    """Accept the verifier verdict when the answer watchdog ended a provider retry.

    Harbor may report the provider error encountered before the watchdog stopped
    OpenCode. Match the stop to this trial and the bridge PID before counting it.
    The caller still requires a finite verifier reward and an intact submission.
    """
    problem = result.get("exception_info") or {}
    policy = problem.get("policy") or {}
    if not (policy.get("should_grade") is True and policy.get("should_retry") is True
            and policy.get("has_valid_reward") is False):
        return False
    trial_name = result.get("trial_name")
    if not trial_name:
        return False
    events = read_lines(evidence_dir / "hooks.jsonl")
    if not events or events[0].get("hook") != "bridge.ready":
        return False
    ready = events[0]
    pid = (ready.get("payload") or {}).get("pid")
    if type(pid) is not int or pid <= 1:
        return False
    for event in events:
        if event.get("contract") != CONTRACT or event.get("run_id") != trial_name:
            return False
    for event in events:
        payload = event.get("payload") or {}
        if (event.get("hook") == "watchdog.stopped" and payload.get("pid") == pid
                and isinstance(payload.get("stopped"), list) and pid in payload["stopped"]):
            return True
    return False


def reward_policy_exception(result):
    """Return the first step exception that invalidates the aggregate Harbor reward."""
    for step in result.get("step_results") or []:
        problem = step.get("exception_info")
        if problem is not None and (problem.get("policy") or {}).get("has_valid_reward") is not True:
            return problem
    return None


def invalid_reward(result, evidence_dir, *, allow_watchdog=False):
    """Check Harbor 0.27 reward validity, preserving the verified watchdog exception."""
    if reward_policy_exception(result) is not None:
        return True
    if result.get("exception_info") is not None and not graded_failure(result):
        return not (allow_watchdog and watchdog_graded_failure(result, evidence_dir))
    return result.get("reward_valid") is False


def receipt_exception(problem):
    """Keep only the exception policy needed to revalidate a staged Trial."""
    if problem is None:
        return None
    policy = problem.get("policy") or {}
    return {
        "exception_type": problem.get("exception_type"),
        "policy": {key: policy[key] for key in ("has_valid_reward", "should_grade", "should_retry")
                   if key in policy},
    }


def check_completed_result(result, accept_graded_failures=False, *, evidence_dir=None):
    """Read a finished trial and apply the reliability scoring rules to agent exceptions."""
    accepted = accept_graded_failures and (graded_failure(result)
                                          or (evidence_dir is not None and watchdog_graded_failure(result, evidence_dir)))
    if (result.get("exception_info") and not accepted) or not result.get("finished_at"):
        problem = result.get("exception_info") or {}
        if __package__:
            from .trial_failure import TrialFailure
        else:
            from trial_failure import TrialFailure
        raise TrialFailure(problem if isinstance(problem, dict) else {})
    return result


def completed_result(trial, accept_graded_failures=False, *, evidence_directory="agent"):
    return check_completed_result(read_json(trial / "result.json"), accept_graded_failures, evidence_dir=trial / evidence_directory)


def dispatch(store, version, name, agent, model, outbox, run_id=None, hub=None, benchmark_key=None, reliability=None, *, public_hash=None):
    task = task_path(store, version, name, public_hash=public_hash)
    run_id = identifier(run_id) if run_id else str(uuid.uuid4())
    request = {"runId": run_id, "datasetVersion": version, "taskId": name,
               "agent": identifier(agent), "model": model}
    if hub:
        request["hub"] = hub
    if benchmark_key:
        request["benchmarkKey"] = benchmark_key
    if reliability is not None:
        requested_rules(reliability)
        request["reliability"] = reliability
    public = outbox / run_id / task_directory(name)
    shutil.copytree(task, public)
    request["publicHash"] = tree_digest(public)
    if public_hash is not None and request["publicHash"] != public_hash:
        raise ValueError("Task contents differ from frozen snapshot")
    run = store / "runs" / run_id
    run.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=run.parent) as staging:
        candidate = Path(staging) / "run"
        candidate.mkdir(mode=0o700)
        write_json(candidate / "request.json", request)
        try:
            candidate.rename(run)
        except OSError:
            if not run.is_dir():
                raise
            existing = read_json(run / "request.json")
            for key in ("hub", "benchmarkKey"):
                if key not in existing:
                    request.pop(key, None)  # Preserve previously issued bundles on retry.
            if existing != request:
                raise ValueError("Run is already assigned to a different task or configuration")
    write_json(public.parent / "request.json", request)
    return request


def checked_answer_request(request_dir):
    request = read_json(request_dir / "request.json")
    identifier(request["runId"])
    name = task_identifier(request["taskId"])
    public = request_dir / task_directory(name)
    if tree_digest(public) != request["publicHash"]:
        raise ValueError("Task checksum does not match dispatch")
    return request, public


def xiaoo_config_path():
    config_home = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    return Path(os.environ.get("XIAOO_CONFIG") or config_home / "xiaoo" / "config.toml").expanduser()


def xiaoo_model_config(path=None):
    path = path or xiaoo_config_path()
    try:
        with path.open("rb") as stream:
            config = tomllib.load(stream).get("llm", {})
    except (OSError, ValueError):
        raise ValueError("无法读取客户端的 xiaoO 模型配置，请检查 config.toml") from None
    if not isinstance(config, dict):
        raise ValueError("客户端 xiaoO 配置的 [llm] 无效")
    if config.get("profiles"):
        config = config["profiles"].get(config.get("active_profile"))
        if not isinstance(config, dict) or config.get("enabled") is False:
            raise ValueError("客户端 xiaoO 配置的 active_profile 无效")
    provider, model = (config.get(field) for field in ("provider", "model"))
    if not isinstance(provider, str) or not isinstance(model, str):
        raise ValueError("请在客户端 xiaoO 配置的 [llm] 中指定 provider 和 model")
    provider, model = provider.strip(), model.strip()
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", provider) or not re.fullmatch(r"\S+", model):
        raise ValueError("请在客户端 xiaoO 配置的 [llm] 中指定 provider 和 model")
    return f"{provider}/{model}", config


def xiaoo_host_model_env(model, *, mounted_store=False):
    configured, config = xiaoo_model_config()
    if model != configured:
        raise ValueError("客户端的 xiaoO 模型已变更，请刷新后重新选择")
    key_name = config.get("api_key_env")
    if key_name is not None and (not isinstance(key_name, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key_name)):
        raise ValueError("xiaoO [llm].api_key_env 必须是环境变量名")
    key = ""
    if key_name and not mounted_store:
        selected = json.loads(os.environ.get("INSIGHT_HARBOR_MODEL_CONFIG") or "{}")
        if selected == {"agent": XIAOO_AGENT, "model": model}:
            key = os.environ.get("INSIGHT_HARBOR_MODEL_API_KEY", "")
        else:
            key = os.environ.get(key_name, "")
    if key_name and not mounted_store and not key.strip():
        raise ValueError("执行客户端进程缺少 xiaoO [llm].api_key_env 指定的密钥")
    base_url = config.get("api_base") or ""
    if base_url:
        endpoint = urlsplit(base_url) if isinstance(base_url, str) else None
        if not endpoint or endpoint.scheme not in ("http", "https") or not endpoint.hostname or endpoint.username or endpoint.password or endpoint.fragment:
            raise ValueError("xiaoO [llm].api_base 必须为有效的 HTTP(S) 地址")
    return {
        "INSIGHT_HARBOR_MODEL_CONFIG": json.dumps({"agent": XIAOO_AGENT, "model": model}),
        "INSIGHT_HARBOR_MODEL_BASE_URL": base_url,
        "INSIGHT_HARBOR_MODEL_API_KEY": key,
    }


def legacy_index_environment():
    home = Path(os.environ.get("AGENT_INSIGHT_HOME", "~/.agent-insight")).expanduser()
    config_path = home / "client" / "harbor-verifier.json"
    try:
        config = read_json(config_path)
    except FileNotFoundError:
        return {}
    if not isinstance(config, dict):
        raise ValueError("Harbor Verifier configuration must be a JSON object")
    if "pypiIndexUrl" not in config:
        return {}
    index = config["pypiIndexUrl"]
    if not isinstance(index, str) or any(c.isspace() for c in index):
        raise ValueError("pypiIndexUrl must be an HTTP(S) package index URL without credentials")
    url = urlsplit(index)
    if url.scheme not in ("http", "https") or not url.hostname or "@" in url.netloc or url.query or url.fragment:
        raise ValueError("pypiIndexUrl must be an HTTP(S) package index URL without credentials")
    return {"PIP_INDEX_URL": index, "UV_DEFAULT_INDEX": index}


def mirror_key(request):
    return (request.get("benchmarkKey") or request.get("hub") or "").split("@", 1)[0]


def mirror_settings(request):
    key = mirror_key(request)
    defaults = read_json(Path(__file__).with_name("benchmark-mirrors.json"))
    options = defaults["datasets"].get(key, {})
    common = defaults.get("common", {})
    dataset = {}
    if location := os.environ.get("DEVICE_HARBOR_MIRRORS"):
        config = read_json(Path(location))
        options = {**options, **config.get("datasets", {}).get(key, {})}
        common = {**common, **config.get("common", {})}
    env = harbor_download_environment(common)
    if common.get("pypiIndexUrl") is None:
        env.update(legacy_index_environment())
    if repositories := options.get("dockerImageRepositories"):
        if not isinstance(repositories, list) or not all(isinstance(item, str) and
                re.fullmatch(r"[a-z0-9.-]+(?::[0-9]+)?(?:/[a-z0-9._-]+)+", item) for item in repositories):
            raise ValueError("Invalid Harbor Docker mirror repository")
        dataset["dockerImageRepositories"] = repositories
    if template := options.get("githubRawTemplate"):
        if not isinstance(template, str):
            raise ValueError("Invalid Harbor GitHub raw mirror template")
        url = urlsplit(template)
        if (url.scheme != "https" or not url.hostname or url.username or url.password or url.query or url.fragment
                or "{" in url.netloc or sorted(re.findall(r"\{[^{}]*\}", template))
                != ["{commit}", "{owner}", "{path}", "{repo}"]):
            raise ValueError("Invalid Harbor GitHub raw mirror template")
        dataset["githubRawTemplate"] = template
    return {"env": env, "dataset": dataset}


def harbor_download_environment(common):
    env = {}
    for key, names in (
        ("pypiIndexUrl", ("PIP_INDEX_URL", "UV_DEFAULT_INDEX")),
        ("uvReleaseBaseUrl", ("UV_INSTALLER_GITHUB_BASE_URL",)),
        ("pythonInstallMirror", ("UV_PYTHON_INSTALL_MIRROR",)),
    ):
        address = common.get(key)
        if address is None:
            continue
        url = urlsplit(address) if isinstance(address, str) and not any(c.isspace() for c in address) else None
        if not url or url.scheme not in ("http", "https") or not url.hostname or "@" in url.netloc or url.query or url.fragment:
            raise ValueError(f"Invalid Harbor download source: {key}")
        env.update(dict.fromkeys(names, address))
    return env


SWE_IMAGE = re.compile(r"swebench/sweb\.eval\.x86_64\.([a-z0-9_.-]+_1776_[a-z0-9_.-]+):latest")


def prepare_swe_base(task, repositories, *, job=None):
    if not repositories:
        return None
    directory = task / "environment"
    configured = os.environ.get("DOCKER_DEFAULT_PLATFORM")
    if configured and configured != "linux/amd64":
        return None
    endpoint = job.docker.endpoint if job else DockerPlatformProbe().endpoint
    if not endpoint.startswith("unix://") or any(directory.glob("*compose*.y*ml")):
        return None

    config = tomllib.loads((task / "task.toml").read_text()).get("environment", {})
    if config.get("os", "linux") != "linux":
        return None
    sources = [config["docker_image"]] if config.get("docker_image") else []
    dockerfile = directory / "Dockerfile"
    if not sources and dockerfile.is_file():
        declarations = re.findall(r"^\s*FROM[ \t]+([^\r\n]+)", dockerfile.read_text(), re.MULTILINE | re.IGNORECASE)
        if len(declarations) == 1:
            sources = declarations[0].split()[:1]
    if not sources or not (match := SWE_IMAGE.fullmatch(sources[0])):
        return None

    source, instance = match[0], match[1].replace("_1776_", "__", 1)
    if not job:
        return prepare_swe_image(source, instance, repositories)
    image_key = (source, tuple(repositories))
    if image_key not in job.swe_images:
        job.swe_images[image_key] = prepare_swe_image(source, instance, repositories)
    return job.swe_images[image_key]


def prepare_swe_image(source, instance, repositories):
    inspect = ("image", "inspect", "--format", "{{.Os}}/{{.Architecture}} {{.Id}}")
    target = "linux/amd64"
    cached = docker_output(*inspect, source)
    if cached.startswith(f"{target} "):
        print(f"[Harbor image] local {source} {cached}", file=sys.stderr)
        return target
    for repository in repositories:
        candidate = f"{repository}:{instance}"
        if not docker_output("pull", f"--platform={target}", "--", candidate, timeout=55):
            continue
        metadata = docker_output(*inspect, candidate).split()
        if len(metadata) == 2 and metadata[0] == target:
            try:
                subprocess.run(["docker", "tag", metadata[1], source], check=True, timeout=10)
            except (OSError, subprocess.SubprocessError):
                continue
            print(f"[Harbor image] {candidate} -> {source} {metadata[1]}", file=sys.stderr)
            return target
    print(f"[Harbor image] upstream {source}", file=sys.stderr)
    return target


def trial_mirror_arguments(settings, task, harness_args):
    env = settings["env"].copy()
    dataset = settings["dataset"]
    args = list(harness_args)
    if template := dataset.get("githubRawTemplate"):
        target = "/opt/insight-swe-raw"
        mount = read_only_mount(Path(__file__).resolve().parent / "swe_raw", target)
        if "--mounts" in args:
            idx = args.index("--mounts") + 1
            args[idx] = json.dumps([*json.loads(args[idx]), mount])
        else:
            args.extend(["--mounts", json.dumps([mount])])
        verifier = tomllib.loads((task / "task.toml").read_text()).get("verifier", {})
        original = verifier.get("env", {}).get("PYTHONPATH")
        env.update(INSIGHT_SWE_RAW_TEMPLATE=template, PYTHONPATH=f"{target}:{original}" if original else target)
    for key, value in env.items():
        args.extend(["--ve", f"{key}={value}"])
    return args


def agent_run_options(request, api_key_name=None, base_url=None, model_env=None, mounted=False, *, xiaoo_mounted=False, agent_config=None, public=None):
    agent = identifier(request["agent"])
    native_agent = agent.removeprefix("opencode-host.") if agent.startswith("opencode-host.") else None
    # Never let a bundle identifier fall through to Harbor's built-in opencode-v2.
    if agent == "opencode-v2" or native_agent is not None and (not mounted or not native_agent):
        raise ValueError("本机 OpenCode 需要先准备沙箱挂载配置")
    agent_spec = OPENCODE_MOUNTED_IMPORT if native_agent else CUSTOM_AGENTS.get(agent, agent)
    reliability = request.get("reliability")
    if reliability is not None:
        if native_agent:
            agent_spec = RELIABLE_OPENCODE_MOUNTED_IMPORT
        elif agent == XIAOO_AGENT and xiaoo_mounted:
            agent_spec = RELIABLE_XIAOO_MOUNTED_IMPORT
        elif agent == JIUWEN_AGENT:
            agent_spec = RELIABLE_JIUWEN_IMPORT
        elif agent == JIUWEN_ENTERPRISE_AGENT:
            agent_spec = RELIABLE_JIUWEN_ENTERPRISE_IMPORT
        else:
            raise ValueError("可靠性评测需要挂载执行机上的 OpenCode、xiaoO 或 JiuwenSwarm 个人版，也可使用已配置工具桥的 JiuwenSwarm 商用版")
        condition, rules = requested_rules(reliability)
    if agent_config is None:
        args = ["-a", agent_spec, "-m", request["model"]]
    else:
        # Harbor 0.27.0 replaces the agents list when -a is passed.
        agent_config["import_path" if ":" in agent_spec else "name"] = agent_spec
        agent_config["model_name"] = request["model"]
        args = []
    model_env = model_env or os.environ
    if config := model_env.get("INSIGHT_HARBOR_MODEL_CONFIG"):
        selection = json.loads(config)
        if selection["agent"] != agent or selection["model"] != request["model"]:
            raise ValueError("Host connection does not match dispatched Agent and model")
        args.append("--skip-model-parsing-and-provider-mapping")
        base_url = model_env.get("INSIGHT_HARBOR_MODEL_BASE_URL")
        api_key_name = "INSIGHT_HARBOR_MODEL_API_KEY" if model_env.get("INSIGHT_HARBOR_MODEL_API_KEY") else None
        if api_format := selection.get("apiFormat"):
            args.extend(["--api-format", api_format])
    if native_agent:
        if not model_env.get("INSIGHT_HARBOR_OPENCODE") or not config:
            raise ValueError("Local OpenCode runtime and model configuration are required")
        args.extend(["--ak", f"native_agent={native_agent}"])
    if reliability is not None:
        # The watchdog follows the same answer deadline as Harbor.
        timeout = (agent_config or {}).get("override_timeout_sec")
        if timeout is None and public:
            timeout = tomllib.loads((public / "task.toml").read_text(encoding="utf-8")).get("agent", {}).get("timeout_sec")
        args.extend(["--ak", f"reliability_condition={condition}", "--ak", f"reliability_rules={json.dumps(rules)}"])
        if timeout and agent != JIUWEN_ENTERPRISE_AGENT:
            args.extend(["--ak", f"agent_timeout_sec={timeout}"])
    if api_key_name and not native_agent and agent != JIUWEN_ENTERPRISE_AGENT:
        args.extend(["--api-key-name", api_key_name])
    if base_url and not native_agent and agent != JIUWEN_ENTERPRISE_AGENT:
        args.extend(["--base-url", base_url])
    env = None
    if native_agent or agent in CUSTOM_AGENTS:
        python_path = os.environ.get("PYTHONPATH")
        module_path = str(Path(__file__).resolve().parent)
        env = {**os.environ, **model_env, "PYTHONPATH": os.pathsep.join(filter(None, (module_path, python_path)))}
    return args, env


def harbor_agent_timeout_config(seconds):
    config = {"agent_timeout_multiplier": 1, "agents": [{}]}
    if seconds is not None:
        if type(seconds) is not int or not 1 <= seconds <= 86400:
            raise ValueError("Invalid Harbor agent timeout")
        config["agents"][0]["override_timeout_sec"] = seconds
    return config


def answer(request_dir, client_dir, api_key_name=None, base_url=None, harness_args=(), model_env=None,
           mounted=False, prepared=None, harbor_cli="harbor", agent_timeout_seconds=None):
    request, public = checked_answer_request(request_dir)
    run_id = request["runId"]
    name = request["taskId"]
    run = client_dir / run_id
    agent = identifier(request["agent"])
    run.mkdir(parents=True, mode=0o700)
    config = harbor_agent_timeout_config(agent_timeout_seconds) if agent_timeout_seconds is not None else None
    agent_options, env = agent_run_options(
        request, api_key_name, base_url, model_env, mounted,
        xiaoo_mounted=agent == XIAOO_AGENT and any(arg.startswith("binary_source=") for arg in harness_args),
        agent_config=config["agents"][0] if config else None, public=public,
    )
    execution_task = public
    if agent_timeout_seconds is None:
        fallback_config = task_config_with_timeout_fallback(public)
        if fallback_config is not None:
            execution_task = run / "tasks" / public.name
            shutil.copytree(public, execution_task)
            (execution_task / "task.toml").write_text(fallback_config, encoding="utf-8")
    args = [harbor_cli, "run", "-p", str(execution_task.resolve()), *agent_options,
            "--jobs-dir", str(run), "--job-name", "job"]
    if config is not None:
        config_path = run / "job-config.json"
        write_json(config_path, config)
        args.extend(["-c", str(config_path)])
    if prepared is None:
        settings = mirror_settings(request)
        image_platform = prepare_swe_base(public, settings["dataset"].get("dockerImageRepositories"))
    else:
        settings, image_platform = prepared
    args.extend(trial_mirror_arguments(settings, public, harness_args))
    if image_platform:
        env = {**(env or os.environ), "DOCKER_DEFAULT_PLATFORM": image_platform}
    execution = subprocess.run(args, env=env)
    trials = list((run / "job").glob("*/result.json"))
    trace_name = {XIAOO_AGENT: "xiaoo-trace.otlp.json", "jiuwenswarm": "jiuwen-trace.otlp.json"}.get(agent)
    if trace_name and len(trials) == 1:
        native_trace = trials[0].parent / "agent" / trace_name
        try:
            if native_trace.is_file() and not native_trace.is_symlink() and native_trace.stat().st_size <= 32 * 1024 * 1024:
                shutil.copy2(native_trace, run / trace_name)
        except OSError as exc:
            print(f"Could not collect {agent} Trace: {exc}", file=sys.stderr)
    if settings["dataset"].get("githubRawTemplate") and any(
        marker.is_file() for trial in trials for marker in (trial.parent / "verifier").glob("insight-raw-failure-*")
    ):
        raise ValueError("SWE-bench Verifier 无法从镜像和上游下载依赖，详见 Verifier 日志")
    execution.check_returncode()
    if len(trials) != 1:
        raise ValueError(f"{run_id}: expected one completed trial")
    return collect_trial_submission(request, run, trials[0].parent, mounted, harness_args, model_env)


def collect_trial_submission(request, run, trial, mounted, harness_args, model_env=None):
    agent = request["agent"]
    name = request["taskId"]
    run_id = request["runId"]
    reliability = request.get("reliability")
    condition, rules = requested_rules(reliability) if reliability is not None else (None, [])
    result = completed_result(trial, accept_graded_failures=reliability is not None)
    if not trial_task_matches(result["task_name"], name) or not (result.get("agent_execution") or {}).get("finished_at"):
        raise ValueError(f"{run_id}: missing completed agent execution for {name}")
    if agent == JIUWEN_ENTERPRISE_AGENT:
        reference = trial / "agent" / "enterprise-session.json"
        try:
            if reference.is_file() and not reference.is_symlink() and reference.stat().st_size <= 1024:
                shutil.copyfile(reference, run / reference.name)
        except OSError:
            print("Could not collect enterprise Trace reference", file=sys.stderr)
    archive = run / "submission"
    archive.mkdir()
    trial_rewards(result)
    for folder in ("artifacts", "verifier"):
        if (trial / folder).is_dir():
            shutil.copytree(trial / folder, archive / folder, symlinks=True)
    shutil.copy2(trial / "result.json", archive / "result.json")
    trajectory = trial / "agent/trajectory.json"
    if trajectory.is_file() and not trajectory.is_symlink():
        shutil.copy2(trajectory, archive / "trajectory.json")
    keep_agent_output(trial / "agent", archive / "agent", secrets=secret_values(os.environ, model_env))
    if reliability is not None:
        evidence = archive / "reliability"
        evidence.mkdir()
        for fname in EVIDENCE_FILES:
            source = trial / "agent" / fname
            if source.is_file() and not source.is_symlink():
                shutil.copy2(source, evidence / fname)
        summary = summarize(trial / "agent", condition, rules)
        write_json(evidence / "summary.json", summary)
    receipt = {**request, "trialId": result["id"], "submissionHash": tree_digest(archive)}
    if reliability is not None:
        receipt["reliabilityEvidence"] = {key: summary[key] for key in (
            "strict", "decided", "applied", "modelFeedbackConfirmed", "providerErrors")}
    if mounted:
        inventory = trial / "agent/opencode-runtime.json"
        if not inventory.is_file() or inventory.is_symlink() or inventory.stat().st_size > 64 * 1024:
            raise ValueError("OpenCode 挂载检查失败：工具清单缺失或超过大小限制")
        report = read_json(inventory)
        receipt["harness"] = {
            "version": result["agent_info"]["version"],
            "binarySource": result["config"]["agent"]["kwargs"]["binary_source"],
            "tools": report["tools"],
            "plugins": report["plugins"],
            "mcp": report["mcp"],
        }
    if agent == "jiuwenswarm":
        kwargs = result["config"]["agent"]["kwargs"]
        receipt["harness"] = {"agent": "main_agent", "version": result["agent_info"]["version"],
                              "runtimeSource": kwargs["runtime_source"]}
    if agent == XIAOO_AGENT and (
        any(arg.startswith("binary_source=") for arg in harness_args)
        or result["config"]["agent"].get("kwargs", {}).get("binary_source")
    ):
        inventory = trial / "agent/xiaoo-runtime.json"
        if not inventory.is_file() or inventory.is_symlink() or inventory.stat().st_size > 32 * 1024:
            raise ValueError("xiaoO 挂载运行记录缺失")
        receipt["harness"] = read_json(inventory)
    write_json(run / "run.json", receipt)
    return receipt


# Agent logs kept in the submission, with separate filenames for truncated copies.
AGENT_FILES = {
    "opencode.txt": "opencode.tail.txt",
    "opencode-server.log": "opencode-server.tail.log",
    "xiaoo-stderr.log": "xiaoo-stderr.tail.log",
}
AGENT_OUTPUT_LIMIT = 4 * 1024 * 1024
SECRET_NAME = re.compile(r"KEY|TOKEN|SECRET|PASSWORD", re.IGNORECASE)


def secret_values(*environments):
    """Values of credential-like variables (name has KEY/TOKEN/SECRET/PASSWORD, 8+ characters)."""
    return sorted({value for env in environments for name, value in (env or {}).items()
                   if SECRET_NAME.search(name) and isinstance(value, str) and len(value) >= 8}, key=len, reverse=True)


def keep_agent_output(agent_dir, destination, limit=AGENT_OUTPUT_LIMIT, secrets=()):
    """Copy the agent's raw output and log into the submission, so a failure can be read afterwards.

    Harbor keeps only the head and tail of a failed command's output, and OpenCode's own log is
    discarded with the sandbox. Each file in ``AGENT_FILES`` is kept whole up to ``limit`` bytes; a
    larger file keeps its last complete lines within the limit under its tail name. Every value in
    ``secrets`` is replaced with ``[REDACTED]``. Returns the written paths; missing files are skipped.
    """
    written = []
    for name, tail_name in AGENT_FILES.items():
        source = Path(agent_dir) / name
        if not source.is_file() or source.is_symlink():
            continue
        size = source.stat().st_size
        with source.open("rb") as handle:
            handle.seek(max(0, size - limit))
            content = handle.read()
        for secret in secrets:
            content = content.replace(secret.encode(), b"[REDACTED]")
        if size > limit:
            content = content[content.find(b"\n") + 1:]
        destination = Path(destination)
        destination.mkdir(exist_ok=True)
        target = destination / (name if size <= limit else tail_name)
        target.write_bytes(content)
        written.append(target)
    return written


def matches_agent(result, request):
    config = result["config"]["agent"]
    if config["model_name"] != request["model"]:
        return False
    name, import_path = config.get("name"), config.get("import_path")
    dispatched_agent = request["agent"]
    reliability = request.get("reliability")
    kwargs = config.get("kwargs", {})
    if reliability is not None and kwargs.get("reliability_condition") != reliability["condition"]:
        return False
    identity = (result.get("agent_info") or {}).get("name")
    if dispatched_agent.startswith("opencode-host.") or dispatched_agent == "opencode-v2" and request.get("opencodeAgent") is not None:
        native_agent = request.get("opencodeAgent") if dispatched_agent == "opencode-v2" else dispatched_agent.removeprefix("opencode-host.")
        if not native_agent:
            return False
        expected_identity = "reliable-opencode-mounted" if reliability is not None else "opencode-mounted"
        adapter = RELIABLE_OPENCODE_MOUNTED_IMPORT if reliability is not None else OPENCODE_MOUNTED_IMPORT
        return identity == expected_identity and kwargs.get("native_agent") == native_agent and (
            (name == adapter and not import_path)
            or (import_path == adapter and name in (None, identity))
        )
    if dispatched_agent == "jiuwenswarm":
        if "runtime_source" in kwargs and (kwargs["runtime_source"] not in {"linux-cache", "client-installation"}
                or kwargs.get("version") != identity_version(result)):
            return False
    if dispatched_agent == XIAOO_AGENT:
        if kwargs.get("binary_source") and (
            kwargs["binary_source"] not in ("client-installation", "linux-release")
            or kwargs.get("native_agent") != "defaultagent"
            or not re.fullmatch(r"[0-9a-f]{64}", str(kwargs.get("binary_sha256")))
            or identity_version(result) != kwargs.get("version")
        ):
            return False
    expected_identity = dispatched_agent
    custom_import = CUSTOM_AGENTS.get(dispatched_agent)
    if dispatched_agent == "opencode-v2":
        # Read old receipts only. New trials require the selected device Agent above.
        if reliability is not None or "native_agent" in kwargs:
            return False
        custom_import = "opencode_v2:OpenCodeV2"
    if dispatched_agent == XIAOO_AGENT and reliability is not None:
        expected_identity = "reliable-xiaoo-mounted"
        custom_import = RELIABLE_XIAOO_MOUNTED_IMPORT
        if not kwargs.get("binary_source"):
            return False
    if dispatched_agent == JIUWEN_AGENT and reliability is not None:
        expected_identity = "reliable-jiuwenswarm"
        custom_import = RELIABLE_JIUWEN_IMPORT
    if dispatched_agent == JIUWEN_ENTERPRISE_AGENT and reliability is not None:
        expected_identity = "reliable-jiuwenswarm-enterprise"
        custom_import = RELIABLE_JIUWEN_ENTERPRISE_IMPORT
    if not custom_import:
        return name == request["agent"] and not import_path
    # Harbor can record a custom class in either field, depending on the CLI version.
    known_adapter = (name == custom_import and not import_path) or (
        import_path == custom_import and name in (None, expected_identity)
    )
    return known_adapter and identity == expected_identity


def identity_version(result):
    return (result.get("agent_info") or {}).get("version")


def trial_rewards(result):
    rewards = (result.get("verifier_result") or {}).get("rewards")
    if not isinstance(rewards, dict) or not rewards or not all(
        type(value) in (int, float) and math.isfinite(value) for value in rewards.values()
    ):
        raise ValueError("Harbor Trial did not return numeric verifier rewards")
    return rewards


def verified_scoring_failure(request, archive, rewards, *, store=None):
    identity = mirror_key(request)
    if (identity and identity != VERIFIED_BENCHMARK) or (not identity and store is None):
        return None
    if rewards.get("reward") not in (0, None):
        return None
    verifier = archive / "verifier"
    if (verifier / "report.json").is_file():
        return None
    if any(p.is_file() and re.fullmatch(r"insight-raw-failure-[0-9a-f]{64}", p.name)
           for p in verifier.glob("insight-raw-failure-*")):
        if identity or is_verified_snapshot(store, request["datasetVersion"]):
            return {"code": "VERIFIER_RAW_DOWNLOAD_FAILED",
                    "message": "The verifier could not download dependencies from the mirror or upstream."}
    log = verifier / "test-stdout.txt"
    if rewards.get("reward") != 0 or not log.is_file():
        return None

    with log.open("rb") as stream:
        stream.seek(max(0, log.stat().st_size - 16 * 1024))
        tail = stream.read().decode("utf-8", errors="replace")
    # The Verified script writes zero for any nonzero exit of uv run parser.py.
    dependency_error = re.search(
        r"^\s*(?:error:|×|[├╰]─▶)\s*Failed to (?:download|fetch|unzip|install)\s+([^\r\n]+)"
        r"(?:\r?\n[^\r\n]*){0,12}\s*\Z",
        tail, re.MULTILINE | re.IGNORECASE,
    )
    if not dependency_error or not re.search(
        r"\b(?:timed out|(?:request|operation|connection|network) timeout|deadline (?:has )?elapsed)\b",
        dependency_error[0], re.IGNORECASE,
    ):
        return None
    if not identity and not is_verified_snapshot(store, request["datasetVersion"]):
        return None
    package = re.match(r"(?:wheel:\s*)?`?([A-Za-z0-9_.-]+(?:==[A-Za-z0-9_.+!-]+)?)(?:`|\s|$)", dependency_error[1])
    detail = f"（{package[1][:160]}）" if package else ""
    return {"code": "VERIFIER_DEPENDENCY_TIMEOUT", "message": f"评分依赖下载超时{detail}，评分解析未完成。"}


def checked_receipt(request, client_run):
    receipt = read_json(client_run / "run.json")
    if any(receipt.get(k) != v for k, v in request.items()):
        raise ValueError("Client receipt does not match dispatch")
    return receipt


def verify_trial_submission(request, client_run):
    receipt = checked_receipt(request, client_run)
    archive = client_run / "submission"
    if tree_digest(archive) != receipt["submissionHash"]:
        raise ValueError("Submission checksum mismatch")
    reliable = "reliability" in request
    result = completed_result(archive, accept_graded_failures=reliable, evidence_directory="reliability")
    allowed = {"result.json", "artifacts", "verifier", "trajectory.json", "agent"}
    if reliable:
        allowed.add("reliability")
    if {p.name for p in archive.iterdir()} - allowed:
        raise ValueError("Unexpected source trial file")
    output = archive / "agent"
    if output.exists() and (not output.is_dir() or any(
            p.name not in {*AGENT_FILES, *AGENT_FILES.values()} or not p.is_file() for p in output.iterdir())):
        raise ValueError("Unexpected agent output file")
    if (result["id"] != receipt["trialId"] or not trial_task_matches(result["task_name"], request["taskId"])
            or not matches_agent(result, request)
            or not (result.get("agent_execution") or {}).get("finished_at")):
        raise ValueError("Unexpected source trial, agent or artifact configuration")
    if request["agent"] == XIAOO_AGENT:
        kwargs = result["config"]["agent"].get("kwargs", {})
        if kwargs.get("binary_source"):
            details = receipt.get("harness", {})
            expected = {"version": kwargs.get("version"), "agent": kwargs.get("native_agent"),
                        "binarySource": kwargs["binary_source"], "binarySha256": kwargs.get("binary_sha256")}
            if not isinstance(details, dict) or any(details.get(key) != value for key, value in expected.items()):
                raise ValueError("xiaoO 挂载回执与 Trial 不一致")
    rewards = trial_rewards(result)
    failure = verified_scoring_failure(request, archive, rewards)
    if not failure and invalid_reward(result, archive / "reliability", allow_watchdog=reliable):
        failure = {"code": "HARBOR_RESULT_INVALID", "message": "The Harbor Trial did not produce a valid reward."}
    return receipt, rewards, failure


def receive(store, run_id, client_run):
    run = store / "runs" / identifier(run_id)
    request = read_json(run / "request.json")
    receipt = checked_receipt(request, client_run)
    destination = run / "received"
    with tempfile.TemporaryDirectory(dir=run) as tmp:
        staged = Path(tmp) / "received"
        staged.mkdir()
        archive = staged / "submission"
        shutil.copytree(client_run / "submission", archive, symlinks=True)
        write_json(staged / "run.json", receipt)
        receipt, rewards, failure = verify_trial_submission(request, staged)
        evidence = None
        if "reliability" in request:
            summary = archive / "reliability" / "summary.json"
            if not summary.is_file():
                raise ValueError("客户端不支持可靠性扰动，请升级：提交中缺少可靠性证据")
            if any(not entry.is_file() or entry.name not in {*EVIDENCE_FILES, "summary.json"}
                   for entry in summary.parent.iterdir()):
                raise ValueError("Unexpected reliability evidence file")
            evidence = {key: value for key, value in read_json(summary).items() if key not in {"rules", "confidence"}}
            if "condition" in evidence and evidence["condition"] != request["reliability"]["condition"]:
                raise ValueError("Reliability evidence differs from the dispatched condition")
        try:
            staged.rename(destination)
        except OSError:
            if not destination.is_dir():
                raise
            if read_json(destination / "run.json") != receipt:
                raise ValueError("A different submission was already received for this run")
    reliability = {"reliabilityEvidence": evidence} if evidence is not None else {}
    return {**receipt, "failure": failure, **reliability} if failure else {**receipt, "rewards": rewards, **reliability}


JOB_BUNDLE_LIMIT = 1024**3
JOB_EXTRACTION_LIMIT = 4 * 1024**3
DEFAULT_TASK_EXTRACTION_LIMIT = 64 * 1024**2
MAXIMUM_TASK_EXTRACTION_LIMIT = 256 * 1024**2
TASK_ARCHIVE_ENTRIES = 10_000


class HarborBundleLimit(ValueError):
    def __init__(self, code, task_id, actual, limit):
        super().__init__(f"{code}: {task_id} ({actual} > {limit})")
        self.details = {"code": code, "taskId": task_id, "actual": actual, "limit": limit}


def task_extraction_limit(plan):
    value = plan.get("taskMaxExtractedBytes", DEFAULT_TASK_EXTRACTION_LIMIT)
    if type(value) is not int or not 1 <= value <= MAXIMUM_TASK_EXTRACTION_LIMIT:
        raise ValueError("Invalid Harbor Job Task extraction limit")
    return value


def check_task_archive_limits(task_id, entries, size, task_limit, job_size):
    if entries > TASK_ARCHIVE_ENTRIES:
        raise HarborBundleLimit("HARBOR_TASK_BUNDLE_TOO_MANY_ENTRIES", task_id, entries, TASK_ARCHIVE_ENTRIES)
    if size > task_limit:
        raise HarborBundleLimit("HARBOR_TASK_BUNDLE_TOO_LARGE", task_id, size, task_limit)
    if job_size + size > JOB_EXTRACTION_LIMIT:
        raise HarborBundleLimit("HARBOR_JOB_EXTRACTED_TOO_LARGE", task_id, job_size + size, JOB_EXTRACTION_LIMIT)


def has_duplicate_tasks(cases):
    return len({(case["datasetVersion"], case["taskId"]) for case in cases}) < len(cases)


def bundle_task_key(dataset_version, task_id):
    return hashlib.sha256(f"{dataset_version}\0{task_identifier(task_id)}".encode("utf-8")).hexdigest()


def expected_case_request(case):
    expected = {key: case[key] for key in ("runId", "taskId", "datasetVersion", "publicHash", "agent", "model")}
    expected.update({key: case[key] for key in ("hub", "benchmarkKey", "reliability", "skillGroup") if case.get(key) is not None})
    return expected


def link_task_tree(source, target):
    target.mkdir(mode=source.stat().st_mode & 0o777)
    dirs = []
    for root, dirnames, filenames in os.walk(source, followlinks=False):
        rel = Path(root).relative_to(source)
        dst_dir = target / rel
        for dirname in dirnames:
            src_sub = Path(root) / dirname
            if src_sub.is_symlink():
                raise ValueError("Linked Harbor Task directory")
            dst_sub = dst_dir / dirname
            mode = src_sub.stat().st_mode & 0o777
            dst_sub.mkdir(mode=mode)
            dirs.append((dst_sub, mode))
        for filename in filenames:
            src_file = Path(root) / filename
            info = src_file.lstat()
            if not stat.S_ISREG(info.st_mode):
                raise ValueError("Unsupported file in Harbor package")
            dst_file = dst_dir / filename
            try:
                os.link(src_file, dst_file)
            except OSError as exc:
                if exc.errno != errno.EXDEV:
                    raise
                shutil.copy2(src_file, dst_file)
    for dst_sub, mode in reversed(dirs):
        dst_sub.chmod(mode)
    target.chmod(source.stat().st_mode & 0o777)


def _collect_task_members(task, task_id, entry_offset):
    paths = []
    size = 0
    members = task.rglob("*")
    for entry_count, path in enumerate(members, entry_offset):
        if entry_count > TASK_ARCHIVE_ENTRIES:
            actual = entry_count + sum(1 for _ in members)
            raise HarborBundleLimit("HARBOR_TASK_BUNDLE_TOO_MANY_ENTRIES", task_id, actual, TASK_ARCHIVE_ENTRIES)
        info = path.lstat()
        if stat.S_ISREG(info.st_mode):
            size += info.st_size
        elif not stat.S_ISDIR(info.st_mode):
            raise ValueError("Unsupported Harbor Task archive member")
        paths.append(path)
    return paths, size


def dispatch_job_bundle(store, cases, output, task_limit):
    if not cases or len({identifier(case["runId"]) for case in cases}) != len(cases):
        raise ValueError("Harbor Job requires distinct Cases")
    for case in cases:
        if case.get("reliability") is not None:
            requested_rules(case["reliability"])
    total = 0
    dedup = has_duplicate_tasks(cases)
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
        if dedup:
            seen_tasks = {}
            for case in cases:
                version = case["datasetVersion"]
                task_id = case["taskId"]
                task_key = bundle_task_key(version, task_id)
                if task_key in seen_tasks:
                    if seen_tasks[task_key] != case["publicHash"]:
                        raise ValueError("Task contents differ from frozen snapshot")
                    continue
                directory = task_directory(task_id)
                task = task_path(store, version, task_id, public_hash=case["publicHash"])
                paths, size = _collect_task_members(task, task_id, 2)
                check_task_archive_limits(task_id, len(paths) + 1, size, task_limit, total)
                total += size
                if tree_digest(task) != case["publicHash"]:
                    raise ValueError("Task contents differ from frozen snapshot")
                seen_tasks[task_key] = case["publicHash"]
                with archive.open(f"tasks/{task_key}.zip", "w") as member:
                    with zipfile.ZipFile(member, "w", compression=zipfile.ZIP_DEFLATED,
                                         strict_timestamps=False) as packed:
                        packed.write(task, directory)
                        for path in sorted(paths):
                            packed.write(path, f"{directory}/{path.relative_to(task).as_posix()}")
                if output.tell() > JOB_BUNDLE_LIMIT:
                    raise HarborBundleLimit("HARBOR_JOB_BUNDLE_TOO_LARGE", task_id, output.tell(), JOB_BUNDLE_LIMIT)
            for case in cases:
                run_id = identifier(case["runId"])
                request = json.dumps(case, ensure_ascii=False, allow_nan=False).encode("utf-8")
                if total + len(request) > JOB_EXTRACTION_LIMIT:
                    raise HarborBundleLimit("HARBOR_JOB_EXTRACTED_TOO_LARGE", case["taskId"],
                                            total + len(request), JOB_EXTRACTION_LIMIT)
                total += len(request)
                archive.writestr(f"requests/{run_id}.json", request)
                if output.tell() > JOB_BUNDLE_LIMIT:
                    raise HarborBundleLimit("HARBOR_JOB_BUNDLE_TOO_LARGE", case["taskId"], output.tell(), JOB_BUNDLE_LIMIT)
            return
        for case in cases:
            run_id = identifier(case["runId"])
            task_id = case["taskId"]
            directory = task_directory(task_id)
            task = task_path(store, case["datasetVersion"], task_id, public_hash=case["publicHash"])
            request = json.dumps(case, ensure_ascii=False, allow_nan=False).encode("utf-8")
            paths, task_size = _collect_task_members(task, task_id, 3)
            size = len(request) + task_size
            check_task_archive_limits(task_id, len(paths) + 2, size, task_limit, total)
            total += size
            if tree_digest(task) != case["publicHash"]:
                raise ValueError("Task contents differ from frozen snapshot")
            with archive.open(f"{run_id}.zip", "w") as member:
                # Hub exports can carry Unix epoch timestamps, which ZIP cannot represent.
                with zipfile.ZipFile(
                    member, "w", compression=zipfile.ZIP_DEFLATED, strict_timestamps=False,
                ) as packed:
                    packed.writestr("request.json", request)
                    packed.write(task, directory)
                    for path in sorted(paths):
                        packed.write(path, f"{directory}/{path.relative_to(task).as_posix()}")
            if output.tell() > JOB_BUNDLE_LIMIT:
                raise HarborBundleLimit("HARBOR_JOB_BUNDLE_TOO_LARGE", task_id, output.tell(), JOB_BUNDLE_LIMIT)


def extract_task_archive(archive, source):
    directories = []
    for entry in archive.infolist():
        member = Path(entry.filename)
        if member.is_absolute() or ".." in member.parts or not member.parts:
            raise ValueError("Invalid archive path")
        path = source / member
        mode = entry.external_attr >> 16
        if stat.S_ISLNK(mode):
            raise ValueError("Linked Harbor Task archive member")
        if entry.is_dir():
            directories.append((path, mode))
            path.mkdir(parents=True, exist_ok=True)
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        with archive.open(entry) as incoming, path.open("xb") as outgoing:
            written = 0
            while chunk := incoming.read(1024**2):
                written += len(chunk)
                if written > entry.file_size:
                    raise ValueError("Harbor Task archive member exceeds its declared size")
                outgoing.write(chunk)
            if written != entry.file_size:
                raise ValueError("Harbor Task archive member is incomplete")
        path.chmod(mode & 0o777)
    for path, mode in reversed(directories):
        path.chmod(mode & 0o777)


class HarborJobPreparation:
    def __init__(self, work):
        self.work = work
        self.settings = {}
        self.docker = DockerPlatformProbe()
        self.swe_images = {}
        self.profiles = {}
        self.mounts = {}

    @cached_property
    def jiuwen(self):
        return jiuwen_installation()

    def mirrors(self, request):
        key = mirror_key(request)
        if key not in self.settings:
            self.settings[key] = mirror_settings(request)
        return self.settings[key]


def prepare_task_runtime(request, task, work, cache, opencode_config=None, xiaoo_config=None, *, job=None, reliability=None):
    agent = request["agent"]
    if agent == "opencode-v2" or (agent.startswith("opencode-host.") and not opencode_config):
        raise ValueError("本机 OpenCode 需要先准备沙箱挂载配置")
    is_reliability = bool(request.get("reliability")) if reliability is None else bool(reliability)
    settings = job.mirrors(request) if job else mirror_settings(request)
    image_platform = prepare_swe_base(task, settings["dataset"].get("dockerImageRepositories"), job=job)
    mount_platform = image_platform
    if job and image_platform is None and (opencode_config or xiaoo_config or agent in HARNESSES or agent in {XIAOO_AGENT, JIUWEN_AGENT}):
        mount_platform = job.docker.platform(task, prepare_image=bool(opencode_config or xiaoo_config or agent == JIUWEN_AGENT))

    if opencode_config or xiaoo_config:
        descriptor = opencode_config or xiaoo_config
        instruction = (task / "instruction.md").read_text(encoding="utf-8")
        model = request["model"]
        if opencode_config:
            command = COMMAND_PROMPT.match(instruction.lstrip())
            profile_key = (agent, model, descriptor, command[1] if command else None, is_reliability)
        else:
            from xiaoo_agent import command_parts, stage_xiaoo_profile
            name, _ = command_parts(instruction)
            profile_key = (agent, model, descriptor, name.lower(), is_reliability)

        if job and profile_key in job.profiles:
            local, profile = job.profiles[profile_key]
        else:
            local = read_json(descriptor)
            if opencode_config:
                if agent != f'opencode-host.{local["agent"]}':
                    raise ValueError("挂载的 OpenCode Agent 与派题不一致")
                profile = work / "opencode-profile"
                stage_opencode_profile(local, profile, instruction, isolate_skills=bool(request.get("skillGroup")))
            else:
                if agent != XIAOO_AGENT:
                    raise ValueError("xiaoO 挂载配置与派题不一致")
                config_path = xiaoo_config_path()
                configured, llm = xiaoo_model_config(config_path)
                if configured != model:
                    raise ValueError("xiaoO 模型与本次派题不一致，请刷新后重试")
                profile = work / "xiaoo-profile"
                stage_xiaoo_profile(local, profile, config_path, instruction, llm, reliability=is_reliability,
                                    isolate_skills=bool(request.get("skillGroup")))
            if job:
                job.profiles[profile_key] = (local, profile)

        mount_key = (profile_key, mount_platform)
        if job and mount_key in job.mounts:
            return job.mounts[mount_key], settings, image_platform
        build = mounted_opencode_arguments if opencode_config else mounted_xiaoo_arguments
        args = build(cache, task, local, profile, image_platform=mount_platform)
    elif job and agent == JIUWEN_AGENT:
        mount_key = (agent, mount_platform, jiuwen_task_image(task))
        if mount_key in job.mounts:
            return job.mounts[mount_key], settings, image_platform
        try:
            args = mounted_jiuwen_arguments(
                cache, task, job.work / "jiuwen-profile", mount_platform, installation=job.jiuwen, shared_profile=True,
                isolate_skills=bool(request.get("skillGroup")),
            )
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, tarfile.TarError):
            (job.work / "jiuwen-runtime-failed").touch(mode=0o600)
            raise
    else:
        mount_key = (agent, mount_platform)
        if job and mount_key in job.mounts:
            return job.mounts[mount_key], settings, image_platform
        args = harness_arguments(cache, task, agent, image_platform=mount_platform)
    if job:
        job.mounts[mount_key] = args
    return args, settings, image_platform


def snapshot_case_directory(work, case):
    return work / "tasks" / identifier(case["runId"])


def stage_job_snapshot(work, case, archive):
    source = snapshot_case_directory(work, case) / "request"
    extract_task_archive(archive, source)
    request, task = checked_answer_request(source)
    if request != expected_case_request(case):
        raise ValueError("Task bundle differs from the frozen Harbor Job Case")
    return task


def _stage_dedup_snapshots(work, archive, cases, task_limit):
    unique_tasks = {}
    for case in cases:
        task_key = bundle_task_key(case["datasetVersion"], case["taskId"])
        if task_key in unique_tasks:
            if unique_tasks[task_key][2] != case["publicHash"]:
                raise ValueError("Task bundle differs from the frozen Harbor Job Case")
            continue
        unique_tasks[task_key] = (case["datasetVersion"], case["taskId"], case["publicHash"])
    expected_names = {f"tasks/{key}.zip" for key in unique_tasks} | {
        f'requests/{identifier(case["runId"])}.json' for case in cases
    }
    members = archive.infolist()
    if len(members) != len(expected_names) or expected_names != {member.filename for member in members}:
        raise ValueError("Harbor Job archive differs from the frozen Case selection")
    if any(member.compress_type != zipfile.ZIP_STORED or member.file_size <= 0
           or member.compress_size != member.file_size for member in members):
        raise ValueError("Invalid Harbor Job task archive member")
    if sum(member.file_size for member in members) > JOB_BUNDLE_LIMIT:
        raise ValueError("Harbor Job Task archives exceed the transfer limit")

    total = 0
    shared_dirs = {}
    for task_key, (_, task_id, public_hash) in unique_tasks.items():
        with tempfile.TemporaryFile(dir=work) as packed, archive.open(f"tasks/{task_key}.zip") as incoming:
            shutil.copyfileobj(incoming, packed)
            with zipfile.ZipFile(packed) as task_archive:
                entries = task_archive.infolist()
                size = sum(entry.file_size for entry in entries)
                check_task_archive_limits(task_id, len(entries), size, task_limit, total)
                total += size
                shared_root = work / "shared-tasks" / task_key
                extract_task_archive(task_archive, shared_root)
                directory = task_directory(task_id)
                shared_task = shared_root / directory
                if (not shared_task.is_dir() or shared_task.is_symlink()
                        or {entry.name for entry in shared_root.iterdir()} != {directory}):
                    raise ValueError("Invalid Harbor Task archive layout")
                if tree_digest(shared_task) != public_hash:
                    raise ValueError("Task checksum does not match dispatch")
                shared_dirs[task_key] = shared_task

    tasks = []
    for case in cases:
        run_id = identifier(case["runId"])
        member_name = f"requests/{run_id}.json"
        info = archive.getinfo(member_name)
        if info.file_size > 2 * 1024**2:
            raise ValueError("Harbor Job request exceeds size limit")
        if total + info.file_size > JOB_EXTRACTION_LIMIT:
            raise HarborBundleLimit("HARBOR_JOB_EXTRACTED_TOO_LARGE", case["taskId"],
                                    total + info.file_size, JOB_EXTRACTION_LIMIT)
        total += info.file_size
        request = json.loads(archive.read(member_name).decode("utf-8"))
        identifier(request["runId"])
        task_identifier(request["taskId"])
        if request.get("reliability") is not None:
            requested_rules(request["reliability"])
        if request != expected_case_request(case):
            raise ValueError("Task bundle differs from the frozen Harbor Job Case")
        source = snapshot_case_directory(work, case) / "request"
        source.mkdir(parents=True, exist_ok=True)
        write_json(source / "request.json", request)
        slot_task = source / task_directory(case["taskId"])
        link_task_tree(shared_dirs[bundle_task_key(case["datasetVersion"], case["taskId"])], slot_task)
        tasks.append(slot_task)
    return tasks


def stage_job_snapshots(work, cases, task_limit, *, bundle_layout=None):
    if bundle_layout not in (None, "dedup"):
        raise ValueError("Unsupported Harbor Job bundle layout")
    if not cases or len({identifier(case["runId"]) for case in cases}) != len(cases):
        raise ValueError("Harbor Job requires distinct Cases")
    archive_path = work / "task-bundles.zip"
    if bundle_layout == "dedup":
        with zipfile.ZipFile(archive_path) as archive:
            return _stage_dedup_snapshots(work, archive, cases, task_limit)
    names = [f'{identifier(case["runId"])}.zip' for case in cases]
    tasks = []
    total = 0
    with zipfile.ZipFile(archive_path) as archive:
        members = archive.infolist()
        if len(members) != len(names) or set(names) != {member.filename for member in members}:
            raise ValueError("Harbor Job archive differs from the frozen Case selection")
        if any(member.compress_type != zipfile.ZIP_STORED or member.file_size <= 0
               or member.compress_size != member.file_size for member in members):
            raise ValueError("Invalid Harbor Job task archive member")
        if sum(member.file_size for member in members) > JOB_BUNDLE_LIMIT:
            raise ValueError("Harbor Job Task archives exceed the transfer limit")
        for case, name in zip(cases, names, strict=True):
            with tempfile.TemporaryFile(dir=work) as packed, archive.open(name) as incoming:
                shutil.copyfileobj(incoming, packed)
                with zipfile.ZipFile(packed) as task_archive:
                    entries = task_archive.infolist()
                    size = sum(entry.file_size for entry in entries)
                    check_task_archive_limits(case["taskId"], len(entries), size, task_limit, total)
                    total += size
                    tasks.append(stage_job_snapshot(work, case, task_archive))
    return tasks


class HarborDatasetRuntime:
    """Apply Insight's task preparation to each Trial in a Harbor 0.27.0 Job."""

    def __init__(self, plan_path):
        self.plan_path = Path(plan_path).resolve(strict=True)

    async def on_job_start(self, job):
        from harbor.cli.utils import parse_env_vars, parse_kwargs
        from harbor.constants import MAIN_SERVICE_NAME
        from harbor.metrics.uv_script import UvScript
        from harbor.models.trial.config import EnvironmentConfig

        if any(isinstance(metric, UvScript) for metrics in job._metrics.values() for metric in metrics):
            raise ValueError("Harbor Job custom metric scripts require an isolated metric runner")
        plan = read_json(self.plan_path)
        work = self.plan_path.parent
        cases = {
            snapshot_case_directory(work, case) / "request" / task_directory(case["taskId"]): case
            for case in plan["cases"]
        }
        trials = job._remaining_trial_configs
        paths = [trial.task.path.resolve(strict=True) for trial in trials]
        if len(paths) != len(cases) or set(paths) != set(cases):
            raise ValueError("Harbor Job tasks differ from frozen Case selection")
        if len({trial.trial_name for trial in trials}) != len(trials):
            raise ValueError("Harbor Job produced colliding Trial names")
        skill_root = benchmark_skill.stage_snapshot(work, plan)
        preparation = HarborJobPreparation(work)
        cache = Path(plan["harnessCache"])
        opencode_config = plan.get("opencodeConfig")
        xiaoo_config = plan.get("xiaooConfig")
        for trial, task in zip(trials, paths, strict=True):
            case = cases[task]
            case_dir = work / identifier(case["runId"])
            case_dir.mkdir(mode=0o700)
            execution_case = case
            if opencode_config and case["agent"] == "opencode-v2":
                agent = read_json(Path(opencode_config))["agent"]
                execution_case = {**case, "agent": "opencode-host." + identifier(agent)}
            args, settings, platform = prepare_task_runtime(
                execution_case, task, case_dir, cache,
                Path(opencode_config) if opencode_config else None,
                Path(xiaoo_config) if xiaoo_config else None,
                job=preparation,
                reliability=bool(case.get("reliability")),
            )
            flags = {"--mounts": [], "--ak": [], "--ve": []}
            values = trial_mirror_arguments(settings, task, args)
            for flag, value in zip(values[::2], values[1::2], strict=True):
                flags[flag].append(value)
            environment = trial.environment.model_dump()
            for value in flags["--mounts"]:
                environment["mounts"] = [*(environment.get("mounts") or []), *json.loads(value)]
            if platform:
                overlay = case_dir / "platform.json"
                write_json(overlay, {"services": {MAIN_SERVICE_NAME: {"platform": platform}}})
                environment["extra_docker_compose"].append(overlay)
            trial.environment = EnvironmentConfig.model_validate(environment)
            trial.agent = trial.agent.model_copy(deep=True)
            trial.agent.kwargs.update(parse_kwargs(flags["--ak"]))
            if skill_root:
                benchmark_skill.bind_skill(trial, skill_root, plan["agentSkill"], case["skillGroup"])
            if case.get("reliability") is not None:
                condition, rules = requested_rules(case["reliability"])
                trial.agent.kwargs["reliability_condition"] = condition
                trial.agent.kwargs["reliability_rules"] = rules
                if case["agent"] != JIUWEN_ENTERPRISE_AGENT:
                    task_timeout = tomllib.loads((task / "task.toml").read_text(encoding="utf-8")).get("agent", {}).get("timeout_sec")
                    agent_timeout = getattr(trial.agent, "override_timeout_sec", None) or task_timeout
                    if agent_timeout:
                        trial.agent.kwargs["agent_timeout_sec"] = agent_timeout
                    else:
                        trial.agent.kwargs.pop("agent_timeout_sec", None)
            trial.verifier = trial.verifier.model_copy(deep=True)
            trial.verifier.env.update(parse_env_vars(flags["--ve"]))
            write_json(case_dir / "trial.json", {"trialName": trial.trial_name, "taskId": case["taskId"]})

        by_trial = {trial.trial_name: cases[task] for trial, task in zip(trials, paths, strict=True)}

        def mark_stage(event, directory):
            try:
                started = work / directory
                started.mkdir(mode=0o700, exist_ok=True)
                (started / identifier(by_trial[event.trial_name]["runId"])).touch(mode=0o600, exist_ok=False)
            except FileExistsError:
                pass
            except OSError:
                print(f"Could not record Harbor Trial progress: {directory}", file=sys.stderr)

        async def mark_trial_started(event):
            mark_stage(event, "trial-started")

        async def mark_scoring_started(event):
            mark_stage(event, "scoring-started")

        async def stage_result(event):
            case = by_trial[event.trial_name]
            job_dir = work / "job"
            trial = (job_dir / event.trial_name).resolve(strict=True)
            if trial.parent != job_dir:
                raise ValueError("Invalid Harbor Trial result path")
            if os.environ.get("DEVICE_HARBOR_TRACE") == "1":
                from job_trace import stage_trace
                await asyncio.to_thread(stage_trace, case, trial, work / "traces")
            await asyncio.to_thread(stage_dataset_trial, case, trial, work / "ready")

        job.on_trial_started(mark_trial_started)
        job.on_verification_started(mark_scoring_started)
        job.on_trial_ended(stage_result)

    async def on_job_end(self, job_result):
        pass


TRIAL_RESULT_LIMIT = 32 * 1024 * 1024
TRIAL_EVIDENCE_LIMIT = 22 * 1024 * 1024


def resolve_answer_timeout(result, evidence_dir, evidence):
    if (evidence.get("condition") != "normal" or evidence.get("complete")
            or not isinstance(evidence.get("tools"), list)):
        return
    if (result.get("exception_info") or {}).get("exception_type") == "AgentTimeoutError":
        evidence["answerTimedOut"] = True
    else:
        evidence["answerTimedOut"] = watchdog_graded_failure(result, evidence_dir)


def stage_dataset_trial(case, trial, ready):
    run_id = identifier(case["runId"])
    packet = {"runId": run_id}
    try:
        reliability = case.get("reliability")
        condition, rules = requested_rules(reliability) if reliability is not None else (None, [])
        result = read_json(trial / "result.json")
        issue = graded_agent_issue(result)
        if issue:
            packet["agentIssue"] = issue
        else:
            check_completed_result(result, accept_graded_failures=reliability is not None, evidence_dir=trial / "agent")
        rewards = (result.get("verifier_result") or {}).get("rewards")
        if isinstance(rewards, dict):
            rewards = {name: value if type(value) in (int, float) and math.isfinite(value) else None
                       for name, value in rewards.items()}
        config = result["config"]["agent"]
        info = result.get("agent_info") or {}
        steps = result.get("step_results") or []
        allowed_kwargs = {"native_agent", "binary_source", "binary_sha256", "version", "runtime_source", "reliability_condition"}
        packet["result"] = {
            **{key: result[key] for key in ("id", "task_name", "finished_at")},
            **({"trial_name": result["trial_name"]} if result.get("trial_name") else {}),
            "agent_execution": {"finished_at": (result.get("agent_execution") or {}).get("finished_at")},
            "step_results": [{
                "agent_execution": {"finished_at": (step.get("agent_execution") or {}).get("finished_at")},
                **({"exception_info": receipt_exception(step["exception_info"])} if step.get("exception_info") is not None else {}),
            } for step in steps],
            **({"reward_valid": result["reward_valid"]} if "reward_valid" in result else {}),
            "config": {"agent": {
                **{key: config.get(key) for key in ("name", "import_path", "model_name")},
                "kwargs": {key: value for key, value in config.get("kwargs", {}).items() if key in allowed_kwargs},
            }},
            "agent_info": {key: info.get(key) for key in ("name", "version")},
            "verifier_result": {"rewards": rewards},
        }
        if result.get("exception_info") is not None:
            packet["result"]["exception_info"] = receipt_exception(result["exception_info"])
        if case["agent"] == JIUWEN_ENTERPRISE_AGENT:
            reference_file = trial / "agent" / "enterprise-session.json"
            if not reference_file.is_symlink() and reference_file.is_file() and reference_file.stat().st_size <= 1024:
                try:
                    reference = read_json(reference_file)
                    if reference.get("trialId") == result["id"] and re.fullmatch(r"web_[A-Za-z0-9_-]{1,124}", reference.get("sessionId", "")) and re.fullmatch(
                        r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", reference.get("requestId", ""),
                    ):
                        packet["enterpriseTrace"] = {key: reference[key] for key in ("sessionId", "requestId")}
                except (ValueError, TypeError, AttributeError, OSError):
                    pass
        evidence = {}
        used = 0
        for file in sorted((trial / "verifier").glob("*")):
            if file.is_symlink() or not file.is_file() or not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,126}[A-Za-z0-9_]|[A-Za-z0-9_]", file.name):
                continue
            used += file.stat().st_size
            if used > TRIAL_EVIDENCE_LIMIT or len(evidence) >= 128:
                raise ValueError("Harbor Trial evidence exceeds the result limit")
            evidence[file.name] = base64.b64encode(file.read_bytes()).decode("ascii")
        packet["evidence"] = evidence
        if reliability is not None:
            summary = summarize(trial / "agent", condition, rules)
            rel_evidence = {key: value for key, value in summary.items() if key not in {"rules", "confidence"}}
            resolve_answer_timeout(result, trial / "agent", rel_evidence)
            packet["reliabilityEvidence"] = rel_evidence
            rel_files = {}
            rel_used = 0
            for name in EVIDENCE_FILES:
                source = trial / "agent" / name
                if source.is_file() and not source.is_symlink():
                    raw = source.read_bytes()
                    rel_used += len(raw)
                    if rel_used > TRIAL_EVIDENCE_LIMIT:
                        raise ValueError("Harbor Trial reliability evidence exceeds the result limit")
                    rel_files[name] = base64.b64encode(raw).decode("ascii")
            summary_bytes = json.dumps(summary, ensure_ascii=False, allow_nan=False).encode("utf-8")
            if rel_used + len(summary_bytes) > TRIAL_EVIDENCE_LIMIT:
                raise ValueError("Harbor Trial reliability evidence exceeds the result limit")
            rel_files["summary.json"] = base64.b64encode(summary_bytes).decode("ascii")
            packet["reliabilityFiles"] = rel_files
        agent_dir = trial / "agent"
        if case.get("skillGroup"):
            packet["skillEvidence"] = read_json(agent_dir / "benchmark-skill.json")
        if agent_dir.is_dir():
            with tempfile.TemporaryDirectory() as agent_tmp:
                written = keep_agent_output(agent_dir, Path(agent_tmp), secrets=secret_values(os.environ))
                if written:
                    packet["agentFiles"] = {
                        item.name: base64.b64encode(item.read_bytes()).decode("ascii")
                        for item in written
                    }
    except (OSError, ValueError, TypeError, KeyError) as error:
        packet = {"runId": run_id, "error": str(error)[:512], "errorCode": getattr(error, "code", "HARBOR_TRIAL_FAILED")}

    ready.mkdir(mode=0o700, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ready) as staging:
        path = Path(staging) / "result.json"
        write_json(path, packet)
        if path.stat().st_size > TRIAL_RESULT_LIMIT:
            path.unlink()
            write_json(path, {"runId": run_id, "error": "Harbor Trial result exceeds the result limit"})
        path.replace(ready / f"{run_id}.json")


def validate_dataset_trial(file, request, evidence_dir, *, store=None):
    if file.stat().st_size > TRIAL_RESULT_LIMIT:
        raise ValueError("Harbor Trial result exceeds the result limit")
    packet = read_json(file)
    result = packet["result"]
    steps = result.get("step_results") or []
    ran_agent = (result.get("agent_execution") or {}).get("finished_at") or any(
        (step.get("agent_execution") or {}).get("finished_at") for step in steps
    )
    trial_id = identifier(result["id"])
    if (packet.get("runId") != request["runId"] or not trial_task_matches(result["task_name"], request["taskId"])
            or not result.get("finished_at") or not ran_agent or not matches_agent(result, request)):
        raise ValueError("Harbor Trial differs from the frozen Case")
    benchmark_skill.verify_receipt(packet, request)
    evidence = packet["evidence"]
    if not isinstance(evidence, dict) or len(evidence) > 128:
        raise ValueError("Invalid Harbor Trial evidence")
    verifier = evidence_dir / "verifier"
    verifier.mkdir(mode=0o700)
    used = 0
    for name, data in evidence.items():
        if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,126}[A-Za-z0-9_]|[A-Za-z0-9_]", name):
            raise ValueError("Invalid Harbor verifier evidence name")
        raw = base64.b64decode(data, validate=True)
        used += len(raw)
        if used > TRIAL_EVIDENCE_LIMIT:
            raise ValueError("Harbor Trial evidence exceeds the result limit")
        (verifier / name).write_bytes(raw)
    if (agent_files := packet.get("agentFiles")) is not None:
        if not isinstance(agent_files, dict) or len(agent_files) > len(AGENT_FILES) * 2:
            raise ValueError("Invalid Harbor agent output files")
        if agent_files:
            agent_out = evidence_dir / "agent"
            agent_out.mkdir(mode=0o700)
            allowed_agent_files = {*AGENT_FILES, *AGENT_FILES.values()}
            for name, data in agent_files.items():
                if name not in allowed_agent_files:
                    raise ValueError("Unexpected agent output file")
                raw = base64.b64decode(data, validate=True)
                if len(raw) > AGENT_OUTPUT_LIMIT:
                    raise ValueError("Harbor agent output exceeds the size limit")
                (agent_out / name).write_bytes(raw)
    reliability = request.get("reliability")
    rel_evidence = None
    if reliability is not None:
        raw_evidence = packet.get("reliabilityEvidence")
        rel_files = packet.get("reliabilityFiles")
        if (not isinstance(raw_evidence, dict) or not isinstance(rel_files, dict)
                or "hooks.jsonl" not in rel_files or "summary.json" not in rel_files):
            return {
                "runId": request["runId"],
                "trialId": trial_id,
                "failure": {
                    "code": "HARBOR_RELIABILITY_EVIDENCE_MISSING",
                    "message": "客户端不支持可靠性扰动，请升级：提交中缺少可靠性证据",
                },
            }
        rel_dir = evidence_dir / "reliability"
        rel_dir.mkdir(mode=0o700)
        allowed_rel_files = {*EVIDENCE_FILES, "summary.json"}
        rel_used = 0
        for name, data in rel_files.items():
            if name not in allowed_rel_files:
                raise ValueError("Unexpected reliability evidence file")
            raw = base64.b64decode(data, validate=True)
            rel_used += len(raw)
            if rel_used > TRIAL_EVIDENCE_LIMIT:
                raise ValueError("Harbor Trial reliability evidence exceeds the result limit")
            (rel_dir / name).write_bytes(raw)
        rel_evidence = {key: value for key, value in raw_evidence.items() if key not in {"rules", "confidence"}}
        summary_data = read_json(rel_dir / "summary.json")
        condition, rules = requested_rules(reliability)
        if (not isinstance(summary_data, dict) or summary_data.get("contract") != CONTRACT
                or summary_data.get("condition") != condition or summary_data.get("rules") != rules):
            raise ValueError("Reliability evidence differs from the dispatched condition")
        events = read_lines(rel_dir / "hooks.jsonl")
        verified = hook_summary(rel_dir, rules, events, result.get("trial_name") or trial_id)
        summary_fields = {key: val for key, val in summary_data.items() if key not in {"rules", "confidence"}}
        packet_fields = {key: val for key, val in rel_evidence.items() if key != "answerTimedOut"}
        if packet_fields != summary_fields or any(summary_data.get(key) != val for key, val in verified.items()):
            raise ValueError("Reliability summary differs from the recorded hook events")
    rewards = (result.get("verifier_result") or {}).get("rewards")
    failure = verified_scoring_failure(request, evidence_dir, rewards if isinstance(rewards, dict) else {}, store=store)
    if not failure and invalid_reward(result, evidence_dir / "reliability", allow_watchdog=reliability is not None):
        failure = {"code": "HARBOR_RESULT_INVALID", "message": "The Harbor Trial did not produce a valid reward."}
    checked = {"runId": request["runId"], "trialId": trial_id}
    if rel_evidence is not None:
        checked["reliabilityEvidence"] = rel_evidence
    if failure:
        return {**checked, "failure": failure}
    rewards = trial_rewards(result)
    if "agentIssue" in packet:
        issue = packet["agentIssue"]
        if issue not in ("tool_timeout", "interrupted"):
            raise ValueError("Invalid agent diagnostic")
        reward_file = verifier / "reward.json"
        recorded = read_json(reward_file) if reward_file.is_file() else {"reward": float((verifier / "reward.txt").read_text())}
        if recorded != rewards or not all(type(value) in (int, float) for value in recorded.values()):
            raise ValueError("Verifier reward evidence differs from the Trial result")
        checked["agentIssue"] = issue
    return {**checked, "rewards": rewards}


def run_dataset_job(plan_path, harbor_cli="harbor"):
    plan_path = plan_path.resolve(strict=True)
    plan = read_json(plan_path)
    work = plan_path.parent
    if plan.get("source") != "snapshot":
        raise ValueError("Harbor Job requires a local dataset snapshot")
    concurrency = plan["executionConcurrency"]
    timeout = plan.get("agentTimeoutOverrideSeconds")
    if type(concurrency) is not int or not 1 <= concurrency <= 1000:
        raise ValueError("Invalid Harbor Job concurrency")
    config = harbor_agent_timeout_config(timeout)
    cases = plan["cases"]
    if not cases or len({case["runId"] for case in cases}) != len(cases):
        raise ValueError("Harbor Job requires distinct Cases and Task references")
    reliability_flags = [case.get("reliability") is not None for case in cases]
    if any(reliability_flags) and not all(reliability_flags):
        raise ValueError("Harbor Job reliability cases cannot be mixed with ordinary cases")
    if all(reliability_flags):
        slots = set()
        for case in cases:
            rel = case["reliability"]
            condition, _ = requested_rules(rel)
            repeat = rel.get("repeat", 1)
            if type(repeat) is not int or repeat < 1:
                raise ValueError("Invalid Harbor reliability repeat")
            slot = (case["taskId"], condition, repeat)
            if slot in slots:
                raise ValueError("Harbor Job requires distinct reliability slots")
            slots.add(slot)
    elif plan.get("agentSkill"):
        slots = {(case["taskId"], case.get("skillGroup")) for case in cases}
        if len(slots) != len(cases) or any(group not in ("control", "skill") for _, group in slots):
            raise ValueError("Invalid Benchmark Skill slots")
    elif len({case["taskId"] for case in cases}) != len(cases):
        raise ValueError("Harbor Job requires distinct Cases and Task references")
    request = cases[0]
    agent = request["agent"]
    if any(case["agent"] != agent or case["model"] != request["model"] for case in cases):
        raise ValueError("Harbor Job requires the same agent and model across Cases")
    mounted = agent.startswith("opencode-host.")
    mounted_xiaoo_secrets = bool(plan.get("xiaooConfig")) and xiaoo_config_path().with_name("llm_secrets.json").is_file()
    model_env = xiaoo_host_model_env(request["model"], mounted_store=mounted_xiaoo_secrets) if agent == XIAOO_AGENT else None
    if agent == "opencode-v2" and plan.get("opencodeConfig") and os.environ.get("INSIGHT_HARBOR_OPENCODE"):
        local = read_json(Path(plan["opencodeConfig"]))
        request = {**request, "agent": "opencode-host." + identifier(local["agent"])}
        model_env = {**os.environ, "INSIGHT_HARBOR_MODEL_CONFIG": json.dumps({
            **json.loads(os.environ["INSIGHT_HARBOR_MODEL_CONFIG"]), "agent": request["agent"],
        })}
        mounted = True
    tasks = stage_job_snapshots(work, cases, task_extraction_limit(plan), bundle_layout=plan.get("bundleLayout"))
    agent_args, model_env = agent_run_options(
        request, os.environ.get("HARBOR_MODEL_API_KEY_NAME"), os.environ.get("HARBOR_MODEL_BASE_URL"), model_env, mounted,
        xiaoo_mounted=bool(plan.get("xiaooConfig")),
        agent_config=config["agents"][0],
        public=tasks[0],
    )
    if timeout is None:
        for task in tasks:
            fallback_config = task_config_with_timeout_fallback(task)
            if fallback_config is not None:
                (task / "task.toml").write_text(fallback_config, encoding="utf-8")
    config["tasks"] = [{"path": str(task)} for task in tasks]
    config_path = work / "job-config.json"
    write_json(config_path, config)
    module_path = str(Path(__file__).resolve().parent)
    # Harbor expects to import the job plugin from the executing Python environment.
    env = dict(model_env or os.environ)
    env["PYTHONPATH"] = os.pathsep.join(filter(None, (module_path, env.get("PYTHONPATH"))))
    command = [
        harbor_cli, "run", "-n", str(concurrency), "-c", str(config_path),
        *agent_args, "--jobs-dir", str(work), "--job-name", "job", "--quiet",
        "--plugin", "benchmark:HarborDatasetRuntime", "--plugin-kwarg", f"plan_path={plan_path}",
    ]
    process = subprocess.run(command, env=env)
    return {"exitCode": process.returncode}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--store", type=Path, help="Private platform data directory")
    commands = cli.add_subparsers(dest="command", required=True)
    commands.add_parser("xiaoo-model")
    commands.add_parser("reliability-catalog")
    dataset_job = commands.add_parser("dataset-job")
    dataset_job.add_argument("plan", type=Path)
    dataset_job.add_argument("--harbor-cli", default="harbor")
    dataset_trial = commands.add_parser("verify-dataset-trial")
    dataset_trial.add_argument("result", type=Path)
    dataset_trial.add_argument("frozen_case", type=Path)
    dataset_trial.add_argument("evidence", type=Path)
    importer = commands.add_parser("import")
    importer.add_argument("source", type=Path)
    specs = commands.add_parser("dataset-task-specs")
    specs.add_argument("plan", type=Path)
    budget = commands.add_parser("dataset-execution-budget")
    budget.add_argument("plan", type=Path)
    runner = commands.add_parser("dispatch")
    runner.add_argument("--outbox", required=True, type=Path)
    for key in ("dataset-version", "task", "agent", "model"):
        runner.add_argument("--" + key, required=True)
    client = commands.add_parser("answer")
    client.add_argument("request_dir", type=Path)
    client.add_argument("--client-dir", required=True, type=Path)
    client.add_argument("--api-key-name")
    client.add_argument("--base-url")
    client.add_argument("--harness-cache", type=Path)
    receiver = commands.add_parser("receive")
    receiver.add_argument("run_id")
    receiver.add_argument("client_run", type=Path)
    commands.add_parser("dispatch-job-bundle")
    runner.add_argument("--hub")
    runner.add_argument("--benchmark-key")
    runner.add_argument("--reliability", type=json.loads,
                        help='JSON {"condition": ..., "perturbTools": [...], "maxInjections": n}')
    args = cli.parse_args()
    if args.command not in ("answer", "xiaoo-model", "reliability-catalog", "dataset-job", "verify-dataset-trial") and not args.store:
        cli.error("--store is required for platform operations")
    store = args.store.resolve() if args.store else None
    if args.command == "xiaoo-model":
        outcome = {"model": xiaoo_model_config()[0]}
    elif args.command == "reliability-catalog":
        outcome = reliability_catalog()
    elif args.command == "dataset-job":
        outcome = run_dataset_job(args.plan, args.harbor_cli)
    elif args.command == "verify-dataset-trial":
        outcome = validate_dataset_trial(args.result, read_json(args.frozen_case), args.evidence)
    elif args.command == "import":
        outcome = import_dataset(args.source, store)
    elif args.command == "dataset-task-specs":
        outcome = dataset_task_specs(store, read_json(args.plan))
    elif args.command == "dataset-execution-budget":
        outcome = dataset_execution_budget(store, read_json(args.plan))
    elif args.command == "dispatch":
        outcome = dispatch(store, args.dataset_version, args.task, args.agent, args.model, args.outbox, hub=args.hub, benchmark_key=args.benchmark_key, reliability=args.reliability)
    elif args.command == "dispatch-job-bundle":
        with tempfile.TemporaryFile() as output:
            dispatch_job_bundle(store, json.load(sys.stdin), output, DEFAULT_TASK_EXTRACTION_LIMIT)
            output.seek(0)
            shutil.copyfileobj(output, sys.stdout.buffer)
        return
    elif args.command == "answer":
        request, task = checked_answer_request(args.request_dir)
        settings = mirror_settings(request)
        image_platform = prepare_swe_base(task, settings["dataset"].get("dockerImageRepositories"))
        harness_args = harness_arguments(args.harness_cache, task, request["agent"], image_platform=image_platform)
        outcome = answer(args.request_dir, args.client_dir.resolve(), args.api_key_name, args.base_url, harness_args,
                         prepared=(settings, image_platform))
    elif args.command == "receive":
        outcome = receive(store, args.run_id, args.client_run)
    print(json.dumps(outcome, ensure_ascii=False))


if __name__ == "__main__":
    main()
