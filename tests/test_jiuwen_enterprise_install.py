import importlib.util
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
