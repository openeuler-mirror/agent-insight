import json
from importlib.util import find_spec
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

HARBOR_DIR = Path(__file__).resolve().parents[5] / "extensions" / "evaluation" / "benchmarks" / "harbor"
sys.path.insert(0, str(HARBOR_DIR))
from opencode_profile import INVENTORY_PLUGIN, resolve_command_prompt, stage_opencode_profile


@unittest.skipUnless(find_spec("harbor"), "requires the Harbor runtime")
class OpenCodeMountedRuntimeTest(unittest.IsolatedAsyncioTestCase):
    async def test_deferred_binary_source_is_required_when_installing(self):
        from types import SimpleNamespace

        from opencode_v2 import OpenCodeMounted, OpenCodeMountedOptions

        options = OpenCodeMountedOptions.model_validate({"native_agent": "build", "version": "2.2.0"})
        with self.assertRaisesRegex(RuntimeError, "缺少可执行文件来源"):
            await OpenCodeMounted.install(SimpleNamespace(options=options), None)
        for source in ("client-installation", "linux-release"):
            with self.subTest(source=source):
                options = OpenCodeMountedOptions.model_validate({
                    "native_agent": "build", "version": "2.2.0", "binary_source": source,
                })
                self.assertEqual(options.binary_source, source)

    async def test_mount_checks_the_selected_version_without_installing(self):
        from types import SimpleNamespace
        from unittest.mock import AsyncMock

        from opencode_v2 import OpenCodeMounted

        with TemporaryDirectory() as directory:
            agent = OpenCodeMounted(logs_dir=Path(directory), model_name="lab/m", native_agent="build",
                                    version="2.0.32", binary_source="linux-release")
            execute = AsyncMock(return_value=SimpleNamespace(return_code=0, stdout="opencode v2.0.32\n"))
            await agent.install(SimpleNamespace(exec=execute))
            execute.assert_awaited_once_with(command="/usr/local/bin/opencode --version")
            self.assertEqual(agent.version(), "2.0.32")
            execute.return_value.stdout = "opencode v2.2.0"
            with self.assertRaisesRegex(RuntimeError, "版本与 2.0.32 不一致"):
                await agent.install(SimpleNamespace(exec=execute))

    def test_host_choice_and_noninteractive_default(self):
        from opencode_v2 import configure_mounted_web_tools

        for settings, expected in [({}, False), ({"websearch": False}, False),
                                   ({"websearch": {"provider": "exa"}}, {"provider": "exa"})]:
            with self.subTest(settings=settings):
                configure_mounted_web_tools(settings, disabled=False, version="2.2.0")
                self.assertEqual(settings, {"websearch": expected})

    def test_harbor_disables_both_tools_after_existing_rules(self):
        from opencode_v2 import configure_mounted_web_tools

        allow = {"action": "tool.use", "resource": "*", "effect": "allow"}
        settings = {"websearch": {"provider": "exa"}, "policies": [allow]}
        configure_mounted_web_tools(settings, disabled=True, version="2.0.29")
        self.assertEqual(settings, {"websearch": False, "policies": [
            allow,
            {"action": "tool.use", "resource": "websearch:*", "effect": "deny"},
            {"action": "tool.use", "resource": "webfetch:*", "effect": "deny"},
        ]})
        with self.assertRaisesRegex(ValueError, "2.0.29"):
            configure_mounted_web_tools({}, disabled=True, version="2.0.28")


class OpenCodeCommandTest(unittest.TestCase):
    def test_markdown_command_selects_its_agent_and_forwards_arguments(self):
        local = {
            "agent": "build", "definition": {"system": "Build"},
            "command": {"name": "aet-doc", "markdown": '---\nagent: "doc"\n---\nDocument $ARGUMENTS.\n'},
            "commandAgent": {"id": "doc", "definition": {"system": "Write docs"}},
        }
        self.assertEqual(resolve_command_prompt(local, "/aet-doc 你好", "test/model"),
                         ("Document 你好.", "doc", {"system": "Write docs"}))
        with self.assertRaisesRegex(ValueError, "does not match"):
            resolve_command_prompt(local, "/other 你好", "test/model")

    def test_shell_expansion_and_model_override_fail_before_submission(self):
        local = {"agent": "build", "definition": {}, "command": {"name": "aet-doc"}}
        for settings, error in [({"template": "!`pwd`"}, "unsupported expansion"),
                                ({"template": "Write docs", "model": "other/model"}, "different model")]:
            with self.subTest(settings=settings), self.assertRaisesRegex(ValueError, error):
                local["command"]["definition"] = settings
                resolve_command_prompt(local, "/aet-doc 你好", "test/model")


class OpenCodeMountedPluginDependenciesTest(unittest.TestCase):
    def test_local_plugins_resolve_client_sdk_and_dependencies_in_both_mount_locations(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / "client"
            auto_plugin = config / "plugins/audit.mjs"
            explicit_plugin = config / "explicit/index.mjs"
            for entry in (auto_plugin, explicit_plugin):
                entry.parent.mkdir(parents=True)
                entry.write_text('import { marker } from "@opencode-ai/plugin"; console.log(marker)')
            for name, dependencies, entry in (
                ("@opencode-ai/plugin", {"@opencode-ai/sdk": "1.3.7", "zod": "4.1.8"},
                 'import "@opencode-ai/sdk"; import "zod"; export const marker = "sdk resolved"'),
                ("@opencode-ai/sdk", {}, 'export const sdk = true'),
                ("zod", {}, 'export const zod = true'),
                ("unrelated-package", {}, 'throw new Error("unexpected")'),
            ):
                package = config / "node_modules" / name
                package.mkdir(parents=True)
                (package / "package.json").write_text(json.dumps({
                    "name": name, "type": "module", "exports": "./index.js", "dependencies": dependencies,
                }))
                (package / "index.js").write_text(entry)
            destination = root / "profile"
            stage_opencode_profile({"profile": {
                "settings": {}, "plugins": [str(explicit_plugin.parent)], "directories": [str(config)],
                "cwd": str(config),
            }}, destination)
            for entry in ("config-home/opencode/plugins/audit.mjs", "assets/0/explicit/index.mjs"):
                result = subprocess.run(["node", str(destination / entry)], capture_output=True, text=True, check=True)
                self.assertEqual(result.stdout.strip(), "sdk resolved")
            self.assertFalse(any(destination.rglob("unrelated-package")))

    def test_missing_sdk_is_reported_during_profile_preparation(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            plugin = root / "client/audit"
            plugin.mkdir(parents=True)
            (plugin / "index.js").write_text('import { tool } from "@opencode-ai/plugin"')
            with self.assertRaisesRegex(ValueError, "audit 缺少已安装的 @opencode-ai/plugin"):
                stage_opencode_profile({"profile": {
                    "settings": {}, "plugins": [str(plugin)], "directories": [], "cwd": str(plugin.parent),
                }}, root / "profile")


class OpenCodeMountedInventoryTest(unittest.TestCase):
    def test_registered_but_failed_plugin_blocks_prompt_admission(self):
        with TemporaryDirectory() as directory:
            plugin = Path(directory, "inventory.mjs")
            plugin.write_text(INVENTORY_PLUGIN, encoding="utf-8")
            result = subprocess.run(
                ["node", "--input-type=module", "-"],
                input="""
import inventory from "./inventory.mjs";
import { readFileSync } from "node:fs";
const path = "/opt/insight-opencode/profile/assets/0/local-plugin";
Object.assign(process.env, {
  INSIGHT_OPENCODE_AGENT: "build",
  INSIGHT_OPENCODE_PLUGINS: JSON.stringify([path]),
  INSIGHT_OPENCODE_INVENTORY: "./report.json",
  INSIGHT_OPENCODE_MCP: "[]",
});
let status = "active";
let admission;
await inventory.setup({
  session: { async hook(_, callback) { admission = callback; } },
  agent: { async get() { return { data: { id: "build", mode: "primary" } }; } },
  plugin: { async list() {
    return { data: [{ id: "local-plugin", source: { type: "local", path }, state: { status } }] };
  } },
  mcp: { async list() { return { data: [] }; } },
  tool: { async list() { return []; } },
});
await admission();
const active = JSON.parse(readFileSync("./report.json"));
status = "failed";
let failure;
try { await admission(); } catch (error) { failure = error.message; }
const failed = JSON.parse(readFileSync("./report.json"));
console.log(JSON.stringify({ active, failed, failure }));
""",
                cwd=directory, text=True, capture_output=True, check=True,
            )
            report = json.loads(result.stdout)
            self.assertEqual(report["active"]["plugins"], [{"id": "local-plugin"}])
            self.assertEqual(report["active"]["missingPlugins"], [])
            self.assertEqual(report["failure"], "Plugin unavailable in Harbor")
            self.assertEqual(report["failed"]["missingPlugins"], ["local-plugin"])
            self.assertEqual(report["failed"]["plugins"], [])
