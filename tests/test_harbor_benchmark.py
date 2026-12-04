"""Boundary checks for the Harbor Benchmark command-line protocol."""
import asyncio
import io
import base64
from contextlib import redirect_stderr
import hashlib
from importlib.util import find_spec
import json
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
import tarfile
import tomllib
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from services.harbor.swe_raw import sitecustomize

from services.harbor import benchmark, harness_cache, opencode_profile



class HarborBenchmarkTest(unittest.TestCase):
    @unittest.skipUnless(find_spec("harbor"), "requires the Harbor runtime")
    def test_jiuwen_batch_preflight_defers_runtime_options_until_plugin_prepares_mounts(self):
        from harbor.agents.factory import AgentFactory
        from harbor.models.trial.config import AgentConfig

        with patch.object(sys, "path", [str(Path(benchmark.__file__).parent), *sys.path]):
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
                    benchmark.dispatch_job_bundle(self.store, cases[:1], output)
                with patch.object(benchmark.subprocess, "run") as cli:
                    with self.assertRaisesRegex(ValueError, "archive differs from the frozen Case selection"):
                        benchmark.run_dataset_job(plan)
                    cli.assert_not_called()
                with archive.open("wb") as output:
                    benchmark.dispatch_job_bundle(self.store, cases, output)

                def run(command, **kwargs):
                    self.assertEqual(command[:5], ["harbor", "run", "-n", "4", "-c"])
                    self.assertFalse({"-d", "--dataset", "-i"} & set(command))
                    config = benchmark.read_json(Path(command[command.index("-c") + 1]))
                    tasks = [Path(task["path"]) for task in config["tasks"]]
                    self.assertEqual([task.name for task in tasks], [benchmark.task_directory(name) for name in names[:2]])
                    self.assertEqual([benchmark.tree_digest(task) for task in tasks], [case["publicHash"] for case in cases])
                    self.assertEqual(tomllib.loads((tasks[1] / "task.toml").read_text())["agent"]["timeout_sec"], 31)
                    self.assertEqual(config["agent_timeout_multiplier"], 1)
                    self.assertEqual(config.get("agents"), None if override is None else [
                        {"name": "oracle", "model_name": "demo/model", "override_timeout_sec": override}])
                    self.assertEqual("-a" in command, override is None)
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
            benchmark.dispatch_bundle(self.store, version, "task-a", "oracle", "model/id",
                                      "case-run", public_hash=spec["publicHash"])

    def test_job_reuses_open_code_mounts_and_checks_each_image_once(self):
        work = self.root / "open-code-job"
        work.mkdir()
        descriptor = work / "opencode.json"
        benchmark.write_json(descriptor, {"agent": "build"})
        request = {"agent": "opencode-host.build", "model": "demo/model"}
        settings = {"env": {}, "dataset": {"githubRawTemplate": "https://example.test/{path}"}}
        job = benchmark.HarborJobPreparation(work, settings)
        images = {"demo/amd64": "linux/amd64", "demo/arm64": "linux/arm64"}

        def mount(cache, task, local, profile, *, image_platform):
            return ["--mounts", json.dumps([harness_cache.read_only_mount(profile, "/profile")]),
                    "--ak", f"runtimePlatform={image_platform}"]

        results = []
        with (
            patch.dict(os.environ, {"DOCKER_HOST": "unix:///docker"}, clear=True),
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
        job = benchmark.HarborJobPreparation(work, {"env": {}, "dataset": {}})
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
        with patch.object(sys, "path", [str(Path(benchmark.__file__).parent), *sys.path]):
            import xiaoo_agent

        work = self.root / "xiaoo-job"
        work.mkdir()
        descriptor = work / "xiaoo.json"
        benchmark.write_json(descriptor, {"agent": "defaultagent", "executable": "/client/xiaoo"})
        request = {"agent": "xiaoo", "model": "demo/model"}
        job = benchmark.HarborJobPreparation(work, {"env": {}, "dataset": {}})

        def stage(local, *_, **_options):
            local.update(version="0.3.0", hook_mounts=[("/client/assets", "/assets")])

        with (
            patch.object(job.docker, "platform", side_effect=["linux/amd64", "linux/amd64", "linux/arm64"]),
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
        job = benchmark.HarborJobPreparation(work, {"env": {}, "dataset": {}})
        request = {"agent": "jiuwenswarm", "model": "demo/model"}
        installation = ("0.2.9", work, "3.12", None, [])

        with (
            patch.object(job.docker, "platform", return_value="linux/amd64"),
            patch.object(benchmark, "jiuwen_installation", return_value=installation) as discover,
            patch.object(benchmark, "mounted_jiuwen_arguments", return_value=["--ak", "version=0.2.9"]) as build,
        ):
            for index, image in enumerate(("demo/common", "demo/common", "demo/other")):
                task = work / f"task-{index}"
                task.mkdir()
                (task / "task.toml").write_text(f'[environment]\ndocker_image = "{image}"\n')
                benchmark.prepare_task_runtime(request, task, task, work, job=job)
        discover.assert_called_once()
        self.assertEqual([call.args[1].name for call in build.call_args_list], ["task-0", "task-2"])
        self.assertTrue(all(call.args[2] == work / "jiuwen-profile" for call in build.call_args_list))
        self.assertTrue(all(call.kwargs["shared_profile"] for call in build.call_args_list))

    def test_hub_tasks_with_same_leaf_keep_distinct_identities(self):
        (self.task / "task.toml").write_text('[task]\nname="org/task-a"\n[metadata.insight.metrics.reward]\nlabel="Pass"\nformat="boolean"\ntrueValue=1\nfalseValue=0\n[verifier]\nenvironment_mode="separate"\n')
        other = self.task.parent / "other"
        shutil.copytree(self.task, other)
        (other / "task.toml").write_text('[task]\nname="other/task-a"\n[verifier]\nenvironment_mode="separate"\n')
        imported = benchmark.import_dataset(self.task.parent, self.store)
        version = imported["datasetVersion"]
        org_case = next(c for c in imported["cases"] if c["taskId"] == "org/task-a")
        self.assertEqual(org_case["metricDefinitions"]["reward"]["label"], "Pass")
        self.assertEqual(imported, benchmark.import_dataset(self.store / "datasets" / version, self.store))
        self.assertEqual({c["taskId"] for c in imported["cases"]}, {"org/task-a", "other/task-a"})
        for name in ("org/task-a", "other/task-a"):
            task = benchmark.task_path(self.store, version, name)
            self.assertEqual(tomllib.loads((task / "task.toml").read_text())["task"]["name"], name)
            bundle = benchmark.dispatch_bundle(self.store, version, name, "opencode", "model", name.split("/")[0])
            request_dir = self.root / name.split("/")[0]
            benchmark.restore_archive(base64.b64decode(bundle["bundle"]), request_dir, 8 * 1024 * 1024)
            request, public = benchmark.checked_answer_request(request_dir)
            self.assertEqual(request["taskId"], name)
            self.assertEqual(tomllib.loads((public / "task.toml").read_text())["task"]["name"], name)
        shutil.copytree(self.task, self.task.parent / "duplicate")
        with self.assertRaisesRegex(ValueError, "Duplicate Task"):
            benchmark.import_dataset(self.task.parent, self.store)

    def test_qualified_task_receipts_match_client_trial(self):
        for org in ("alpha", "beta"):
            task = self.task.parent / org
            shutil.copytree(self.task, task)
            (task / "task.toml").write_text(f'[task]\nname="{org}/same-task"\n[verifier]\nenvironment_mode="separate"\n')
        imported = benchmark.import_dataset(self.task.parent, self.store)
        for org in ("alpha", "beta"):
            name = f"{org}/same-task"
            request = benchmark.dispatch(self.store, imported["datasetVersion"], name, "opencode", "model", self.root / "outbox")
            client = self.root / org
            submission = client / "submission"
            artifacts = submission / "artifacts"
            artifacts.mkdir(parents=True)
            (artifacts / "answer").write_text(org)
            (artifacts / "manifest.json").write_text(json.dumps([
                {"status": "ok", "source": "/answer", "destination": "artifacts/answer"}
            ]))
            trial = {"id": f"{org}-trial", "task_name": name, "finished_at": "finished",
                     "verifier_result": {"rewards": {"reward": 0}},
            "agent_execution": {"finished_at": "finished"},
                     "config": {"agent": {"name": "opencode", "model_name": "model"}}}
            (submission / "result.json").write_text(json.dumps(trial))
            receipt = {**request, "trialId": trial["id"], "submissionHash": benchmark.tree_digest(submission)}
            (client / "run.json").write_text(json.dumps({**receipt, "taskId": "wrong/same-task"}))
            with self.assertRaisesRegex(ValueError, "does not match"):
                benchmark.receive(self.store, request["runId"], client)
            (client / "run.json").write_text(json.dumps(receipt))
            benchmark.receive(self.store, request["runId"], client)

            self.assertEqual(benchmark.receive(self.store, request["runId"], client)["rewards"], {"reward": 0})

    def test_verified_zero_distinguishes_dependency_timeout_from_scored_failure(self):
        version = benchmark.import_dataset(self.task, self.store)["datasetVersion"]
        key = "swe-bench/swe-bench-verified"
        log = (
            "============================== 60 passed in 0.18s ==============================\n"
            "error: Failed to unzip wheel: pyarrow-26.0.1-cp311-cp311-manylinux_2_28_x86_64.whl\n"
            "  Caused by: an upstream reader returned an error\n"
            "  Caused by: operation timed out\n"
        )
        for case, dataset, output, report, failed in (
            ("timeout", key, log, None, True),
            ("unresolved", key, "SWEBench results starts here\nFAILED\nSWEBench results ends here\n",
             {"task-a": {"resolved": False}}, False),
            ("completed", key, log, {"task-a": {"resolved": False}}, False),
            ("other-dataset", "swe-bench/swe-bench-lite", log, None, False),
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
                if failed:
                    self.assertNotIn("rewards", result)
                    self.assertEqual(result["failure"]["code"], "VERIFIER_DEPENDENCY_TIMEOUT")
                    self.assertIn("pyarrow-26.0.1", result["failure"]["message"])
                else:
                    self.assertNotIn("failure", result)
                    self.assertEqual(result["rewards"], {"reward": 0})
                self.assertTrue((self.store / "runs" / case / "received/submission/verifier/test-stdout.txt").is_file())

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

    def test_submission_cannot_replace_another_run(self):
        version = benchmark.import_dataset(self.task, self.store)["datasetVersion"]
        request = benchmark.dispatch(self.store, version, "task-a", "opencode", "model", self.root / "outbox")
        client = self.root / "client"
        client.mkdir()
        (client / "run.json").write_text(json.dumps({**request, "runId": "wrong"}))
        with self.assertRaisesRegex(ValueError, "does not match"):
            benchmark.receive(self.store, request["runId"], client)

    def test_repeated_receipt_preserves_original_submission(self):
        version = benchmark.import_dataset(self.task, self.store)["datasetVersion"]
        request = benchmark.dispatch(self.store, version, "task-a", "opencode", "model", self.root / "outbox")
        client = self.root / "client"
        submission = client / "submission"
        artifacts = submission / "artifacts"
        artifacts.mkdir(parents=True)
        trial = {
            "id": "trial-a", "task_name": "task-a", "finished_at": "finished",
            "verifier_result": {"rewards": {"reward": 0}},
            "agent_execution": {"finished_at": "finished"},
            "config": {"agent": {"name": "opencode", "model_name": "model"}},
        }
        (submission / "result.json").write_text(json.dumps(trial))
        manifest = [{"status": "ok", "source": "/answer", "destination": "artifacts/answer"}]
        (artifacts / "manifest.json").write_text(json.dumps(manifest))
        patch = artifacts / "answer"
        patch.write_text("original")

        def receipt():
            data = {**request, "trialId": trial["id"], "submissionHash": benchmark.tree_digest(submission)}
            (client / "run.json").write_text(json.dumps(data))
            return benchmark.receive(self.store, request["runId"], client)

        original = receipt()
        self.assertEqual(receipt(), original)
        patch.write_text("replacement")
        with self.assertRaisesRegex(ValueError, "already received"):
            receipt()
        saved = self.store / "runs" / request["runId"] / "received/submission"
        self.assertEqual(benchmark.tree_digest(saved), original["submissionHash"])

    def test_changed_snapshot_and_linked_files_are_rejected(self):
        version = benchmark.import_dataset(self.task, self.store)["datasetVersion"]
        (self.store / "datasets" / version / "task-a/tests/test.sh").write_text("changed")
        with self.assertRaisesRegex(ValueError, "differ"):
            benchmark.task_path(self.store, version, "task-a")
        (self.task / "tests/link").symlink_to(self.root)
        with self.assertRaisesRegex(ValueError, "Unsupported file"):
            benchmark.import_dataset(self.task, self.store)

    def test_repeat_dispatch_freezes_the_request_and_archive(self):
        version = benchmark.import_dataset(self.task, self.store)["datasetVersion"]
        args = (self.store, version, "task-a", "opencode", "model", "run-1")
        first = benchmark.dispatch_bundle(*args)
        os.utime(self.store / "datasets" / version / "task-a" / "instruction.md", (1000000000, 1000000000))
        self.assertEqual(benchmark.dispatch_bundle(*args), first)
        self.assertEqual(benchmark.dispatch_bundle(*args, hub="swe-bench/swe-bench-verified"), first)
        with self.assertRaisesRegex(ValueError, "already assigned"):
            benchmark.dispatch_bundle(self.store, version, "task-a", "codex", "model", "run-1")

    def test_transfer_preserves_empty_harbor_artifact_directories(self):
        submission = self.root / "submission"
        (submission / "artifacts/logs/artifacts").mkdir(parents=True)
        script = submission / "tests.sh"
        script.write_text("exit 0")
        script.chmod(0o755)
        payload = benchmark.archive_tree(submission, 4096)
        restored = self.root / "restored"
        benchmark.restore_archive(payload, restored, 4096, preserve_modes=True)
        self.assertEqual((restored / "tests.sh").stat().st_mode & 0o777, 0o755)
        self.assertTrue((restored / "artifacts/logs/artifacts").is_dir())

    @unittest.skipUnless(os.name == "posix", "requires a POSIX client")
    def test_preparation_reuses_verified_harness_across_tasks_without_changing_their_contents(self):
        buffer = io.BytesIO()
        binary = b"test claude executable"
        with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
            member = tarfile.TarInfo("package/claude")
            member.size = len(binary)
            tar.addfile(member, io.BytesIO(binary))
        payload = buffer.getvalue()
        digest = base64.b64encode(hashlib.sha512(payload).digest()).decode()
        cache = self.root / "cache"
        other_task = self.task.with_name("task-b")
        (other_task / "tests").mkdir(parents=True)
        (other_task / "tests/test.sh").write_text("another verifier")
        (other_task / "instruction.md").write_text("another public question")
        (other_task / "task.toml").write_bytes((self.task / "task.toml").read_bytes())
        version = benchmark.import_dataset(self.task.parent, self.store)["datasetVersion"]
        with (
            patch.object(harness_cache, "docker_platform", return_value="linux/amd64"),
            patch.dict(harness_cache.CLAUDE_PACKAGES, {"amd64": ("x64", digest)}),
            patch.object(harness_cache, "urlopen", return_value=io.BytesIO(payload)) as fetch,
        ):
            for run_id, task in (("run-1", "task-a"), ("run-2", "task-b")):
                bundle = benchmark.dispatch_bundle(self.store, version, task, "claude-code", "model", run_id)
                work = self.root / run_id
                work.mkdir()
                archive = work / "task.zip"
                archive.write_bytes(base64.b64decode(bundle["bundle"]))
                benchmark.prepare_answer_bundle(archive, work, run_id, cache)
                _, public = benchmark.checked_answer_request(work / "request")
                self.assertFalse((public / "harness.json").exists())
                args = benchmark.read_json(work / "harness.json")
                mount = json.loads(args[1])[0]
                self.assertEqual(args[0], "--mounts")
                self.assertEqual(args[-1], f"version={harness_cache.CLAUDE_VERSION}")
                self.assertTrue(mount["read_only"])
                self.assertEqual(mount["target"], "/usr/local/bin/claude")
                self.assertEqual(Path(mount["source"]).read_bytes(), binary)
                self.assertTrue(os.access(mount["source"], os.X_OK))
                self.assertEqual(harness_cache.harness_arguments(cache, public, "opencode"), [])
            fetch.assert_called_once()

    @unittest.skipUnless(os.name == "posix", "requires a POSIX client")
    def test_invalid_harness_download_does_not_publish_a_cache_entry(self):
        cache = self.root / "cache"
        with patch.object(harness_cache, "urlopen", return_value=io.BytesIO(b"corrupt")):
            with self.assertRaisesRegex(RuntimeError, "SHA-512"):
                harness_cache.cached_binary(cache, "claude-code", "arm64")
        self.assertEqual([p.name for p in cache.rglob("*") if p.is_file()], [".lock"])

    @unittest.skipUnless(os.name == "posix", "requires a POSIX client")
    def test_jiuwen_reuses_the_runtime_mount_across_different_images(self):
        cache = self.root / "harness-cache"
        second = self.task.with_name("task-b")
        second.mkdir()
        for task, image in ((self.task, "first:latest"), (second, "second:latest")):
            (task / "task.toml").write_text(f'[environment]\ndocker_image = "{image}"\n')

        def build(directory, architecture, definitions, version):
            self.assertEqual((architecture, version), ("amd64", "0.2.9"))
            runtime = directory / "runtime"
            entrypoint = runtime / "venv/bin/jiuwenswarm-process"
            entrypoint.parent.mkdir(parents=True)
            entrypoint.touch(mode=0o755)
            return runtime

        with (
            patch.object(harness_cache, "build_jiuwen_runtime", side_effect=build) as prepare,
            patch.object(harness_cache, "jiuwen_installation", return_value=("0.2.9", self.root, "3.12", None, [])),
            patch.dict(os.environ, {"JIUWENSWARM_DATA_DIR": str(self.root)}),
        ):
            for task in (self.task, second):
                args = harness_cache.mounted_jiuwen_arguments(cache, task, self.root / (task.name + "-profile"), "linux/amd64")
                runtime, profile = json.loads(args[1])
                self.assertTrue(runtime["read_only"] and profile["read_only"])
                self.assertEqual(runtime["target"], harness_cache.JIUWEN_RUNTIME)
                self.assertIn("runtime_source=linux-cache", args)
            prepare.assert_called_once()

    def test_jiuwen_compatible_client_uses_its_own_version_without_cache(self):
        prefix = self.root / "client venv"
        prefix.mkdir()
        (prefix / "pyvenv.cfg").touch()
        (self.task / "task.toml").write_text('[environment]\ndocker_image="image:test"')
        with (
            patch.object(harness_cache, "jiuwen_installation", return_value=("0.3.1", prefix, "3.12", None, ["python", "-c"])),
            patch.object(harness_cache, "matching_linux_executable", return_value=True),
            patch.object(harness_cache.subprocess, "run", return_value=SimpleNamespace(stdout=json.dumps(["/opt/python"]))),

            patch.object(harness_cache, "docker_output", return_value=json.dumps(["0.3.1", str(prefix), "3.12"])),
            patch.dict(os.environ, {"JIUWENSWARM_DATA_DIR": str(self.root)}),
            patch.object(harness_cache, "cached_jiuwen_runtime") as cache,
        ):
            args = harness_cache.mounted_jiuwen_arguments(None, self.task, self.root / "profile", "linux/amd64")
        cache.assert_not_called()
        self.assertIn("version=0.3.1", args)
        self.assertIn("runtime_source=client-installation", args)
        mounts = json.loads(args[1])
        self.assertEqual(mounts[0], harness_cache.read_only_mount(prefix, str(prefix)))
        self.assertEqual(mounts[1], harness_cache.read_only_mount("/opt/python", "/opt/python"))

    def test_runtime_archive_relocates_only_links_inside_the_mount(self):
        link = tarfile.TarInfo("runtime/venv/bin/python")
        link.type = tarfile.SYMTYPE
        link.linkname = f"{harness_cache.JIUWEN_RUNTIME}/python/bin/python3.11"
        relocated = harness_cache.runtime_tar_member(link, self.root)
        self.assertEqual(relocated.linkname, "../../python/bin/python3.11")
        link.linkname = "/usr/bin/python"
        with self.assertRaises(tarfile.AbsoluteLinkError):
            harness_cache.runtime_tar_member(link, self.root)

    def test_harbor_uses_selected_host_connection_in_command(self):
        imported = benchmark.import_dataset(self.task, self.store)
        for agent, model, base_url, api_format in [
            ("opencode-v2", "deepseek/deepseek-flash", "https://api.deepseek.example", None),
            ("opencode-v2", "team-gateway/deepseek-flash", "https://gateway.example/v1", None),
            ("xiaoo", "openai-compatible/model", "https://xiaoo.example/v1", None),
            ("jiuwenswarm", "vendor/model", "https://jiuwen.example", "anthropic_messages"),
        ]:
            with self.subTest(model=model):
                request = benchmark.dispatch(self.store, imported["datasetVersion"], "task-a", agent,
                                             model, self.root / "outbox")
                env = {
                    "INSIGHT_HARBOR_MODEL_CONFIG": json.dumps({"agent": agent, "model": model, "apiFormat": api_format}),
                    "INSIGHT_HARBOR_MODEL_BASE_URL": base_url,
                    "INSIGHT_HARBOR_MODEL_API_KEY": "fake-key",
                }
                settings = benchmark.mirror_settings({})
                harbor_cli = "/client/benchmark-runtime/bin/harbor"
                with (patch.dict(os.environ, env),
                      patch.object(benchmark, "mirror_settings", return_value=settings),
                      patch.object(benchmark.subprocess, "run") as run):
                    with self.assertRaisesRegex(ValueError, "expected one completed trial"):
                        benchmark.answer(self.root / "outbox" / request["runId"], self.root / "client",
                                         "LEGACY_MODEL_KEY", "https://legacy.example/v1", harbor_cli=harbor_cli)
                args = run.call_args.args[0]
                self.assertEqual(args[0], harbor_cli)
                self.assertEqual(run.call_args.kwargs["env"].get("PATH"), os.environ.get("PATH"))
                self.assertEqual(args[args.index("-m") + 1], model)
                self.assertEqual(args[args.index("--base-url") + 1], base_url)
                self.assertEqual(args[args.index("--api-key-name") + 1], "INSIGHT_HARBOR_MODEL_API_KEY")
                if api_format:
                    self.assertEqual(args[args.index("--api-format") + 1], api_format)
                self.assertIn("--skip-model-parsing-and-provider-mapping", args)
                self.assertNotIn("--disable-verification", args)
                self.assertNotIn("fake-key", args)

    def test_mirror_configuration_is_selected_by_dispatched_hub(self):
        hub = "swe-bench/swe-bench-verified@v1"
        imported = benchmark.import_dataset(self.task, self.store)
        request = benchmark.dispatch(self.store, imported["datasetVersion"], "task-a", "agent",
                                     "model", self.root / "outbox", hub=hub)
        with patch.dict(os.environ, {"AGENT_INSIGHT_CONFIG_DIR": str(Path(__file__).resolve().parents[1] / "config/benchmark")}):
            swe = benchmark.mirror_settings(request)
            local = benchmark.dispatch(self.store, imported["datasetVersion"], "task-a", "agent",
                                       "model", self.root / "outbox", benchmark_key=hub.split("@")[0])
            self.assertNotIn("hub", local)
            self.assertEqual(benchmark.mirror_settings(local), swe)
            other = benchmark.mirror_settings({"hub": "swe-bench/swe-bench-lite"})
        self.assertEqual(swe["env"], other["env"])
        self.assertEqual(swe["env"]["PIP_INDEX_URL"], swe["env"]["UV_DEFAULT_INDEX"])
        self.assertFalse(other["dataset"])
        args = benchmark.trial_mirror_arguments(swe, self.task, ["--mounts", '[{"target":"/agent"}]'])
        self.assertEqual(args.count("--mounts"), 1)
        first, raw = json.loads(args[1])
        self.assertEqual(first["target"], "/agent")
        self.assertTrue(raw["read_only"])
        self.assertIn("PYTHONPATH=/opt/insight-swe-raw", args)
        self.assertNotIn("--mounts", benchmark.trial_mirror_arguments(other, self.task, []))

    def test_swe_raw_mirror_keeps_credentials_on_upstream_and_distinguishes_missing_files(self):
        url = "https://raw.githubusercontent.com/org/project/" + "a" * 40 + "/requirements/dev.txt"
        template = "https://mirror.example/{owner}/{repo}/raw/{commit}/{path}"
        upstream = Mock()
        requests = SimpleNamespace(get=upstream, RequestException=OSError)
        sitecustomize.install(requests, template, self.root)
        headers = {"Authorization": "example"}
        failed = Mock(status_code=503)
        ok = Mock(status_code=200, headers={})
        missing = Mock(status_code=404)
        upstream.side_effect = [failed, failed, missing, missing, ok]
        self.assertIs(requests.get(url, headers=headers), failed)
        self.assertEqual(len(list(self.root.glob("insight-raw-failure-*"))), 1)
        self.assertIs(requests.get(url, headers=headers), missing)
        self.assertFalse(list(self.root.glob("insight-raw-failure-*")))
        self.assertIs(requests.get(url, headers=headers), ok)
        self.assertEqual(upstream.call_args.args, (url.replace("raw.githubusercontent.com/org/project", "mirror.example/org/project/raw"),))
        self.assertNotIn("headers", upstream.call_args.kwargs)
        self.assertEqual(upstream.call_args_list[1].kwargs["headers"], headers)
        self.assertEqual(upstream.call_args_list[1].kwargs["timeout"], (5, 20))

    def test_swe_amd64_image_is_prepared_from_swr_and_reused(self):
        source = "swebench/sweb.eval.x86_64.pallets_1776_flask-5014:latest"
        dockerfile = self.task / "environment/Dockerfile"
        dockerfile.parent.mkdir(exist_ok=True)
        dockerfile.write_text(f"FROM {source} AS base\nRUN echo keep-layer\n")
        repositories = ["swr.test/images-a", "swr.test/images-b"]
        candidate = repositories[1] + ":pallets__flask-5014"
        with (patch.dict(os.environ, {"DOCKER_HOST": "unix:///docker"}, clear=True),
              patch.object(benchmark, "docker_output", side_effect=["", "", "pulled", "linux/amd64 sha256:mirror"]) as docker,
              patch.object(benchmark.subprocess, "run") as tag):
            self.assertEqual(benchmark.prepare_swe_base(self.task, repositories), "linux/amd64")
            self.assertEqual(docker.call_args_list[2].args[-1], candidate)
            tag.assert_called_once_with(["docker", "tag", "sha256:mirror", source], check=True, timeout=10)
        self.assertEqual(dockerfile.read_text(), f"FROM {source} AS base\nRUN echo keep-layer\n")
        (self.task / "task.toml").write_text(f'[environment]\ndocker_image = "{source}"\n')
        with (patch.dict(os.environ, {"DOCKER_HOST": "unix:///docker"}, clear=True),
              patch.object(benchmark, "docker_output", return_value="linux/amd64 sha256:cached") as docker):
            self.assertEqual(benchmark.prepare_swe_base(self.task, repositories), "linux/amd64")
            docker.assert_called_once()

    def test_xiaoo_reads_only_the_selected_host_model(self):
        config = self.root / "config.toml"
        config.write_text('[llm]\nprovider="openai-compatible"\nmodel="my-model"\n'
                          'api_base="https://xiaoo.example/v1"\napi_key_env="TEST_XIAOO_MODEL_KEY"\n')
        with patch.dict(os.environ, {"XIAOO_CONFIG": str(config), "TEST_XIAOO_MODEL_KEY": "fixture-key"}):
            model, _ = benchmark.xiaoo_model_config()
            self.assertEqual(model, "openai-compatible/my-model")
            connection = benchmark.xiaoo_host_model_env(model)
            self.assertEqual(connection["INSIGHT_HARBOR_MODEL_BASE_URL"], "https://xiaoo.example/v1")
            self.assertEqual(connection["INSIGHT_HARBOR_MODEL_API_KEY"], "fixture-key")
            self.assertEqual(benchmark.xiaoo_host_model_env(model, mounted_store=True)["INSIGHT_HARBOR_MODEL_API_KEY"], "")
            with self.assertRaisesRegex(ValueError, "已变更"):
                benchmark.xiaoo_host_model_env("openai-compatible/other-model")

    def test_opencode_v2_receipt_requires_the_dispatched_model_and_bundled_adapter(self):
        request = {"agent": "opencode-v2", "model": "openai/gpt-4o-mini"}
        agent = {"name": "opencode_v2:OpenCodeV2", "model_name": request["model"]}
        result = {"config": {"agent": agent}, "agent_info": {"name": "opencode-v2"}}
        self.assertTrue(benchmark.matches_agent(result, request))
        self.assertFalse(benchmark.matches_agent(result, {**request, "agent": "opencode"}))
        self.assertFalse(benchmark.matches_agent(result, {**request, "model": "wrong/model"}))
        agent.update(name=None, import_path="opencode_v2:OpenCodeV2")
        self.assertTrue(benchmark.matches_agent(result, request))
        agent["import_path"] = "foreign:OtherAgent"
        self.assertFalse(benchmark.matches_agent(result, request))

    @unittest.skipUnless(os.name == "posix", "requires a POSIX client")
    def test_opencode_v2_mount_is_distinct_from_the_legacy_opencode_path(self):
        with (
            patch.object(harness_cache, "docker_platform", return_value="linux/arm64/v8"),
            patch.object(harness_cache, "cached_binary", return_value=self.root / "opencode") as lookup,
        ):
            args = harness_cache.harness_arguments(self.root, self.task, "opencode-v2")
            lookup.assert_called_once_with(self.root.resolve(), "opencode-v2", "arm64")
            mount = json.loads(args[1])[0]
            self.assertEqual(mount["target"], "/usr/local/bin/opencode")
            self.assertTrue(mount["read_only"])
            self.assertEqual(args[-1], "version=2.2.0")
            self.assertEqual(harness_cache.harness_arguments(self.root, self.task, "opencode"), [])

    @unittest.skipUnless(os.name == "posix", "requires a POSIX client")
    def test_mounted_opencode_reuses_compatible_installation_and_preserves_requested_version(self):
        executable = self.root / "opencode"
        executable.write_bytes(b"\x7fELF\x02\x01" + bytes(12) + (183).to_bytes(2, "little"))
        executable.chmod(0o755)
        profile = self.root / "profile"
        profile.mkdir()
        local = {"version": "2.3.1", "executable": str(executable)}
        with (
            patch.object(harness_cache, "docker_platform", return_value="linux/arm64/v8"),
            patch.object(harness_cache.platform, "system", return_value="Linux") as host,
            patch.object(harness_cache, "cached_binary", return_value=self.root / "linux-opencode") as lookup,
        ):
            args = harness_cache.mounted_opencode_arguments(self.root, self.task, local, profile)
            lookup.assert_not_called()
            mounts = json.loads(args[1])
            self.assertEqual(mounts[0]["source"], str(executable.resolve()))
            self.assertEqual(mounts[1]["source"], str(profile.resolve()))
            self.assertTrue(all(mount["read_only"] for mount in mounts))
            self.assertIn("version=2.3.1", args)
            host.return_value = "Darwin"
            args = harness_cache.mounted_opencode_arguments(self.root, self.task, local, profile)
            lookup.assert_called_once_with(self.root.resolve(), "opencode-v2", "arm64", "2.3.1")
            self.assertIn("binary_source=linux-release", args)

    def test_mounted_xiaoo_uses_the_client_binary_or_the_same_verified_release(self):
        executable = self.root / "xiaoo"
        executable.write_bytes(b"\x7fELF\x02\x01" + bytes(12) + (62).to_bytes(2, "little"))
        executable.chmod(0o755)
        profile = self.root / "profile"
        profile.mkdir()
        local = {"version": "0.1.0", "agent": "defaultagent", "executable": str(executable)}
        with (
            patch.object(harness_cache.platform, "system", return_value="Linux") as host,
            patch.object(harness_cache, "cached_binary", return_value=executable) as lookup,
        ):
            args = harness_cache.mounted_xiaoo_arguments(self.root, self.task, local, profile,
                                                        image_platform="linux/amd64")
            lookup.assert_not_called()
            self.assertEqual(json.loads(args[1])[0]["source"], str(executable.resolve()))
            self.assertTrue(all(mount["read_only"] for mount in json.loads(args[1])))
            self.assertIn("version=0.1.0", args)
            self.assertIn("native_agent=defaultagent", args)
            self.assertIn("binary_source=client-installation", args)
            host.return_value = "Darwin"
            with self.assertRaisesRegex(ValueError, "0.1.0 Linux/amd64"):
                harness_cache.mounted_xiaoo_arguments(self.root, self.task, local, profile,
                                                     image_platform="linux/amd64")
            lookup.assert_not_called()
            local["version"] = "0.3.0"
            args = harness_cache.mounted_xiaoo_arguments(self.root, self.task, local, profile,
                                                        image_platform="linux/amd64")
            lookup.assert_called_once_with(self.root.resolve(), "xiaoo", "amd64")
            self.assertIn("version=0.3.0", args)
            self.assertIn("binary_source=linux-release", args)

    def test_xiaoo_mounts_enabled_packages_and_only_reads_the_requested_command(self):
        with patch.object(sys, "path", [str(Path(benchmark.__file__).parent), *sys.path]):
            import xiaoo_agent

        home = self.root / "client-home"
        package = self.root.resolve() / "installed plugin"
        package.mkdir()
        hook = package / "event hook.py"
        hook.write_text("from shared import handle")
        (package / "shared.py").write_text("def handle(): pass")
        (package / ".env").write_text("private")
        (package / "plugin.json").write_text(json.dumps([
            {"id": "active", "command": 'python3 "event hook.py"'},
            {"id": "disabled", "command": "node missing.js"},
        ]))
        template = package / "doc.md"
        template.write_text("---\ndescription: description only\n---\nUse the tool.")
        commands = home / ".xiaoo/commands"
        commands.mkdir(parents=True)
        (commands / "example.md").symlink_to(template)
        (commands / "broken.md").symlink_to(package / "absent.md")
        (home / ".xiaoo/example").symlink_to(package)
        config = self.root / "config.toml"
        store = config.with_name("llm_secrets.json")
        store.write_bytes(b"test vault")
        config.write_text('[llm]\nmodel="fixture"\napi_key_env="XIAOO_FIXTURE_KEY"\n[vault]\nuse_sdf=false\n[hooker]\nplugins=["~/.xiaoo/example/plugin.json"]\n'
                          'disabled=["disabled"]\n[[agents.list]]\nid="main"\nworkspace="/on-host"\n')
        local = {"executable": "/fixture/xiaoo", "agent": "defaultagent"}
        profile = self.root / "profile"
        with patch.dict(os.environ, {"HOME": str(home)}), patch.object(
            xiaoo_agent.subprocess, "run", return_value=SimpleNamespace(stdout="0.1.0")
        ):
            xiaoo_agent.stage_xiaoo_profile(local, profile, config, "/Example arguments")
            self.assertIsNone(xiaoo_agent.stage_command("/unregistered input", profile))
            with self.assertRaisesRegex(ValueError, "/broken"):
                xiaoo_agent.stage_command("/broken input", profile)
        inventory = json.loads((profile / "inventory.json").read_text())
        mounted = dict(local["hook_mounts"])
        self.assertEqual(mounted[str(store.resolve())], f"{xiaoo_agent.PROFILE_MOUNT}/llm_secrets.json")
        self.assertEqual((profile / store.name).read_bytes(), b"")
        for staged in ("config.toml", "config-trace.toml"):
            staged_config = tomllib.loads((profile / staged).read_text())
            self.assertEqual(staged_config["llm"]["api_key_env"], "XIAOO_FIXTURE_KEY")
            self.assertEqual(staged_config["vault"], {"use_sdf": False})
        self.assertNotIn(str(package / ".env"), mounted)
        self.assertIn(str(package / "shared.py"), mounted)
        self.assertEqual(inventory["homeLinks"]["example"], str(Path(mounted[str(hook)]).parent))
        self.assertEqual(inventory["hookRuntimes"], {"python3": ["active"]})
        self.assertEqual(inventory["command"], "example")
        self.assertEqual((profile / "command-body.txt").read_text(), "Use the tool.")
        self.assertEqual(tomllib.loads((profile / "config.toml").read_text())["agents"]["list"][0]["workspace"], ".")
        self.assertEqual(json.loads((profile / "hooks-0.json").read_text())[0]["command"],
                         "python3 '" + mounted[str(hook)] + "'")

    def test_xiaoo_reliability_profile_keeps_user_hooks_and_activates_bridge_in_both_configs(self):
        with patch.object(sys, "path", [str(Path(benchmark.__file__).parent), *sys.path]):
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

    def test_xiaoo_receives_the_benchmark_instruction_as_a_single_prompt_argument(self):
        with patch.object(sys, "path", [str(Path(benchmark.__file__).parent), *sys.path]):
            import xiaoo_agent

        executable = self.root / "xiaoo"
        executable.write_text(
            "#!/bin/sh\n"
            'for arg in "$@"; do\n'
            '    case "$arg" in --prompt=*) printf "%s" "${arg#--prompt=}"; exit 0;; esac\n'
            "done\nexit 64\n"
        )
        executable.chmod(0o755)
        profile = self.root / "mounted profile"
        profile.mkdir()
        (profile / "inventory.json").write_text("{}")
        (profile / "config.toml").write_text("[llm]\n")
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
                        self.assertTrue((logs.parent / "artifacts/xiaoo-response.json").is_file())
                        (profile / "inventory.json").write_text('{"command":"doc"}')
                        (profile / "command-body.txt").write_text("Template $HOME")
                        asyncio.run(agent.run("/DOC 你好 '$HOME'", environment, None))
                        self.assertEqual((logs / "xiaoo.jsonl").read_text(), "Template $HOME\n\n你好 '$HOME'")

                        events = [
                            {"type": "session_start", "data": {"session_id": "fixture"}},
                            {"type": "response", "data": {"raw_reply": "Fixed the empty name check."}},
                        ]
                        executable.write_text("#!/bin/sh\ncat <<'EVENTS'\n" +
                                              "\n".join(json.dumps(event) for event in events) + "\nEVENTS\n")
                        response = logs.parent / "artifacts/xiaoo-response.json"
                        response.unlink()
                        asyncio.run(agent.run("/doc verify", environment, None))
                        self.assertEqual(json.loads(response.read_text()), events[-1])

    def test_opencode_profile_stages_local_extensions_without_sharing_trial_state(self):
        sources = self.root / "configuration"
        plugin = sources / "user-plugin"
        plugin.mkdir(parents=True)
        (plugin / "index.ts").write_text("export default {}")
        (plugin / ".env").write_text("private")
        (sources / "mcp.py").write_text("print('test fixture')")
        for name in ("alpha", "beta"):
            destination = self.root / name
            opencode_profile.stage_opencode_profile({"profile": {
                "settings": {"mcp": {"servers": {"example": {
                    "type": "local", "command": ["python3", "./mcp.py"],
                }}}},
                "plugins": [str(plugin)], "directories": [], "mcpOrigins": {"example": str(sources)},
                "cwd": str(sources),
            }}, destination)
            settings = json.loads((destination / "settings.json").read_text())
            prefix = opencode_profile.PROFILE_MOUNT
            self.assertEqual(settings["plugins"][0], prefix + "/assets/0/user-plugin")
            self.assertEqual(settings["mcp"]["servers"]["example"]["command"], ["python3", prefix + "/assets/1/mcp.py"])
            self.assertTrue((destination / "assets/0/user-plugin/index.ts").is_file())
            self.assertFalse((destination / "assets/0/user-plugin/.env").exists())
        self.assertNotEqual((self.root / "alpha/assets/1/mcp.py").stat().st_ino,
                            (self.root / "beta/assets/1/mcp.py").stat().st_ino)

    def test_mounted_opencode_materializes_safe_command_links_and_checks_the_dispatched_command(self):
        config = self.root / "configuration"
        commands = config / "commands"
        commands.mkdir(parents=True)
        content = config / "extension" / "release.md"
        content.parent.mkdir()
        content.write_text("Release $ARGUMENTS")
        (commands / "release-alias.md").symlink_to(content)
        (commands / "ext:missing.md").symlink_to("../extension/absent.md")
        outside = self.root / "outside.md"
        outside.write_text("must stay outside the sandbox")
        (commands / "outside.md").symlink_to(outside)
        descriptor = self.root / "opencode.json"
        descriptor.write_text(json.dumps({"agent": "build", "profile": {
            "settings": {}, "plugins": [], "directories": [str(config)], "cwd": str(config),
        }}))

        for run, instruction, selected, failure in [
            ("plain", "SWE-bench task without commands", None, None),
            ("valid", "/release-alias example", "/release-alias", None),
            ("missing", "/ext:missing example", "/ext:missing", "OpenCode 命令 /ext:missing 无法使用：目标文件不存在"),
            ("outside", "/outside example", "/outside", "OpenCode 命令 /outside 无法使用：目标文件超出 OpenCode 配置目录"),
        ]:
            with self.subTest(run=run):
                (self.task / "instruction.md").write_text(instruction)
                version = benchmark.import_dataset(self.task, self.store)["datasetVersion"]
                bundle = benchmark.dispatch_bundle(self.store, version, "task-a", "opencode-host.build", "fixture/model", run)
                self.assertEqual(bundle.get("opencodeCommand"), selected)
                archive = self.root / f"{run}.zip"
                archive.write_bytes(base64.b64decode(bundle["bundle"]))
                work = self.root / run
                work.mkdir()
                warnings = io.StringIO()
                with redirect_stderr(warnings), patch.object(benchmark, "mounted_opencode_arguments", return_value=[]) as mount:
                    if failure:
                        with self.assertRaisesRegex(ValueError, failure):
                            benchmark.prepare_answer_bundle(archive, work, run, self.root / "cache", descriptor)
                        mount.assert_not_called()
                        continue
                    benchmark.prepare_answer_bundle(archive, work, run, self.root / "cache", descriptor)
                    mount.assert_called_once()
                copied = work / "opencode-profile/config-home/opencode/commands"
                self.assertFalse((copied / "release-alias.md").is_symlink())
                self.assertEqual((copied / "release-alias.md").read_text(), "Release $ARGUMENTS")
                self.assertFalse((copied / "outside.md").exists())
                self.assertFalse((copied / "ext:missing.md").exists())
                self.assertIn("ext:missing.md", warnings.getvalue())
                self.assertIn("outside.md", warnings.getvalue())

    def test_mounted_opencode_receipts_pin_agent_and_adapter(self):
        request = {"agent": "opencode-host.build", "model": "fixture/probe"}
        agent = {"name": None, "import_path": harness_cache.OPENCODE_MOUNTED_IMPORT,
                 "model_name": request["model"], "kwargs": {"native_agent": "build"}}
        result = {"config": {"agent": agent}, "agent_info": {"name": "opencode-mounted"}}
        self.assertTrue(benchmark.matches_agent(result, request))
        self.assertFalse(benchmark.matches_agent(result, {**request, "agent": "opencode-host.plan"}))
        result["agent_info"]["name"] = "opencode-host"
        self.assertFalse(benchmark.matches_agent(result, request))

    def test_client_opencode_requires_a_prepared_mount(self):
        version = benchmark.import_dataset(self.task, self.store)["datasetVersion"]
        run = "missing-profile"
        agent = "opencode-host.build"
        bundle = benchmark.dispatch_bundle(self.store, version, "task-a", agent, "fixture/model", run)
        archive = self.root / "task.zip"
        archive.write_bytes(base64.b64decode(bundle["bundle"]))
        for mode in ("direct", "prepare"):
            (self.root / mode).mkdir()
        with patch.object(benchmark.subprocess, "run") as execute:
            with self.assertRaisesRegex(ValueError, "需要先准备沙箱挂载配置"):
                benchmark.answer_bundle(archive, self.root / "direct", run)
            execute.assert_not_called()
        with self.assertRaisesRegex(ValueError, "需要先准备沙箱挂载配置"):
            benchmark.prepare_answer_bundle(archive, self.root / "prepare", run, self.root / "cache")

    def test_local_docker_platform_prefers_explicit_platform_over_daemon_architecture(self):
        with patch.dict(os.environ, {"DOCKER_HOST": "unix:///tmp/docker.sock", "DOCKER_DEFAULT_PLATFORM": "linux/amd64"}, clear=True):
            with patch.object(harness_cache, "docker_output") as docker:
                self.assertEqual(harness_cache.docker_platform(self.task), "linux/amd64")
                docker.assert_not_called()
        with patch.dict(os.environ, {"DOCKER_HOST": "ssh://remote"}, clear=True):
            self.assertEqual(harness_cache.docker_platform(self.task), "")

    def test_extract_rejects_an_outside_path_and_an_oversized_member(self):
        for filename, contents, limit, reason in [
            ("../outside", b"abc", 1000, "archive path"),
            ("large", b"a" * 4000, 1000, "extraction limit"),
        ]:
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
                archive.writestr(filename, contents)
            with self.assertRaisesRegex(ValueError, reason):
                benchmark.restore_archive(buffer.getvalue(), self.root / "restore", limit)
        self.assertFalse((self.root / "outside").exists())
