"""Local protocol tests. These do not establish framework performance or availability."""

import contextlib
import csv
import importlib
import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[4]
TOOL = ROOT / "tools/collector_performance"
with patch.object(sys, "path", [str(TOOL), *sys.path]):
    bench = importlib.import_module("collector_performance")


@contextlib.contextmanager
def worker(framework="dify", arm="full"):
    args = SimpleNamespace(
        framework=framework,
        subagents=0,
        reads=0,
        driver="driver",
        scenario="concurrent",
        replay=False,
        dsh_live=False,
        pass_env=[],
        command_json=None,
        token="secret-for-test",
        dest=None,
    )
    with tempfile.TemporaryDirectory() as folder:
        lane = bench.Lane(args, arm, Path(folder), "fixture")
        try:
            lane.prepare()
            lane.start = 0
            lane.text = "fixture"
            lane.end = 2
            lane.driver_completed = {"id": "fixture", "children": [], "reads": 0}
            lane.proc = SimpleNamespace(returncode=0)
            yield lane
        finally:
            lane.proc = None
            lane.close()


def upload(lane, ack=b"{}", key=None, body=None):
    post = bench.send
    if body is None:
        body = {"resourceSpans": [{"scopeSpans": [{"spans": [{"name": "fixture"}]}]}]}
    with patch.object(bench, "send", return_value=(200, ack)) as receiver:
        status, _ = post(
            bench.url(lane.relay.origin),
            lane.base + "traces",
            json.dumps(body).encode(),
            {"Content-Type": "application/json", "Authorization": "Bearer " + (key or lane.key)},
        )
    return status, receiver


class PerformanceTest(unittest.TestCase):
    def test_cli_help_and_discovery_without_site_packages_or_credentials(self):
        def run(flag):
            return subprocess.check_output(
                [sys.executable, "-B", "-S", str(TOOL / "collector_performance.py"), flag],
                env={"PYTHONUTF8": "1", "PATH": ""},
                encoding="utf-8",
            )

        help_text = run("--help")
        for name in ("AGENT_INSIGHT_PLATFORM_URL", "AGENT_INSIGHT_CAPTURE_TOKEN", "个人上报 Key"):
            self.assertIn(name, help_text)
        guide = (TOOL / "README.md").read_text(encoding="utf-8")
        for content in (guide, help_text):
            self.assertIn("tools/collector_performance/collector_performance.py", content)
        documented = set(re.findall(r"^\| `(--[a-z-]+)` \|", guide, re.MULTILINE))
        self.assertEqual(documented, set(re.findall(r"^  (--[a-z-]+)\b", help_text, re.MULTILINE)))
        for flag in ("--list-frameworks", "--detect"):
            rows = [line.rstrip("\t").split("\t") for line in run(flag).splitlines()]
            self.assertEqual([row[0] for row in rows], list(bench.TARGETS))
            self.assertTrue(all(len(row) == (5 if flag == "--detect" else 4) for row in rows))

    def test_external_environments_are_isolated(self):
        self.assertEqual(len(bench.TARGETS), 21)
        for name in bench.TARGETS:
            with self.subTest(name=name), worker(name, "baseline") as baseline, worker(name) as full:
                self.assertNotIn("AGENT_INSIGHT_CAPTURE_TOKEN", baseline.env)
                self.assertFalse(any(k.startswith("OTEL_") for k in baseline.env))
                self.assertNotIn(full.args.token, full.env.values())
                self.assertEqual(full.env["AGENT_INSIGHT_CAPTURE_TOKEN"], full.key)
                self.assertNotEqual(full.env["HOME"], baseline.env["HOME"])
                for signal in full.signals:
                    self.assertEqual(
                        full.env["OTEL_EXPORTER_OTLP_" + signal.upper() + "_ENDPOINT"],
                        full.relay.origin + full.base + signal,
                    )
                if name == "actrail":
                    self.assertIn(full.key, Path(full.env["BENCH_ACTRAIL_EXPORTER"]).read_text())
                if name == "dify":
                    self.assertEqual(
                        full.env["OTLP_TRACE_ENDPOINT"], full.env["AGENT_INSIGHT_OTLP_TRACES_URL"]
                    )
                if name == "codeagent":
                    self.assertEqual(full.env["OTEL_EXPORTER_OTLP_LOGS_PROTOCOL"], "http/json")

    def test_relay_and_driver_evidence(self):
        with worker() as lane:
            self.assertEqual(lane.result()["error"], "upload")
            self.assertEqual(upload(lane, key="wrong")[0], 403)
            status, receiver = upload(lane)
            self.assertEqual(status, 200)
            self.assertEqual(receiver.call_args.args[-1]["Authorization"], "Bearer " + lane.args.token)
            self.assertTrue(lane.result()["success"])
            self.assertNotIn("firstTextMs", lane.result())
            lane.text = ""
            self.assertEqual(lane.result()["error"], "driver_evidence")
            lane.text = "fixture"
            lane.children = 2
            lane.reads = 2
            lane.driver_completed.update(reads=4, children=["one", "one"])
            self.assertEqual(lane.result()["error"], "driver_evidence")
            lane.driver_completed.update(children=["one", "two"])
            self.assertTrue(lane.result()["success"])
        with worker(arm="baseline") as lane:
            status, receiver = upload(lane)
            self.assertEqual(status, 409)
            receiver.assert_not_called()
            self.assertEqual(lane.result()["error"], "baseline_emitted")

    def test_empty_and_partial_batches_cannot_be_hidden_by_a_later_success(self):
        for params in ({"body": {"resourceSpans": []}}, {"ack": b'{"partialSuccess":{"rejectedSpans":1}}'}):
            with self.subTest(params=params), worker() as lane:
                self.assertNotEqual(upload(lane, **params)[0], 200)
                self.assertEqual(upload(lane)[0], 200)
                self.assertEqual(lane.result()["error"], "upload")

    def test_paired_metrics(self):
        def group(i, ok=True):
            return {
                arm: {
                    "samples": [{"success": ok or arm == "baseline", "durationMs": i}],
                    "cpuPct": i,
                    "memoryPct": i,
                    "diskPct": 0,
                }
                for arm in bench.ARMS
            }

        valid = [group(i) for i in range(1, 21)]
        invalid = bench.summary([group(1000, False)])
        self.assertTrue(all(row["baseline"] is None and row["full"] is None for row in invalid["metrics"]))
        result = bench.summary([*valid, group(1000, False)])
        self.assertEqual((result["attempts"], result["paired"], result["pairedWaves"]), (21, 20, 20))
        self.assertEqual([m["baseline"] for m in result["metrics"]], [10.5, 10.5, 20, 0])
        self.assertIsNone(result["metrics"][-1]["changePct"])

    def test_report_displays_units_and_keeps_numeric_exports(self):
        meta = dict(framework="opencode", scenario="concurrent", model="controlled", system="test",
                    cores=1, memoryMiB=1024, iterations=1, warmup=0, subagents=0, reads=0, interval=50)
        wave = {"width": 1}
        for arm, duration, cpu in (("baseline", 100, 20), ("full", 115, 19)):
            sample = dict(success=True, durationMs=duration, error=None,
                          uploadRequests=0, acknowledged=0)
            wave[arm] = dict(samples=[sample], cpuPct=cpu, memoryPct=1, diskPct=0, rssMiB=1, diskMiB=0)
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            bench.report(out, meta, [wave], "completed")
            report = (out / "report.md").read_text(encoding="utf-8")
            self.assertIn("|平均执行时延|100 ms|115 ms|15 ms|15%|", report)
            self.assertIn("|平均 CPU|20%|19%|-1 个百分点|-5%|", report)
            self.assertIn("|峰值内存|1%|1%|0 个百分点|0%|", report)
            self.assertNotRegex(report, "P95|首次文本|成功率")
            self.assertIn("|磁盘新增占用|0%|0%|0 个百分点|—|", report)
            expected = ["平均执行时延 (ms)", "平均 CPU (%)", "峰值内存 (%)", "磁盘新增占用 (%)"]
            metrics = json.loads((out / "samples.json").read_text(encoding="utf-8"))["summary"]["1"]["metrics"]
            self.assertEqual([row["metric"] for row in metrics], expected)
            self.assertEqual(metrics[0]["changePct"], 15)
            with (out / "summary.csv").open(encoding="utf-8-sig", newline="") as stream:
                rows = list(csv.reader(stream))[1:]
            self.assertEqual([row[2] for row in rows], expected)
            self.assertEqual(rows[0][3:], ["100.0", "115.0", "15.0", "15.0"])

    def test_remote_cleartext_rejected(self):
        for value in ("http://example.com", "https://test@example.com", "https://example.com/?key=x"):
            with self.assertRaises(ValueError):
                bench.url(value)


if __name__ == "__main__":
    unittest.main()
