"""Boundary checks for the Harbor Benchmark extension and job runner."""
import asyncio
import base64
from contextlib import redirect_stderr
import hashlib
from importlib.util import find_spec
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import tomllib
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import zipfile

HARBOR_DIR = Path(__file__).resolve().parents[5] / "extensions" / "evaluation" / "benchmarks" / "harbor"
sys.path.insert(0, str(HARBOR_DIR))

import benchmark
import harness_cache
import opencode_profile
from swe_raw import sitecustomize


class HarborBenchmarkTest(unittest.TestCase):
    @unittest.skipUnless(find_spec("harbor"), "requires the Harbor runtime")
    def test_jiuwen_batch_preflight_defers_runtime_options_until_plugin_prepares_mounts(self):
        from harbor.agents.factory import AgentFactory
        from harbor.models.trial.config import AgentConfig
        from jiuwen_agent import JiuwenSwarm

        config = AgentConfig(import_path="jiuwen_agent:JiuwenSwarm", model_name="fixture/model")
        AgentFactory.run_preflight(config, skip_credential_checks=True)
        unprepared = JiuwenSwarm.options_model.model_validate({})
        with self.assertRaisesRegex(RuntimeError, "缺少已准备的 JiuwenSwarm"):
            asyncio.run(JiuwenSwarm.install(SimpleNamespace(options=unprepared), None))

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.task = self.root / "input" / "task-a"
        (self.task / "tests").mkdir(parents=True)
        (self.task / "tests/test.sh").write_text("private verification")
        (self.task / "instruction.md").write_text("public question")
        (self.task / "task.toml").write_text(
            '[verifier]\nenvironment_mode="separate"\n[verifier.env]\nPRIVATE="verifier-only"\n'
        )
        self.store = self.root / "platform"

    def test_import_and_dispatch_complete_original_task(self):
        first = benchmark.import_dataset(self.task.parent, self.store)
        self.assertEqual(first["cases"][0]["agentTimeouts"], [{"seconds": None}])
        self.assertEqual(first, benchmark.import_dataset(self.task, self.store))
        request = benchmark.dispatch(self.store, first["datasetVersion"], "task-a", "opencode", "model",
                                     self.root / "outbox")
        public = self.root / "outbox" / request["runId"] / "task-a"
        self.assertEqual({p.name for p in public.iterdir()}, {"instruction.md", "task.toml", "tests"})
        self.assertIn("verifier-only", (public / "task.toml").read_text())
        self.assertEqual(benchmark.tree_digest(public), benchmark.tree_digest(self.task))
        self.assertEqual(benchmark.tree_digest(public), request["publicHash"])
        (public / "instruction.md").write_text("different")
        with self.assertRaisesRegex(ValueError, "does not match"):
            benchmark.answer(public.parent, self.root / "client")

    def test_import_projects_task_timeout_and_step_overrides(self):
        (self.task / "task.toml").write_text(
            '[agent]\ntimeout_sec = 300\n'
            '[[steps]]\nname = "inspect"\n'
            '[[steps]]\nname = "review"\n[steps.agent]\ntimeout_sec = 90\n'
        )
        result = benchmark.import_dataset(self.task, self.store)
        self.assertEqual(result["cases"][0]["agentTimeouts"], [
            {"step": "inspect", "seconds": 300},
            {"step": "review", "seconds": 90},
        ])

    def test_execution_budget_keeps_the_longest_selected_verifier_and_step_time(self):
        (self.task / "task.toml").write_text(
            '[environment]\nbuild_timeout_sec = 700\n[verifier]\ntimeout_sec = 1500\n'
            '[[steps]]\nname = "first"\n'
            '[[steps]]\nname = "second"\n[steps.verifier]\ntimeout_sec = 2000\n'
        )
        unselected = self.task.parent / "unselected"
        shutil.copytree(self.task, unselected)
        (unselected / "task.toml").write_text('[verifier]\ntimeout_sec = 99999\n')
        version = benchmark.import_dataset(self.task.parent, self.store)["datasetVersion"]
        for seconds in (600, 1200):
            budget = benchmark.dataset_execution_budget(self.store, {
                "datasetVersion": version, "taskIds": ["task-a"], "agentTimeoutSeconds": seconds,
            })
            self.assertEqual(budget["timeoutSeconds"], 700 + 1200 + 120 + seconds * 2 + 1500 + 2000)

    def test_single_task_passes_the_same_harbor_agent_override_as_batch(self):
        version = benchmark.import_dataset(self.task, self.store)["datasetVersion"]
        request = benchmark.dispatch(self.store, version, "task-a", "oracle", "fixture/model",
                                     self.root / "outbox", "single")
        client_dir = self.root / "client"

        def inspect_command(args, **kwargs):
            self.assertEqual(args[:3], ["harbor", "run", "-p"])
            self.assertNotIn("-a", args)
            self.assertNotIn("-m", args)
            config = benchmark.read_json(Path(args[args.index("-c") + 1]))
            self.assertEqual(config, {"agents": [{"name": "oracle", "model_name": "fixture/model", "override_timeout_sec": 600}],
                                      "agent_timeout_multiplier": 1})
            raise RuntimeError("checked command")

        with patch.object(benchmark.subprocess, "run", side_effect=inspect_command) as cli:
            with self.assertRaisesRegex(RuntimeError, "checked command"):
                benchmark.answer(self.root / "outbox" / request["runId"], client_dir,
                                 prepared=({"env": {}, "dataset": {}}, None), agent_timeout_seconds=600)
        cli.assert_called_once()

    def test_dataset_job_stages_individual_trial_results_before_exit(self):
        hub = "demo/benchmark"
        names = ["task-a", "demo/task-b", "unselected"]
        source = self.task.parent
        for index, name in enumerate(names[1:], 1):
            task = source / f"task-{index}"
            shutil.copytree(self.task, task)
            (task / "task.toml").write_text(f'[task]\nname = "{name}"\n[agent]\ntimeout_sec = {30 + index}\n')
        imported = benchmark.import_dataset(source, self.store)
        selected = [{"runId": f"run-{index}", "taskId": name} for index, name in enumerate(names[:2])]
        cases = [item | {"agent": "oracle", "model": "demo/model", "hub": hub} for item in
                 benchmark.dataset_task_specs(self.store, {"datasetVersion": imported["datasetVersion"], "cases": selected})]
        request = {case["runId"]: case for case in cases}
        for override in (None, 600, 1200):
            with self.subTest(override=override):
                work = self.root / f"job-{override}"
                work.mkdir()
                archive = work / "task-bundles.zip"
                plan = work / "plan.json"
                benchmark.write_json(plan, {"source": "snapshot", "hub": hub, "executionConcurrency": 4,
                                            "agentTimeoutOverrideSeconds": override, "cases": cases})
                with archive.open("wb") as output:
                    benchmark.dispatch_job_bundle(self.store, cases[:1], output, benchmark.DEFAULT_TASK_EXTRACTION_LIMIT)
                with patch.object(benchmark.subprocess, "run") as cli:
                    with self.assertRaisesRegex(ValueError, "archive differs from the frozen Case selection"):
                        benchmark.run_dataset_job(plan)
                    cli.assert_not_called()
                with archive.open("wb") as output:
                    benchmark.dispatch_job_bundle(self.store, cases, output, benchmark.DEFAULT_TASK_EXTRACTION_LIMIT)

                def run(command, **kwargs):
                    self.assertEqual(command[:5], ["harbor", "run", "-n", "4", "-c"])
                    self.assertFalse({"-d", "--dataset", "-i"} & set(command))
                    config = benchmark.read_json(Path(command[command.index("-c") + 1]))
                    tasks = [Path(task["path"]) for task in config["tasks"]]
                    self.assertEqual([task.name for task in tasks], [benchmark.task_directory(name) for name in names[:2]])
                    if override is None:
                        self.assertEqual(tomllib.loads((tasks[0] / "task.toml").read_text())["agent"]["timeout_sec"],
                                         benchmark.DEFAULT_AGENT_TIMEOUT_SECONDS)
                        self.assertEqual(benchmark.tree_digest(tasks[1]), cases[1]["publicHash"])
                    else:
                        self.assertEqual([benchmark.tree_digest(task) for task in tasks], [case["publicHash"] for case in cases])
                    self.assertEqual(tomllib.loads((tasks[1] / "task.toml").read_text())["agent"]["timeout_sec"], 31)
                    self.assertEqual(config["agent_timeout_multiplier"], 1)
                    self.assertEqual(config["agents"], [{"name": "oracle", "model_name": "demo/model",
                                                         **({"override_timeout_sec": override} if override is not None else {})}])
                    self.assertNotIn("-a", command)
                    job = work / "job"
                    job.mkdir()
                    benchmark.write_json(job / "result.json", {"stats": {"n_trials": 2}})
                    for index, case in enumerate(cases):
                        case_dir = work / case["runId"]
                        case_dir.mkdir()
                        trial = job / f"trial-{index}"
                        trial.mkdir()
                        benchmark.write_json(case_dir / "trial.json", {"trialName": trial.name})
                        if index:
                            self.assertTrue((work / "ready" / "run-0.json").is_file())
                            self.assertFalse((work / "ready" / "run-1.json").exists())
                        benchmark.write_json(trial / "result.json", {
                            "id": trial.name,
                            "task_name": case["taskId"],
                            "finished_at": "2026-12-03T00:00:00Z",
                            "agent_execution": {"finished_at": "2026-12-03T00:00:00Z"},
                            "config": {"agent": {"name": case["agent"], "model_name": case["model"]}},
                            "verifier_result": {"rewards": {"reward": index}},
                        })
                        (trial / "verifier").mkdir()
                        (trial / "verifier" / "report.json").write_text("{}")
                        benchmark.stage_dataset_trial(case, trial, work / "ready")
                    return subprocess.CompletedProcess(command, 0)

                with patch.object(benchmark.subprocess, "run", side_effect=run) as cli:
                    outcome = benchmark.run_dataset_job(plan)
                cli.assert_called_once()
                self.assertEqual(outcome, {"exitCode": 0})
                self.assertFalse(list(work.rglob("answer.zip")))
                artifact = work / "ready" / "run-0.json"
                result = benchmark.validate_dataset_trial(artifact, request["run-0"], work)
                self.assertEqual(result["rewards"], {"reward": 0})
                self.assertEqual((work / "verifier" / "report.json").read_text(), "{}")
                with self.assertRaisesRegex(ValueError, "frozen Case"):
                    benchmark.validate_dataset_trial(artifact, request["run-1"], work)

    def test_snapshot_task_download_uses_the_frozen_hash(self):
        catalog = benchmark.import_dataset(self.task, self.store)
        version = catalog["datasetVersion"]
        spec, = benchmark.dataset_task_specs(self.store, {"datasetVersion": version,
                  "cases": [{"runId": "case-run", "taskId": "task-a"}]})
        (self.store / "datasets" / version / "task-a" / "instruction.md").write_text("changed after sealing")
        with self.assertRaisesRegex(ValueError, "from frozen snapshot"):
            out = io.BytesIO()
            benchmark.dispatch_job_bundle(
                self.store,
                [{"runId": "case-run", "taskId": "task-a", "datasetVersion": version,
                  "publicHash": spec["publicHash"], "agent": "oracle", "model": "model/id"}],
                out,
                benchmark.DEFAULT_TASK_EXTRACTION_LIMIT,
            )

    def test_job_reuses_open_code_mounts_and_checks_each_image_once(self):
        work = self.root / "open-code-job"
        work.mkdir()
        descriptor = work / "opencode.json"
        benchmark.write_json(descriptor, {"agent": "build"})
        request = {"agent": "opencode-host.build", "model": "demo/model"}
        settings = {"env": {}, "dataset": {"githubRawTemplate": "https://example.test/{path}"}}
        job = benchmark.HarborJobPreparation(work)
        images = {"demo/amd64": "linux/amd64", "demo/arm64": "linux/arm64"}

        def mount(cache, task, local, profile, *, image_platform):
            return ["--mounts", json.dumps([harness_cache.read_only_mount(profile, "/profile")]),
                    "--ak", f"runtimePlatform={image_platform}"]

        results = []
        with (
            patch.dict(os.environ, {"DOCKER_HOST": "unix:///docker"}, clear=True),
            patch.object(benchmark, "mirror_settings", return_value=settings),
            patch.object(harness_cache, "docker_output", side_effect=lambda *args: images[args[-1]]) as inspect,
            patch.object(benchmark, "stage_opencode_profile") as stage,
            patch.object(benchmark, "mounted_opencode_arguments", side_effect=mount) as build,
        ):
            for index, (image, command) in enumerate((
                ("demo/amd64", "/review first"),
                ("demo/amd64", "/review second"),
                ("demo/arm64", "/review third"),
                ("demo/amd64", "/fix fourth"),
            )):
                task = work / f"task-{index}"
                task.mkdir()
                (task / "instruction.md").write_text(command)
                (task / "task.toml").write_text(f'[environment]\ndocker_image = "{image}"\n'
                                               f'[verifier.env]\nPYTHONPATH = "/case-{index}"\n')
                args, _, overlay = benchmark.prepare_task_runtime(request, task, task, work, descriptor, job=job)
                self.assertIsNone(overlay)
                combined = benchmark.trial_mirror_arguments(settings, task, args)
                self.assertIn(f"PYTHONPATH=/opt/insight-swe-raw:/case-{index}", combined)
                results.append(args)

        self.assertEqual([call.args[-1] for call in inspect.call_args_list], ["demo/amd64", "demo/arm64"])
        self.assertEqual(stage.call_count, 2)
        self.assertEqual(build.call_count, 3)
        self.assertEqual(results[0], results[1])
        self.assertIn("runtimePlatform=linux/arm64", results[2])
        self.assertNotEqual(results[0], results[3])
        self.assertEqual(len(json.loads(results[0][1])), 1)

    def test_job_reuses_the_swe_mirror_by_image_without_applying_it_to_compose(self):
        work = self.root / "swe-job"
        work.mkdir()
        job = benchmark.HarborJobPreparation(work)
        sources = ["swebench/sweb.eval.x86_64.pallets_1776_flask-5014:latest",
                   "swebench/sweb.eval.x86_64.astropy_1776_astropy-12907:latest"]
        repositories = ["mirror.test/repository"]
        with (
            patch.dict(os.environ, {"DOCKER_HOST": "unix:///docker"}, clear=True),
            patch.object(benchmark, "docker_output", return_value="linux/amd64 sha256:fixture") as inspect,
        ):
            for index, source in enumerate((sources[0], sources[0], sources[1], sources[0])):
                task = work / f"task-{index}"
                directory = task / "environment"
                directory.mkdir(parents=True)
                (task / "task.toml").write_text(f'[environment]\ndocker_image = "{source}"\n')
                if index == 3:
                    (directory / "docker-compose.yaml").touch()
                result = benchmark.prepare_swe_base(task, repositories, job=job)
                self.assertEqual(result, None if index == 3 else "linux/amd64")
        self.assertEqual([call.args[-1] for call in inspect.call_args_list], sources)

    def test_job_reuses_the_prepared_xiaoo_descriptor_across_architectures(self):
        import xiaoo_agent

        work = self.root / "xiaoo-job"
        work.mkdir()
        descriptor = work / "xiaoo.json"
        benchmark.write_json(descriptor, {"agent": "defaultagent", "executable": "/client/xiaoo"})
        request = {"agent": "xiaoo", "model": "demo/model"}
        job = benchmark.HarborJobPreparation(work)

        def stage(local, *_, **_options):
            local.update(version="0.3.0", hook_mounts=[("/client/assets", "/assets")])

        with (
            patch.object(job.docker, "platform", side_effect=["linux/amd64", "linux/amd64", "linux/arm64"]),
            patch.object(benchmark, "mirror_settings", return_value={"env": {}, "dataset": {}}),
            patch.object(benchmark, "xiaoo_model_config", return_value=("demo/model", {})),
            patch.object(xiaoo_agent, "stage_xiaoo_profile", side_effect=stage) as prepare,
            patch.object(benchmark, "mounted_xiaoo_arguments", return_value=["--ak", "version=0.3.0"]) as build,
        ):
            for index in range(3):
                task = work / f"task-{index}"
                task.mkdir()
                (task / "instruction.md").write_text(f"/review example {index}")
                benchmark.prepare_task_runtime(request, task, task, work, xiaoo_config=descriptor, job=job)
        prepare.assert_called_once()
        self.assertEqual(build.call_count, 2)
        for call in build.call_args_list:
            self.assertEqual(call.args[2]["version"], "0.3.0")
            self.assertEqual(call.args[2]["hook_mounts"], [("/client/assets", "/assets")])

    def test_job_keeps_jiuwen_runtime_probes_scoped_to_their_image(self):
        work = self.root / "jiuwen-job"
        work.mkdir()
        job = benchmark.HarborJobPreparation(work)
        request = {"agent": "jiuwenswarm", "model": "demo/model"}
        installation = ("0.2.9", work, "3.12", None, [])

        with (
            patch.object(job.docker, "platform", return_value="linux/amd64"),
            patch.object(benchmark, "mirror_settings", return_value={"env": {}, "dataset": {}}),
            patch.object(benchmark, "jiuwen_installation", return_value=installation) as discover,
            patch.object(benchmark, "mounted_jiuwen_arguments", return_value=["--ak", "version=0.2.9"]) as build,
        ):
            for index, image in enumerate(("demo/common", "demo/common", "demo/other")):
                task = work / f"task-{index}"
                task.mkdir()
                (task / "task.toml").write_text(f'[environment]\ndocker_image = "{image}"\n')
                benchmark.prepare_task_runtime(request, task, task, work, job=job)
            build.side_effect = RuntimeError("runtime download failed")
            job.mounts.clear()
            with self.assertRaisesRegex(RuntimeError, "runtime download failed"):
                benchmark.prepare_task_runtime(request, task, task, work, job=job)
            self.assertTrue((work / "jiuwen-runtime-failed").is_file())
        discover.assert_called_once()
        self.assertEqual([call.args[1].name for call in build.call_args_list], ["task-0", "task-2", "task-2"])
        self.assertTrue(all(call.args[2] == work / "jiuwen-profile" for call in build.call_args_list))
        self.assertTrue(all(call.kwargs["shared_profile"] for call in build.call_args_list))

    def test_jiuwen_reuses_installed_packages_when_image_python_has_a_different_path(self):
        (self.task / "task.toml").write_text('[environment]\ndocker_image="python:3.11-slim"\n')
        prefix = self.root / "venv"
        (prefix / "bin").mkdir(parents=True)
        (prefix / "lib").mkdir()
        (prefix / "pyvenv.cfg").write_text("home = /usr/bin\n")
        (prefix / "bin/python").symlink_to("python3")
        (prefix / "bin/python3").symlink_to("/usr/bin/python3")
        (prefix / "bin/jiuwenswarm-process").write_text(f"#!{prefix}/bin/python\n")
        installation = harness_cache.JiuwenInstallation("0.2.8", prefix, "3.11", None, ["python", "-c"])
        success = json.dumps(["0.2.8", str(prefix), "3.11"])
        image_python = "/usr/local/bin/python3.11"

        def prepare():
            return harness_cache.mounted_jiuwen_arguments(
                self.root, self.task, self.root / "profile", "linux/amd64", installation=installation)

        with (
            patch.object(harness_cache, "matching_linux_executable", return_value=True),
            patch.object(harness_cache.subprocess, "run", return_value=SimpleNamespace(stdout="[]")),
            patch.object(harness_cache, "stage_jiuwen_profile"),
            patch.object(harness_cache, "cached_jiuwen_runtime", return_value=self.root / "cache") as fallback,
            patch.object(harness_cache, "docker_output") as docker,
        ):
            docker.side_effect = [success]
            self.assertEqual(json.loads(prepare()[1])[0]["source"], str(prefix))
            docker.side_effect = ["", image_python, success]
            args = prepare()
            self.assertIn("runtime_source=client-installation", args)
            self.assertIn(f"runtime_venv={prefix}", args)
            mounts = json.loads(args[1])
            self.assertTrue(all(mount["read_only"] for mount in mounts))
            sources = {mount["target"]: Path(mount["source"]) for mount in mounts}
            overlay = sources[str(prefix)]
            original = Path(harness_cache.JIUWEN_RUNTIME) / "client"
            self.assertEqual(sources[str(original)], prefix)
            self.assertEqual((overlay / "bin/python").readlink(), Path(image_python))
            self.assertEqual((overlay / "bin/jiuwenswarm-process").readlink(), original / "bin/jiuwenswarm-process")
            self.assertEqual((overlay / "lib").readlink(), original / "lib")
            self.assertEqual((prefix / "bin/python").readlink(), Path("python3"))
            self.assertIn(f"{overlay}:{prefix}:ro", docker.call_args.args)
            fallback.assert_not_called()

            for responses in (["", ""], ["", image_python, ""], ["", image_python, success.replace("3.11", "3.12")]):
                docker.side_effect = responses
                self.assertIn("runtime_source=linux-cache", prepare())
                fallback.assert_called_once_with(self.root.resolve(), "amd64", "0.2.8", "3.11")
                fallback.reset_mock()

        # Run the actual in-container probe locally with successful module/metadata checks.
        run = subprocess.run
        import_check = f"import sys; sys.executable = {str(prefix / 'bin/python')!r}; "

        def probe(command, **options):
            if command[0] != "docker":
                return SimpleNamespace(stdout="[]")
            if command[command.index("--entrypoint") + 1] == "python3.11":
                return SimpleNamespace(stdout=image_python)
            if f"{prefix}:{prefix}:ro" in command:
                return SimpleNamespace(stdout="")  # Direct mount has a broken Python link.
            return run([sys.executable, *command[command.index("-B"):]], **options)

        cli = prefix / "bin/jiuwenswarm-process"
        cli.chmod(0o755)
        with (
            patch.object(harness_cache, "matching_linux_executable", return_value=True),
            patch.object(harness_cache.subprocess, "run", side_effect=probe),
            patch.object(harness_cache, "JIUWEN_IMPORT_CHECK", import_check),
            patch.object(harness_cache, "JIUWEN_PROBE", f"print({success!r})"),
            patch.object(harness_cache, "stage_jiuwen_profile"),
            patch.object(harness_cache, "cached_jiuwen_runtime", return_value=self.root / "cache") as fallback,
        ):
            body = 'echo "usage"; test "$1" = "--help"\n'
            cli.write_text("#!/bin/sh\n" + body)
            self.assertIn("runtime_source=client-installation", prepare())
            fallback.assert_not_called()
            for script in (f"#!{self.root}/missing-python\n" + body, "#!/bin/sh\nexit 1\n"):
                with self.subTest(script=script):
                    cli.write_text(script)
                    self.assertIn("runtime_source=linux-cache", prepare())
                    fallback.assert_called_once_with(self.root.resolve(), "amd64", "0.2.8", "3.11")
                    fallback.reset_mock()

    def test_jiuwen_cold_cache_builds_with_docker_only_and_reuses_the_runtime(self):
        def docker_command(command, **kwargs):
            self.assertEqual(command[0], "docker")
            if command[1] == "cp":
                Path(command[-1]).write_bytes(b"uv")
            elif command[1] == "run":
                self.assertIn(harness_cache.JIUWEN_BUILD_IMAGE, command)
                self.assertEqual(command[-3:], ["0.2.10", "3.12", harness_cache.JIUWEN_VERSION])
                with tarfile.open(fileobj=kwargs["stdout"], mode="w") as archive:
                    member = tarfile.TarInfo("runtime/venv/bin/jiuwenswarm-process")
                    member.mode = 0o755
                    archive.addfile(member)
            return subprocess.CompletedProcess(command, 0)

        with patch.object(harness_cache.subprocess, "run", side_effect=docker_command) as invoke:
            runtime = harness_cache.cached_jiuwen_runtime(self.root, "amd64", "0.2.10", "3.12")
            self.assertEqual([c.args[0][1] for c in invoke.call_args_list], ["create", "cp", "run", "rm"])
            self.assertEqual(harness_cache.cached_jiuwen_runtime(self.root, "amd64", "0.2.10", "3.12"), runtime)
            self.assertEqual(invoke.call_count, 4)

    def test_verified_zero_distinguishes_dependency_timeout_from_scored_failure(self):
        version = benchmark.import_dataset(self.task, self.store)["datasetVersion"]
        key = "swe-bench/swe-bench-verified"
        unzip_timeout = (
            "============================== 60 passed in 0.18s ==============================\n"
            "error: Failed to unzip wheel: pyarrow-26.0.1-cp311-cp311-manylinux_2_28_x86_64.whl\n"
            "  Caused by: an upstream reader returned an error\n"
            "  Caused by: operation timed out\n"
        )
        download_timeout = (
            "============================== 60 passed in 0.27s ==============================\n"
            "  × Failed to download `numpy==2.4.6`\n"
            "  ├─▶ Failed to extract archive:\n"
            "  │   numpy-2.4.6-cp311-cp311-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl\n"
            "  ╰─▶ Failed to download distribution due to network timeout. Try increasing\n"
            "      UV_HTTP_TIMEOUT (current value: 30s).\n"
            "  help: `numpy` (v2.4.6) was included because `datasets` depends on `numpy`\n"
        )
        for case, dataset, output, report, package in (
            ("unzip-timeout", key, unzip_timeout, None, "pyarrow-26.0.1"),
            ("download-timeout", key, download_timeout, None, "numpy==2.4.6"),
            ("unresolved", key, "SWEBench results starts here\nFAILED\nSWEBench results ends here\n",
             {"task-a": {"resolved": False}}, None),
            ("completed", key, download_timeout, {"task-a": {"resolved": False}}, None),
            ("other-dataset", "swe-bench/swe-bench-lite", download_timeout, None, None),
        ):
            with self.subTest(case=case):
                request = benchmark.dispatch(self.store, version, "task-a", "opencode", "model",
                                             self.root / "outbox", run_id=case, benchmark_key=dataset)
                client = self.root / case
                submission = client / "submission"
                verifier = submission / "verifier"
                verifier.mkdir(parents=True)
                (verifier / "test-stdout.txt").write_text(output)
                if report is not None:
                    benchmark.write_json(verifier / "report.json", report)
                trial = {"id": "trial-a", "task_name": "task-a", "finished_at": "finished",
                         "verifier_result": {"rewards": {"reward": 0}},
                         "agent_execution": {"finished_at": "finished"},
                         "config": {"agent": {"name": "opencode", "model_name": "model"}}}
                benchmark.write_json(submission / "result.json", trial)
                receipt = {**request, "trialId": trial["id"], "submissionHash": benchmark.tree_digest(submission)}
                benchmark.write_json(client / "run.json", receipt)
                result = benchmark.receive(self.store, case, client)
                self.assertEqual(benchmark.receive(self.store, case, client), result)
                if package:
                    self.assertNotIn("rewards", result)
                    self.assertEqual(result["failure"]["code"], "VERIFIER_DEPENDENCY_TIMEOUT")
                    self.assertIn(package, result["failure"]["message"])
                else:
                    self.assertNotIn("failure", result)

    def test_agent_output_is_kept_whole_or_as_a_marked_tail(self):
        agent = self.root / "trial-agent"
        agent.mkdir()
        self.assertEqual(benchmark.keep_agent_output(agent, self.root / "none"), [])
        self.assertFalse((self.root / "none").exists())
        lines = "".join(f'{{"type":"text","n":{n}}}\n' for n in range(100))
        (agent / "opencode.txt").write_text(lines)
        [whole] = benchmark.keep_agent_output(agent, self.root / "whole")
        self.assertEqual((whole.name, whole.read_text()), ("opencode.txt", lines))
        [tail] = benchmark.keep_agent_output(agent, self.root / "tail", limit=100)
        kept = tail.read_text()
        self.assertEqual(tail.name, "opencode.tail.txt")
        self.assertTrue(lines.endswith(kept) and kept.startswith('{"type"') and len(kept.encode()) <= 100)
        self.assertEqual(sorted(p.name for p in (self.root / "tail").iterdir()), ["opencode.tail.txt"])

    def test_opencode_log_is_kept_beside_the_output_with_credentials_redacted(self):
        agent = self.root / "trial-agent"
        agent.mkdir()
        key = "sk-test-0123456789"
        (agent / "opencode.txt").write_text('{"type":"text","text":"done"}\n')
        (agent / "opencode-server.log").write_text(f'level=INFO message="shutdown started"\nlevel=ERROR auth={key}\n')
        secrets = benchmark.secret_values({"INSIGHT_HARBOR_MODEL_API_KEY": key, "SHORT_TOKEN": "abc", "PATH": "/usr/bin:/bin"})
        self.assertEqual(secrets, [key])
        written = benchmark.keep_agent_output(agent, self.root / "kept", secrets=secrets)
        self.assertEqual([p.name for p in written], ["opencode.txt", "opencode-server.log"])
        log = (self.root / "kept" / "opencode-server.log").read_text()
        self.assertNotIn(key, log)
        self.assertIn("auth=[REDACTED]", log)

    def test_receive_accepts_only_the_agent_output_files(self):
        version = benchmark.import_dataset(self.task, self.store)["datasetVersion"]
        for case, name, accepted in (("output", "opencode.txt", True), ("tail", "opencode.tail.txt", True),
                                     ("log", "opencode-server.log", True), ("log-tail", "opencode-server.tail.log", True),
                                     ("other", "secrets.env", False)):
            with self.subTest(case=case):
                request = benchmark.dispatch(self.store, version, "task-a", "opencode", "model",
                                             self.root / "outbox", run_id=case)
                client = self.root / case
                submission = client / "submission"
                (submission / "agent").mkdir(parents=True)
                (submission / "agent" / name).write_text('{"type":"step_start"}\n')
                trial = {"id": "trial-a", "task_name": "task-a", "finished_at": "finished",
                         "verifier_result": {"rewards": {"reward": 1}},
                         "agent_execution": {"finished_at": "finished"},
                         "config": {"agent": {"name": "opencode", "model_name": "model"}}}
                benchmark.write_json(submission / "result.json", trial)
                receipt = {**request, "trialId": trial["id"], "submissionHash": benchmark.tree_digest(submission)}
                benchmark.write_json(client / "run.json", receipt)
                if accepted:
                    self.assertEqual(benchmark.receive(self.store, case, client)["rewards"], {"reward": 1})
                    self.assertTrue((self.store / "runs" / case / "received/submission/agent" / name).is_file())
                else:
                    with self.assertRaisesRegex(ValueError, "Unexpected agent output file"):
                        benchmark.receive(self.store, case, client)

    def test_task_identifiers_reject_traversal_and_extra_segments(self):
        for name in ("../task", "org/../task", "org/..", "/task", "org//task", "org/task/extra", "org/", "org\\task"):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "Invalid Task"):
                benchmark.task_directory(name)

    def test_changed_snapshot_and_linked_files_are_rejected(self):
        version = benchmark.import_dataset(self.task, self.store)["datasetVersion"]
        (self.store / "datasets" / version / "task-a/tests/test.sh").write_text("changed")
        with self.assertRaisesRegex(ValueError, "differ"):
            benchmark.task_path(self.store, version, "task-a")
        (self.task / "tests/link").symlink_to(self.root)
        with self.assertRaisesRegex(ValueError, "Unsupported file"):
            benchmark.import_dataset(self.task, self.store)

    def test_xiaoo_reliability_profile_keeps_user_hooks_and_activates_bridge_in_both_configs(self):
        import xiaoo_agent

        config = self.root / "xiaoo.toml"
        manifest = Path(xiaoo_agent.__file__).parent / "reliability/xiaoo/plugin.json"
        bridge_ids = {entry["id"] for entry in json.loads(manifest.read_text())}
        plugin = self.root / "user.json"
        plugin.write_text(json.dumps([{"id": "user-hook", "command": "true"}]))
        config.write_text('[llm]\nmodel="fixture"\n[hooker]\ndefault="none"\n'
                          f'plugins=[{json.dumps(str(plugin))}]\nenabled=["user-hook"]\n'
                          f'disabled={json.dumps(sorted(bridge_ids))}\n')
        profile = self.root / "profile"
        local = {"executable": "/fixture/xiaoo", "agent": "defaultagent"}
        with patch.object(xiaoo_agent.subprocess, "run", return_value=SimpleNamespace(stdout="0.3.0")):
            xiaoo_agent.stage_xiaoo_profile(local, profile, config, reliability=True)
        for name in ("config.toml", "config-trace.toml"):
            hooks = tomllib.loads((profile / name).read_text())["hooker"]
            self.assertEqual(hooks["plugins"][:2],
                             [f"{xiaoo_agent.PROFILE_MOUNT}/hooks-0.json", xiaoo_agent.XIAOO_PLUGIN])
            self.assertTrue(bridge_ids | {"user-hook"} <= set(hooks["enabled"]))
            self.assertFalse(bridge_ids & set(hooks["disabled"]))

    def test_xiaoo_stage_profile_mounts_encrypted_secrets_and_key_together(self):
        import xiaoo_agent

        cfg_dir = self.root / "xiaoo-cfg"
        cfg_dir.mkdir()
        config = cfg_dir / "config.toml"
        config.write_text('[llm]\nprovider = "openai-compatible"\nmodel = "DeepSeek-V4-Pro"\n')
        secrets = cfg_dir / "llm_secrets.json"
        secrets.write_bytes(b"\x01\x02encrypted")
        key = cfg_dir / ".llm_secrets.json.key"
        key.write_text("hex-key")

        profile = self.root / "profile-secrets"
        local = {"executable": "/fixture/xiaoo", "agent": "defaultagent"}
        with patch.object(xiaoo_agent.subprocess, "run", return_value=SimpleNamespace(stdout="0.3.0")):
            xiaoo_agent.stage_xiaoo_profile(local, profile, config)

        mounts = dict(local["hook_mounts"])
        self.assertEqual(mounts[str(secrets.resolve())], f"{xiaoo_agent.PROFILE_MOUNT}/llm_secrets.json")
        self.assertEqual(mounts[str(key.resolve())], f"{xiaoo_agent.PROFILE_MOUNT}/.llm_secrets.json.key")
        self.assertTrue((profile / "llm_secrets.json").is_file())
        self.assertTrue((profile / ".llm_secrets.json.key").is_file())

    def test_xiaoo_receives_the_benchmark_instruction_as_a_single_prompt_argument_and_logs_stderr(self):
        import xiaoo_agent

        executable = self.root / "xiaoo"
        executable.write_text(
            "#!/bin/sh\n"
            'echo "xiaoo diagnostic" >&2\n'
            'if [ -n "$XDG_CONFIG_HOME" ] && [ -f "$XDG_CONFIG_HOME/xiaoo/llm_secrets.json" ]; then\n'
            '    [ -f "$XDG_CONFIG_HOME/xiaoo/.llm_secrets.json.key" ] || { echo "missing .llm_secrets.json.key" >&2; exit 65; }\n'
            'fi\n'
            'for arg in "$@"; do\n'
            '    case "$arg" in --prompt=*) printf "%s" "${arg#--prompt=}"; exit 0;; esac\n'
            "done\nexit 64\n"
        )
        executable.chmod(0o755)
        profile = self.root / "mounted profile"
        profile.mkdir()
        (profile / "inventory.json").write_text("{}")
        (profile / "config.toml").write_text("[llm]\n")
        (profile / "llm_secrets.json").write_text('{"k":"v"}')
        (profile / ".llm_secrets.json.key").write_text("secret-key")
        environment = SimpleNamespace(task_env_config=SimpleNamespace(workdir=str(self.task)))
        instruction = '--题目\n保留 "引号"、\'单引号\'、$HOME 和 `printf expanded`。\n\n'

        async def exec_as_agent(environment, *, command, env=None, cwd=None):
            result = subprocess.run(
                ["/bin/sh", "-c", command], cwd=cwd, env={**os.environ, **(env or {})},
                capture_output=True, text=True,
            )
            return SimpleNamespace(return_code=result.returncode, stdout=result.stdout)

        with (
            patch.object(xiaoo_agent, "EXECUTABLE", str(executable)),
            patch.object(xiaoo_agent, "PROFILE_MOUNT", str(profile)),
            patch.dict(os.environ, {
                "PATH": f"{self.root}{os.pathsep}{os.environ['PATH']}",
                "INSIGHT_HARBOR_MODEL_CONFIG": "{}",
            }),
        ):
            for source in (None, "client-installation"):
                with self.subTest(binary_source=source):
                    logs = self.root / str(source)
                    logs.mkdir()
                    agent = xiaoo_agent.XiaoO(
                        logs_dir=logs, environment_logs_dir=logs, model_name="openai-compatible/test",
                        native_agent="defaultagent", binary_source=source, version="0.1.0",
                    )
                    agent._collector_ready = False
                    agent.exec_as_agent = exec_as_agent
                    asyncio.run(agent.run(instruction, environment, None))
                    self.assertEqual((logs / "xiaoo.jsonl").read_text(encoding="utf-8"), instruction)
                    if source:
                        self.assertEqual((logs / "xiaoo-stderr.log").read_text(encoding="utf-8"), "xiaoo diagnostic\n")
                        self.assertTrue((logs / "xiaoo-runtime.json").is_file())
                        self.assertTrue((logs.parent / "artifacts/xiaoo-response.json").is_file())

    def test_extract_task_archive_rejects_outside_paths_and_symlinks(self):
        for filename, contents, attr, reason in [
            ("../outside", b"abc", 0o100644 << 16, "archive path"),
            ("linked", b"target", 0o120777 << 16, "Linked Harbor Task"),
        ]:
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
                info = zipfile.ZipInfo(filename)
                info.external_attr = attr
                archive.writestr(info, contents)
            buffer.seek(0)
            with zipfile.ZipFile(buffer) as archive:
                with self.assertRaisesRegex(ValueError, reason):
                    benchmark.extract_task_archive(archive, self.root / "restore")
        self.assertFalse((self.root / "outside").exists())
