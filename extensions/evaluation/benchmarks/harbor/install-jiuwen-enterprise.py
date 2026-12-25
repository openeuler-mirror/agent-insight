"""Install or upgrade the Insight tool bridge and the selected enterprise Agent's Rail."""
import argparse
from contextlib import contextmanager
import ipaddress
import hashlib
import json
import os
import re
import shutil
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

HERE = Path(__file__).resolve().parent
HARBOR = HERE
sys.path.insert(0, str(HARBOR))
from enterprise_rail.client_config import config_path, configuration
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
home, probe, expected, agent, hashes, config_name = sys.argv[1:]
home = Path(home)
config = home / config_name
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
    if entry.get('enabled') is not True or entry.get('class_name') != 'InsightHarborWorkspaceRail':
        return False
    return all((folder / name).is_file() and hashlib.sha256((folder / name).read_bytes()).hexdigest() == digest
               for name, digest in json.loads(hashes).items())
print('match' if len(installed) == 1 and matches(installed[0]) else 'different')
"""


class PreparationError(ValueError):
    pass


class AdministratorRequired(PreparationError):
    pass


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


@contextmanager
def locked(path):
    with path.open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def docker_hosts():
    # Only match containers mounting this deployment's shared volume.
    ids = run("docker", "ps", "-q").split()
    if not ids:
        return {}
    template = '{{json .Mounts}} {{json .NetworkSettings.Networks}}'
    result = {}
    for line in run("docker", "inspect", "--format", template, *ids).splitlines():
        mounts, end = json.JSONDecoder().raw_decode(line)
        networks = json.loads(line[end:].strip())
        for mount in mounts or ():
            path = Path(mount.get("Source", ""))
            if path.parts[-2:] == ("data", "jiuwenswarm-pvc") and (path.parents[1] / "kubeconfig").is_file():
                gateways = result.setdefault(path.parents[1], set())
                for network in networks.values():
                    if network.get("Gateway"):
                        gateways.add(network["Gateway"])
    return result


def worker_gateway(deploy):
    candidates = docker_hosts().get(deploy, set())
    if len(candidates) == 1:
        address = ipaddress.ip_address(candidates.pop())
        if address.version == 4 and any(address in net for net in PRIVATE_NETWORKS):
            return str(address)
    raise AdministratorRequired("无法确定 Worker 的私网入口，请在企业宿主机用 --rail-url 指定已转发的私网地址")


PRIVATE_NETWORKS = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
SHARED_RAIL = Path("insight-benchmark-extensions") / RAIL


def rail_command(account, agent, source, mode):
    return ("node", HERE / "install-jiuwen-enterprise-rail.cjs", account, agent, source, mode)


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
    if not re.fullmatch(r"jiuwen-ee-[0-9a-f]{32}", agent):
        raise ValueError("Supply the authorized --agent-id for initial setup")
    credentials_path = admin / "relay-credentials.json"
    rail_path = volume / "insight-harbor-rail.json"
    if not credentials_path.exists() and (rail_path.exists() or client_path.exists()):
        raise ValueError("Restore existing relay-credentials.json before upgrading")
    credentials = json_config(credentials_path, {key: secrets.token_urlsafe(36) for key in ("clientToken", "railToken")})
    state_name = "insight-harbor-rail"
    rail_cfg = private_json(rail_path) if rail_path.exists() else {}
    rail_url = args.rail_url or rail_cfg.get("url", "")
    gateway = None
    if not rail_url:
        gateway = worker_gateway(deploy)
        rail_url = f"http://{gateway}:18934"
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
    source = HARBOR / "enterprise_rail"
    hashes = {name: hashlib.sha256((source / name).read_bytes()).hexdigest() for name in FILES}
    unit_path = UNIT_PATH
    listen_option = f" --worker-listen {gateway}" if gateway else ""
    if unit_path.exists():
        if (run("systemctl", "show", "-p", "WorkingDirectory", "--value", UNIT) != str(runtime)
                or str(credentials_path) not in run("systemctl", "show", "-p", "ExecStart", "--value", UNIT)
                or str(state) not in run("systemctl", "show", "-p", "ExecStart", "--value", UNIT)):
            raise ValueError(f"{UNIT} belongs to another deployment")
    else:
        if not all(re.fullmatch(r"/[\w./-]+", str(p)) for p in (runtime, state, credentials_path)):
            raise ValueError("Use a deployment path without systemd special characters")
        unit = (f"[Unit]\nDescription=JiuwenSwarm enterprise Insight bridge\n[Service]\nWorkingDirectory={runtime}\n"
                f"ExecStart=/usr/bin/python3 -m enterprise_rail.bridge --state {state} --credentials {credentials_path}{listen_option}\n"
                "Restart=on-failure\nUMask=0077\n[Install]\nWantedBy=multi-user.target\n")
        put(unit_path, unit.encode())
        os.chmod(unit_path, 0o644)
        run("systemctl", "daemon-reload")
    receipt = runtime / ".bridge-digest"
    digest = (hashes["bridge.py"] + hashes["__init__.py"]).encode()
    lazy = getattr(args, "prepare_selected", False)
    reuse = lazy and receipt.exists() and receipt.read_bytes() == digest
    if reuse:
        run("systemctl", "start", UNIT)
    else:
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
    if not reuse:
        put(receipt, digest)
    staged = volume / SHARED_RAIL
    for folder in (staged.parent, staged):
        if folder.is_symlink():
            raise ValueError(f"Unexpected symlink: {folder}")
        folder.mkdir(mode=0o700, exist_ok=True)
    for name in FILES:
        put(staged / name, (source / name).read_bytes())
    with tempfile.NamedTemporaryFile(mode="w", dir=volume, prefix=".rail-config-") as candidate, \
            tempfile.NamedTemporaryFile(mode="w", dir=state, prefix="deploy-") as probe:
        json.dump(desired, candidate)
        candidate.flush()
        value = secrets.token_hex(16)
        probe.write(value)
        probe.flush()

        def worker_matches(config_file):
            result = []
            for pod in pods:
                name = pod["metadata"]["name"]
                answer = run(*kube, "exec", name, "-c", "jiuwenswarm-agentserver", "--", "python3", "-c",
                             WORKER, POD_HOME, Path(probe.name).name, value, agent, json.dumps(hashes), config_file.name)
                result.append(answer == "match")
                print(f"{name}: relay reachable, shared state verified, Rail files {answer}", flush=True)
            return all(result)

        matches = worker_matches(Path(candidate.name))
        json_config(rail_path, desired)
        if lazy and matches:
            run(*rail_command(account, agent, POD_HOME / SHARED_RAIL, "ensure"))
        else:
            with tempfile.TemporaryDirectory(prefix="insight-import-", dir=volume) as tmp:
                folder = Path(tmp) / RAIL
                folder.mkdir()
                for name in FILES:
                    put(folder / name, (source / name).read_bytes())
                put(folder / ".insight-agent", agent.encode())
                remote = POD_HOME / folder.relative_to(volume)
                print(run(*rail_command(account, agent, remote, "yes" if matches else "no")), flush=True)
            if not worker_matches(rail_path):
                raise ValueError("Installed Rail files differ between routed workspace and Workers")
    json_config(client_path, {"url": LOCAL, "clientToken": credentials["clientToken"], "agentId": agent})
    print(f"Ready: bridge v{RELAY_VERSION}, Rail enabled, {len(pods)} Worker(s)")


def prepare_selected(args):
    target = config_path()
    home = Path(os.environ.get("AGENT_INSIGHT_HOME", "~/.agent-insight")).expanduser()
    account = Path(os.environ.get("AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG",
                                  home / "client/jiuwen-enterprise.json")).expanduser()
    agent = args.agent_id
    if not agent:
        agent = configuration()["agentId"]
    if not re.fullmatch(r"jiuwen-ee-[0-9a-f]{32}", agent):
        raise PreparationError("重新选择已授权的企业 Agent")
    try:
        private_json(account)
    except (ValueError, OSError):
        raise PreparationError("无法读取当前客户端的企业账号配置，请检查文件和读取权限") from None
    locks = home / "client"
    locks.mkdir(mode=0o700, parents=True, exist_ok=True)
    with locked(locks / ".benchmark-prepare.lock"):
        try:
            run(*rail_command(account, agent, "-", "check"))
            enabled = True
        except subprocess.CalledProcessError as exc:
            if exc.returncode != 3:
                raise PreparationError("企业 Gateway 未能检查所选 Agent，请核对授权、路由和 Worker 状态") from None
            enabled = False

        if target.exists():
            try:
                config = configuration(agent)
            except (ValueError, KeyError, OSError):
                raise AdministratorRequired("工具桥客户端配置无效，请核对连接地址、凭据和文件权限") from None
            try:
                capabilities = post(config["url"], config["clientToken"], "ready", {}, 5)
                ready = capabilities.get("version") == RELAY_VERSION
                if os.environ.get("AGENT_INSIGHT_JIUWEN_TRACE_ROUTING") == "1" and capabilities.get("traceRouting") != 1:
                    raise AdministratorRequired("请先由管理员升级共享工具桥，启用企业实验 Trace 路由")
            except AdministratorRequired:
                raise
            except (ValueError, OSError):
                ready = False
            if ready:
                if enabled:
                    return
                try:
                    run(*rail_command(account, agent, POD_HOME / SHARED_RAIL, "ensure"))
                    return
                except subprocess.CalledProcessError:
                    # Older hosts may not have staged the import directory yet.
                    pass
            if urlsplit(config["url"]).hostname not in ("localhost", "127.0.0.1", "::1"):
                raise AdministratorRequired("远端工具桥或所选 Agent 的 Rail 未就绪，请管理员检查桥接配置及扩展权限")

        if not sys.platform.startswith("linux") or not all(shutil.which(cmd) for cmd in ("kubectl", "systemctl")):
            raise AdministratorRequired("当前执行客户端缺少企业宿主机的 systemd 或 kubectl 管理环境")
        deploy = account.parent.parent.parent
        if not (deploy / "kubeconfig").is_file() or account.parent != deploy / "insight/client":
            candidates = docker_hosts()
            if len(candidates) != 1:
                raise AdministratorRequired("无法唯一确定本机企业部署目录")
            deploy = next(iter(candidates))
        admin = deploy / "insight"
        if os.geteuid() == 0:
            # A root systemd service will subsequently import Python from this tree.
            runtime = admin / "runtime"
            for path in (*deploy.parents, deploy, admin, runtime, runtime / "enterprise_rail", deploy / "kubeconfig"):
                if path.is_symlink() or path.exists() and (path.stat().st_uid != 0 or path.stat().st_mode & 0o022):
                    raise AdministratorRequired("自动部署需要管理员核对企业部署目录的所有权和写权限")
        deployment_account = admin / "client/jiuwen-enterprise.json"
        if deployment_account.exists() and private_json(deployment_account).get("baseUrl") != private_json(account).get("baseUrl"):
            raise AdministratorRequired("本机部署和当前企业账号使用不同的 Gateway")
        admin.mkdir(mode=0o700, exist_ok=True)
        args.account, args.agent_id = account, agent
        with locked(admin / ".rail-install.lock"):
            install(args, deploy, admin)
            local_cfg = admin / "client/harbor-enterprise.json"
            if target != local_cfg:
                json_config(target, private_json(local_cfg))
            verified = configuration(agent)
            if post(verified["url"], verified["clientToken"], "ready", {}, 5).get("version") != RELAY_VERSION:
                raise PreparationError("执行客户端验证工具桥失败，请核对现有连接配置")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("deployment", type=Path, nargs="?")
    parser.add_argument("--prepare-selected", action="store_true")
    parser.add_argument("--agent-id")
    parser.add_argument("--rail-url")
    parser.add_argument("--account", type=Path)
    parser.add_argument("--namespace", default="jiuwen")
    parser.add_argument("--shared-dir", type=Path)
    parser.add_argument("--kubeconfig", type=Path)
    args = parser.parse_args()
    if args.prepare_selected:
        os.umask(0o077)
        try:
            prepare_selected(args)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            admin_required = isinstance(error, (AdministratorRequired, PermissionError, subprocess.CalledProcessError))
            if isinstance(error, PreparationError):
                reason = str(error)
            elif isinstance(error, PermissionError):
                reason = "执行账号没有企业宿主机部署权限"
            else:
                reason = "请核对企业账号配置、工具桥连接、Worker 就绪状态和宿主机管理权限"
            sys.exit(("JIUWEN_ADMIN: " if admin_required else "JIUWEN_SETUP: ") + reason)
        return
    if args.deployment is None:
        parser.error("supply the enterprise deployment directory")
    deploy = args.deployment.resolve(strict=True)
    admin = deploy / "insight"
    os.umask(0o077)
    admin.mkdir(mode=0o700, exist_ok=True)
    with locked(admin / ".rail-install.lock"):
        install(args, deploy, admin)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
