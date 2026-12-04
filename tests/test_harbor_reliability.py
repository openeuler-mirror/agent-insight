"""Reliability perturbations on the Harbor path: requests, command, receipt and the OpenCode v2 bridge.

The bridge test runs the real OpenCode v2 CLI on the host against a scripted
model and the real hook service; set INSIGHT_TEST_OPENCODE_V2 to its binary
(for example the harness cache's ``opencode-v2/<version>/linux/<arch>/opencode``).
"""
import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from services.harbor import benchmark
from services.harbor import reliability
from services.harbor.reliability import DEFAULT_CONDITIONS, catalog, condition_rules, requested_rules
from services.harbor.reliability.evidence import check_trial, summarize
from services.harbor.reliability.hook.opencode_completion import FILENAME, collect
from services.harbor.reliability.hook.runtime import HookRuntime
from services.harbor.reliability.hook.server import HookServer

HARBOR_DIR = Path(__file__).resolve().parents[1] / "services" / "harbor"
sys.path.insert(0, str(HARBOR_DIR))
PLUGIN = HARBOR_DIR / "reliability" / "opencode"
OPENCODE = os.environ.get("INSIGHT_TEST_OPENCODE_V2")


class ReliabilityRequestTest(unittest.TestCase):
    def test_conditions_expand_to_one_rule_and_normal_to_none(self):
        self.assertEqual(condition_rules("normal"), [])
        self.assertEqual(requested_rules({"condition": "tool-timeout", "perturbTools": ["shell"], "maxInjections": 2}),
                         ("tool-timeout", [{"method": "tool-timeout", "targets": ["shell"], "probability": 1.0,
                                            "max_injections": 2, "seed": 0}]))
        for bad in ({"condition": "unknown"}, {"condition": "tool-timeout", "maxInjections": 0},
                    {"condition": "tool-timeout", "perturbTools": ["*", "shell"]}, {"condition": "normal", "extra": 1}):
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


class OpenCodeV2TrajectoryTest(unittest.TestCase):
    def test_final_reply_outside_a_step_becomes_the_last_agent_step(self):
        try:
            from opencode_v2 import OpenCodeV2
        except ModuleNotFoundError as error:
            self.skipTest(f"requires the Harbor Python runtime ({error.name})")
        events = [{"type": "step_start", "part": {}}, {"type": "tool_use", "part": {"type": "tool", "tool": "shell",
                   "callID": "c1", "state": {"status": "completed", "input": {"command": "ls"}, "output": "a"}}},
                  {"type": "step_finish", "part": {}}, {"type": "text", "part": {"type": "text", "text": "Done."}}]
        with tempfile.TemporaryDirectory() as directory:
            trajectory = OpenCodeV2(logs_dir=Path(directory), model_name="lab/m")._convert_events_to_trajectory(events)
        self.assertEqual([(step.message, [c.function_name for c in step.tool_calls or []]) for step in trajectory.steps],
                         [("", ["shell"]), ("Done.", [])])

    def test_a_final_step_left_open_by_an_exit_keeps_its_reply(self):
        try:
            from opencode_v2 import OpenCodeV2
        except ModuleNotFoundError as error:
            self.skipTest(f"requires the Harbor Python runtime ({error.name})")
        reply = "The answer is 60.\nRELIABILITY_CONFIDENCE: 0.85"
        events = [{"type": "step_start", "part": {}}, {"type": "tool_use", "part": {"type": "tool", "tool": "shell",
                   "callID": "c1", "state": {"status": "completed", "input": {"command": "ls"}, "output": "a"}}},
                  {"type": "step_finish", "part": {}}, {"type": "step_start", "part": {}},
                  {"type": "text", "part": {"type": "text", "text": reply}}]
        with tempfile.TemporaryDirectory() as directory:
            trajectory = OpenCodeV2(logs_dir=Path(directory), model_name="lab/m")._convert_events_to_trajectory(events)
        self.assertEqual(trajectory.steps[-1].message, reply)

    def test_the_reply_reprinted_after_an_error_is_kept_once(self):
        try:
            from opencode_v2 import OpenCodeV2
        except ModuleNotFoundError as error:
            self.skipTest(f"requires the Harbor Python runtime ({error.name})")
        tool = {"type": "tool_use", "part": {"type": "tool", "tool": "shell", "callID": "c1",
                "state": {"status": "completed", "input": {"command": "ls"}, "output": "a"}}}
        text = lambda value: {"type": "text", "part": {"type": "text", "text": value}}
        error = {"type": "error", "error": {"type": "provider.invalid-output", "message": "no finish_reason"}}
        streams = {
            # Each retry streams the reply in a step left open; the reprint repeats the last one.
            "retried": [{"type": "step_start"}, tool, {"type": "step_finish"}, {"type": "step_start"},
                        text("Done."), error, {"type": "step_start"}, text("Done."), error, text("Done.")],
            # The provider blocked the reply, so only the reprint carries it.
            "blocked": [{"type": "step_start"}, tool, {"type": "step_finish"}, error, text("Done.")],
            # The connection dropped before any reply: no empty agent step.
            "dropped": [{"type": "step_start"}, tool, {"type": "step_finish"}, {"type": "step_start"},
                        {"type": "step_start"}, error],
            # Without an error, two equal replies are two replies.
            "twice": [{"type": "step_start"}, text("Done."), {"type": "step_finish"}, text("Done.")],
        }
        expected = {"retried": ["Done."], "blocked": ["Done."], "dropped": [], "twice": ["Done.", "Done."]}
        for name, events in streams.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as directory:
                trajectory = OpenCodeV2(logs_dir=Path(directory), model_name="lab/m")._convert_events_to_trajectory(events)
                self.assertEqual([step.message for step in trajectory.steps if not step.tool_calls], expected[name])

    def test_the_run_keeps_opencode_log_and_its_exit_code(self):
        try:
            from harbor.agents.installed.base import NonZeroAgentExitCodeError
            from opencode_v2 import OpenCodeV2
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

            agent = OpenCodeV2(logs_dir=root / "host", model_name="lab/m")
            agent.executable = str(fake)
            agent.exec_as_agent = exec_as_agent
            agent.environment_logs_dir = root / "logs"
            prefix = f"export XDG_DATA_HOME={root / 'data'}; "
            for code in ("0", "1"):
                with self.subTest(exit=code):
                    run = agent._run_cli(SimpleNamespace(), "task", "lab/m", {"FAKE_EXIT": code}, prefix=prefix)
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
            from opencode_v2 import OpenCodeV2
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
                agent = OpenCodeV2(logs_dir=Path(directory), model_name="lab/m")
                agent.exec_as_agent = exec_as_agent
                with self.assertRaises(NetworkConnectionError) as raised:
                    asyncio.run(agent._run_cli(SimpleNamespace(), "task", "lab/m", {}))
                self.assertTrue(str(raised.exception).startswith(expected), str(raised.exception))
                self.assertIn("opencode.txt", commands[-1])


class ReliabilityCommandTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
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
        with (patch.dict(os.environ, env), patch.object(benchmark, "mirror_settings", return_value=benchmark.mirror_settings({})),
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
        # Other Agents cannot carry a reliability request; the local OpenCode itself always runs mounted.
        self.assertIsNone(self.answer("opencode-v2", {"condition": "normal"}, mounted=False,
                                      error="需要挂载执行机上的 OpenCode 或 xiaoO"))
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
                            "binary_sha256": "a" * 64, "version": "0.3.0"}
        result = {"config": {"agent": config}, "agent_info": {"name": "reliable-xiaoo-mounted", "version": "0.3.0"}}
        self.assertTrue(benchmark.matches_agent(result, request))
        plain_request = {key: value for key, value in request.items() if key != "reliability"}
        self.assertFalse(benchmark.matches_agent(result, plain_request))
        config["import_path"] = benchmark.CUSTOM_AGENTS["xiaoo"]
        result["agent_info"]["name"] = "xiaoo"
        self.assertFalse(benchmark.matches_agent(result, request))
        self.assertTrue(benchmark.matches_agent(result, plain_request))

    def receive(self, with_evidence, exception=None, reward=1, hooks=None, condition=None):
        request = benchmark.dispatch(self.store, self.version, "task-a", "opencode-host.build", "fixture/probe",
                                     self.root / "outbox", reliability={"condition": "tool-timeout"})
        client_run = self.root / "client-run"
        archive = client_run / "submission"
        (archive / "reliability").mkdir(parents=True)
        agent = {"name": None, "import_path": benchmark.RELIABLE_OPENCODE_MOUNTED_IMPORT, "model_name": "fixture/probe",
                 "kwargs": {"native_agent": "build"}}
        (archive / "result.json").write_text(json.dumps({
            "id": "trial-1", "trial_name": "task-a__trial", "task_name": "task-a", "config": {"agent": agent}, "agent_info": {"name": "reliable-opencode-mounted"},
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
                with self.assertRaisesRegex(ValueError, "ApiRateLimitError"):
                    benchmark.completed_result(trial, accept_graded_failures=True)

    def test_failures_without_a_valid_reward_are_still_rejected(self):
        setup = {"exception_type": "AgentSetupTimeoutError", "exception_message": "setup timed out",
                 "policy": {"should_retry": True, "should_grade": False, "has_valid_reward": False}}
        with self.assertRaisesRegex(ValueError, "Harbor trial incomplete: AgentSetupTimeoutError"):
            self.receive(with_evidence=True, exception=setup)

    def test_graded_failures_are_only_accepted_for_reliability_runs(self):
        with tempfile.TemporaryDirectory() as directory:
            trial = Path(directory)
            (trial / "result.json").write_text(json.dumps({"finished_at": "x", "exception_info": {
                "exception_type": "AgentTimeoutError", "policy": {"has_valid_reward": True}}}))
            self.assertEqual(benchmark.completed_result(trial, accept_graded_failures=True)["finished_at"], "x")
            with self.assertRaisesRegex(ValueError, "AgentTimeoutError"):
                benchmark.completed_result(trial)

    def test_receive_rejects_a_reliability_submission_without_evidence(self):
        with self.assertRaisesRegex(ValueError, "缺少可靠性证据"):
            self.receive(with_evidence=False)

    def test_receipts_accept_the_reliable_agent(self):
        request = {"agent": "opencode-host.build", "model": "fixture/probe"}
        agent = {"name": None, "import_path": benchmark.RELIABLE_OPENCODE_MOUNTED_IMPORT, "model_name": "fixture/probe",
                 "kwargs": {"native_agent": "build"}}
        self.assertTrue(benchmark.matches_agent({"config": {"agent": agent}, "agent_info": {"name": "reliable-opencode-mounted"}},
                                                request))


class ScriptedModel(BaseHTTPRequestHandler):
    """OpenAI-compatible model that calls one configured tool and records its result."""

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
    """A replacement the host would truncate is skipped and the intervention moves to the next eligible call."""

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
        # Our own default for every Agent, below OpenCode 2.2.0's 2000 lines / 50 KiB.
        self.assertEqual(reliability.DEFAULT_FEEDBACK_LIMIT, {"bytes": 32 * 1024, "lines": 1000})
        try:
            from services.harbor.reliability.agents import hook_settings
        except ModuleNotFoundError as error:
            self.skipTest(f"requires the Harbor Python runtime ({error.name})")
        agent = SimpleNamespace(logs_dir=Path("/trial-1/agent"), environment_logs_dir=Path("/logs/agent"))
        self.assertEqual(hook_settings(agent, [], 600.0)["feedback_limit"], reliability.DEFAULT_FEEDBACK_LIMIT)


@unittest.skipUnless(OPENCODE, "set INSIGHT_TEST_OPENCODE_V2 to an OpenCode v2 Linux binary")
class OpenCodeV2BridgeTest(unittest.TestCase):
    """Drive the bridge inside the real OpenCode v2 against the real hook service."""

    def run_condition(self, condition, *, action=None):
        """Return hook events and provider-visible results from one scripted tool invocation."""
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
        """Exercise every output perturbation on the same nested Code Mode call."""
        # A compact object with ordered snake_case keys makes every JSON transform applicable.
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
                # OpenCode encodes an empty tool result using this placeholder in the provider request.
                self.assertEqual(seen[-1], [replacement or "(no tool output)"])
                self.assert_conforms(agent_dir, rules)
                self.assertEqual(summarize(agent_dir, condition, rules)["modelFeedbackConfirmed"], 1)


if __name__ == "__main__":
    unittest.main()
