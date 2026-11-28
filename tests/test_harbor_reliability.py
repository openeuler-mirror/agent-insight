"""Reliability perturbations on the Harbor path: requests, command, receipt and the OpenCode v2 bridge.

The bridge test runs the real OpenCode v2 CLI on the host against a scripted
model and the real hook service; set INSIGHT_TEST_OPENCODE_V2 to its binary
(for example the harness cache's ``opencode-v2/<version>/linux/<arch>/opencode``).
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import patch

from services.harbor import benchmark
from services.harbor.reliability import condition_rules, requested_rules
from services.harbor.reliability.evidence import check_trial, summarize
from services.harbor.reliability.hook.runtime import HookRuntime
from services.harbor.reliability.hook.server import HookServer

PLUGIN = Path(__file__).resolve().parents[1] / "services" / "harbor" / "reliability" / "opencode"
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

    def answer(self, agent, reliability, mounted, error="expected one completed trial"):
        request = benchmark.dispatch(self.store, self.version, "task-a", agent, "fixture/probe", self.root / "outbox",
                                     reliability=reliability)
        env = {"INSIGHT_HARBOR_MODEL_CONFIG": json.dumps({"agent": agent, "model": "fixture/probe"}),
               "INSIGHT_HARBOR_OPENCODE": json.dumps({"agent": "build", "version": "2.2.0"})}
        with (patch.dict(os.environ, env), patch.object(benchmark, "mirror_settings", return_value=benchmark.mirror_settings({})),
              patch.object(benchmark.subprocess, "run") as run):
            with self.assertRaisesRegex(ValueError, error):
                benchmark.answer(self.root / "outbox" / request["runId"], self.root / "client", mounted=mounted)
        return run.call_args.args[0] if run.called else None

    def test_mounted_opencode_runs_the_reliable_agent_with_the_requested_rules(self):
        args = self.answer("opencode-host.build", {"condition": "text-envelope"}, mounted=True)
        self.assertEqual(args[args.index("-a") + 1], benchmark.RELIABLE_OPENCODE_MOUNTED_IMPORT)
        kwargs = [args[i + 1] for i, value in enumerate(args) if value == "--ak"]
        self.assertIn("reliability_condition=text-envelope", kwargs)
        self.assertIn("reliability_rules=" + json.dumps(condition_rules("text-envelope")), kwargs)
        self.assertIn("agent_timeout_sec=600", kwargs)
        self.assertIn("native_agent=build", kwargs)

    def test_reliability_needs_the_mounted_opencode(self):
        self.assertIsNone(self.answer("opencode-host.build", {"condition": "normal"}, mounted=False,
                                      error="挂载运行的本机 OpenCode"))

    def test_receipts_accept_the_reliable_agent(self):
        request = {"agent": "opencode-host.build", "model": "fixture/probe"}
        agent = {"name": None, "import_path": benchmark.RELIABLE_OPENCODE_MOUNTED_IMPORT, "model_name": "fixture/probe",
                 "kwargs": {"native_agent": "build"}}
        self.assertTrue(benchmark.matches_agent({"config": {"agent": agent}, "agent_info": {"name": "reliable-opencode-mounted"}},
                                                request))


class ScriptedModel(BaseHTTPRequestHandler):
    """OpenAI-compatible model: call ``shell`` once, then finish; records the tool results it reads."""
    seen = None

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        results = [m["content"] for m in body.get("messages", []) if m.get("role") == "tool"]
        if body.get("tools"):
            self.seen.append(results)
        if body.get("tools") and not results:
            delta = {"role": "assistant", "tool_calls": [{"index": 0, "id": "call_1", "type": "function",
                     "function": {"name": "shell", "arguments": json.dumps({"command": "echo hi", "description": "say hi"})}}]}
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


@unittest.skipUnless(OPENCODE, "set INSIGHT_TEST_OPENCODE_V2 to an OpenCode v2 Linux binary")
class OpenCodeV2BridgeTest(unittest.TestCase):
    """Drive the bridge inside the real OpenCode v2 against the real hook service."""

    def run_condition(self, condition):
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
        model = ThreadingHTTPServer(("127.0.0.1", 0), type("Model", (ScriptedModel,), {"seen": seen}))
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


if __name__ == "__main__":
    unittest.main()
