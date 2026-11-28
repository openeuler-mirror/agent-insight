"""Install or upgrade the Insight tool bridge and the selected enterprise Agent's Rail."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlsplit

if sys.version_info < (3, 10):
    sys.exit("Enterprise setup requires Python 3.10 or later")

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "services/harbor"))
from enterprise_rail.bridge import RELAY_VERSION, post, private_json

UNIT = "jiuwen-enterprise-insight-bridge.service"
RAIL = "insight_harbor_rail"
FILES = ("__init__.py", "rail.py", "bridge.py")
POD_HOME = Path("/home/app/.jiuwenswarm")
UNIT_PATH = Path("/etc/systemd/system") / UNIT
LOCAL = "http://127.0.0.1:18934"

# Runs inside each Worker. The receipt identifies this Agent's imported package on the shared PVC.
WORKER = """
import hashlib, json, sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, build_opener, HTTPRedirectHandler
class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None
home, probe, expected, agent, hashes = sys.argv[1:]
home = Path(home)
config = home / 'insight-harbor-rail.json'
if config.is_symlink() or config.stat().st_mode & 0o077:
    raise ValueError('Rail configuration permissions')
cfg = json.loads(config.read_text())
if (Path(cfg['state']) / probe).read_text() != expected:
    raise ValueError('Worker and bridge do not share the state directory')
req = Request(cfg['url'].rstrip('/') + '/preflight', json.dumps({'session':probe}).encode(),
              headers={'Authorization':'Bearer ' + cfg['railToken'], 'Content-Type':'application/json'})
try:
    build_opener(NoRedirect).open(req, timeout=5)
except HTTPError as error:
    if error.code != 410 or json.load(error).get('error') != 'HARBOR_BRIDGE_UNAVAILABLE':
        raise ValueError('Worker relay endpoint or credential is invalid') from None
else:
    raise ValueError('Unexpected response to unbound session')
installed = []
for marker in home.glob('workspace_*/agent/workspace/extensions/insight_harbor_rail/.insight-agent'):
    if marker.read_text() == agent:
        installed.append(marker.parent)
def matches(folder):
    registry = json.loads((folder.parent / 'extensions_config.json').read_text())
    entry = registry.get(folder.name, {})
    if entry.get('enabled') is not True or entry.get('class_name') != 'InsightHarborPreflightRail':
        return False
    return all((folder / name).is_file() and hashlib.sha256((folder / name).read_bytes()).hexdigest() == digest
               for name, digest in json.loads(hashes).items())
print('match' if len(installed) == 1 and matches(installed[0]) else 'different')
"""


def run(*argv):
    return subprocess.check_output(list(map(str, argv)), text=True, timeout=180).strip()


def put(path, data):
    if path.is_symlink():
        raise ValueError(f"Unexpected symlink: {path}")
    if path.exists() and path.read_bytes() == data:
        return False
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(data)
            tmp.flush()
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)
    return True


def json_config(path, value):
    if path.exists():
        return private_json(path)
    put(path, json.dumps(value).encode())
    return value


def check_bridge(credentials):
    for attempt in range(8):
        try:
            if post(LOCAL, credentials["clientToken"], "ready", {}, 3).get("version") != RELAY_VERSION:
                raise ValueError("Bridge protocol version mismatch")
            return
        except URLError:
            if attempt == 7:
                raise
            time.sleep(0.5)


def install(args, deploy, admin):
    volume = (args.shared_dir or deploy / "data/jiuwenswarm-pvc").resolve(strict=True)
    kube = ["kubectl", "--kubeconfig", args.kubeconfig or deploy / "kubeconfig", "-n", args.namespace]
    pods = json.loads(run(*kube, "get", "pods", "-l", "app=jiuwenswarm-agentserver", "-o", "json"))["items"]
    if not pods or any(not any(c["type"] == "Ready" and c["status"] == "True" for c in
                              p["status"].get("conditions", [])) or p["metadata"].get("deletionTimestamp") for p in pods):
        raise ValueError("Wait for the enterprise AgentServer Workers to become ready")
    client = admin / "client"
    account = args.account or client / "jiuwen-enterprise.json"
    private_json(account)
    client.mkdir(mode=0o700, exist_ok=True)
    client_path = client / "harbor-enterprise.json"
    client_cfg = private_json(client_path) if client_path.exists() else {}
    agent = args.agent_id or client_cfg.get("agentId", "")
    if not re.fullmatch(r"jiuwen-ee-[0-9a-f]{32}", agent) or client_cfg.get("agentId", agent) != agent:
        raise ValueError("Supply the authorized --agent-id for initial setup; existing client binding must match")
    credentials_path = admin / "relay-credentials.json"
    rail_path = volume / "insight-harbor-rail.json"
    if not credentials_path.exists() and (rail_path.exists() or client_path.exists()):
        raise ValueError("Restore existing relay-credentials.json before upgrading")
    credentials = json_config(credentials_path, {key: secrets.token_urlsafe(36) for key in ("clientToken", "railToken")})
    state_name = "insight-harbor-rail"
    rail_cfg = private_json(rail_path) if rail_path.exists() else {}
    rail_url = args.rail_url or rail_cfg.get("url", "")
    url = urlsplit(rail_url)
    if url.scheme not in ("https", "http") or not url.hostname or url.username or url.password or url.query or url.fragment:
        raise ValueError("Initial setup requires --rail-url pointing to the Worker-accessible private relay endpoint")
    desired = {"state": str(POD_HOME / state_name), "url": rail_url, "railToken": credentials["railToken"]}
    if rail_cfg and any(rail_cfg.get(k) != v for k, v in desired.items()):
        raise ValueError("Existing Rail settings conflict with this deployment")
    if client_cfg and client_cfg.get("clientToken") != credentials["clientToken"]:
        raise ValueError("Existing client relay credential differs")
    state = volume / state_name
    runtime = admin / "runtime"
    package = runtime / "enterprise_rail"
    for path in (state, runtime, package):
        if path.is_symlink():
            raise ValueError(f"Unexpected symlink: {path}")
        path.mkdir(mode=0o700, exist_ok=True)
    source = REPO / "services/harbor/enterprise_rail"
    hashes = {name: hashlib.sha256((source / name).read_bytes()).hexdigest() for name in FILES}
    unit_path = UNIT_PATH
    if unit_path.exists():
        if (run("systemctl", "show", "-p", "WorkingDirectory", "--value", UNIT) != str(runtime)
                or str(credentials_path) not in run("systemctl", "show", "-p", "ExecStart", "--value", UNIT)
                or str(state) not in run("systemctl", "show", "-p", "ExecStart", "--value", UNIT)):
            raise ValueError(f"{UNIT} belongs to another deployment")
    else:
        if not all(re.fullmatch(r"/[\w./-]+", str(p)) for p in (runtime, state, credentials_path)):
            raise ValueError("Use a deployment path without systemd special characters")
        unit = (f"[Unit]\nDescription=JiuwenSwarm enterprise Insight bridge\n[Service]\nWorkingDirectory={runtime}\n"
                f"ExecStart=/usr/bin/python3 -m enterprise_rail.bridge --state {state} --credentials {credentials_path}\n"
                "Restart=on-failure\nUMask=0077\n[Install]\nWantedBy=multi-user.target\n")
        put(unit_path, unit.encode())
        os.chmod(unit_path, 0o644)
        run("systemctl", "daemon-reload")
    json_config(rail_path, desired)
    receipt = runtime / ".bridge-digest"
    digest = (hashes["bridge.py"] + hashes["__init__.py"]).encode()
    changed = [put(package / name, (source / name).read_bytes()) for name in ("bridge.py", "__init__.py")]
    if not receipt.exists() or receipt.read_bytes() != digest or any(changed):
        run("systemctl", "restart", UNIT)
        print("Bridge installed/upgraded", flush=True)
    else:
        run("systemctl", "start", UNIT)
        print("Bridge files unchanged", flush=True)
    if run("systemctl", "show", "-p", "UnitFileState", "--value", UNIT) != "enabled":
        run("systemctl", "enable", UNIT)
    check_bridge(credentials)
    put(receipt, digest)
    with tempfile.NamedTemporaryFile(mode="w", dir=state, prefix="deploy-") as probe:
        value = secrets.token_hex(16)
        probe.write(value)
        probe.flush()

        def worker_matches():
            result = []
            for pod in pods:
                name = pod["metadata"]["name"]
                answer = run(*kube, "exec", name, "-c", "jiuwenswarm-agentserver", "--", "python3", "-c",
                             WORKER, POD_HOME, Path(probe.name).name, value, agent, json.dumps(hashes))
                result.append(answer == "match")
                print(f"{name}: relay reachable, shared state verified, Rail files {answer}", flush=True)
            return all(result)

        matches = worker_matches()
        with tempfile.TemporaryDirectory(prefix="insight-import-", dir=volume) as tmp:
            folder = Path(tmp) / RAIL
            folder.mkdir()
            for name in FILES:
                put(folder / name, (source / name).read_bytes())
            put(folder / ".insight-agent", agent.encode())
            remote = POD_HOME / folder.relative_to(volume)
            print(run("node", Path(__file__).with_name("install-jiuwen-enterprise-rail.cjs"),
                      account, agent, remote, "yes" if matches else "no"), flush=True)
        if not worker_matches():
            raise ValueError("Installed Rail files differ between routed workspace and Workers")
    json_config(client_path, {"url": LOCAL, "clientToken": credentials["clientToken"], "agentId": agent})
    print(f"Ready: bridge v{RELAY_VERSION}, Rail enabled, {len(pods)} Worker(s)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("deployment", type=Path)
    parser.add_argument("--agent-id")
    parser.add_argument("--rail-url")
    parser.add_argument("--account", type=Path)
    parser.add_argument("--namespace", default="jiuwen")
    parser.add_argument("--shared-dir", type=Path)
    parser.add_argument("--kubeconfig", type=Path)
    args = parser.parse_args()
    deploy = args.deployment.resolve(strict=True)
    admin = deploy / "insight"
    os.umask(0o077)
    admin.mkdir(mode=0o700, exist_ok=True)
    with (admin / ".rail-install.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        install(args, deploy, admin)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
