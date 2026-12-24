"""Prepare client-managed harness binaries and runtimes for Harbor's Docker sandbox."""
import base64
import copy
import hashlib
import json
import os
import platform
import posixpath
import re
import shutil
import subprocess
import tarfile
import tempfile
import tomllib
import uuid
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen


CLAUDE_VERSION = "2.1.296"
CLAUDE_PACKAGES = {
    "amd64": ("x64", "+m01urgelnI+VJxPaKPEK0wixgq42uZ8PeCaUk5tX/8YoDBvSmC/REVQG2jQfJAr8dxunpjJ600FvLrcj1WWTw=="),
    "arm64": ("arm64", "Q6Qh6qFmwuBG9rQFiDR6bY3XkFnwTN9AAPrnnDgBvr9sbg1Ql5wrf0lfoCDiV369EUHOzxI4i5OdHW9Vf2/oeA=="),
}
OPENCODE_V2_AGENT = "opencode-v2"
OPENCODE_MOUNTED_IMPORT = "opencode_v2:OpenCodeMounted"
# Known digests only. The client always supplies the selected OpenCode version.
OPENCODE_INTEGRITY = {"2.2.0": {
    "amd64": "XTGFTiZTgugps6rgTXp4mPjOM8klsa5uHn/Shcms2o3k1bjSA3Sgl6O4yJ48y18WWxn9My5Pxt7JKcLID7LOHg==",
    "arm64": "NCCltb8h/8WL30X9o2KTm3UFX0lmfk48lG8tglXJN9moscxeB7w2qOmfHVa32iFngk0iVAKH4xRPlBc88Y0qlw==",
}}
XIAOO_AGENT = "xiaoo"
XIAOO_VERSION = "0.3.0"
XIAOO_PACKAGES = {
    "amd64": ("x86_64", "b079e8dbc29be94b3ef523c86b38dee579467c0930ee3ff7f655219509b86ef1"),
    "arm64": ("aarch64", "04058fd8c40da554e931a45c0b372418ec557059f689bf43f82ca5c4e3fb0cbf"),
}
JIUWEN_AGENT = "jiuwenswarm"
JIUWEN_ENTERPRISE_AGENT = "jiuwenswarm-enterprise"
JIUWEN_VERSION = "0.2.9"
JIUWEN_RUNTIME = "/opt/insight-jiuwen-runtime"
JIUWEN_RUNTIME_FILES = ("jiuwen-runtime.sh", "jiuwen-runtime.lock")
JIUWEN_UV_IMAGE = "ghcr.io/astral-sh/uv:0.12.24@sha256:3af4716e991d6956a41e573eab705d0ee08500cd829ed30293eb8472f372c65a"
JIUWEN_BUILD_IMAGE = "ubuntu:22.04@sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb"
CUSTOM_AGENTS = {XIAOO_AGENT: "xiaoo_agent:XiaoO",
                 JIUWEN_AGENT: "jiuwen_agent:JiuwenSwarm",
                 JIUWEN_ENTERPRISE_AGENT: "jiuwen_enterprise_agent:JiuwenEnterprise"}
HARNESSES = {
    "claude-code": (CLAUDE_VERSION, "@anthropic-ai", "claude-code-linux", "claude", "package/claude", CLAUDE_PACKAGES),
}


def docker_output(*args, timeout=10):
    try:
        result = subprocess.run(["docker", *args], capture_output=True, text=True, check=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return ""
    return result.stdout.strip()


class DockerPlatformProbe:
    def __init__(self):
        self.images = {}
        self.pull_attempts = set()

    @cached_property
    def endpoint(self):
        context = os.environ.get("DOCKER_CONTEXT")
        endpoint = os.environ.get("DOCKER_HOST") if not context else None
        return endpoint or docker_output("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")

    @cached_property
    def server_platform(self):
        return docker_output("version", "--format", "{{.Server.Os}}/{{.Server.Arch}}")

    def image_platform(self, image, prepare_image):
        inspect = ("image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", image)
        if image not in self.images:
            self.images[image] = docker_output(*inspect)
        if not self.images[image] and prepare_image and image not in self.pull_attempts:
            docker_output("pull", "--", image, timeout=240)
            self.pull_attempts.add(image)
            self.images[image] = docker_output(*inspect)
        return self.images[image]

    def platform(self, task, prepare_image=False):
        if not self.endpoint.startswith("unix://"):
            return ""

        with (task / "task.toml").open("rb") as stream:
            env = tomllib.load(stream).get("environment", {})
        directory = task / "environment"
        if env.get("os", "linux") != "linux" or any(directory.glob("*compose*.y*ml")):
            return ""
        image = env.get("docker_image")
        dockerfile = directory / "Dockerfile"
        if not image and dockerfile.is_file() and re.search(
            r"^\s*FROM\b[^\r\n]*--platform\s*=", dockerfile.read_text(), re.IGNORECASE | re.MULTILINE,
        ):
            return ""
        configured = os.environ.get("DOCKER_DEFAULT_PLATFORM")
        if configured:
            return configured
        return self.image_platform(image, prepare_image) if image else self.server_platform


def docker_platform(task, prepare_image=False):
    return DockerPlatformProbe().platform(task, prepare_image)


def download_binary(binary, archive, url, expected, executable_member):
    with urlopen(url, timeout=30) as response, archive.open("wb") as target:
        shutil.copyfileobj(response, target)
    with archive.open("rb") as stream:
        digest = base64.b64encode(hashlib.file_digest(stream, "sha512").digest()).decode()
    if digest != expected:
        raise ValueError("harness 下载包 SHA-512 校验失败")
    with tarfile.open(archive, "r:gz") as package:
        member = package.getmember(executable_member)
        if not member.isfile():
            raise ValueError("harness 下载包缺少可执行文件")
        with package.extractfile(member) as source, binary.open("wb") as output:
            shutil.copyfileobj(source, output)
    binary.chmod(0o555)


def download_xiaoo(binary, archive, architecture):
    rpm_arch, expected = XIAOO_PACKAGES[architecture]
    name = f"xiaoO-{XIAOO_VERSION}-1.oe2403sp3.{rpm_arch}.rpm"
    url = f"https://atomgit.com/openeuler/xiaoO/releases/download/v{XIAOO_VERSION}/{name}"
    extractor = shutil.which("bsdtar")
    if not extractor:
        raise ValueError("提取 xiaoO 官方 RPM 需要 bsdtar，请安装 libarchive-tools 或在任务镜像中预装 xiaoo")
    with urlopen(url, timeout=30) as response, archive.open("wb") as target:
        shutil.copyfileobj(response, target)
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError("xiaoO 官方 RPM 的 SHA-256 校验失败")
    with binary.open("wb") as output:
        subprocess.run([extractor, "-xOf", str(archive), "./usr/bin/xiaoo"], stdout=output, check=True, timeout=45)
    binary.chmod(0o555)


def cached_binary(cache, agent, architecture, version=None):
    import fcntl

    if agent == OPENCODE_V2_AGENT:
        if not version:
            raise ValueError("OpenCode 需要客户端选定的版本")
        executable = "opencode"
    elif agent == XIAOO_AGENT:
        version, executable = XIAOO_VERSION, "xiaoo"
    else:
        version, _, _, executable, _, _ = HARNESSES[agent]
    directory = cache / agent / version / "linux" / architecture
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    binary = directory / executable
    with (directory / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if binary.is_file() and not binary.is_symlink() and os.access(binary, os.X_OK):
            return binary
        partial = directory / ".binary.partial"
        archive = directory / ".download.partial"
        try:
            if agent == XIAOO_AGENT:
                download_xiaoo(partial, archive, architecture)
            else:
                if agent == OPENCODE_V2_AGENT:
                    scope, package_prefix, member = "@opencode", "cli-linux", "package/bin/opencode"
                    package_arch = {"amd64": "x64", "arm64": "arm64"}[architecture]
                    expected = OPENCODE_INTEGRITY.get(version, {}).get(architecture)
                else:
                    _, scope, package_prefix, _, member, packages = HARNESSES[agent]
                    package_arch, expected = packages[architecture]
                package = f"{package_prefix}-{package_arch}"
                registry = f"https://registry.npmjs.org/{scope}/{package}"
                url = f"{registry}/-/{package}-{version}.tgz"
                if expected is None:
                    with urlopen(f"{registry}/{version}", timeout=15) as response:
                        metadata = json.load(response)
                    integrity = metadata["dist"]["integrity"]
                    if metadata["version"] != version or metadata["dist"]["tarball"] != url or not integrity.startswith("sha512-"):
                        raise ValueError("OpenCode 软件包版本或校验信息不匹配")
                    expected = integrity.removeprefix("sha512-")
                download_binary(partial, archive, url, expected, member)
            partial.replace(binary)
        except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.SubprocessError) as exc:
            raise RuntimeError(f"准备 {agent} {version} (linux/{architecture}) 失败：{exc}") from exc
        finally:
            partial.unlink(missing_ok=True)
            archive.unlink(missing_ok=True)
    return binary


def jiuwen_uv_sources(architecture):
    local = shutil.which("uv")
    if local and matching_linux_executable(Path(local), architecture):
        yield Path(local)

    # Only use registry-backed digests from the official repository. Never run
    # a mutable local tag, or implicitly pull another architecture while probing.
    repository = JIUWEN_UV_IMAGE.split(":")[0]
    images = docker_output("image", "ls", "--digests", "--format", "{{.Repository}} {{.Digest}}", repository)
    for row in dict.fromkeys(images.splitlines()):
        fields = row.split()
        if len(fields) != 2 or fields[0] != repository or not re.fullmatch(r"sha256:[0-9a-f]{64}", fields[1]):
            continue
        image = f"{repository}@{fields[1]}"
        if docker_output("image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", image) == f"linux/{architecture}":
            yield image
    yield JIUWEN_UV_IMAGE


def copy_jiuwen_uv(source, platform_args, uv):
    if isinstance(source, Path):
        shutil.copyfile(source, uv)
        return
    container = "insight-jiuwen-uv-" + uuid.uuid4().hex
    pull = "missing" if source == JIUWEN_UV_IMAGE else "never"
    try:
        subprocess.run(["docker", "create", "--pull=" + pull, *platform_args, "--name", container,
                        source, "--version"], check=True, stdout=subprocess.DEVNULL, timeout=240)
        subprocess.run(["docker", "cp", f"{container}:/uv", str(uv)], check=True, timeout=120)
    finally:
        docker_output("rm", "-f", container, timeout=30)


def prepare_jiuwen_uv(inputs, architecture):
    platform_args = ["--platform", f"linux/{architecture}"]
    uv = inputs / "uv"
    for source in jiuwen_uv_sources(architecture):
        try:
            copy_jiuwen_uv(source, platform_args, uv)
        except (OSError, subprocess.SubprocessError):
            if source == JIUWEN_UV_IMAGE:
                raise
            uv.unlink(missing_ok=True)
            continue
        uv.chmod(0o755)
        # Check libc and CLI support in the actual build image, without downloading Python.
        # Only a failed uv probe (42) should cause fallback, not Docker/registry errors.
        probe = subprocess.run([
            "docker", "run", "--rm", "--network=none", *platform_args, "--volume", f"{inputs}:/build:ro",
            JIUWEN_BUILD_IMAGE, "sh", "-ec",
            "/build/uv python install --help >/dev/null && "
            "/build/uv venv --managed-python --help >/dev/null && "
            "/build/uv pip compile --generate-hashes --help >/dev/null && "
            "/build/uv pip sync --require-hashes --help >/dev/null || exit 42",
        ], timeout=240)
        if probe.returncode == 0:
            return
        if probe.returncode != 42 or source == JIUWEN_UV_IMAGE:
            probe.check_returncode()
        uv.unlink()


def build_jiuwen_runtime(directory, architecture, definitions, version, python_version):
    """Prepare a portable venv using the device's Docker Engine, including on hosts without uv or Buildx."""
    inputs = directory / "inputs"
    inputs.mkdir(mode=0o700)
    for definition in definitions:
        shutil.copyfile(definition, inputs / definition.name)
    prepare_jiuwen_uv(inputs, architecture)
    platform_args = ["--platform", f"linux/{architecture}"]
    container = "insight-jiuwen-" + uuid.uuid4().hex
    archive = directory / "runtime.tar"
    try:
        with archive.open("wb") as stream:
            subprocess.run(["docker", "run", "--rm", "--name", container + "-build", *platform_args,
                            "--volume", f"{inputs}:/build:ro", JIUWEN_BUILD_IMAGE,
                            "sh", "/build/jiuwen-runtime.sh", version, python_version, JIUWEN_VERSION],
                           check=True, stdout=stream, timeout=1800)
    finally:
        subprocess.run(["docker", "rm", "-f", container + "-build"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
    with tarfile.open(archive) as package:
        package.extractall(directory, filter=runtime_tar_member)
    return directory / "runtime"


def runtime_tar_member(member, destination):
    prefix = JIUWEN_RUNTIME + "/"
    if member.issym() and member.linkname.startswith(prefix):
        member = copy.copy(member)
        target = "runtime/" + member.linkname.removeprefix(prefix)
        member.linkname = posixpath.relpath(target, posixpath.dirname(member.name))
    return tarfile.data_filter(member, destination)


def cached_jiuwen_runtime(cache, architecture, version, python_minor):
    import fcntl

    definitions = [Path(__file__).with_name(name) for name in JIUWEN_RUNTIME_FILES]
    digest = hashlib.sha256((JIUWEN_UV_IMAGE + JIUWEN_BUILD_IMAGE).encode())
    for definition in definitions:
        digest.update(hashlib.sha256(definition.read_bytes()).digest())
    if version == JIUWEN_VERSION:
        # Existing executors may already have the hash-locked 0.2.9 Linux build.
        previous = cache / JIUWEN_AGENT / version / "linux" / architecture / "7c62976c977acef22ad7532b0e710ce69b75d754f1c265ddf2d4977f0afb6a69" / "runtime"
        if os.access(previous / "venv/bin/jiuwenswarm-process", os.X_OK):
            return previous
        python_minor = "3.11"
    directory = cache / JIUWEN_AGENT / version / "linux" / architecture / python_minor / digest.hexdigest()
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    runtime = directory / "runtime"
    with (directory / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if runtime.is_dir() and not runtime.is_symlink() and os.access(runtime / "venv/bin/jiuwenswarm-process", os.X_OK):
            return runtime
        with tempfile.TemporaryDirectory(prefix=".prepare-", dir=directory) as staging:
            build_dir = Path(staging)
            python_version = "3.11.14" if version == JIUWEN_VERSION else python_minor
            prepared = build_jiuwen_runtime(build_dir, architecture, definitions, version, python_version)
            if not os.access(prepared / "venv/bin/jiuwenswarm-process", os.X_OK):
                raise RuntimeError("openJiuwen 运行时缺少可执行入口 jiuwenswarm-process")
            prepared.rename(runtime)
    return runtime


def read_only_mount(source, target):
    return {
        "type": "bind",
        "source": str(source),
        "target": target,
        "read_only": True,
        "bind": {"create_host_path": False},
    }


def mount_arguments(source, target, version):
    return ["--mounts", json.dumps([read_only_mount(source, target)]), "--ak", f"version={version}"]


def matching_linux_executable(executable, architecture):
    machines = {"amd64": 62, "arm64": 183}
    if platform.system() != "Linux" or not executable.is_file() or not os.access(executable, os.X_OK):
        return False
    with executable.open("rb") as stream:
        header = stream.read(20)
    return header.startswith(b"\x7fELF\x02\x01") and int.from_bytes(header[18:20], "little") == machines.get(architecture)


def mounted_xiaoo_arguments(cache, task, local, profile, *, image_platform=None):
    version = local["version"]
    system, _, architecture = (image_platform if image_platform is not None else docker_platform(task, prepare_image=True)).partition("/")
    architecture = architecture.split("/")[0]
    if system != "linux" or architecture not in XIAOO_PACKAGES:
        raise ValueError("本机 xiaoO 挂载需要可识别架构的本地 Linux Docker 任务")
    executable = Path(local["executable"]).resolve(strict=True)
    if matching_linux_executable(executable, architecture):
        binary, source = executable, "client-installation"
    elif cache and version == XIAOO_VERSION:
        binary, source = cached_binary(cache.resolve(), XIAOO_AGENT, architecture), "linux-release"
    else:
        raise ValueError(f"找不到经校验的 xiaoO {version} Linux/{architecture} 构建")
    with binary.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    mounts = [
        read_only_mount(binary, "/usr/local/bin/xiaoo"),
        read_only_mount(profile, "/opt/insight-xiaoo/profile"),
    ]
    mounts.extend(read_only_mount(path, target) for path, target in local.get("hook_mounts", []))
    if "node" in local.get("hook_runtimes", []) and (node := shutil.which("node")):
        node = Path(node).resolve()
        if matching_linux_executable(node, architecture):
            mounts.append(read_only_mount(node, "/opt/insight-xiaoo/bin/node"))
    return ["--mounts", json.dumps(mounts), "--ak", f"version={version}", "--ak", f"native_agent={local['agent']}",
        "--ak", f"binary_source={source}", "--ak", f"binary_sha256={digest}"]


def mounted_opencode_arguments(cache, task, local, profile, *, image_platform=None):
    version = local.get("version", "")
    if not re.fullmatch(r"2\.\d+\.\d+(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?", version):
        raise ValueError("本机 OpenCode 的版本无法映射到可挂载构建")
    system, _, architecture = (image_platform if image_platform is not None else docker_platform(task, prepare_image=True)).partition("/")
    architecture = architecture.split("/")[0]
    machines = {"amd64": 62, "arm64": 183}
    if cache is None or system != "linux" or architecture not in machines:
        raise ValueError("本机 OpenCode 挂载需要可识别架构的本地 Linux Docker 任务")
    executable = Path(local["executable"]).resolve(strict=True)
    binary = executable if matching_linux_executable(executable, architecture) else None
    source = "client-installation" if binary else "linux-release"
    if binary is None:
        binary = cached_binary(cache.resolve(), OPENCODE_V2_AGENT, architecture, version)
    mounts = [
        read_only_mount(binary, "/usr/local/bin/opencode"),
        read_only_mount(profile.resolve(strict=True), "/opt/insight-opencode/profile"),
    ]
    return ["--mounts", json.dumps(mounts), "--ak", f"version={version}", "--ak", f"binary_source={source}"]


# Probe the installed release's actual headless entry point; native dependencies vary by version.
JIUWEN_IMPORT_CHECK = (
    "import numpy; from importlib.metadata import distribution; "
    "next(ep for ep in distribution('workswarm').entry_points "
    "if ep.group == 'console_scripts' and ep.name == 'jiuwenswarm-process').load(); "
)
# Importing the entry point bypasses the console script's shebang. Execute it
# as the sandbox does, keeping help text out of the JSON probe result.
JIUWEN_CLI_CHECK = (
    "import subprocess, sys; from pathlib import Path; "
    "subprocess.run([Path(sys.executable).with_name('jiuwenswarm-process'), '--help'], "
    "stdout=subprocess.DEVNULL, check=True, timeout=20); "
)
JIUWEN_PROBE = (
    "import json, sys; from importlib.metadata import version; "
    "print(json.dumps([version('workswarm'), sys.prefix, f'{sys.version_info.major}.{sys.version_info.minor}']))"
)


@dataclass(frozen=True)
class JiuwenInstallation:
    version: str
    prefix: Path
    minor: str
    container: str | None
    probe_command: list[str]
    data_dir: str | None = None
    extension_dirs: str | None = None


def systemd_jiuwen_gateway(host, port):
    if platform.system() != "Linux":
        return
    options = {"capture_output": True, "text": True, "check": True, "timeout": 2}
    try:
        pid = subprocess.run(
            ["systemctl", "show", "--property=MainPID", "--value", "jiuwenswarm-personal-gateway.service"], **options
        ).stdout.strip()
        if not re.fullmatch(r"[1-9][0-9]*", pid):
            return
        listeners = subprocess.run(["ss", "-H", "-ltnp", f"sport = :{port}"], **options).stdout
    except (OSError, subprocess.SubprocessError):
        return
    # A process running as another unprivileged user must not choose an interpreter for this client.
    proc = Path("/proc") / pid
    loopback = {"127.0.0.1", "0.0.0.0"} if host != "::1" else set()
    if host != "127.0.0.1":
        loopback.update({"::1", "::"})
    loopback.add("*")
    local = [fields for fields in map(str.split, listeners.splitlines())
             if len(fields) >= 4 and fields[3].rpartition(":")[0].strip("[]") in loopback]
    try:
        if not local or any(f'",pid={pid},fd=' not in "".join(fields[5:]) for fields in local):
            return
        if proc.stat().st_uid not in (0, os.geteuid()):
            return
        entries = [Path(os.fsdecode(arg)) for arg in (proc / "cmdline").read_bytes().split(b"\0")]
        entry = next((path for path in entries[:3] if path.is_absolute() and path.name == "jiuwenswarm-gateway"), None)
        if not entry or entry.parent.name != "bin" or not (entry.parent.parent / "pyvenv.cfg").is_file():
            return
        executable = entry.with_name("jiuwenswarm-process")
        python = entry.with_name("python")
        if not executable.is_file() or not os.access(executable, os.X_OK) or not python.samefile(proc / "exe"):
            return
        env = dict(item.split(b"=", 1) for item in (proc / "environ").read_bytes().split(b"\0") if b"=" in item)
        home = Path(os.fsdecode(env.get(b"HOME", b"")))
        data = os.fsdecode(env.get(b"JIUWENSWARM_DATA_DIR", b""))
        data_dir = Path(data) if data else home / ".jiuwenswarm" if home.is_absolute() else None
        if data_dir is not None and not data_dir.is_absolute():
            data_dir = (proc / "cwd").resolve(strict=True) / data_dir
    except OSError:
        return
    return python, str(data_dir) if data_dir is not None else None, os.fsdecode(env.get(b"EXTENSION_DIRS", b""))


def jiuwen_installation():
    container = os.environ.get("AGENT_INSIGHT_JIUWEN_CONTAINER") or None
    executable = shutil.which("jiuwenswarm-process")
    data_dir = extension_dirs = None
    service = None
    if not container:
        gateway = urlsplit(os.environ.get("AGENT_INSIGHT_JIUWEN_WS_URL", "ws://127.0.0.1:19000/ws"))
        if gateway.hostname in {"localhost", "127.0.0.1", "::1"}:
            port = gateway.port or (443 if gateway.scheme == "wss" else 80)
            service = systemd_jiuwen_gateway(gateway.hostname, port)
            if not service and not executable:
                candidates = docker_output("ps", "--filter", f"publish={port}", "--format", "{{.ID}}", timeout=2).splitlines()
                if len(candidates) == 1:
                    container = candidates[0]
                elif len(candidates) > 1:
                    raise ValueError("无法唯一确定个人版 JiuwenSwarm Gateway 容器")
    if container:
        command = ["docker", "exec", "-i", container, "sh", "-ec",
                   'p=$(command -v jiuwenswarm-process); exec "$(dirname "$p")/python" -c "$1"', "probe"]
    elif service:
        python, data_dir, extension_dirs = service
        # Keep the virtualenv path even if its interpreter is a symlink to the system Python.
        command = [str(python), "-I", "-B", "-c"]
    elif executable:
        python = Path(executable).resolve().parent / "python"
        if not python.is_file():
            interpreter = Path(executable).read_bytes().splitlines()[0].removeprefix(b"#!").decode()
            python = Path(interpreter)
            if not python.is_absolute() or not python.is_file():
                raise ValueError("无法定位 jiuwenswarm-process 的 Python 解释器")
        command = [str(python), "-c"]
    else:
        raise ValueError("执行机未找到个人版 jiuwenswarm-process 或对应的本机 Gateway 服务或容器")
    result = subprocess.run([*command, JIUWEN_PROBE], capture_output=True, text=True, check=True, timeout=15)
    version, prefix, minor = json.loads(result.stdout)
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)+(?:[a-zA-Z0-9.+-]*)", version) or not re.fullmatch(r"3\.\d+", minor):
        raise ValueError("个人版客户端报告的版本无效")
    return JiuwenInstallation(version, Path(prefix), minor, container, command, data_dir, extension_dirs)


def jiuwen_task_image(task):
    config = tomllib.loads((task / "task.toml").read_text()).get("environment", {})
    image = config.get("docker_image")
    dockerfile = task / "environment/Dockerfile"
    if not image and dockerfile.is_file():
        match = re.search(r"^FROM\s+([^\s$]+)\s*$", dockerfile.read_text(), re.M | re.I)
        image = match[1] if match else None
    return image


def jiuwen_mounts_work(mounts, installation, target, image):
    volumes = [arg for mount in mounts for arg in ("--volume", f"{mount['source']}:{mount['target']}:ro")]
    probe = docker_output("run", "--rm", "--network=none", "--platform", target, *volumes,
                          "--entrypoint", str(installation.prefix / "bin/python"), image,
                          "-B", "-c", JIUWEN_IMPORT_CHECK + JIUWEN_CLI_CHECK + JIUWEN_PROBE, timeout=30)
    try:
        return json.loads(probe) == [installation.version, str(installation.prefix), installation.minor]
    except json.JSONDecodeError:
        return False


def jiuwen_image_python_mounts(work, installation, target, image, dependencies):
    # Console scripts use absolute shebangs. Keep the venv at its original path in
    # the sandbox, but point its Python links at the image's matching interpreter.
    prefix = installation.prefix
    python = f"python{installation.minor}"
    executable = docker_output("run", "--rm", "--network=none", "--platform", target,
                               "--entrypoint", python, image, "-IS", "-c", "import sys; print(sys.executable)")
    # SWE-bench images can provide a matching Miniconda interpreter alongside an older system Python.
    if executable not in (f"/usr/bin/{python}", f"/usr/local/bin/{python}", f"/opt/miniconda3/bin/{python}"):
        return []

    original = Path(JIUWEN_RUNTIME) / "client"
    overlay = work.resolve() / f"jiuwen-venv-{uuid.uuid4().hex}"
    (overlay / "bin").mkdir(parents=True)
    (overlay / "pyvenv.cfg").write_text(f"home = {Path(executable).parent}\ninclude-system-site-packages = false\n")
    for entry in prefix.iterdir():
        if entry.name not in ("bin", "pyvenv.cfg"):
            (overlay / entry.name).symlink_to(original / entry.name)
    for entry in (prefix / "bin").iterdir():
        source = executable if entry.name in ("python", "python3", python) else original / "bin" / entry.name
        (overlay / "bin" / entry.name).symlink_to(source)
    mounts = [read_only_mount(prefix, str(original)), read_only_mount(overlay, str(prefix)), *dependencies]
    return mounts if jiuwen_mounts_work(mounts, installation, target, image) else []


def mounted_jiuwen_arguments(cache, task, profile, image_platform, *, installation=None, shared_profile=False, isolate_skills=False):
    installation = installation or jiuwen_installation()
    version, prefix, minor = installation.version, installation.prefix, installation.minor
    target = image_platform if image_platform is not None else docker_platform(task, prepare_image=True)
    if target not in ("linux/amd64", "linux/arm64"):
        raise ValueError("个人版需要可识别的本机 Docker Linux 任务架构")
    architecture = target.split("/")[1]
    image = jiuwen_task_image(task)
    mounts = []
    venv = f"{JIUWEN_RUNTIME}/venv"
    source = "linux-cache"
    if not installation.container and (prefix / "pyvenv.cfg").is_file() and image and matching_linux_executable(prefix / "bin/python", architecture):
        discover = """import importlib.util, json, sys
from pathlib import Path
prefix = Path(sys.prefix)
dependencies = []
base = Path(sys.base_prefix)
if base != prefix and Path(sys.executable).resolve().is_relative_to(base) and not Path(sys.executable).resolve().is_relative_to(prefix):
    if base not in (Path('/usr'), Path('/usr/local')):
        dependencies.append(str(base))
for module in ('jiuwenswarm', 'jiuwenbox'):
    spec = importlib.util.find_spec(module)
    if spec and spec.submodule_search_locations:
        for location in spec.submodule_search_locations:
            path = Path(location).resolve()
            if not path.is_relative_to(prefix):
                dependencies.append(str(path))
print(json.dumps(dependencies))"""
        report = subprocess.run([*installation.probe_command, discover], capture_output=True, text=True, check=True, timeout=15)
        dependencies = [read_only_mount(Path(path), path) for path in dict.fromkeys(json.loads(report.stdout))]
        direct = [read_only_mount(prefix, str(prefix)), *dependencies]
        if jiuwen_mounts_work(direct, installation, target, image):
            mounts = direct
        elif (prefix / "bin/python").is_symlink():
            mounts = jiuwen_image_python_mounts(profile.parent, installation, target, image, dependencies)
        if mounts:
            venv, source = str(prefix), "client-installation"
    if not mounts:
        if not cache:
            raise ValueError("需要执行机本地缓存来准备兼容的 JiuwenSwarm Linux 运行时")
        runtime = cached_jiuwen_runtime(cache.resolve(), architecture, version, minor)
        mounts.append(read_only_mount(runtime, JIUWEN_RUNTIME))
    if not shared_profile or not profile.is_dir():
        stage_jiuwen_profile(profile, installation, isolate_skills=isolate_skills)
    mounts.append(read_only_mount(profile.resolve(), "/opt/insight-jiuwen-profile"))
    return ["--mounts", json.dumps(mounts), "--ak", f"version={version}", "--ak", f"runtime_venv={venv}",
            "--ak", f"runtime_source={source}"]


def stage_jiuwen_profile(profile, installation, *, isolate_skills=False):
    container = installation.container
    root = Path(os.environ.get("JIUWENSWARM_DATA_DIR") or installation.data_dir or "~/.jiuwenswarm").expanduser().resolve()
    if container:
        mounts = json.loads(docker_output("inspect", "--format", "{{json .Mounts}}", container))
        remote_root = docker_output("exec", container, "sh", "-c", 'echo "${JIUWENSWARM_DATA_DIR:-$HOME/.jiuwenswarm}"')
        bind = next((m for m in mounts if m["Destination"] == remote_root and m["Type"] == "bind"), None)
        if bind:
            root = Path(bind["Source"])
        elif "JIUWENSWARM_DATA_DIR" not in os.environ:
            raise ValueError("无法定位个人版容器的数据目录，请指定对应的 JIUWENSWARM_DATA_DIR")
    profile.mkdir(mode=0o700)
    if not root.is_dir():
        raise ValueError("找不到个人版客户端配置目录 " + str(root))
    for relative in ("agent/workspace/skills", "agent/workspace/plugins", "agent/workspace/mcp",
                     "agent/workspace/AGENT.md", "extensions"):
        if isolate_skills and relative == "agent/workspace/skills":
            continue
        src, dest = root / relative, profile / relative
        if not src.exists():
            continue
        if src.is_symlink() or (src.is_dir() and any(p.is_symlink() for p in src.rglob("*"))):
            raise ValueError(f"个人版配置包含无法安全挂载的链接：{relative}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, dest, ignore=shutil.ignore_patterns("__pycache__", ".git", "agent-insight-observability"))
        else:
            shutil.copyfile(src, dest)

    yaml_config = root / "config/config.yaml"
    if yaml_config.is_file():
        script = """import sys, json, yaml
config = yaml.safe_load(sys.stdin) or {}
keys = ('extensions', 'hooks', 'tools', 'permissions', 'mcp', 'react')
print(json.dumps({k: config[k] for k in keys if k in config}))"""
        projected = subprocess.run([*installation.probe_command, script], input=yaml_config.read_text(),
                                   capture_output=True, text=True, check=True, timeout=10)
        settings = json.loads(projected.stdout)
        extensions = settings.setdefault("extensions", {})
        configured = extensions.get("extension_dirs", "")
        roots = os.environ.get("EXTENSION_DIRS", installation.extension_dirs or "") if not configured or "${" in configured else configured
        for index, path in enumerate(filter(None, roots.split(";"))):
            local = Path(path.strip()).expanduser()
            if local.resolve() == (root / "extensions").resolve():
                continue
            if container or not local.is_absolute() or not local.is_dir():
                raise ValueError(f"无法定位个人版扩展目录 {local}")
            if any(item.is_symlink() for item in local.rglob("*")):
                raise ValueError(f"扩展目录包含不可挂载的符号链接 {local}")
            shutil.copytree(local, profile / f"extra-extensions-{index}",
                            ignore=shutil.ignore_patterns(".git", "__pycache__", "agent-insight-observability"))
        extensions["extension_dirs"] = "${EXTENSION_DIRS}"
        (profile / "settings.json").write_text(json.dumps(settings, ensure_ascii=False))


def harness_arguments(cache, task, agent, *, image_platform=None):
    if agent == JIUWEN_AGENT:
        return mounted_jiuwen_arguments(cache, task, task.parent / "jiuwen-profile", image_platform)
    if cache is None or (agent not in HARNESSES and agent not in (XIAOO_AGENT, JIUWEN_AGENT)) or os.name != "posix":
        return []
    system, _, architecture = (image_platform if image_platform is not None else docker_platform(task)).partition("/")
    architecture = architecture.split("/")[0]
    if agent == XIAOO_AGENT:
        version, executable, packages = XIAOO_VERSION, "xiaoo", XIAOO_PACKAGES
    else:
        version, _, _, executable, _, packages = HARNESSES[agent]
    if system != "linux" or architecture not in packages:
        return []
    if agent == XIAOO_AGENT and not shutil.which("bsdtar"):
        return []
    binary = cached_binary(cache.resolve(), agent, architecture)
    return mount_arguments(binary, f"/usr/local/bin/{executable}", version)
