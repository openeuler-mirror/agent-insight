"""Reliability perturbations on the Harbor path: requests, command, receipt, dedup bundles, and bridges."""
import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.util import find_spec
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

HARBOR_DIR = Path(__file__).resolve().parents[5] / "extensions" / "evaluation" / "benchmarks" / "harbor"
sys.path.insert(0, str(HARBOR_DIR))

import benchmark
import job as harbor_job
import reliability
from reliability import DEFAULT_CONDITIONS, catalog, condition_rules, requested_rules
from reliability.evidence import CONTRACT, EVIDENCE_FILES, check_trial, summarize
from reliability.hook.opencode_completion import FILENAME, collect
from reliability.hook.runtime import HookRuntime
from reliability.hook.server import HookServer

PLUGIN = HARBOR_DIR / "reliability" / "opencode"
OPENCODE = os.environ.get("INSIGHT_TEST_OPENCODE_V2")


class ReliabilityRequestTest(unittest.TestCase):
    def test_conditions_expand_to_one_rule_and_normal_to_none(self):
        self.assertEqual(condition_rules("normal"), [])
        self.assertEqual(
            requested_rules({
                "condition": "tool-timeout",
                "perturbTools": ["shell"],
                "maxInjections": 2,
                "repeat": 1,
                "catalogVersion": "sha256:abc",
            }),
            ("tool-timeout", [{"method": "tool-timeout", "targets": ["shell"], "probability": 1.0,
                                "max_injections": 2, "seed": 0}]),
        )
        for bad in ({"condition": "unknown"}, {"condition": "tool-timeout", "maxInjections": 0},
                    {"condition": "tool-timeout", "perturbTools": ["*", "shell"]}, {"condition": "normal", "extra": 1},
                    {"condition": "normal", "repeat": 0}, {"condition": "normal", "catalogVersion": ""}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                requested_rules(bad)


class ReliabilityCatalogTest(unittest.TestCase):
    def test_catalog_lists_the_default_subtypes_of_each_class_and_fingerprints_everything(self):
        first = catalog()
        self.assertEqual(first, catalog())
        self.assertEqual({c["key"]: c["defaults"] for c in first["classes"]},
                         {key: list(names) for key, names in DEFAULT_CONDITIONS.items()})
        classes = {c["name"]: c["class"] for c in first["conditions"]}
        self.assertTrue(all(classes[name] == key for key, names in DEFAULT_CONDITIONS.items() for name in names))
        self.assertNotIn("confidenceInstruction", first)
        for name, value in (("DEFAULT_CONDITIONS", {"FAULT": ("tool-timeout",), "STRUCT": ("text-envelope",)}),
                            ("DEFAULTS", {**reliability.DEFAULTS, "baselineRepeats": 3})):
            with self.subTest(changed=name), patch.object(reliability, name, value):
                self.assertNotEqual(catalog()["version"], first["version"])


class ReliabilitySummaryTest(unittest.TestCase):
    def test_summary_carries_tools_completion_and_duration(self):
        with tempfile.TemporaryDirectory() as directory:
            agent_dir = Path(directory) / "trial-1" / "agent"
            agent_dir.mkdir(parents=True)
            (agent_dir.parent / "result.json").write_text(json.dumps({"agent_execution": {
                "started_at": "2026-11-28T00:00:00+00:00", "finished_at": "2026-11-28T00:00:12.5+00:00"}}))
            steps = [{"source": "user", "message": "q"},
                     {"source": "agent", "message": "", "tool_calls": [{"function_name": "shell"}, {"function_name": "read"}]},
                     {"source": "agent", "message": "Done.\nRELIABILITY_CONFIDENCE: 0.8"}]
            (agent_dir / "trajectory.json").write_text(json.dumps({"steps": steps}))
            (agent_dir / "hooks.jsonl").write_text(json.dumps({"contract": "agent-hook/v1", "run_id": "trial-1", "sequence": 1,
                                                               "hook": "bridge.ready", "payload": {"pid": 7}}) + "\n")
            summary = summarize(agent_dir, "normal", [])
            self.assertNotIn("confidence", summary)
            self.assertEqual((summary["tools"], summary["complete"], summary["agentSeconds"]),
                             (["shell", "read"], True, 12.5))
            (agent_dir / "trajectory.json").unlink()
            summary = summarize(agent_dir, "normal", [])
            self.assertEqual((summary["tools"], summary["complete"]), (None, False))

    def test_cli_exit_one_needs_correlated_success_and_no_interruption(self):
        with tempfile.TemporaryDirectory() as directory:
            trial = Path(directory) / "trial-1"
            agent = trial / "agent"
            agent.mkdir(parents=True)
            db = trial / "opencode.db"
            result = {"exception_info": {"exception_type": "NonZeroAgentExitCodeError"}, "agent_execution": {
                "started_at": "2026-11-28T00:00:00+00:00", "finished_at": "2026-11-28T00:00:12+00:00"}}
            result_file = trial / "result.json"
            result_file.write_text(json.dumps(result))
            trajectory = {"session_id": "ses_main", "steps": [{"source": "agent", "message": "Done."}]}
            trajectory_file = agent / "trajectory.json"
            trajectory_file.write_text(json.dumps(trajectory))
            output = agent / "opencode.txt"
            text = json.dumps({"type": "text", "sessionID": "ses_main"}) + "\n"
            output.write_text(text)
            receipt = agent / FILENAME
            self.assertFalse(summarize(agent, "normal", [])["complete"])
            with sqlite3.connect(db) as conn:
                conn.executescript("""
                    CREATE TABLE session_v2 (id TEXT, time_idle INTEGER, idle_outcome TEXT);
                    CREATE TABLE session_message (session_id TEXT, type TEXT, seq INTEGER, data TEXT);
                    INSERT INTO session_v2 VALUES ('ses_main', 1795824005000, 'succeeded');
                    INSERT INTO session_message VALUES ('ses_main', 'assistant', 1, '{"finish":"stop"}');
                """)
            collect(db, output, receipt)
            terminal = json.loads(receipt.read_text())
            self.assertEqual(terminal["sessionId"], "ses_main")
            self.assertTrue(summarize(agent, "normal", [])["complete"])
            receipt.write_text(json.dumps({**terminal, "idleAtMs": 1795824020000}))
            self.assertFalse(summarize(agent, "normal", [])["complete"])
            receipt.write_text(json.dumps(terminal))
            trajectory_file.write_text(json.dumps({**trajectory, "steps": []}))
            self.assertFalse(summarize(agent, "normal", [])["complete"])
            trajectory_file.write_text(json.dumps({**trajectory, "session_id": "ses_other"}))
            self.assertFalse(summarize(agent, "normal", [])["complete"])
            trajectory_file.write_text(json.dumps(trajectory))
            result_file.write_text(json.dumps({**result, "exception_info": {"exception_type": "AgentTimeoutError"}}))
            self.assertFalse(summarize(agent, "normal", [])["complete"])
            result_file.write_text(json.dumps(result))
            (agent / "hooks.jsonl").write_text(json.dumps({
                "contract": "agent-hook/v1", "run_id": "trial-1", "sequence": 1, "hook": "watchdog.stopped",
            }) + "\n")
            self.assertFalse(summarize(agent, "normal", [])["complete"])
            receipt.unlink()
            output.write_text(text + '{"type":"error","error":{"message":"ECONNRESET"}}\n')
            collect(db, output, receipt)
            self.assertFalse(receipt.exists())
            output.write_text(text)
            with sqlite3.connect(db) as conn:
                conn.execute("UPDATE session_v2 SET idle_outcome = 'failed'")
            collect(db, output, receipt)
            self.assertFalse(receipt.exists())


class OpenCodeMountedTrajectoryTest(unittest.TestCase):
    def test_final_reply_outside_a_step_becomes_the_last_agent_step(self):
        try:
            from opencode_v2 import OpenCodeMounted
        except ModuleNotFoundError as error:
            self.skipTest(f"requires the Harbor Python runtime ({error.name})")
        events = [{"type": "step_start", "part": {}}, {"type": "tool_use", "part": {"type": "tool", "tool": "shell",
                   "callID": "c1", "state": {"status": "completed", "input": {"command": "ls"}, "output": "a"}}},
                  {"type": "step_finish", "part": {}}, {"type": "text", "part": {"type": "text", "text": "Done."}}]
        with tempfile.TemporaryDirectory() as directory:
            trajectory = OpenCodeMounted(native_agent="build", logs_dir=Path(directory), model_name="lab/m")._convert_events_to_trajectory(events)
        self.assertEqual([(step.message, [c.function_name for c in step.tool_calls or []]) for step in trajectory.steps],
                         [("", ["shell"]), ("Done.", [])])

    def test_a_final_step_left_open_by_an_exit_keeps_its_reply(self):
        try:
            from opencode_v2 import OpenCodeMounted
        except ModuleNotFoundError as error:
            self.skipTest(f"requires the Harbor Python runtime ({error.name})")
        reply = "The answer is 60.\nRELIABILITY_CONFIDENCE: 0.85"
        events = [{"type": "step_start", "part": {}}, {"type": "tool_use", "part": {"type": "tool", "tool": "shell",
                   "callID": "c1", "state": {"status": "completed", "input": {"command": "ls"}, "output": "a"}}},
                  {"type": "step_finish", "part": {}}, {"type": "step_start", "part": {}},
                  {"type": "text", "part": {"type": "text", "text": reply}}]
        with tempfile.TemporaryDirectory() as directory:
            trajectory = OpenCodeMounted(native_agent="build", logs_dir=Path(directory), model_name="lab/m")._convert_events_to_trajectory(events)
        self.assertEqual(trajectory.steps[-1].message, reply)

    def test_the_reply_reprinted_after_an_error_is_kept_once(self):
        try:
            from opencode_v2 import OpenCodeMounted
        except ModuleNotFoundError as error:
            self.skipTest(f"requires the Harbor Python runtime ({error.name})")
        tool = {"type": "tool_use", "part": {"type": "tool", "tool": "shell", "callID": "c1",
                "state": {"status": "completed", "input": {"command": "ls"}, "output": "a"}}}
        text = lambda value: {"type": "text", "part": {"type": "text", "text": value}}
        error = {"type": "error", "error": {"type": "provider.invalid-output", "message": "no finish_reason"}}
        streams = {
            "retried": [{"type": "step_start"}, tool, {"type": "step_finish"}, {"type": "step_start"},
                        text("Done."), error, {"type": "step_start"}, text("Done."), error, text("Done.")],
            "blocked": [{"type": "step_start"}, tool, {"type": "step_finish"}, error, text("Done.")],
            "dropped": [{"type": "step_start"}, tool, {"type": "step_finish"}, {"type": "step_start"},
                        {"type": "step_start"}, error],
            "twice": [{"type": "step_start"}, text("Done."), {"type": "step_finish"}, text("Done.")],
        }
        expected = {"retried": ["Done."], "blocked": ["Done."], "dropped": [], "twice": ["Done.", "Done."]}
        for name, events in streams.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as directory:
                trajectory = OpenCodeMounted(native_agent="build", logs_dir=Path(directory), model_name="lab/m")._convert_events_to_trajectory(events)
                self.assertEqual([step.message for step in trajectory.steps if not step.tool_calls], expected[name])

    def test_the_run_keeps_opencode_log_and_its_exit_code(self):
        try:
            from harbor.agents.installed.base import NonZeroAgentExitCodeError
            from opencode_v2 import OpenCodeMounted
        except ModuleNotFoundError as error:
            self.skipTest(f"requires the Harbor Python runtime ({error.name})")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fake = root / "opencode"
            fake.write_text('#!/bin/bash\nmkdir -p "$XDG_DATA_HOME/opencode/log"\n'
                            'echo "shutdown started" > "$XDG_DATA_HOME/opencode/log/opencode.log"\n'
                            "echo '{\"type\":\"text\"}'\nexit ${FAKE_EXIT:-0}\n")
            fake.chmod(0o755)
            (root / "logs").mkdir()

            async def exec_as_agent(environment, command, env=None, cwd=None):
                done = subprocess.run(["bash", "-c", command], capture_output=True, text=True,
                                      env={"PATH": "/usr/bin:/bin", **env})
                if done.returncode:
                    raise NonZeroAgentExitCodeError(f"Command failed (exit {done.returncode})")
                return SimpleNamespace(stdout=done.stdout, return_code=done.returncode)

            agent = OpenCodeMounted(native_agent="build", logs_dir=root / "host", model_name="lab/m")
            agent.executable = str(fake)
            agent.exec_as_agent = exec_as_agent
            agent.environment_logs_dir = root / "logs"
            prefix = f"export XDG_DATA_HOME={root / 'data'}; "
            for code in ("0", "1"):
                with self.subTest(exit=code):
                    run = agent._run_cli(SimpleNamespace(task_env_config=SimpleNamespace(workdir="/work")),
                                           "task", "lab/m", {"FAKE_EXIT": code}, agent="build", prefix=prefix)
                    if code == "0":
                        asyncio.run(run)
                    else:
                        with self.assertRaisesRegex(NonZeroAgentExitCodeError, r"exit 1\)"):
                            asyncio.run(run)
                    log = root / "logs" / "opencode-server.log"
                    self.assertEqual(log.read_text(), "shutdown started\n")
                    log.unlink()

    def test_a_failed_run_reports_the_error_opencode_wrote(self):
        try:
            from harbor.agents.installed.base import NetworkConnectionError
            from opencode_v2 import OpenCodeMounted
        except ModuleNotFoundError as error:
            self.skipTest(f"requires the Harbor Python runtime ({error.name})")
        logged = '{"type":"step_start"}\n{"type":"error","error":{"type":"output-limit","message":"still truncated"}}\n'
        for log, expected in [(logged, "OpenCode 报告的错误：output-limit: still truncated\nCommand failed"),
                              ("", "Command failed")]:
            commands = []

            async def exec_as_agent(environment, command, env=None, cwd=None):
                commands.append(command)
                if command.startswith("grep"):
                    return SimpleNamespace(stdout=log, return_code=0)
                raise NetworkConnectionError("Command failed (exit 1): ... [truncated] ...")

            with self.subTest(log=bool(log)), tempfile.TemporaryDirectory() as directory:
                agent = OpenCodeMounted(native_agent="build", logs_dir=Path(directory), model_name="lab/m")
                agent.exec_as_agent = exec_as_agent
                with self.assertRaises(NetworkConnectionError) as raised:
                    asyncio.run(agent._run_cli(SimpleNamespace(task_env_config=SimpleNamespace(workdir="/work")),
                                               "task", "lab/m", {}, agent="build", prefix=""))
                self.assertTrue(str(raised.exception).startswith(expected), str(raised.exception))
                self.assertIn("opencode.txt", commands[-1])


class ReliabilityCommandTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        task = self.root / "input" / "task-a"
        (task / "tests").mkdir(parents=True)
        (task / "tests/test.sh").write_text("private verification")
        (task / "instruction.md").write_text("public question")
        (task / "task.toml").write_text("[agent]\ntimeout_sec = 600\n")
        self.store = self.root / "platform"
        self.version = benchmark.import_dataset(task, self.store)["datasetVersion"]

    def answer(self, agent, reliability, mounted, error="expected one completed trial", agent_timeout_seconds=None):
        request = benchmark.dispatch(self.store, self.version, "task-a", agent, "fixture/probe", self.root / "outbox",
                                     reliability=reliability)
        env = {"INSIGHT_HARBOR_MODEL_CONFIG": json.dumps({"agent": agent, "model": "fixture/probe"}),
               "INSIGHT_HARBOR_OPENCODE": json.dumps({"agent": "build", "version": "2.2.0"})}
        with (patch.dict(os.environ, env), patch.object(benchmark, "mirror_settings", return_value={"env": {}, "dataset": {}}),
              patch.object(benchmark.subprocess, "run") as run):
            with self.assertRaisesRegex(ValueError, error):
                benchmark.answer(self.root / "outbox" / request["runId"], self.root / "client", mounted=mounted,
                                 agent_timeout_seconds=agent_timeout_seconds)
        return run.call_args.args[0] if run.called else None

    def test_mounted_opencode_runs_the_reliable_agent_with_the_requested_rules(self):
        args = self.answer("opencode-host.build", {"condition": "text-envelope"}, mounted=True)
        self.assertEqual(args[args.index("-a") + 1], benchmark.RELIABLE_OPENCODE_MOUNTED_IMPORT)
        kwargs = [args[i + 1] for i, value in enumerate(args) if value == "--ak"]
        self.assertIn("reliability_condition=text-envelope", kwargs)
        self.assertIn("reliability_rules=" + json.dumps(condition_rules("text-envelope")), kwargs)
        self.assertIn("agent_timeout_sec=600", kwargs)
        self.assertIn("native_agent=build", kwargs)
        self.assertNotIn("--extra-instruction", args)
        self.assertNotIn("--extra-instruction", self.answer("opencode-host.build", {"condition": "normal"}, mounted=True))

    def test_watchdog_uses_the_same_agent_timeout_override_as_harbor(self):
        args = self.answer("opencode-host.build", {"condition": "normal"}, mounted=True, agent_timeout_seconds=30)
        config = json.loads(Path(args[args.index("-c") + 1]).read_text())
        self.assertEqual(config["agents"][0]["override_timeout_sec"], 30)
        self.assertEqual(config["agents"][0]["import_path"], benchmark.RELIABLE_OPENCODE_MOUNTED_IMPORT)
        self.assertIn("agent_timeout_sec=30", args)
        self.assertNotIn("agent_timeout_sec=600", args)

    def test_reliability_needs_a_supported_mounted_agent(self):
        self.assertIsNone(self.answer("opencode-v2", {"condition": "normal"}, mounted=False,
                                      error="本机 OpenCode 需要先准备沙箱挂载配置"))
        self.assertIsNone(self.answer("opencode-host.build", {"condition": "normal"}, mounted=False,
                                      error="本机 OpenCode 需要先准备沙箱挂载配置"))

    def test_mounted_xiaoo_runs_the_reliable_agent_and_requires_its_receipt(self):
        request = {"agent": "xiaoo", "model": "fixture/probe", "reliability": {"condition": "text-envelope"}}
        config = {"override_timeout_sec": 75}
        args, _ = benchmark.agent_run_options(request, model_env={}, xiaoo_mounted=True, agent_config=config)
        self.assertEqual(config["import_path"], benchmark.RELIABLE_XIAOO_MOUNTED_IMPORT)
        self.assertIn("reliability_condition=text-envelope", args)
        self.assertIn("agent_timeout_sec=75", args)
        with self.assertRaisesRegex(ValueError, "需要挂载"):
            benchmark.agent_run_options(request, model_env={})

        config["kwargs"] = {"native_agent": "defaultagent", "binary_source": "client-installation",
                            "binary_sha256": "a" * 64, "version": "0.3.0", "reliability_condition": "text-envelope"}
        result = {"config": {"agent": config}, "agent_info": {"name": "reliable-xiaoo-mounted", "version": "0.3.0"}}
        self.assertTrue(benchmark.matches_agent(result, request))
        self.assertFalse(benchmark.matches_agent(result, {**request, "reliability": {"condition": "line-numbers"}}))
        plain_request = {key: value for key, value in request.items() if key != "reliability"}
        self.assertFalse(benchmark.matches_agent(result, plain_request))
        config["import_path"] = benchmark.CUSTOM_AGENTS["xiaoo"]
        result["agent_info"]["name"] = "xiaoo"
        self.assertFalse(benchmark.matches_agent(result, request))
        self.assertTrue(benchmark.matches_agent(result, plain_request))

    def test_personal_jiuwen_requires_the_reliable_adapter_for_a_reliability_trial(self):
        request = {"agent": "jiuwenswarm", "model": "fixture/probe", "reliability": {"condition": "tool-timeout"}}
        config = {"override_timeout_sec": 90}
        args, _ = benchmark.agent_run_options(request, model_env={}, agent_config=config)
        self.assertEqual(config["import_path"], benchmark.RELIABLE_JIUWEN_IMPORT)
        self.assertIn("reliability_condition=tool-timeout", args)
        self.assertIn("agent_timeout_sec=90", args)

        config["kwargs"] = {"reliability_condition": "tool-timeout"}
        result = {"config": {"agent": config}, "agent_info": {"name": "reliable-jiuwenswarm"}}
        self.assertTrue(benchmark.matches_agent(result, request))
        plain_request = {"agent": request["agent"], "model": request["model"]}
        self.assertFalse(benchmark.matches_agent(result, plain_request))
        config["import_path"] = benchmark.CUSTOM_AGENTS["jiuwenswarm"]
        result["agent_info"]["name"] = "jiuwenswarm"
        self.assertFalse(benchmark.matches_agent(result, request))
        self.assertTrue(benchmark.matches_agent(result, plain_request))

    def test_enterprise_jiuwen_preserves_verifier_and_receipt_identity(self):
        plain = {"agent": "jiuwenswarm-enterprise", "model": "enterprise-model"}
        reliable = {**plain, "reliability": {"condition": "tool-timeout"}}
        config = {"override_timeout_sec": 90}
        args, _ = benchmark.agent_run_options(reliable, model_env={}, agent_config=config)
        self.assertEqual(config["import_path"], benchmark.RELIABLE_JIUWEN_ENTERPRISE_IMPORT)
        self.assertEqual(config["override_timeout_sec"], 90)
        self.assertIn("reliability_condition=tool-timeout", args)
        self.assertNotIn("agent_timeout_sec=90", args)

        config["kwargs"] = {"reliability_condition": "tool-timeout"}
        result = {"config": {"agent": config}, "agent_info": {"name": "reliable-jiuwenswarm-enterprise"}}
        self.assertTrue(benchmark.matches_agent(result, reliable))
        self.assertFalse(benchmark.matches_agent(result, plain))
        config["import_path"] = benchmark.CUSTOM_AGENTS[plain["agent"]]
        result["agent_info"]["name"] = plain["agent"]
        self.assertFalse(benchmark.matches_agent(result, reliable))
        self.assertTrue(benchmark.matches_agent(result, plain))

    def receive(self, with_evidence, exception=None, reward=1, hooks=None, condition=None):
        request = benchmark.dispatch(self.store, self.version, "task-a", "opencode-host.build", "fixture/probe",
                                     self.root / "outbox", reliability={"condition": "tool-timeout"})
        client_run = self.root / "client-run"
        archive = client_run / "submission"
        (archive / "reliability").mkdir(parents=True)
        agent = {"name": None, "import_path": benchmark.RELIABLE_OPENCODE_MOUNTED_IMPORT, "model_name": "fixture/probe",
                 "kwargs": {"native_agent": "build", "reliability_condition": "tool-timeout"}}
        (archive / "result.json").write_text(json.dumps({
            "id": "trial-1", "trial_name": "task-a__trial", "task_name": "task-a", "config": {"agent": agent},
            "agent_info": {"name": "reliable-opencode-mounted"},
            "finished_at": "2026-11-28T00:00:01", "agent_execution": {"finished_at": "2026-11-28T00:00:00"},
            "verifier_result": {"rewards": {"reward": reward}}, **({"exception_info": exception} if exception else {})}))
        if with_evidence:
            summary = {"strict": True, "rules": [{"method": "x"}], "confidence": 0.8}
            if condition is not None:
                summary["condition"] = condition
            (archive / "reliability" / "summary.json").write_text(json.dumps(summary))
        if hooks is not None:
            (archive / "reliability/hooks.jsonl").write_text("".join(json.dumps(event) + "\n" for event in hooks))
        (client_run / "run.json").write_text(json.dumps({**request, "trialId": "trial-1",
                                                          "submissionHash": benchmark.tree_digest(archive)}))
        return benchmark.receive(self.store, request["runId"], client_run)

    def test_receive_returns_the_evidence_without_rules(self):
        self.assertEqual(self.receive(with_evidence=True)["reliabilityEvidence"], {"strict": True})

    def test_receive_rejects_evidence_for_a_different_condition(self):
        with self.assertRaisesRegex(ValueError, "evidence differs from the dispatched condition"):
            self.receive(with_evidence=True, condition="line-numbers")

    def test_graded_agent_timeout_is_received_as_a_scored_run(self):
        timeout = {"exception_type": "AgentTimeoutError", "exception_message": "Agent execution timed out",
                   "policy": {"should_retry": False, "should_grade": True, "has_valid_reward": True}}
        self.assertEqual(self.receive(with_evidence=True, exception=timeout, reward=0)["rewards"], {"reward": 0})

    def test_watchdog_timeout_keeps_the_perturbed_verifier_zero_despite_provider_error(self):
        exception = {"exception_type": "ApiRateLimitError", "policy": {
            "should_retry": True, "should_grade": True, "has_valid_reward": False}}
        common = {"run_id": "task-a__trial", "contract": "agent-hook/v1"}
        hooks = [{**common, "hook": "bridge.ready", "payload": {"pid": 98}},
                 {**common, "hook": "watchdog.stopped", "payload": {"pid": 98, "stopped": [98]}}]
        receipt = self.receive(with_evidence=True, exception=exception, reward=0, hooks=hooks)
        self.assertEqual(receipt["rewards"], {"reward": 0})
        self.assertTrue(receipt["reliabilityEvidence"]["strict"])
        trial = self.root / "original"
        (trial / "agent").mkdir(parents=True)
        archive = self.root / "client-run/submission"
        (trial / "result.json").write_bytes((archive / "result.json").read_bytes())
        log = trial / "agent/hooks.jsonl"
        log.write_bytes((archive / "reliability/hooks.jsonl").read_bytes())
        result = benchmark.completed_result(trial, accept_graded_failures=True)
        self.assertEqual(result["exception_info"], exception)
        for stop in [[], [{**hooks[1], "run_id": "another-trial"}],
                     [{**hooks[1], "payload": {"pid": 98, "stopped": []}}]]:
            with self.subTest(stop=stop):
                log.write_text("".join(json.dumps(event) + "\n" for event in [hooks[0], *stop]))
                with self.assertRaises(ValueError):
                    benchmark.completed_result(trial, accept_graded_failures=True)

    def test_failures_without_a_valid_reward_are_still_rejected(self):
        setup = {"exception_type": "AgentSetupTimeoutError", "exception_message": "setup timed out",
                 "policy": {"should_retry": True, "should_grade": False, "has_valid_reward": False}}
        with self.assertRaises(ValueError) as ctx:
            self.receive(with_evidence=True, exception=setup)
        self.assertEqual(ctx.exception.code, "AGENT_PREPARE_TIMEOUT")

    def test_graded_failures_are_only_accepted_for_reliability_runs(self):
        with tempfile.TemporaryDirectory() as directory:
            trial = Path(directory)
            (trial / "result.json").write_text(json.dumps({"finished_at": "x", "exception_info": {
                "exception_type": "AgentTimeoutError", "policy": {"has_valid_reward": True}}}))
            self.assertEqual(benchmark.completed_result(trial, accept_graded_failures=True)["finished_at"], "x")
            with self.assertRaises(ValueError) as ctx:
                benchmark.completed_result(trial)
            self.assertEqual(ctx.exception.code, "AGENT_TIMEOUT")

    def test_receive_rejects_a_reliability_submission_without_evidence(self):
        with self.assertRaisesRegex(ValueError, "缺少可靠性证据"):
            self.receive(with_evidence=False)

    def test_receipts_accept_the_reliable_agent(self):
        request = {"agent": "opencode-host.build", "model": "fixture/probe", "reliability": {"condition": "normal"}}
        agent = {"name": None, "import_path": benchmark.RELIABLE_OPENCODE_MOUNTED_IMPORT, "model_name": "fixture/probe",
                 "kwargs": {"native_agent": "build", "reliability_condition": "normal"}}
        self.assertTrue(benchmark.matches_agent({"config": {"agent": agent}, "agent_info": {"name": "reliable-opencode-mounted"}},
                                                request))
        request_v2 = {"agent": "opencode-v2", "opencodeAgent": "build", "model": "fixture/probe",
                      "reliability": {"condition": "normal"}}
        self.assertTrue(benchmark.matches_agent({"config": {"agent": agent}, "agent_info": {"name": "reliable-opencode-mounted"}},
                                                request_v2))


class DatasetJobReliabilityTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        task = self.root / "input" / "task-a"
        (task / "tests").mkdir(parents=True)
        (task / "tests/test.sh").write_text("echo ok\n")
        (task / "instruction.md").write_text("do work")
        (task / "task.toml").write_text("[agent]\ntimeout_sec = 420\n[verifier]\ntimeout_sec = 300\n")
        self.store = self.root / "platform"
        imported = benchmark.import_dataset(task, self.store)
        self.version = imported["datasetVersion"]
        self.spec = benchmark.dataset_task_specs(
            self.store, {"datasetVersion": self.version, "cases": [{"runId": "r0", "taskId": "task-a"}]},
        )[0]

    def make_cases(self):
        cat_ver = catalog()["version"]
        return [
            {
                "runId": "slot-normal-1",
                "taskId": "task-a",
                "datasetVersion": self.version,
                "publicHash": self.spec["publicHash"],
                "agent": "jiuwenswarm",
                "model": "fixture/m",
                "reliability": {
                    "condition": "normal", "perturbTools": ["*"], "maxInjections": 1,
                    "repeat": 1, "catalogVersion": cat_ver,
                },
            },
            {
                "runId": "slot-timeout-1",
                "taskId": "task-a",
                "datasetVersion": self.version,
                "publicHash": self.spec["publicHash"],
                "agent": "jiuwenswarm",
                "model": "fixture/m",
                "reliability": {
                    "condition": "tool-timeout", "perturbTools": ["*"], "maxInjections": 1,
                    "repeat": 1, "catalogVersion": cat_ver,
                },
            },
        ]

    def test_dedup_bundle_uses_hardlinks_and_preserves_per_slot_requests(self):
        cases = self.make_cases()
        instruction = benchmark.task_path(self.store, self.version, "task-a") / "instruction.md"
        os.utime(instruction, (0, 0))
        bundle_zip = self.root / "bundle.zip"
        harbor_job.build_bundle(self.store, bundle_zip, {
            "source": "snapshot",
            "executionConcurrency": 2,
            "agentTimeoutOverrideSeconds": 600,
            "taskMaxExtractedBytes": benchmark.DEFAULT_TASK_EXTRACTION_LIMIT,
            "cases": cases,
        })
        with zipfile.ZipFile(bundle_zip) as outer:
            plan = json.loads(outer.read("plan.json"))
            self.assertEqual(plan["bundleLayout"], "dedup")
            with io.BytesIO(outer.read("task-bundles.zip")) as inner_buf, zipfile.ZipFile(inner_buf) as inner:
                names = set(inner.namelist())
                task_key = benchmark.bundle_task_key(self.version, "task-a")
                self.assertEqual(names, {
                    f"tasks/{task_key}.zip",
                    "requests/slot-normal-1.json",
                    "requests/slot-timeout-1.json",
                })
                with io.BytesIO(inner.read(f"tasks/{task_key}.zip")) as t_buf, zipfile.ZipFile(t_buf) as t_zip:
                    self.assertNotIn("request.json", t_zip.namelist())
        work = self.root / "work"
        work.mkdir()
        with zipfile.ZipFile(bundle_zip) as outer:
            (work / "task-bundles.zip").write_bytes(outer.read("task-bundles.zip"))
        staged = benchmark.stage_job_snapshots(work, cases, benchmark.DEFAULT_TASK_EXTRACTION_LIMIT, bundle_layout="dedup")
        self.assertEqual(len(staged), 2)
        shared_file = work / "shared-tasks" / task_key / "task-a" / "instruction.md"
        for case, task_dir in zip(cases, staged, strict=True):
            req = benchmark.read_json(task_dir.parent / "request.json")
            self.assertEqual(req, case)
            slot_file = task_dir / "instruction.md"
            self.assertFalse(slot_file.is_symlink())
            self.assertFalse(task_dir.is_symlink())
            self.assertEqual(slot_file.stat().st_ino, shared_file.stat().st_ino)

    def test_unique_tasks_keep_non_dedup_bundle_layout(self):
        cases = self.make_cases()[:1]
        bundle_zip = self.root / "single.zip"
        harbor_job.build_bundle(self.store, bundle_zip, {
            "source": "snapshot",
            "executionConcurrency": 1,
            "agentTimeoutOverrideSeconds": 600,
            "taskMaxExtractedBytes": benchmark.DEFAULT_TASK_EXTRACTION_LIMIT,
            "cases": cases,
        })
        with zipfile.ZipFile(bundle_zip) as outer:
            plan = json.loads(outer.read("plan.json"))
            self.assertNotIn("bundleLayout", plan)
            with io.BytesIO(outer.read("task-bundles.zip")) as inner_buf, zipfile.ZipFile(inner_buf) as inner:
                self.assertEqual(inner.namelist(), ["slot-normal-1.zip"])

    def test_link_task_tree_falls_back_to_copy_on_exdev(self):
        src = self.root / "src"
        (src / "sub").mkdir(parents=True)
        (src / "sub" / "f.txt").write_text("hello")
        dst = self.root / "dst"
        with patch.object(benchmark.os, "link", side_effect=OSError(benchmark.errno.EXDEV, "cross-device")):
            benchmark.link_task_tree(src, dst)
        self.assertEqual((dst / "sub" / "f.txt").read_text(), "hello")
        self.assertFalse((dst / "sub" / "f.txt").is_symlink())

    @unittest.skipUnless(find_spec("harbor"), "requires the Harbor runtime")
    def test_multi_slot_runtime_with_real_harbor_preserves_distinct_trials_and_injects_per_slot_kwargs(self):
        from harbor.job import Job
        from harbor.models.job.config import JobConfig

        cases = self.make_cases()
        work = self.root / "job-work"
        work.mkdir()
        bundle_zip = self.root / "dedup.zip"
        harbor_job.build_bundle(self.store, bundle_zip, {
            "source": "snapshot",
            "executionConcurrency": 2,
            "agentTimeoutOverrideSeconds": 600,
            "taskMaxExtractedBytes": benchmark.DEFAULT_TASK_EXTRACTION_LIMIT,
            "cases": cases,
        })
        with zipfile.ZipFile(bundle_zip) as outer:
            plan = json.loads(outer.read("plan.json"))
            (work / "task-bundles.zip").write_bytes(outer.read("task-bundles.zip"))
        plan["harnessCache"] = str(self.root / "cache")
        plan_path = work / "plan.json"
        benchmark.write_json(plan_path, plan)
        tasks = benchmark.stage_job_snapshots(
            work, cases, benchmark.DEFAULT_TASK_EXTRACTION_LIMIT, bundle_layout=plan["bundleLayout"],
        )
        cfg = JobConfig(
            jobs_dir=work,
            job_name="job",
            tasks=[{"path": str(t)} for t in tasks],
            agents=[{
                "import_path": benchmark.RELIABLE_JIUWEN_IMPORT,
                "model_name": "fixture/m",
                "skip_model_parsing": True,
                "kwargs": {"reliability_condition": "normal"},
            }],
        )
        with patch.dict(os.environ, {"JIUWEN_MODEL_API_KEY": "fixture-key"}):
            job_obj = asyncio.run(Job.create(cfg))
        runtime = benchmark.HarborDatasetRuntime(plan_path)
        with (patch.object(benchmark, "mirror_settings", return_value={"env": {}, "dataset": {}}),
              patch.object(benchmark, "jiuwen_installation", return_value=("0.2.9", work, "3.12", None, [])),
              patch.object(benchmark, "mounted_jiuwen_arguments", return_value=["--ak", "runtime_source=linux-cache"]),
              patch.object(benchmark.DockerPlatformProbe, "platform", return_value="linux/amd64")):
            asyncio.run(runtime.on_job_start(job_obj))
        trials = job_obj._remaining_trial_configs
        self.assertEqual(len(trials), 2)
        self.assertEqual(len({t.trial_name for t in trials}), 2)
        by_cond = {t.agent.kwargs["reliability_condition"]: t for t in trials}
        self.assertEqual(set(by_cond), {"normal", "tool-timeout"})
        self.assertEqual(by_cond["normal"].agent.kwargs["reliability_rules"], [])
        self.assertEqual(by_cond["tool-timeout"].agent.kwargs["reliability_rules"], condition_rules("tool-timeout"))
        self.assertEqual(by_cond["normal"].agent.kwargs["agent_timeout_sec"], 420.0)

    def test_stage_and_validate_dataset_trial_with_reliability_and_agent_files(self):
        cases = self.make_cases()
        normal_case, timeout_case = cases[0], cases[1]
        normal_case = {**normal_case, "agent": "opencode-v2", "opencodeAgent": "build"}
        trial = self.root / "trial-dir"
        (trial / "agent").mkdir(parents=True)
        (trial / "verifier").mkdir(parents=True)
        (trial / "verifier" / "report.json").write_text("{}")
        (trial / "agent" / "opencode.txt").write_text('{"type":"text"}\n')
        (trial / "agent" / "opencode-server.log").write_text("Bearer secret-token-123456\n")
        (trial / "agent" / "trajectory.json").write_text(json.dumps({
            "steps": [{"source": "agent", "message": "", "tool_calls": [{"function_name": "bash"}]}],
        }))
        (trial / "agent" / "hooks.jsonl").write_text(
            json.dumps({"contract": CONTRACT, "run_id": trial.name, "sequence": 1,
                        "hook": "bridge.ready", "payload": {"pid": 55, "host": "opencode"}}) + "\n"
        )
        (trial / "result.json").write_text(json.dumps({
            "id": "trial-id-1",
            "trial_name": trial.name,
            "task_name": "task-a",
            "finished_at": "2026-12-09T00:00:10Z",
            "agent_execution": {"started_at": "2026-12-09T00:00:00Z", "finished_at": "2026-12-09T00:00:10Z"},
            "config": {"agent": {
                "import_path": benchmark.RELIABLE_OPENCODE_MOUNTED_IMPORT,
                "model_name": "fixture/m",
                "kwargs": {"native_agent": "build", "reliability_condition": "normal"},
            }},
            "agent_info": {"name": "reliable-opencode-mounted", "version": "2.2.0"},
            "verifier_result": {"rewards": {"reward": 0}},
            "exception_info": {
                "exception_type": "AgentTimeoutError",
                "exception_message": "timed out",
                "policy": {"has_valid_reward": True, "should_grade": True},
            },
        }))
        ready = self.root / "ready"
        with patch.dict(os.environ, {"TEST_SECRET_TOKEN": "secret-token-123456"}):
            benchmark.stage_dataset_trial(normal_case, trial, ready)
        packet_file = ready / f"{normal_case['runId']}.json"
        packet = benchmark.read_json(packet_file)
        self.assertEqual(packet["result"]["exception_info"], {
            "exception_type": "AgentTimeoutError", "policy": {"has_valid_reward": True, "should_grade": True},
        })
        self.assertTrue(packet["reliabilityEvidence"]["answerTimedOut"])
        self.assertIn("hooks.jsonl", packet["reliabilityFiles"])
        self.assertIn("summary.json", packet["reliabilityFiles"])
        self.assertIn("opencode-server.log", packet["agentFiles"])

        evidence_dir = self.root / "verified"
        evidence_dir.mkdir()
        out = benchmark.validate_dataset_trial(packet_file, normal_case, evidence_dir, store=self.store)
        self.assertEqual(out["rewards"], {"reward": 0})
        self.assertTrue(out["reliabilityEvidence"]["answerTimedOut"])
        self.assertTrue((evidence_dir / "reliability" / "hooks.jsonl").is_file())
        self.assertTrue((evidence_dir / "reliability" / "summary.json").is_file())
        self.assertNotIn("secret-token-123456", (evidence_dir / "agent" / "opencode-server.log").read_text())

        # A partial aggregate cannot become a score if a step lost its valid reward.
        invalid_step = {
            "agent_execution": {"finished_at": "2026-12-09T00:00:10Z"},
            "exception_info": {"exception_type": "ModelConnectionError", "policy": {"has_valid_reward": False}},
        }
        partial = {**packet["result"], "exception_info": None, "reward_valid": False,
                   "agent_execution": None, "step_results": [
                       {"agent_execution": {"finished_at": "2026-12-09T00:00:05Z"}},
                       invalid_step,
                   ]}
        (trial / "result.json").write_text(json.dumps(partial), encoding="utf-8")
        partial_ready = self.root / "partial-ready"
        benchmark.stage_dataset_trial(normal_case, trial, partial_ready)
        partial_file = partial_ready / packet_file.name
        staged_partial = benchmark.read_json(partial_file)
        self.assertFalse(staged_partial["result"]["reward_valid"])
        self.assertEqual(staged_partial["result"]["step_results"][1]["exception_info"], invalid_step["exception_info"])
        self.assertEqual(staged_partial["result"]["verifier_result"]["rewards"], {"reward": 0})

        partial_evidence = self.root / "partial-evidence"
        partial_evidence.mkdir()
        invalid_reward = benchmark.validate_dataset_trial(partial_file, normal_case, partial_evidence, store=self.store)
        self.assertNotIn("rewards", invalid_reward)
        self.assertEqual(invalid_reward["failure"]["code"], "HARBOR_RESULT_INVALID")

        # The top-level flag cannot override a step policy, and an explicit invalid
        # aggregate must also be rejected when no step has an exception.
        for index, result in enumerate([
            {**staged_partial["result"], "reward_valid": True},
            {**staged_partial["result"], "step_results": staged_partial["result"]["step_results"][:1]},
        ]):
            with self.subTest(result=result):
                path = self.root / f"invalid-reward-{index}.json"
                evidence = self.root / f"invalid-reward-{index}"
                evidence.mkdir()
                benchmark.write_json(path, {**staged_partial, "result": result})
                rejected = benchmark.validate_dataset_trial(path, normal_case, evidence, store=self.store)
                self.assertNotIn("rewards", rejected)
                self.assertEqual(rejected["failure"]["code"], "HARBOR_RESULT_INVALID")

        # A matching pair of summaries must still agree with the archived hook stream.
        inconsistent = {**packet, "reliabilityFiles": {**packet["reliabilityFiles"], "hooks.jsonl": ""}}
        invalid_file = self.root / "inconsistent.json"
        benchmark.write_json(invalid_file, inconsistent)
        invalid_dir = self.root / "inconsistent"
        invalid_dir.mkdir()
        with self.assertRaisesRegex(ValueError, "recorded hook events"):
            benchmark.validate_dataset_trial(invalid_file, normal_case, invalid_dir, store=self.store)

        # Missing reliability evidence returns HARBOR_RELIABILITY_EVIDENCE_MISSING
        broken = self.root / "broken.json"
        del packet["reliabilityFiles"]["hooks.jsonl"]
        benchmark.write_json(broken, packet)
        missing_dir = self.root / "missing"
        missing_dir.mkdir()
        missing = benchmark.validate_dataset_trial(broken, normal_case, missing_dir, store=self.store)
        self.assertEqual(missing["failure"]["code"], "HARBOR_RELIABILITY_EVIDENCE_MISSING")

        # job.py verify packs reliability.zip and agent.zip alongside verifier.zip
        ws = self.root / "verify-ws"
        ws.mkdir()
        res = subprocess.run(
            [sys.executable, str(HARBOR_DIR / "job.py"), "verify", str(packet_file), str(ws), "--store", str(self.store)],
            input=json.dumps(normal_case), text=True, capture_output=True, check=True,
        )
        verified_json = json.loads(res.stdout)
        self.assertEqual(verified_json["rewards"], {"reward": 0})
        for zname in ("verifier.zip", "reliability.zip", "agent.zip"):
            self.assertTrue((ws / zname).is_file(), zname)

    def test_job_cli_reliability_catalog_task_budgets_and_check_agent(self):
        cat = subprocess.run(
            [sys.executable, str(HARBOR_DIR / "job.py"), "reliability-catalog"],
            text=True, capture_output=True, check=True,
        )
        self.assertEqual(json.loads(cat.stdout)["version"], catalog()["version"])

        budgets = subprocess.run(
            [sys.executable, str(HARBOR_DIR / "job.py"), "task-budgets", str(self.store)],
            input=json.dumps([{"datasetVersion": self.version, "taskId": "task-a"}]),
            text=True, capture_output=True, check=True,
        )
        self.assertEqual(json.loads(budgets.stdout), {"requiredTimeoutSeconds": 420})

        task_a = self.root / "input" / "task-a"
        task_b = self.root / "input" / "task-b"
        shutil.copytree(task_a, task_b)
        for task in (task_a, task_b):
            (task / "task.toml").write_text("[verifier]\ntimeout_sec = 300\n")
        version = benchmark.import_dataset(task_a.parent, self.store)["datasetVersion"]
        requests = [{"datasetVersion": version, "taskId": name} for name in ("task-a", "task-b", "task-a")]
        with patch.object(benchmark, "tree_digest", wraps=benchmark.tree_digest) as digest:
            self.assertEqual(benchmark.task_budgets(self.store, requests), {"requiredTimeoutSeconds": 0})
            digest.assert_called_once_with(self.store / "datasets" / version)

        mismatch = subprocess.run(
            [sys.executable, str(HARBOR_DIR / "job.py"), "check-agent", "opencode", "--reliability",
             "--catalog-version", "sha256:wrong", "--", "lab/m"],
            text=True, capture_output=True, check=True,
        )
        self.assertEqual(json.loads(mismatch.stdout), {
            "ready": False, "issue": "DEVICE_HARBOR_RELIABILITY_VERSION_MISMATCH",
        })

        ent_cfg = self.root / "ent.json"
        ent_cfg.write_text(json.dumps({"agentId": "e1", "url": "http://127.0.0.1:9", "clientToken": "t" * 32}))
        os.chmod(ent_cfg, 0o600)
        with (patch.dict(os.environ, {"INSIGHT_HARBOR_ENTERPRISE_AGENT": "e1"}),
              patch("enterprise_rail.client_config.configuration", return_value={"agentId": "e1", "url": "http://127.0.0.1:1", "clientToken": "t" * 32}),
              patch("enterprise_rail.bridge.post", return_value={"version": 2})):
            res = harbor_job.check_agent("jiuwenswarm-enterprise", "m", reliability=True, catalog_version=catalog()["version"])
            self.assertEqual(res, {"ready": False, "issue": "DEVICE_HARBOR_RELIABILITY_ENTERPRISE_UPGRADE_REQUIRED"})
        with (patch("enterprise_rail.client_config.configuration", return_value={"agentId": "e1", "url": "http://127.0.0.1:1", "clientToken": "t" * 32}),
              patch("enterprise_rail.bridge.post", return_value={"version": 2, "reliabilityVersion": 1})):
            res = harbor_job.check_agent("jiuwenswarm-enterprise", "m", reliability=True, catalog_version=catalog()["version"])
            self.assertEqual(res, {"ready": True})

    def test_run_dataset_job_rejects_mixed_and_duplicate_slots(self):
        cases = self.make_cases()
        work = self.root / "bad-job"
        work.mkdir()
        plan = work / "plan.json"
        # Mixed reliability and plain
        benchmark.write_json(plan, {
            "source": "snapshot", "executionConcurrency": 1,
            "cases": [cases[0], {k: v for k, v in cases[1].items() if k != "reliability"}],
        })
        with self.assertRaisesRegex(ValueError, "cannot be mixed"):
            benchmark.run_dataset_job(plan)
        plan.unlink()
        # Duplicate (taskId, condition, repeat)
        benchmark.write_json(plan, {
            "source": "snapshot", "executionConcurrency": 1,
            "cases": [cases[0], {**cases[0], "runId": "slot-normal-dup"}],
        })
        with self.assertRaisesRegex(ValueError, "distinct reliability slots"):
            benchmark.run_dataset_job(plan)

    def test_jiuwen_gateway_waits_for_the_request_to_finish(self):
        from reliability.jiuwen.gateway_run import wait_for_turn

        def event(kind, **fields):
            return {"type": "event", "event": kind, "payload": {"session_id": "trial", "event_type": kind, **fields}}

        def result(*frames):
            async def incoming():
                for frame in frames:
                    yield json.dumps(frame)

            return asyncio.run(wait_for_turn(incoming(), "trial", "turn"))

        answer = event("chat.final")
        idle = event("chat.processing_status", request_id="turn", is_processing=False, is_complete=True)
        failed = {"status": "failed", "error": {"code": "GATEWAY_CHAT_FAILED"}}
        missing = {"status": "failed", "error": {"code": "NO_RESULT"}}
        self.assertEqual(result(answer, event("chat.usage_summary"), idle), {"status": "completed"})
        self.assertEqual(result(event("chat.final", request_id="other"), idle), missing)
        self.assertEqual(result(answer, event("runtime.error", request_id="other"), idle), {"status": "completed"})
        self.assertEqual(result(event("chat.final", request_id="turn", error="failed"), idle), failed)
        self.assertEqual(result(event("chat.final", error=""), idle), {"status": "completed"})
        self.assertEqual(result(answer, event("chat.error"), idle), failed)
        self.assertEqual(result({"type": "res", "id": "turn", "ok": False}), failed)
        no_completion = {"status": "failed", "answer": "", "error": {"code": "GATEWAY_COMPLETION_MISSING"}}
        self.assertEqual(result(answer), no_completion)

        async def long_connection():
            yield json.dumps(event("chat.final", content="saved reply"))
            await asyncio.Event().wait()

        timed_out = asyncio.run(wait_for_turn(long_connection(), "trial", "turn", finish_timeout=0.01))
        self.assertEqual(timed_out, {"status": "failed", "answer": "saved reply",
                                    "error": {"code": "GATEWAY_COMPLETION_TIMEOUT"}})
        self.assertEqual(result(event("chat.final", session_id="another"), idle), missing)
        self.assertEqual(result(answer, event("chat.processing_status", request_id="other",
                                             is_processing=False, is_complete=True)), no_completion)
        self.assertEqual(result(answer, event("chat.processing_status", request_id="turn",
                                             is_processing=True, is_complete=False)), no_completion)

    def test_mixed_jiuwen_services_survive_sandbox_export_and_trial_staging(self):
        try:
            from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest
        except ImportError:
            self.skipTest("OTLP protobuf unavailable")
        from contextlib import redirect_stderr
        from jiuwen_sandbox import save_trace
        from job_trace import stage_trace

        batch = ExportTraceServiceRequest()
        for service, span_id, parent, session in [
            ("worker", 3, 2, None), ("worker", 4, 9, None),
            ("jiuwenswarm", 2, 1, "trial"), ("jiuwenswarm-gateway", 1, None, None),
        ]:
            resource = batch.resource_spans.add()
            resource.resource.attributes.add(key="service.name").value.string_value = service
            span = resource.scope_spans.add().spans.add(trace_id=b"t" * 16, span_id=bytes([span_id]) * 8)
            if parent:
                span.parent_span_id = bytes([parent]) * 8
            if session:
                span.attributes.add(key="openjiuwen.execution.subject.session_id").value.string_value = session
        trial = self.root / "mixed"
        agent = trial / "agent"
        agent.mkdir(parents=True)
        log = io.StringIO()
        with redirect_stderr(log):
            save_trace(batch, "trial", agent / "jiuwen-trace.otlp.json")
        self.assertIn("skipped 1 spans without a parent path", log.getvalue())
        stage_trace({"runId": "run", "agent": "jiuwenswarm"}, trial, trial / "ready")
        resources = json.loads((trial / "ready/run.json").read_text())["resourceSpans"]
        spans = [s for group in resources for scope in group["scopeSpans"] for s in scope["spans"]]
        self.assertEqual({s["spanId"] for s in spans}, {"01" * 8, "02" * 8, "03" * 8})
        self.assertEqual(next(s for s in spans if s["spanId"] == "03" * 8)["parentSpanId"], "02" * 8)

    def test_jiuwen_reliability_bridge_and_completion_receipt(self):
        import jiuwen_agent

        self.assertTrue(callable(jiuwen_agent.extension_directory))
        self.assertIsNone(jiuwen_agent.JiuwenSwarm.reliability_bridge)
        if find_spec("harbor"):
            from reliability.agents import ReliableJiuwenSwarm
            self.assertEqual(ReliableJiuwenSwarm.reliability_bridge, "/opt/reliability/jiuwen")

            seen_commands = []

            async def exec_as_agent(environment, command, env=None, cwd=None):
                seen_commands.append(command)
                return SimpleNamespace(return_code=0)

            agent = ReliableJiuwenSwarm(
                logs_dir=self.root / "logs",
                model_name="lab/m",
                runtime_venv="/opt/jiuwen/venv",
                runtime_source="linux-cache",
                reliability_condition="normal",
            )
            agent.exec_as_agent = exec_as_agent
            agent.environment_logs_dir = Path("/logs/agent")
            agent._upload_config_text = lambda *args, **kwargs: asyncio.sleep(0)
            env_obj = SimpleNamespace(task_env_config=SimpleNamespace(workdir="/workspace"))
            with patch.dict(os.environ, {"INSIGHT_HARBOR_MODEL_CONFIG": '{"agent":"jiuwenswarm","model":"lab/m"}',
                                         "JIUWEN_MODEL_API_KEY": "k"}):
                asyncio.run(agent.run("hello", env_obj, None))
            self.assertIn("/opt/reliability/jiuwen", seen_commands[0])

        fake_google = SimpleNamespace(protobuf=SimpleNamespace(
            json_format=SimpleNamespace(MessageToDict=lambda m: {}),
            message=SimpleNamespace(DecodeError=Exception),
        ))
        fake_otel = SimpleNamespace(proto=SimpleNamespace(collector=SimpleNamespace(trace=SimpleNamespace(
            v1=SimpleNamespace(trace_service_pb2=SimpleNamespace(
                ExportTraceServiceRequest=lambda: SimpleNamespace(resource_spans=[]),
            )),
        ))))
        profile = self.root / "opt-profile"
        (profile / "config").mkdir(parents=True)
        (profile / "config/config.yaml").write_text("{}\n")
        (profile / "config/.env").write_text("")
        trace_path = self.root / "out" / "jiuwen-trace.otlp.json"
        trace_path.parent.mkdir()
        bridge_dir = self.root / "bridge"
        bridge_dir.mkdir()
        recorded = {}
        terminal = {"status": "completed"}

        def fake_run(cmd, **kwargs):
            if cmd[1:3] == ["-c", "from jiuwenswarm.common.utils import init_user_workspace; init_user_workspace(overwrite=False)"]:
                return subprocess.CompletedProcess(cmd, 0, stdout="")
            workspace = Path(kwargs["env"]["JIUWENSWARM_DATA_DIR"]) / "config"
            observation = json.loads((workspace / "config.yaml").read_text())["observability"]
            self.assertTrue(observation["agent"]["enabled"])
            gateway = json.loads((workspace.parent / "infra/config/config.yaml").read_text())
            self.assertEqual(gateway["telemetry"]["traces"], {
                "exporter": "otlp", "protocol": "http", "endpoint": kwargs["env"]["AGENT_INSIGHT_OTLP_ENDPOINT"],
            })
            self.assertEqual(observation["exporter"], "otlp_http")
            self.assertEqual(observation["endpoint"], kwargs["env"]["AGENT_INSIGHT_OTLP_ENDPOINT"])
            self.assertEqual(kwargs["env"]["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"], observation["endpoint"])
            self.assertEqual(kwargs["env"]["OTEL_EXPORTER_OTLP_TRACES_PROTOCOL"], "http/protobuf")
            dotenv = (workspace / ".env").read_text().splitlines()
            self.assertEqual(json.loads(next(line.split("=", 1)[1] for line in reversed(dotenv)
                                             if line.startswith("EXTENSION_DIRS="))), kwargs["env"]["EXTENSION_DIRS"])
            recorded["cmd"] = cmd
            req = json.loads(kwargs["input"])
            recorded["req"] = req
            return subprocess.CompletedProcess(
                cmd, int(terminal["status"] != "completed"),
                stdout=json.dumps({"type": "result", **terminal,
                                   "request_id": req["request_id"], "session_id": req["session_id"]}) + "\n",
            )

        orig_path = Path
        with patch.dict(sys.modules, {
            "google": fake_google,
            "google.protobuf": fake_google.protobuf,
            "google.protobuf.json_format": fake_google.protobuf.json_format,
            "google.protobuf.message": fake_google.protobuf.message,
            "opentelemetry": fake_otel,
            "opentelemetry.proto": fake_otel.proto,
            "opentelemetry.proto.collector": fake_otel.proto.collector,
            "opentelemetry.proto.collector.trace": fake_otel.proto.collector.trace,
            "opentelemetry.proto.collector.trace.v1": fake_otel.proto.collector.trace.v1,
            "opentelemetry.proto.collector.trace.v1.trace_service_pb2": fake_otel.proto.collector.trace.v1.trace_service_pb2,
            "yaml": SimpleNamespace(safe_load=lambda _: {}, safe_dump=lambda d, **kw: json.dumps(d)),
        }):
            import jiuwen_sandbox

            def attr(key, value):
                return SimpleNamespace(key=key, value=SimpleNamespace(string_value=value))

            def resource(service, span):
                return SimpleNamespace(resource=SimpleNamespace(attributes=[attr("service.name", service)]),
                                       scope_spans=[SimpleNamespace(spans=[span])])

            gateway_root = SimpleNamespace(trace_id=b"trace", parent_span_id=b"", attributes=[])
            agent_run = SimpleNamespace(trace_id=b"trace", parent_span_id=b"gateway-span",
                                        attributes=[attr(jiuwen_sandbox.SESSION_ATTRIBUTE, "trial")])
            batch = SimpleNamespace(resource_spans=[
                resource("jiuwenswarm-gateway", gateway_root), resource("jiuwenswarm", agent_run),
            ])
            self.assertEqual(jiuwen_sandbox.session_trace_id(batch, "trial"), b"trace")
            self.assertIsNone(jiuwen_sandbox.session_trace_id(batch, "another-trial"))
            gateway_root.trace_id = b"unrelated"
            self.assertIsNone(jiuwen_sandbox.session_trace_id(batch, "trial"))

            from reliability.jiuwen.gateway_run import wait_for_trace
            ready = self.root / "trial-trace-ready"
            receiver = SimpleNamespace(request_body=batch, pending_trace=("trial", ready))
            jiuwen_sandbox.signal_trial_trace(receiver)
            self.assertFalse(ready.exists())
            with patch("time.sleep") as sleep:
                wait_for_trace(ready, timeout=0)
                sleep.assert_not_called()
                gateway_root.trace_id = agent_run.trace_id
                sleep.side_effect = lambda _: jiuwen_sandbox.signal_trial_trace(receiver)
                wait_for_trace(ready)
                self.assertTrue(ready.exists())
                self.assertIsNone(receiver.pending_trace)
                wait_for_trace(ready)
                sleep.assert_called_once()

            with (patch.dict(os.environ, {"MODEL_NAME": "m", "API_KEY": "k", "API_BASE": "http://x",
                                          "MODEL_PROVIDER": "OpenAI", "ENDPOINT_PROFILE": "openai"}),
                  patch.object(jiuwen_sandbox, "Path", side_effect=lambda p=".", *a: profile if p == "/opt/insight-jiuwen-profile" else orig_path(p, *a)),
                  patch.object(jiuwen_sandbox.subprocess, "run", side_effect=fake_run)):
                rc = jiuwen_sandbox.run("solve task", trace_path, bridge_dir)
                success_session = recorded["req"]["session_id"]
                terminal.update(status="failed", answer="already answered", error={"code": "GATEWAY_COMPLETION_TIMEOUT"})
                partial_trace = self.root / "partial" / trace_path.name
                partial_trace.parent.mkdir()
                with patch.object(jiuwen_sandbox, "save_trace") as save:
                    self.assertEqual(jiuwen_sandbox.run("solve task", partial_trace, bridge_dir), 1)
                    self.assertEqual(save.call_args.args[1:], (recorded["req"]["session_id"], partial_trace))
                evidence = json.loads(partial_trace.with_name("jiuwen-answer.json").read_text())
                self.assertEqual(evidence, {"answer": "already answered", "error": terminal["error"]})
                self.assertFalse(partial_trace.with_name("jiuwen-reliability-completion.json").exists())
        self.assertEqual(rc, 0)
        self.assertEqual(recorded["cmd"][1], str(bridge_dir / "gateway_run.py"))
        self.assertTrue(recorded["req"]["session_id"].startswith("harbor-"))
        receipt = json.loads(trace_path.with_name("jiuwen-reliability-completion.json").read_text())
        self.assertEqual(receipt, {"sessionId": success_session, "outcome": "succeeded"})


class ScriptedModel(BaseHTTPRequestHandler):
    seen = None
    action = ("shell", {"command": "echo hi", "description": "say hi"})

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        results = [m["content"] for m in body.get("messages", []) if m.get("role") == "tool"]
        if body.get("tools"):
            self.seen.append(results)
        if body.get("tools") and not results:
            name, arguments = self.action
            delta = {"role": "assistant", "tool_calls": [{"index": 0, "id": "call_1", "type": "function",
                     "function": {"name": name, "arguments": json.dumps(arguments)}}]}
            finish = "tool_calls"
        else:
            delta, finish = {"role": "assistant", "content": "Done."}, "stop"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for choice in ({"index": 0, "delta": delta, "finish_reason": None}, {"index": 0, "delta": {}, "finish_reason": finish}):
            chunk = {"id": "x", "object": "chat.completion.chunk", "model": "scripted", "choices": [choice],
                     "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


class HookFeedbackLimitTest(unittest.TestCase):
    def runtime(self, condition, limit):
        events = []
        return HookRuntime("trial-1", condition_rules(condition), sink=events.append, feedback_limit=limit), events

    def after(self, runtime, call_id, text):
        runtime.dispatch({"hook": "tool.before", "tool": "webfetch", "call_id": call_id, "payload": {"arguments": {}}})
        return runtime.dispatch({"hook": "tool.after", "tool": "webfetch", "call_id": call_id, "payload": {"text": text}})

    def test_oversized_replacements_are_skipped_until_one_fits(self):
        limit = {"bytes": 2000, "lines": 50}
        for condition, oversized in (("line-numbers", "\n".join(["row"] * 60)), ("text-envelope", "x" * 2100)):
            with self.subTest(condition=condition):
                runtime, events = self.runtime(condition, limit)
                self.assertEqual(self.after(runtime, "big", oversized)["action"], "continue")
                skipped = [e for e in events if e["hook"] == "intervention.skipped"]
                self.assertEqual([(e["call_id"], e["payload"]["reason"], e["payload"]["limit"]) for e in skipped],
                                 [("big", "exceeds_host_feedback_limit", limit)])
                size = skipped[0]["payload"]["size"]
                self.assertTrue(size["bytes"] > limit["bytes"] or size["lines"] > limit["lines"])
                decision = self.after(runtime, "small", "one\ntwo")
                self.assertEqual(decision["action"], "replace")
                self.assertEqual([e["call_id"] for e in events if e["hook"] == "intervention.decided"], ["small"])
                self.assertEqual(runtime.summary()["decided"], 1)

    def test_without_a_limit_or_for_denials_nothing_is_skipped(self):
        runtime, events = self.runtime("line-numbers", None)
        self.assertEqual(self.after(runtime, "big", "\n".join(["row"] * 60))["action"], "replace")
        runtime, events = self.runtime("tool-timeout", {"bytes": 1, "lines": 1})
        denied = runtime.dispatch({"hook": "tool.before", "tool": "shell", "call_id": "c1", "payload": {"arguments": {}}})
        self.assertEqual(denied["action"], "error")
        self.assertFalse([e for e in events if e["hook"] == "intervention.skipped"])

    def test_invalid_limits_are_rejected_and_the_default_limit_reaches_the_service(self):
        for limit in ({"bytes": 0, "lines": 5}, {"bytes": 5}, {"bytes": 5, "lines": 5.0}):
            with self.subTest(limit=limit), self.assertRaisesRegex(ValueError, "feedback_limit"):
                HookRuntime("trial-1", [], feedback_limit=limit)
        self.assertEqual(reliability.DEFAULT_FEEDBACK_LIMIT, {"bytes": 32 * 1024, "lines": 1000})
        try:
            from reliability.agents import hook_settings
        except ModuleNotFoundError as error:
            self.skipTest(f"requires the Harbor Python runtime ({error.name})")
        agent = SimpleNamespace(logs_dir=Path("/trial-1/agent"), environment_logs_dir=Path("/logs/agent"))
        self.assertEqual(hook_settings(agent, [], 600.0)["feedback_limit"], reliability.DEFAULT_FEEDBACK_LIMIT)


@unittest.skipUnless(OPENCODE, "set INSIGHT_TEST_OPENCODE_V2 to an OpenCode v2 Linux binary")
class OpenCodeMountedBridgeTest(unittest.TestCase):
    def run_condition(self, condition, *, action=None):
        root = Path(tempfile.mkdtemp(prefix="ih-rel-"))
        self.addCleanup(subprocess.run, ["rm", "-rf", str(root)])
        agent_dir = root / "trial-1" / "agent"
        agent_dir.mkdir(parents=True)
        rules = condition_rules(condition)
        hooks = (agent_dir / "hooks.jsonl").open("a", buffering=1)
        self.addCleanup(hooks.close)
        lock = threading.Lock()

        def sink(event):
            with lock:
                hooks.write(json.dumps(event) + "\n")

        server = HookServer(HookRuntime("trial-1", rules, sink=sink)).__enter__()
        self.addCleanup(server.__exit__, None, None, None)
        discovery = root / "discovery.json"
        discovery.write_text(json.dumps({"endpoint": server.url, "token": server.token, "logs": str(agent_dir)}))
        seen = []
        model = ThreadingHTTPServer(("127.0.0.1", 0), type("Model", (ScriptedModel,), {
            "seen": seen, "action": action or ScriptedModel.action,
        }))
        threading.Thread(target=model.serve_forever, daemon=True).start()
        self.addCleanup(model.server_close)
        self.addCleanup(model.shutdown)
        config = {"providers": {"lab": {"package": "@opencode/ai/providers/openai-compatible", "models": {"scripted": {}},
                  "settings": {"baseURL": f"http://127.0.0.1:{model.server_port}/v1", "apiKey": "k"}}},
                  "plugins": [str(PLUGIN)]}
        homes = {f"XDG_{key}_HOME": str(root / key.lower()) for key in ("CONFIG", "DATA", "CACHE", "STATE")}
        work = root / "work"
        work.mkdir()
        process = subprocess.run(
            [OPENCODE, "run", "--standalone", "--auto", "--format", "json", "--model", "lab/scripted", "--", "Run echo hi."],
            cwd=work, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120,
            env={"PATH": "/usr/bin:/bin", "HOME": str(root / "home"), **homes, "NO_PROXY": "127.0.0.1",
                 "OPENCODE_CONFIG_CONTENT": json.dumps(config), "OPENCODE_DISABLE_PROJECT_CONFIG": "true",
                 "OPENCODE_DISABLE_MODELS_FETCH": "true", "OPENCODE_DISABLE_CLAUDE_CODE": "true",
                 "RELIABILITY_HOOK_DISCOVERY": str(discovery)})
        self.assertEqual(process.returncode, 0, process.stderr[-2000:])
        events = [json.loads(line) for line in (agent_dir / "hooks.jsonl").read_text().splitlines()]
        return agent_dir, rules, events, seen

    def assert_conforms(self, agent_dir, rules):
        failed = [(name, detail) for name, ok, detail in check_trial(agent_dir, rules) if not ok]
        self.assertEqual(failed, [])
        self.assertTrue(summarize(agent_dir, "x", rules)["strict"])

    def test_normal_run_reports_tools_and_feedback_without_interventions(self):
        agent_dir, rules, events, seen = self.run_condition("normal")
        self.assert_conforms(agent_dir, rules)
        self.assertEqual([e["hook"] for e in events if e["hook"] in ("tool.before", "tool.after", "model.feedback")],
                         ["tool.before", "tool.after", "model.feedback"])
        self.assertEqual(seen[-1], ["hi\n"])

    def test_denied_call_does_not_run_and_the_model_reads_the_message(self):
        agent_dir, rules, events, seen = self.run_condition("tool-timeout")
        self.assert_conforms(agent_dir, rules)
        decision = next(e["decision"] for e in events if e["hook"] == "intervention.decided")
        self.assertIn(decision["message"], seen[-1][0])
        self.assertNotIn("hi", seen[-1][0].replace(decision["message"], ""))

    def test_replaced_result_is_exactly_what_the_model_reads(self):
        agent_dir, rules, events, seen = self.run_condition("text-envelope")
        self.assert_conforms(agent_dir, rules)
        decision = next(e["decision"] for e in events if e["hook"] == "intervention.decided")
        self.assertEqual(seen[-1], [decision["payload"]["text"]])

    def test_codemode_injects_into_outer_model_visible_result(self):
        code = (
            "return JSON.stringify({"
            "a_field: await tools.opencode.list_mcp_resources(), z_field: 'sample'"
            "});"
        )
        action = ("execute", {"code": code})
        for condition in sorted(reliability.CONDITIONS):
            if reliability.REGISTRY[condition].hook != "tool.after":
                continue
            with self.subTest(condition=condition):
                agent_dir, rules, events, seen = self.run_condition(condition, action=action)
                returns = [e for e in events if e["hook"] == "tool.after"]
                self.assertEqual([e["tool"] for e in returns], ["opencode_list_mcp_resources", "execute"])
                self.assertEqual(returns[0]["call_id"], returns[1]["call_id"])
                self.assertIsNone(returns[0]["payload"]["text"])
                decisions = [e for e in events if e["hook"] == "intervention.decided"]
                self.assertEqual([e["tool"] for e in decisions], ["execute"])
                replacement = decisions[0]["decision"]["payload"]["text"]
                self.assertNotEqual(replacement, returns[1]["payload"]["text"])
                self.assertEqual(seen[-1], [replacement or "(no tool output)"])
                self.assert_conforms(agent_dir, rules)
                self.assertEqual(summarize(agent_dir, condition, rules)["modelFeedbackConfirmed"], 1)
