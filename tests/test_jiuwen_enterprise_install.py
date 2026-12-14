from concurrent.futures import ThreadPoolExecutor
import importlib.util
import os
import subprocess
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/install-jiuwen-enterprise.py"
spec = importlib.util.spec_from_file_location("enterprise_installer", SCRIPT)
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class InstallTest(unittest.TestCase):
    def test_selected_remote_agent_is_enabled_once_across_concurrent_cases(self):
        with tempfile.TemporaryDirectory() as tmp:
            client = Path(tmp) / "client"
            client.mkdir()
            account = client / "jiuwen-enterprise.json"
            installer.json_config(account, {})
            selected = "jiuwen-ee-" + "a" * 32
            existing = "jiuwen-ee-" + "b" * 32
            config = client / "harbor-enterprise.json"
            installer.json_config(config, {"url": "https://bridge.example", "clientToken": "c" * 32, "agentId": existing})
            actions = []

            def gateway(*argv):
                self.assertEqual(argv[3], selected)
                mode = argv[-1]
                if mode == "check" and "ensure" not in actions:
                    raise subprocess.CalledProcessError(3, "gateway")
                actions.append(mode)

            args = SimpleNamespace(agent_id=selected)
            with patch.dict(os.environ, {"AGENT_INSIGHT_HOME": tmp,
                                         "AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG": str(account),
                                         "AGENT_INSIGHT_HARBOR_ENTERPRISE_CONFIG": str(config)}), \
                    patch.object(installer, "run", gateway), patch.object(installer, "post", return_value={"version": 2}), \
                    patch.object(installer, "install", side_effect=AssertionError("unexpected host provisioning")):
                with ThreadPoolExecutor(2) as pool:
                    list(pool.map(installer.prepare_selected, [args, args]))
            self.assertEqual(actions.count("ensure"), 1)
            self.assertEqual(installer.private_json(config)["agentId"], existing)

    def test_first_local_case_prepares_host_and_next_case_reuses_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            deploy = Path(tmp) / "enterprise"
            home = Path(tmp) / "executor"
            volume = deploy / "data/jiuwenswarm-pvc"
            account = deploy / "insight/client/jiuwen-enterprise.json"
            account.parent.mkdir(parents=True)
            volume.mkdir(parents=True)
            (deploy / "kubeconfig").touch()
            installer.json_config(account, {"baseUrl": "https://gateway.example"})
            agent = "jiuwen-ee-" + "a" * 32
            unit = deploy / "bridge.service"
            actions = []
            workers = []
            def dispatch(*args):
                if args[0] == "node":
                    self.assertEqual(args[3], agent)
                    if args[-1] == "check" and "ensure" not in actions:
                        raise subprocess.CalledProcessError(3, "check")
                    actions.append(args[-1])
                if args[0] == "kubectl":
                    if "get" in args:
                        return json.dumps({"items": [{"metadata": {"name": "worker"}, "status": {
                            "conditions": [{"type": "Ready", "status": "True"}]}}]})
                    workers.append(installer.private_json(volume / args[-1])["url"])
                    return "different"
                if args[:2] == ("systemctl", "restart"):
                    actions.append("restart")
                if "UnitFileState" in args:
                    return "enabled"
                return ""

            args = SimpleNamespace(agent_id=agent, prepare_selected=True, shared_dir=None, namespace="jiuwen",
                                   kubeconfig=None, rail_url=None)
            with patch.dict(os.environ, {"AGENT_INSIGHT_HOME": str(home),
                                         "AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG": str(account)}), \
                    patch.object(installer.sys, "platform", "linux"), patch.object(os, "geteuid", return_value=1000), \
                    patch.object(installer, "run", dispatch), \
                    patch.object(installer.shutil, "which", return_value="/usr/bin/tool"), \
                    patch.object(installer, "UNIT_PATH", unit), patch.object(installer, "check_bridge"), \
                    patch.object(installer, "docker_hosts", return_value={deploy: {"192.168.128.1"}}), \
                    patch.object(installer, "post", return_value={"version": 2}):
                installer.prepare_selected(args)
                installer.prepare_selected(args)
            self.assertEqual(actions, ["restart", "ensure", "check"])
            self.assertEqual(workers, ["http://192.168.128.1:18934"])
            self.assertIn("--worker-listen 192.168.128.1", unit.read_text())
            self.assertTrue((volume / installer.SHARED_RAIL / "rail.py").is_file())

    def test_rejected_gateway_cannot_provision_host(self):
        selected = "jiuwen-ee-" + "1" * 32
        with tempfile.TemporaryDirectory() as tmp:
            account = Path(tmp) / "account.json"
            installer.json_config(account, {})
            with patch.dict(os.environ, {"AGENT_INSIGHT_HOME": tmp, "AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG": str(account)}), \
                    patch.object(installer, "run", side_effect=subprocess.CalledProcessError(1, "gateway")), \
                    patch.object(installer, "install", side_effect=AssertionError("unauthorized")):
                with self.assertRaisesRegex(installer.PreparationError, "Gateway"):
                    installer.prepare_selected(SimpleNamespace(agent_id=selected))

    def test_gateway_discovery_requires_one_private_gateway_for_selected_volume(self):
        with tempfile.TemporaryDirectory() as tmp:
            deploy = Path(tmp)
            (deploy / "kubeconfig").touch()
            mounts = json.dumps([{"Source": str(deploy / "data/jiuwenswarm-pvc")}])
            def inspect(*args):
                if args[1] == "ps":
                    return "container"
                return mounts + " " + json.dumps(networks)
            networks = {"enterprise": {"Gateway": "192.168.128.1"}}
            with patch.object(installer, "run", inspect):
                self.assertEqual(installer.worker_gateway(deploy), "192.168.128.1")
                networks["other"] = {"Gateway": "172.20.1.1"}
                with self.assertRaisesRegex(ValueError, "--rail-url"):
                    installer.worker_gateway(deploy)

    def test_interrupted_first_install_can_resume_without_restarting_or_rotating_credentials(self):
        with tempfile.TemporaryDirectory() as tmp:
            deploy = Path(tmp)
            admin = deploy / "insight"
            client = admin / "client"
            volume = deploy / "shared"
            volume.mkdir()
            client.mkdir(parents=True)
            installer.json_config(client / "jiuwen-enterprise.json", {})
            unit = deploy / "bridge.service"
            args = SimpleNamespace(shared_dir=volume, kubeconfig=None, namespace="jiuwen", account=None,
                                   agent_id="jiuwen-ee-" + "1" * 32, rail_url="https://relay.example")
            restarts = []
            imports = []
            installed = False
            interrupt = True

            def dispatch(*argv):
                nonlocal interrupt, installed
                if argv[0] == "kubectl":
                    if "get" in argv:
                        return json.dumps({"items": [{"metadata": {"name": "worker"}, "status": {
                            "conditions": [{"type": "Ready", "status": "True"}]}}]})
                    return "match" if installed else "different"
                if argv[0] == "node":
                    if interrupt:
                        interrupt = False
                        raise OSError("Gateway offline")
                    if argv[-1] == "no":
                        imports.append(argv[-2])
                        installed = True
                    return "Rail enabled"
                if argv[:2] == ("systemctl", "restart"):
                    restarts.append(argv[-1])
                if "WorkingDirectory" in argv:
                    return str(admin / "runtime")
                if "ExecStart" in argv:
                    return unit.read_text()
                if "UnitFileState" in argv:
                    return "enabled"
                return ""

            with patch.object(installer, "UNIT_PATH", unit), patch.object(installer, "run", dispatch), \
                    patch.object(installer, "check_bridge"):
                with self.assertRaisesRegex(OSError, "Gateway offline"):
                    installer.install(args, deploy, admin)
                credentials = (admin / "relay-credentials.json").read_bytes()
                self.assertFalse((client / "harbor-enterprise.json").exists())
                installer.install(args, deploy, admin)
                args.agent_id = args.rail_url = None
                installer.install(args, deploy, admin)

            self.assertEqual(restarts, [installer.UNIT])
            self.assertEqual(len(imports), 1)
            self.assertEqual(credentials, (admin / "relay-credentials.json").read_bytes())
            relay = json.loads(credentials)
            self.assertNotEqual(relay["clientToken"], relay["railToken"])
            self.assertEqual(installer.private_json(client / "harbor-enterprise.json")["clientToken"], relay["clientToken"])
            self.assertEqual(installer.private_json(volume / "insight-harbor-rail.json")["railToken"], relay["railToken"])
