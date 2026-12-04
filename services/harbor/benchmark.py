"""Import original Harbor Tasks, run client Trials and receive their results."""
import argparse
import asyncio
import base64
import io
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
import sys
import tempfile
import tomllib
import uuid
from functools import cached_property
from urllib.parse import urlsplit

if __package__:
    from .harness_cache import (
        CUSTOM_AGENTS, HARNESSES, JIUWEN_AGENT, JIUWEN_ENTERPRISE_AGENT, OPENCODE_MOUNTED_IMPORT,
        XIAOO_AGENT, DockerPlatformProbe, docker_output, harness_arguments, jiuwen_installation,
        jiuwen_task_image, mounted_jiuwen_arguments, mounted_opencode_arguments, mounted_xiaoo_arguments, read_only_mount,
    )
    from .opencode_profile import COMMAND_PROMPT, stage_opencode_profile
    from .reliability import catalog as reliability_catalog, requested_rules
    from .reliability.evidence import CONTRACT, EVIDENCE_FILES, read_lines, summarize
else:
    from harness_cache import (
        CUSTOM_AGENTS, HARNESSES, JIUWEN_AGENT, JIUWEN_ENTERPRISE_AGENT, OPENCODE_MOUNTED_IMPORT,
        XIAOO_AGENT, DockerPlatformProbe, docker_output, harness_arguments, jiuwen_installation,
        jiuwen_task_image, mounted_jiuwen_arguments, mounted_opencode_arguments, mounted_xiaoo_arguments, read_only_mount,
    )
    from opencode_profile import COMMAND_PROMPT, stage_opencode_profile
    from reliability import catalog as reliability_catalog, requested_rules
    from reliability.evidence import CONTRACT, EVIDENCE_FILES, read_lines, summarize

RELIABLE_OPENCODE_MOUNTED_IMPORT = "reliability.agents:ReliableOpenCodeMounted"
RELIABLE_XIAOO_MOUNTED_IMPORT = "reliability.agents:ReliableXiaoOMounted"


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


def tree_digest(root):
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
    return hashlib.sha256(json.dumps(entries, separators=(",", ":")).encode()).hexdigest()


def declared_agent_timeouts(config):
    def timeout(agent):
        value = agent.get("timeout_sec") if isinstance(agent, dict) else None
        return value if type(value) in (int, float) and math.isfinite(value) and value > 0 else None

    task_timeout = timeout(config.get("agent"))
    steps = config.get("steps")
    if not isinstance(steps, list) or not steps:
        return [{"seconds": task_timeout}]
    return [
        {"step": step["name"], "seconds": timeout(step.get("agent")) or task_timeout}
        for step in steps if isinstance(step, dict) and isinstance(step.get("name"), str)
    ]


def import_dataset(source, store):
    source = source.resolve(strict=True)
    if store.is_relative_to(source):
        raise ValueError("Platform storage must be outside the source directory")
    if (source / "dataset.toml").is_file():
        raise ValueError("This import accepts a directory of single-step Tasks; dataset.toml selection and metrics are unsupported")
    packages = store / "datasets"
    packages.mkdir(parents=True, exist_ok=True)
    candidates = [source] if (source / "task.toml").is_file() else sorted(
        p for p in source.iterdir() if (p / "task.toml").is_file()
    )
    if not candidates:
        raise ValueError("No Harbor tasks found")
    cases = []
    with tempfile.TemporaryDirectory(dir=packages) as staging:
        snapshot = Path(staging) / "tasks"
        for task in candidates:
            if task.is_symlink() or (task / "task.toml").is_symlink():
                raise ValueError("Linked task directory")
            config = tomllib.loads((task / "task.toml").read_text())
            name = task_identifier(config.get("task", {}).get("name", task.name))
            directory = task_directory(name)
            target = snapshot / directory
            if target.exists():
                raise ValueError(f"Duplicate Task identifier in dataset: {name}")
            shutil.copytree(task, target, symlinks=True)
            # Hash the copy and reject links before publishing or exposing its contents.
            tree_digest(target)
            instruction = (target / "instruction.md").read_text()
            if not instruction.strip():
                raise ValueError(f"{name}: empty Harbor task instruction")
            insight = config.get("metadata", {}).get("insight", {})
            metrics = insight.get("metrics")
            cases.append({"taskId": name, "input": instruction,
                          "agentTimeouts": declared_agent_timeouts(config),
                          **({"benchmarkKey": insight["benchmarkKey"]} if "benchmarkKey" in insight else {}),
                          **({"metricDefinitions": metrics} if metrics is not None else {})})
        version = tree_digest(snapshot)
        destination = packages / version
        try:
            snapshot.rename(destination)
        except OSError:
            if not destination.is_dir() or tree_digest(destination) != version:
                raise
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


VERIFIER_DEFAULT_TIMEOUT_SEC = 600.0  # Harbor's VerifierConfig default


def task_budgets(store, version, names):
    """The agent and verifier budgets each task declares, in seconds.

    The agent budget is None when the task sets none (Harbor then does not time the agent);
    the verifier budget falls back to Harbor's default.
    """
    budgets = {}
    for name in names:
        config = tomllib.loads((task_path(store, version, name) / "task.toml").read_text())
        agent = config.get("agent", {}).get("timeout_sec")
        verifier = config.get("verifier", {}).get("timeout_sec", VERIFIER_DEFAULT_TIMEOUT_SEC)
        budgets[name] = {"agent": float(agent) if agent is not None else None, "verifier": float(verifier)}
    return budgets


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
    agent_seconds = plan["agentTimeoutSeconds"]
    if type(agent_seconds) is not int or not 1 <= agent_seconds <= 86400:
        raise ValueError("Invalid Harbor agent timeout")

    def timeout(config, key, default):
        value = config.get(key, default)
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
        execution_seconds = sum(
            agent_seconds + timeout(step.get("verifier", {}), "timeout_sec", verifier_seconds)
            for step in steps
        )
        # Harbor's bundled agents may spend up to 1200s in setup. Leave a separate cleanup window.
        longest_trial = max(longest_trial, build_seconds + 1200 + execution_seconds + 120)
    return {"timeoutSeconds": math.ceil(longest_trial)}


def completed_result(trial, accept_graded_failures=False, *, evidence_directory="agent"):
    """Read a finished trial and apply the reliability scoring rules to agent exceptions."""
    result = read_json(trial / "result.json")
    accepted = accept_graded_failures and (graded_failure(result)
                                          or watchdog_graded_failure(result, trial / evidence_directory))
    if (result.get("exception_info") and not accepted) or not result.get("finished_at"):
        problem = result.get("exception_info") or {}
        message = problem.get("exception_message") or ""
        if message.startswith(("OpenCode 挂载检查失败：", "挂载的 OpenCode 无法在题目沙箱运行",
                               "所选企业 Agent 与 Benchmark 工具桥的绑定不一致")):
            raise ValueError(message[:512])
        raise ValueError(f"Harbor trial incomplete: {problem.get('exception_type', trial.name)}")
    return result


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
    key = os.environ.get(key_name, "") if key_name and not mounted_store else ""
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


def mirror_settings(request):
    key = request.get("benchmarkKey") or request.get("hub") or ""
    loader = Path(__file__).resolve().parents[2] / "packages/project-config/benchmark-mirrors.cjs"
    settings = json.loads(subprocess.check_output(["node", str(loader), key], text=True))
    if settings["legacyIndex"]:
        settings["env"].update(legacy_index_environment())
    return settings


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
    if source not in job.swe_images:
        job.swe_images[source] = prepare_swe_image(source, instance, repositories)
    return job.swe_images[source]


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
    agent_spec = OPENCODE_MOUNTED_IMPORT if native_agent else CUSTOM_AGENTS.get(agent, agent)
    reliability = request.get("reliability")
    if reliability is not None:
        if native_agent:
            agent_spec = RELIABLE_OPENCODE_MOUNTED_IMPORT
        elif agent == XIAOO_AGENT and xiaoo_mounted:
            agent_spec = RELIABLE_XIAOO_MOUNTED_IMPORT
        else:
            raise ValueError("可靠性评测需要挂载执行机上的 OpenCode 或 xiaoO")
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
            timeout = tomllib.loads((public / "task.toml").read_text()).get("agent", {}).get("timeout_sec")
        args.extend(["--ak", f"reliability_condition={condition}", "--ak", f"reliability_rules={json.dumps(rules)}"])
        if timeout:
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
    config = {"agent_timeout_multiplier": 1}
    if seconds is not None:
        if type(seconds) is not int or not 1 <= seconds <= 86400:
            raise ValueError("Invalid Harbor agent timeout")
        config["agents"] = [{"override_timeout_sec": seconds}]
    return config


def answer(request_dir, client_dir, api_key_name=None, base_url=None, harness_args=(), model_env=None,
           mounted=False, prepared=None, harbor_cli="harbor", agent_timeout_seconds=None):
    request, public = checked_answer_request(request_dir)
    run_id = request["runId"]
    name = request["taskId"]
    run = client_dir / run_id
    agent = identifier(request["agent"])
    native_agent = agent.removeprefix("opencode-host.") if agent.startswith("opencode-host.") else None
    if native_agent and not mounted:
        raise ValueError("本机 OpenCode 需要先准备沙箱挂载配置")
    run.mkdir(parents=True, mode=0o700)
    config = harbor_agent_timeout_config(agent_timeout_seconds) if agent_timeout_seconds is not None else None
    agent_options, env = agent_run_options(
        request, api_key_name, base_url, model_env, mounted,
        xiaoo_mounted=agent == XIAOO_AGENT and any(arg.startswith("binary_source=") for arg in harness_args),
        agent_config=config["agents"][0] if config else None, public=public,
    )
    args = [harbor_cli, "run", "-p", str(public.resolve()), *agent_options,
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
    if result["task_name"] != name or not (result.get("agent_execution") or {}).get("finished_at"):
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
        for name in EVIDENCE_FILES:
            source = trial / "agent" / name
            if source.is_file() and not source.is_symlink():
                shutil.copy2(source, evidence / name)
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
    if dispatched_agent.startswith("opencode-host."):
        native_agent = dispatched_agent.removeprefix("opencode-host.")
        identity = (result.get("agent_info") or {}).get("name")
        adapter = {"opencode-mounted": OPENCODE_MOUNTED_IMPORT,
                   "reliable-opencode-mounted": RELIABLE_OPENCODE_MOUNTED_IMPORT}.get(identity)
        return bool(adapter and config.get("kwargs", {}).get("native_agent") == native_agent and (
            (name == adapter and not import_path) or (import_path == adapter and name in (None, identity))
        ))
    if dispatched_agent == "jiuwenswarm":
        kwargs = config.get("kwargs", {})
        if "runtime_source" in kwargs and (kwargs["runtime_source"] not in {"linux-cache", "client-installation"}
                or kwargs.get("version") != (result.get("agent_info") or {}).get("version")):
            return False
    if dispatched_agent == XIAOO_AGENT:
        kwargs = config.get("kwargs", {})
        if kwargs.get("binary_source") and (
            kwargs["binary_source"] not in ("client-installation", "linux-release")
            or kwargs.get("native_agent") != "defaultagent"
            or not re.fullmatch(r"[0-9a-f]{64}", str(kwargs.get("binary_sha256")))
            or (result.get("agent_info") or {}).get("version") != kwargs.get("version")
        ):
            return False
    identity = dispatched_agent
    custom_import = CUSTOM_AGENTS.get(dispatched_agent)
    if dispatched_agent == XIAOO_AGENT and "reliability" in request:
        identity = "reliable-xiaoo-mounted"
        custom_import = RELIABLE_XIAOO_MOUNTED_IMPORT
        if not config.get("kwargs", {}).get("binary_source"):
            return False
    if not custom_import:
        return name == request["agent"] and not import_path
    # Harbor can record a custom class in either field, depending on the CLI version.
    known_adapter = (name == custom_import and not import_path) or (
        import_path == custom_import and name in (None, identity)
    )
    return known_adapter and (result.get("agent_info") or {}).get("name") == identity


def trial_rewards(result):
    rewards = (result.get("verifier_result") or {}).get("rewards")
    if not isinstance(rewards, dict) or not rewards or not all(
        type(value) in (int, float) and math.isfinite(value) for value in rewards.values()
    ):
        raise ValueError("Harbor Trial did not return numeric verifier rewards")
    return rewards


def verified_dependency_timeout(request, archive, rewards):
    identity = request.get("benchmarkKey") or request.get("hub") or ""
    if identity.split("@", 1)[0] != "swe-bench/swe-bench-verified" or rewards.get("reward") != 0:
        return None
    verifier = archive / "verifier"
    log = verifier / "test-stdout.txt"
    if (verifier / "report.json").is_file() or not log.is_file():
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
        r"\b(?:timed out|(?:request|operation|connection) timeout|deadline (?:has )?elapsed)\b",
        dependency_error[0], re.IGNORECASE,
    ):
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
    if (result["id"] != receipt["trialId"] or result["task_name"] != request["taskId"]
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
    failure = verified_dependency_timeout(request, archive, rewards)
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
            # Older archived receipts may omit the condition; their request was verified above.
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


def archive_tree(directory, limit):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        write_archive_tree(archive, directory, limit)
    return buffer.getvalue()


def write_archive_tree(archive, directory, limit, prefix=""):
    total = 0
    for path in sorted(directory.rglob("*")):
        if path.is_symlink():
            raise ValueError("Linked archive member")
        member_name = prefix + path.relative_to(directory).as_posix()
        if path.is_dir():
            member = zipfile.ZipInfo(member_name + "/")
            member.external_attr = (path.stat().st_mode & 0o777) << 16
            archive.writestr(member, b"")
        elif path.is_file():
            total += path.stat().st_size
            if total > limit:
                raise ValueError("Harbor transfer exceeds size limit")
            member = zipfile.ZipInfo(member_name)
            member.compress_type = zipfile.ZIP_DEFLATED
            member.external_attr = (path.stat().st_mode & 0o777) << 16
            with path.open("rb") as source, archive.open(member, "w") as destination:
                shutil.copyfileobj(source, destination)
    return total


def restore_archive(payload, directory, limit, *, preserve_modes=False):
    if len(payload) > limit:
        raise ValueError("Harbor transfer exceeds size limit")
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        entries = archive.infolist()
        if len(entries) > 10000 or sum(item.file_size for item in entries) > limit:
            raise ValueError("Harbor transfer exceeds extraction limit")
        directories = []
        for entry in entries:
            member = Path(entry.filename)
            if member.is_absolute() or ".." in member.parts or not member.parts:
                raise ValueError("Invalid archive path")
            path = directory / member
            mode = (entry.external_attr >> 16) & 0o777
            if entry.is_dir():
                if preserve_modes:
                    directories.append((path, mode))
                path.mkdir(parents=True, exist_ok=True)
                continue
            path.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as src, path.open("xb") as dest:
                shutil.copyfileobj(src, dest)
            path.chmod(mode if preserve_modes else (0o700 if mode & 0o111 else 0o600))
        for path, mode in reversed(directories):
            path.chmod(mode)


TASK_BUNDLE_LIMIT = 640 * 1024


def dispatch_bundle(store, version, task, agent, model, run_id, hub=None, benchmark_key=None, reliability=None, *, public_hash=None, binary=False):
    with tempfile.TemporaryDirectory() as staging:
        outbox = Path(staging)
        dispatch(store, version, task, agent, model, outbox, run_id, hub, benchmark_key, reliability, public_hash=public_hash)
        data = archive_tree(outbox / run_id, 8 * 1024 * 1024)
        if len(data) > TASK_BUNDLE_LIMIT:
            raise ValueError("Task exceeds the client command size limit")
        if binary:
            return data
        result = {"bundle": base64.b64encode(data).decode("ascii")}
        if agent.startswith("opencode-host."):
            instruction = (outbox / run_id / task_directory(task) / "instruction.md").read_text(encoding="utf-8")
            if command := COMMAND_PROMPT.match(instruction.lstrip()):
                result["opencodeCommand"] = f"/{command[1]}"
        return result


def dispatch_job_bundle(store, cases, output):
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
        for case in cases:
            run_id = identifier(case["runId"])
            payload = dispatch_bundle(
                store, case["datasetVersion"], case["taskId"], case["agent"], case["model"], run_id,
                case.get("hub"), case.get("benchmarkKey"), public_hash=case["publicHash"], binary=True,
            )
            archive.writestr(f"{run_id}.zip", payload)
            output.flush()


def stage_task_bundle(payload, work, run_id):
    source = work / "request"
    restore_archive(payload, source, 8 * 1024 * 1024, preserve_modes=True)
    if read_json(source / "request.json")["runId"] != run_id:
        raise ValueError("Unexpected dispatched Run")
    return source


def stage_answer_bundle(bundle, work, run_id):
    return stage_task_bundle(bundle.read_bytes(), work, run_id)


class HarborJobPreparation:
    def __init__(self, work, settings):
        self.work = work
        self.settings = settings
        self.docker = DockerPlatformProbe()
        self.swe_images = {}
        self.profiles = {}
        self.mounts = {}

    @cached_property
    def jiuwen(self):
        return jiuwen_installation()


def prepare_task_runtime(request, task, work, cache, opencode_config=None, xiaoo_config=None, *, job=None):
    agent = request["agent"]
    if agent.startswith("opencode-host.") and not opencode_config:
        raise ValueError("本机 OpenCode 需要先准备沙箱挂载配置")
    settings = job.settings if job else mirror_settings(request)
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
            profile_key = (agent, model, descriptor, command[1] if command else None)
        else:
            from xiaoo_agent import command_parts, stage_xiaoo_profile
            name, _ = command_parts(instruction)
            profile_key = (agent, model, descriptor, name.lower())

        if job and profile_key in job.profiles:
            local, profile = job.profiles[profile_key]
        else:
            local = read_json(descriptor)
            if opencode_config:
                if agent != f'opencode-host.{local["agent"]}':
                    raise ValueError("挂载的 OpenCode Agent 与派题不一致")
                profile = work / "opencode-profile"
                stage_opencode_profile(local, profile, instruction)
            else:
                if agent != XIAOO_AGENT:
                    raise ValueError("xiaoO 挂载配置与派题不一致")
                config_path = xiaoo_config_path()
                configured, llm = xiaoo_model_config(config_path)
                if configured != model:
                    raise ValueError("xiaoO 模型与本次派题不一致，请刷新后重试")
                profile = work / "xiaoo-profile"
                stage_xiaoo_profile(
                    local, profile, config_path, instruction, llm, reliability="reliability" in request,
                )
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
        args = mounted_jiuwen_arguments(
            cache, task, job.work / "jiuwen-profile", mount_platform, installation=job.jiuwen, shared_profile=True,
        )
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


def stage_job_snapshot(work, case, payload):
    case_dir = snapshot_case_directory(work, case)
    source = stage_task_bundle(payload, case_dir, case["runId"])
    request, task = checked_answer_request(source)
    expected = {key: case[key] for key in ("runId", "taskId", "datasetVersion", "publicHash", "agent", "model")}
    expected.update({key: case[key] for key in ("hub", "benchmarkKey") if case.get(key)})
    if request != expected:
        raise ValueError("Task bundle differs from the frozen Harbor Job Case")
    return task


def stage_job_snapshots(work, cases):
    archive_path = work / "task-bundles.zip"
    names = [f'{identifier(case["runId"])}.zip' for case in cases]
    with zipfile.ZipFile(archive_path) as archive:
        members = archive.infolist()
        if len(members) != len(names) or set(names) != {member.filename for member in members}:
            raise ValueError("Harbor Job archive differs from the frozen Case selection")
        if any(member.compress_type != zipfile.ZIP_STORED or not 0 < member.file_size <= TASK_BUNDLE_LIMIT
               or member.compress_size != member.file_size for member in members):
            raise ValueError("Invalid Harbor Job task archive member")
        return [stage_job_snapshot(work, case, archive.read(name)) for case, name in zip(cases, names, strict=True)]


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
        paths = [trial.task.path for trial in trials]
        if len(paths) != len(cases) or set(paths) != set(cases):
            raise ValueError("Harbor Job tasks differ from frozen Case selection")
        preparation = HarborJobPreparation(work, mirror_settings(plan["cases"][0]))
        cache = Path(plan["harnessCache"])
        opencode_config = plan.get("opencodeConfig")
        xiaoo_config = plan.get("xiaooConfig")
        for trial, task in zip(trials, paths, strict=True):
            case = cases[task]
            case_dir = work / identifier(case["runId"])
            case_dir.mkdir(mode=0o700)
            args, settings, platform = prepare_task_runtime(
                case, task, case_dir, cache,
                Path(opencode_config) if opencode_config else None,
                Path(xiaoo_config) if xiaoo_config else None,
                job=preparation,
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
            trial.verifier = trial.verifier.model_copy(deep=True)
            trial.verifier.env.update(parse_env_vars(flags["--ve"]))
            write_json(case_dir / "trial.json", {"trialName": trial.trial_name, "taskId": case["taskId"]})

        by_trial = {trial.trial_name: cases[task] for trial, task in zip(trials, paths, strict=True)}

        async def mark_trial_started(event):
            try:
                started = work / "started"
                started.mkdir(mode=0o700, exist_ok=True)
                (started / identifier(by_trial[event.trial_name]["runId"])).touch(mode=0o600, exist_ok=False)
            except FileExistsError:
                pass
            except OSError:
                print("Could not record Harbor Trial start", file=sys.stderr)

        async def stage_result(event):
            case = by_trial[event.trial_name]
            job_dir = work / "job"
            trial = (job_dir / event.trial_name).resolve(strict=True)
            if trial.parent != job_dir:
                raise ValueError("Invalid Harbor Trial result path")
            await asyncio.to_thread(stage_dataset_trial, case, trial, work / "ready")

        job.on_trial_started(mark_trial_started)
        job.on_trial_ended(stage_result)

    async def on_job_end(self, job_result):
        pass


def prepare_answer_bundle(bundle, work, run_id, cache, opencode_config=None, xiaoo_config=None):
    source = stage_answer_bundle(bundle, work, run_id)
    request, task = checked_answer_request(source)
    args, settings, image_platform = prepare_task_runtime(
        request, task, work, cache, opencode_config, xiaoo_config,
    )
    write_json(work / "harness.json", args)
    write_json(work / "mirrors.json", [settings, image_platform])


def answer_bundle(bundle, work, run_id, prepared=False, use_host_xiaoo_model=False, harbor_cli="harbor", agent_timeout_seconds=None):
    source = work / "request" if prepared else stage_answer_bundle(bundle, work, run_id)
    request = read_json(source / "request.json")
    if request["runId"] != run_id:
        raise ValueError("Unexpected dispatched Run")
    harness_args = read_json(work / "harness.json") if prepared else []
    receipt = answer(
        source, work / "client", os.environ.get("HARBOR_MODEL_API_KEY_NAME"),
        os.environ.get("HARBOR_MODEL_BASE_URL"), harness_args,
        xiaoo_host_model_env(request["model"], mounted_store=prepared and (work / "xiaoo-profile/llm_secrets.json").is_file())
        if use_host_xiaoo_model and request["agent"] == XIAOO_AGENT else None,
        mounted=prepared and (work / "opencode-profile").is_dir(),
        prepared=read_json(work / "mirrors.json") if prepared and (work / "mirrors.json").is_file() else None,
        harbor_cli=harbor_cli,
        agent_timeout_seconds=agent_timeout_seconds,
    )
    run = work / "client" / run_id
    write_answer_bundle(run, work)
    return receipt


def write_answer_bundle(run, work):
    with tempfile.TemporaryDirectory(dir=work) as staging:
        transfer = Path(staging)
        shutil.copyfile(run / "run.json", transfer / "run.json")
        shutil.copytree(run / "submission", transfer / "submission", symlinks=True)
        (work / "answer.zip").write_bytes(archive_tree(transfer, 32 * 1024 * 1024))


TRIAL_RESULT_LIMIT = 32 * 1024 * 1024
TRIAL_EVIDENCE_LIMIT = 22 * 1024 * 1024


def stage_dataset_trial(case, trial, ready):
    run_id = identifier(case["runId"])
    packet = {"runId": run_id}
    try:
        result = completed_result(trial)
        rewards = (result.get("verifier_result") or {}).get("rewards")
        if isinstance(rewards, dict):
            rewards = {name: value if type(value) in (int, float) and math.isfinite(value) else None
                       for name, value in rewards.items()}
        config = result["config"]["agent"]
        info = result.get("agent_info") or {}
        steps = result.get("step_results") or []
        packet["result"] = {
            **{key: result[key] for key in ("id", "task_name", "finished_at")},
            "agent_execution": {"finished_at": (result.get("agent_execution") or {}).get("finished_at")},
            "step_results": [{"agent_execution": {"finished_at": (step.get("agent_execution") or {}).get("finished_at")}} for step in steps],
            "config": {"agent": {
                **{key: config.get(key) for key in ("name", "import_path", "model_name")},
                "kwargs": {key: value for key, value in config.get("kwargs", {}).items()
                           if key in {"native_agent", "binary_source", "binary_sha256", "version", "runtime_source"}},
            }},
            "agent_info": {key: info.get(key) for key in ("name", "version")},
            "verifier_result": {"rewards": rewards},
        }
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
    except (OSError, ValueError, TypeError, KeyError) as error:
        packet = {"runId": run_id, "error": str(error)[:512]}

    ready.mkdir(mode=0o700, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ready) as staging:
        path = Path(staging) / "result.json"
        write_json(path, packet)
        if path.stat().st_size > TRIAL_RESULT_LIMIT:
            path.unlink()
            write_json(path, {"runId": run_id, "error": "Harbor Trial result exceeds the result limit"})
        path.replace(ready / f"{run_id}.json")


def validate_dataset_trial(file, request, evidence_dir):
    if file.stat().st_size > TRIAL_RESULT_LIMIT:
        raise ValueError("Harbor Trial result exceeds the result limit")
    packet = read_json(file)
    result = packet["result"]
    steps = result.get("step_results") or []
    ran_agent = (result.get("agent_execution") or {}).get("finished_at") or any(
        (step.get("agent_execution") or {}).get("finished_at") for step in steps
    )
    trial_id = identifier(result["id"])
    if (packet.get("runId") != request["runId"] or result["task_name"] != request["taskId"]
            or not result.get("finished_at") or not ran_agent or not matches_agent(result, request)):
        raise ValueError("Harbor Trial differs from the frozen Case")
    rewards = trial_rewards(result)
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
    failure = verified_dependency_timeout(request, evidence_dir, rewards)
    return {"runId": request["runId"], "trialId": trial_id,
            **({"failure": failure} if failure else {"rewards": rewards})}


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
    if not cases or len({case["taskId"] for case in cases}) != len(cases) or len({case["runId"] for case in cases}) != len(cases):
        raise ValueError("Harbor Job requires distinct Cases and Task references")
    request = cases[0]
    agent = request["agent"]
    if any(case["agent"] != agent or case["model"] != request["model"] for case in cases):
        raise ValueError("Harbor Job requires the same agent and model across Cases")
    mounted = agent.startswith("opencode-host.")
    model_env = xiaoo_host_model_env(request["model"], mounted_store=True) if agent == XIAOO_AGENT else None
    agent_args, model_env = agent_run_options(
        request, os.environ.get("HARBOR_MODEL_API_KEY_NAME"), os.environ.get("HARBOR_MODEL_BASE_URL"), model_env, mounted,
        agent_config=config["agents"][0] if timeout is not None else None,
    )
    config["tasks"] = [{"path": str(task)} for task in stage_job_snapshots(work, cases)]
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
    budgets = commands.add_parser("task-budgets")
    budgets.add_argument("--dataset-version", required=True)
    budgets.add_argument("--task", action="append", required=True)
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
    bundle = commands.add_parser("dispatch-bundle")
    commands.add_parser("dispatch-job-bundle")
    for key in ("dataset-version", "task", "agent", "model", "run-id"):
        bundle.add_argument("--" + key, required=True)
    runner.add_argument("--hub")
    bundle.add_argument("--hub")
    bundle.add_argument("--public-hash")
    for command in (runner, bundle):
        command.add_argument("--benchmark-key")
        command.add_argument("--reliability", type=json.loads,
                             help='JSON {"condition": ..., "perturbTools": [...], "maxInjections": n}')
    prepare_bundle = commands.add_parser("prepare-answer")
    client_bundle = commands.add_parser("answer-bundle")
    for command in (prepare_bundle, client_bundle):
        command.add_argument("bundle", type=Path)
        command.add_argument("work", type=Path)
        command.add_argument("run_id")
    prepare_bundle.add_argument("--harness-cache", required=True, type=Path)
    prepare_bundle.add_argument("--opencode-config", type=Path)
    prepare_bundle.add_argument("--xiaoo-config", type=Path)
    client_bundle.add_argument("--prepared", action="store_true")
    client_bundle.add_argument("--use-host-xiaoo-model", action="store_true")
    client_bundle.add_argument("--harbor-cli", default="harbor")
    client_bundle.add_argument("--agent-timeout-seconds", type=int)
    incoming = commands.add_parser("receive-bundle")
    incoming.add_argument("bundle", type=Path)
    incoming.add_argument("run_id")
    args = cli.parse_args()
    if args.command not in ("answer", "answer-bundle", "prepare-answer", "xiaoo-model", "reliability-catalog", "dataset-job", "verify-dataset-trial") and not args.store:
        cli.error("--store is required for platform operations")
    store = args.store.resolve() if args.store else None
    if args.command == "xiaoo-model":
        outcome = {"model": xiaoo_model_config()[0]}
    elif args.command == "reliability-catalog":
        outcome = reliability_catalog()
    elif args.command == "task-budgets":
        outcome = task_budgets(store, args.dataset_version, args.task)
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
    elif args.command == "dispatch-bundle":
        outcome = dispatch_bundle(store, args.dataset_version, args.task, args.agent, args.model, args.run_id, args.hub, args.benchmark_key, reliability=args.reliability, public_hash=args.public_hash)
    elif args.command == "dispatch-job-bundle":
        dispatch_job_bundle(store, json.load(sys.stdin), sys.stdout.buffer)
        return
    elif args.command == "prepare-answer":
        prepare_answer_bundle(args.bundle, args.work, args.run_id, args.harness_cache, args.opencode_config, args.xiaoo_config)
        return
    elif args.command == "answer-bundle":
        outcome = answer_bundle(args.bundle, args.work, args.run_id, args.prepared, args.use_host_xiaoo_model,
                                args.harbor_cli, args.agent_timeout_seconds)
    elif args.command == "receive-bundle":
        with tempfile.TemporaryDirectory() as staging:
            restore_archive(args.bundle.read_bytes(), Path(staging), 32 * 1024 * 1024)
            outcome = receive(store, args.run_id, Path(staging))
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
