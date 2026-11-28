import asyncio
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch as mock_patch
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services" / "harbor"))
import opencode_sandbox_tools as sandbox_tools
from opencode_profile import INVENTORY_PLUGIN

try:
    from opencode_host import TOOLS, TrialBridge, resolve_command_prompt
except ModuleNotFoundError as exc:
    if exc.name != "harbor":
        raise
    TrialBridge = None


@unittest.skipIf(TrialBridge is None, "requires the Harbor Python runtime")
class OpenCodeTrialBridgeTest(unittest.IsolatedAsyncioTestCase):
    async def test_prepare_selects_linux_binary_and_maps_opencode_workspace_paths(self):
        with TemporaryDirectory(prefix="ih-oc-test-", dir="/tmp") as directory:
            root = Path(directory)
            binary_dir = root / "downloaded-tools"
            binary_dir.mkdir(parents=True)
            for reported, arch in [("x86_64", "amd64"), ("aarch64", "arm64")]:
                commands, uploads = [], []
                binary = binary_dir / f"linux-{arch}"
                binary.touch()

                async def execute(command, timeout_sec):
                    commands.append(command)
                    if command.startswith("uname"):
                        stdout = f"Linux {reported}\n/app\n"
                    elif command.startswith("chmod"):
                        stdout = "insight-tools/1\n"
                    else:
                        stdout = '{"ok":true,"result":{}}'
                    return SimpleNamespace(return_code=0, stdout=stdout, stderr="")

                async def upload(source, target):
                    uploads.append((source, target))

                bridge = TrialBridge("trial", SimpleNamespace(exec=execute, upload_file=upload),
                                     root / "audit", host_workspace=root / "work")
                with mock_patch.dict("os.environ", {"INSIGHT_OPENCODE_TOOLS_DIR": str(binary_dir)}):
                    await bridge.prepare()
                self.assertEqual(uploads, [(binary, bridge.runner)])
                await bridge.invoke("write", {"path": str(root.resolve() / "work" / "hello.txt"), "content": "Hello"})
                self.assertIn('"/app/hello.txt"', commands[-1])
                self.assertNotIn("python3", "\n".join(commands))
                await bridge.invoke("patch", {"patchText": f"*** Move to: {root}/work/hello.txt"})
                self.assertIn("*** Move to: /app/hello.txt", commands[-1])
                self.assertEqual(bridge.sandbox_path("/etc/os-release"), "/etc/os-release")

    async def test_tool_session_cannot_cross_trials_or_continue_after_disconnect(self):
        commands = []

        async def execute(command, timeout_sec):
            commands.append(command)
            return SimpleNamespace(return_code=0, stdout='{"ok":true,"result":{"content":"sandbox"}}', stderr="")

        with TemporaryDirectory(prefix="ih-oc-test-", dir="/tmp") as directory:
            socket = Path(directory) / "socket"
            bridge = TrialBridge("trial-1", SimpleNamespace(exec=execute), Path(directory) / "audit",
                                 expected_session="session-1")
            server = await asyncio.start_unix_server(bridge.handle, socket)

            async def request(tool, session="session-1", trial="trial-1", keep_open=False, tools=None):
                reader, writer = await asyncio.open_unix_connection(socket)
                message = {"tool": tool, "trial": trial, "session": session, "token": bridge.token,
                           "args": {"tools": sorted(TOOLS) if tools is None else tools} if tool == "ready" else {"command": "pwd"}}
                writer.write(json.dumps(message).encode() + b"\n")
                await writer.drain()
                reply = json.loads(await asyncio.wait_for(reader.readline(), 2))
                if not keep_open:
                    writer.close()
                    await writer.wait_closed()
                return reply, writer

            async with server:
                try:
                    self.assertFalse((await request("shell"))[0]["ok"])
                    self.assertFalse((await request("ready", tools=["shell"]))[0]["ok"])
                    ready, lease = await request("ready", keep_open=True)
                    self.assertTrue(ready["ok"])
                    self.assertFalse((await request("bind", session="session-2"))[0]["ok"])
                    self.assertTrue((await request("bind"))[0]["ok"])
                    self.assertFalse((await request("shell", trial="trial-2"))[0]["ok"])
                    self.assertTrue((await request("shell"))[0]["ok"])
                    self.assertFalse((await request("shell", session="session-2"))[0]["ok"])
                    lease.close()
                    await lease.wait_closed()
                    await asyncio.wait_for(bridge.lost.wait(), 2)
                    self.assertFalse((await request("shell"))[0]["ok"])
                    self.assertEqual(len(commands), 1)
                    self.assertIn('"command": "pwd"', commands[0])
                finally:
                    await bridge.shutdown()


@unittest.skipIf(TrialBridge is None, "requires the Harbor Python runtime")
class OpenCodeCommandTest(unittest.TestCase):
    def test_markdown_command_selects_its_agent_and_forwards_arguments(self):
        local = {
            "agent": "build", "definition": {"system": "Build"},
            "command": {"name": "doc", "markdown": '---\nagent: "doc"\n---\nDocument $ARGUMENTS.\n'},
            "commandAgent": {"id": "doc", "definition": {"system": "Write docs"}},
        }
        self.assertEqual(resolve_command_prompt(local, "/doc 你好", "test/model"),
                         ("Document 你好.", "doc", {"system": "Write docs"}))
        with self.assertRaisesRegex(ValueError, "does not match"):
            resolve_command_prompt(local, "/other 你好", "test/model")

    def test_shell_expansion_and_model_override_fail_before_submission(self):
        local = {"agent": "build", "definition": {}, "command": {"name": "doc"}}
        for settings, error in [({"template": "!`pwd`"}, "unsupported expansion"),
                                ({"template": "Write docs", "model": "other/model"}, "different model")]:
            with self.subTest(settings=settings), self.assertRaisesRegex(ValueError, error):
                local["command"]["definition"] = settings
                resolve_command_prompt(local, "/doc 你好", "test/model")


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


class OpenCodeSandboxToolTest(unittest.TestCase):
    def test_search_read_and_edit_keep_native_parameters(self):
        with TemporaryDirectory() as directory:
            file = Path(directory, "nested", "marker.txt")
            sandbox_tools.write(file, "value.nano\nvalue.nano \n")
            sandbox_tools.write(Path(directory, ".hidden.txt"), "value.nano\n")
            found = sandbox_tools.find_paths({"path": directory, "pattern": "**/*.txt"})
            self.assertEqual([row["path"] for row in found["output"]], [str(file)])
            search = sandbox_tools.find_paths({
                "path": directory, "pattern": "VALUE.NANO", "literal": True,
                "caseSensitive": False, "include": "*.txt", "limit": 1,
            }, search_lines=True)
            self.assertEqual(search["output"][0]["line"], 1)
            self.assertEqual(search["output"][0]["submatches"], [{"text": "value.nano", "start": 0, "end": 10}])
            page = sandbox_tools.read({"path": str(file), "offset": 2, "limit": 1})
            self.assertEqual(page["output"]["content"], "value.nano ")
            edited = sandbox_tools.edit({
                "path": str(file), "oldString": "value.nano", "newString": "updated", "replaceAll": True,
            })
            self.assertEqual(edited["output"]["replacements"], 2)
            self.assertEqual(file.read_text(), "updated\nupdated \n")

    def test_patch_applies_open_code_hunks_to_the_requested_file(self):
        with TemporaryDirectory() as directory:
            file = Path(directory, "marker.txt")
            file.write_text("before\n")
            patch = f"*** Begin Patch\n*** Update File: {file}\n@@\n-before\n+after\n*** End Patch"
            applied = sandbox_tools.patch({"patchText": patch})
            self.assertEqual(file.read_text(), "after\n")
            self.assertEqual(applied["output"]["applied"][0]["target"], str(file))

    def test_shell_uses_workdir_and_preserves_exit_code_and_timeout(self):
        with TemporaryDirectory() as directory:
            with mock_patch.object(sandbox_tools, "__file__", str(Path(directory, "runner.py"))):
                reply = sandbox_tools.shell({"workdir": directory, "command": "pwd; exit 7"})
                self.assertEqual(reply["output"]["exit"], 7)
                self.assertEqual(Path(reply["output"]["output"].strip()).resolve(), Path(directory).resolve())
                timed = sandbox_tools.shell({"workdir": directory, "command": "sleep 2", "timeout": 20})
                self.assertTrue(timed["output"]["timeout"])
