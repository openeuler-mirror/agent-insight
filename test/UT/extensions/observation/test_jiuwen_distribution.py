import json
import os
import pathlib
import stat
import subprocess
import sys
import tempfile
import unittest

REPO = pathlib.Path(__file__).resolve().parents[4]
BEARER = "fixture_jw_reporting_key"
TRACE_URL = "http://127.0.0.1:4311/v1/projects/default/observation/otlp/v1/traces"


class JiuwenDistributionTest(unittest.TestCase):
    def test_installer_updates_only_jiuwen_discovery_and_pairs_capture_settings(self):
        with tempfile.TemporaryDirectory(prefix="jiuwen-install-test-") as directory:
            root = pathlib.Path(directory)
            home = root / "swarm home"
            dot_env = home / "config" / ".env"
            dot_env.parent.mkdir(parents=True)
            shared_env = root / "shared-config"
            shared_env.write_text('# settings\nCUSTOM_KEY="do not change"\nEXTENSION_DIRS="builtin;user extensions" # keep two\n'
                                  'OTEL_ENABLED=false\nAGENT_INSIGHT_API_KEY=legacy-key\n')
            shared_env.chmod(0o640)
            dot_env.symlink_to(shared_env)
            output = root / "distribution"
            env = {**os.environ, "JIUWENSWARM_DATA_DIR": str(home), "AGENT_INSIGHT_OTLP_TRACES_URL": TRACE_URL,
                   "AGENT_INSIGHT_CAPTURE_TOKEN": BEARER, "AGENT_INSIGHT_PLATFORM_URL": "http://127.0.0.1:4311"}
            build = ["node", str(REPO / "deploy/collectors/build-jiuwen.mjs"), str(output)]
            subprocess.run(build, check=True)
            subprocess.run(build, check=True)
            manifest = json.loads((output / "manifest.json").read_text())
            self.assertEqual({(row["variant"], row["platform"], *row["frameworks"]) for row in manifest["installers"]},
                             {("standard", platform, "jiuwen") for platform in ("linux", "macos", "windows")})
            subprocess.run(["bash", str(output / "jiuwenswarm-setup.sh")], env=env, check=True, capture_output=True)
            installed = dot_env.read_text()
            self.assertTrue(dot_env.is_symlink())
            self.assertEqual(stat.S_IMODE(shared_env.stat().st_mode), 0o640)
            self.assertIn('CUSTOM_KEY="do not change"', installed)
            self.assertIn("AGENT_INSIGHT_API_KEY=legacy-key", installed)
            self.assertNotIn(BEARER, installed)
            self.assertIn("OTEL_ENABLED=true", installed)
            self.assertIn("builtin;user extensions;" + str(home / "extensions"), installed)
            subprocess.run(["bash", str(output / "jiuwenswarm-setup.sh")], env=env, check=True, capture_output=True)
            self.assertEqual(installed, dot_env.read_text())
            extension = home / "extensions" / "agent-insight-observability"
            config = extension / "capture.json"
            self.assertEqual(stat.S_IMODE(config.stat().st_mode), 0o600)
            self.assertEqual(json.loads(config.read_text()), {"endpoint": TRACE_URL, "token": BEARER})
            self.assertIn("id: agent-insight-observability", (extension / "extension.yaml").read_text())
            run = subprocess.run([sys.executable, "-c", r'''
import asyncio
import importlib.util
import json
import os
import sys
import types

observed = {}
provider = types.ModuleType("openjiuwen.agent_teams.observability")
provider.ObservabilityConfig = lambda **kwargs: kwargs
provider.is_initialized = lambda: False
def capture(config):
    observed.update(config)
    observed["headers"] = os.environ.get("OTEL_EXPORTER_OTLP_TRACES_HEADERS")
provider.init_observability = capture
provider.shutdown_observability = lambda: None
sys.modules[provider.__name__] = provider
spec = importlib.util.spec_from_file_location("installed_jiuwen_extension", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
asyncio.run(module.register_extensions(None))
assert os.environ["OTEL_EXPORTER_OTLP_TRACES_HEADERS"] == "Authorization=previous-system-header"
print(json.dumps(observed))
''', str(extension / "extension.py")], text=True, check=True, capture_output=True, env={
                **os.environ, "OTEL_ENABLED": "true", "AGENT_INSIGHT_OTLP_ENDPOINT": "http://old.invalid/",
                "AGENT_INSIGHT_API_KEY": "old-key", "OTEL_EXPORTER_OTLP_TRACES_HEADERS": "Authorization=previous-system-header",
            })
            observed = json.loads(run.stdout.splitlines()[-1])
            self.assertEqual(observed["endpoint"], TRACE_URL)
            self.assertEqual(observed["service_name"], "jiuwenswarm")
            self.assertEqual(observed["exporter"], "otlp_http")
            self.assertEqual(observed["headers"], "Authorization=Bearer%20" + BEARER)

    def test_conflicting_existing_extension_keeps_private_capture_and_discovery_unchanged(self):
        with tempfile.TemporaryDirectory(prefix="jiuwen-install-conflict-") as directory:
            root = pathlib.Path(directory)
            output = root / "distribution"
            script = REPO / "deploy/collectors/build-jiuwen.mjs"
            subprocess.run(["node", str(script), str(output)], check=True)
            conflict = root / "extensions" / "agent-insight-observability"
            (conflict / "extension.py").mkdir(parents=True)
            capture = conflict / "capture.json"
            metadata = conflict / "extension.yaml"
            dot_env = root / "config" / ".env"
            dot_env.parent.mkdir()
            capture.write_text("original settings")
            metadata.write_text("original extension")
            dot_env.write_text("original discovery")
            result = subprocess.run(["bash", str(output / "jiuwenswarm-setup.sh")], capture_output=True, env={
                **os.environ, "JIUWENSWARM_DATA_DIR": directory, "AGENT_INSIGHT_OTLP_TRACES_URL": TRACE_URL,
                "AGENT_INSIGHT_CAPTURE_TOKEN": BEARER, "AGENT_INSIGHT_PLATFORM_URL": "http://127.0.0.1:4311",
            })
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(capture.read_text(), "original settings")
            self.assertEqual(metadata.read_text(), "original extension")
            self.assertEqual(dot_env.read_text(), "original discovery")
