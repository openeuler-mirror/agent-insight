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
from pathlib import Path
from urllib.request import urlopen


CLAUDE_VERSION = "2.1.296"
CLAUDE_PACKAGES = {
    "amd64": ("x64", "+m01urgelnI+VJxPaKPEK0wixgq42uZ8PeCaUk5tX/8YoDBvSmC/REVQG2jQfJAr8dxunpjJ600FvLrcj1WWTw=="),
    "arm64": ("arm64", "Q6Qh6qFmwuBG9rQFiDR6bY3XkFnwTN9AAPrnnDgBvr9sbg1Ql5wrf0lfoCDiV369EUHOzxI4i5OdHW9Vf2/oeA=="),
}
OPENCODE_V2_AGENT = "opencode-v2"
OPENCODE_V2_IMPORT = "opencode_v2:OpenCodeV2"
OPENCODE_MOUNTED_IMPORT = "opencode_v2:OpenCodeMounted"
OPENCODE_V2_VERSION = "2.2.0"
OPENCODE_V2_PACKAGES = {
    "amd64": ("x64", "XTGFTiZTgugps6rgTXp4mPjOM8klsa5uHn/Shcms2o3k1bjSA3Sgl6O4yJ48y18WWxn9My5Pxt7JKcLID7LOHg=="),
    "arm64": ("arm64", "NCCltb8h/8WL30X9o2KTm3UFX0lmfk48lG8tglXJN9moscxeB7w2qOmfHVa32iFngk0iVAKH4xRPlBc88Y0qlw=="),
}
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
JIUWEN_RUNTIME_FILES = ("jiuwen-runtime.Dockerfile", "jiuwen-runtime.lock")
CUSTOM_AGENTS = {OPENCODE_V2_AGENT: OPENCODE_V2_IMPORT, XIAOO_AGENT: "xiaoo_agent:XiaoO",
                 JIUWEN_AGENT: "jiuwen_agent:JiuwenSwarm",
                 JIUWEN_ENTERPRISE_AGENT: "jiuwen_enterprise_agent:JiuwenEnterprise"}
HARNESSES = {
    "claude-code": (CLAUDE_VERSION, "@anthropic-ai", "claude-code-linux", "claude", "package/claude", CLAUDE_PACKAGES),
    OPENCODE_V2_AGENT: (OPENCODE_V2_VERSION, "@opencode", "cli-linux", "opencode", "package/bin/opencode", OPENCODE_V2_PACKAGES),
}


def docker_output(*args, timeout=10):
    try:
        result = subprocess.run(["docker", *args], capture_output=True, text=True, check=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return ""
    return result.stdout.strip()


def docker_platform(task, prepare_image=False):
    context = os.environ.get("DOCKER_CONTEXT")
    endpoint = os.environ.get("DOCKER_HOST") if not context else None
    endpoint = endpoint or docker_output("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
    if not endpoint.startswith("unix://"):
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
    if image:
        inspect = ("image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", image)
        platform_name = docker_output(*inspect)
        if not platform_name and prepare_image:
            docker_output("pull", "--", image, timeout=240)
            platform_name = docker_output(*inspect)
        return platform_name
    return docker_output("version", "--format", "{{.Server.Os}}/{{.Server.Arch}}")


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

    default_version, executable = (XIAOO_VERSION, "xiaoo") if agent == XIAOO_AGENT else (HARNESSES[agent][0], HARNESSES[agent][3])
    version = version or default_version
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
                _, scope, package_prefix, _, member, packages = HARNESSES[agent]
                package_arch, expected = packages[architecture]
                package = f"{package_prefix}-{package_arch}"
                registry = f"https://registry.npmjs.org/{scope}/{package}"
                url = f"{registry}/-/{package}-{version}.tgz"
                if version != default_version:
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


def build_jiuwen_runtime(directory, architecture, definitions):
    for definition in definitions:
        shutil.copyfile(definition, directory / definition.name)
    archive = directory / "runtime.tar"
    result = subprocess.run([
        "docker", "build", "--platform", f"linux/{architecture}", "--progress", "plain",
        "--output", f"type=tar,dest={archive}",
        "--file", str(directory / JIUWEN_RUNTIME_FILES[0]), str(directory),
    ], capture_output=True, text=True, timeout=360)
    if result.returncode:
        raise RuntimeError(f"构建 openJiuwen Linux 运行时失败：{result.stderr.strip()[-1800:]}")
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


def cached_jiuwen_runtime(cache, architecture):
    import fcntl

    definitions = [Path(__file__).with_name(name) for name in JIUWEN_RUNTIME_FILES]
    digest = hashlib.sha256()
    for definition in definitions:
        digest.update(hashlib.sha256(definition.read_bytes()).digest())
    directory = cache / JIUWEN_AGENT / JIUWEN_VERSION / "linux" / architecture / digest.hexdigest()
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    runtime = directory / "runtime"
    with (directory / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if runtime.is_dir() and not runtime.is_symlink() and os.access(runtime / "venv/bin/jiuwenswarm-process", os.X_OK):
            return runtime
        with tempfile.TemporaryDirectory(prefix=".prepare-", dir=directory) as staging:
            prepared = build_jiuwen_runtime(Path(staging), architecture, definitions)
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


def mounted_opencode_arguments(cache, task, local, profile, *, image_platform=None):
    version = local.get("version", "")
    if not re.fullmatch(r"2\.\d+\.\d+(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?", version):
        raise ValueError("本机 OpenCode 的版本无法映射到可挂载构建")
    system, _, architecture = (image_platform or docker_platform(task, prepare_image=True)).partition("/")
    architecture = architecture.split("/")[0]
    machines = {"amd64": 62, "arm64": 183}
    if cache is None or system != "linux" or architecture not in machines:
        raise ValueError("本机 OpenCode 挂载需要可识别架构的本地 Linux Docker 任务")
    executable = Path(local["executable"]).resolve(strict=True)
    binary = None
    if platform.system() == "Linux" and executable.is_file() and os.access(executable, os.X_OK):
        with executable.open("rb") as stream:
            header = stream.read(20)
        if header.startswith(b"\x7fELF\x02\x01") and int.from_bytes(header[18:20], "little") == machines[architecture]:
            binary = executable
    source = "client-installation" if binary else "linux-release"
    if binary is None:
        binary = cached_binary(cache.resolve(), OPENCODE_V2_AGENT, architecture, version)
    mounts = [
        read_only_mount(binary, "/usr/local/bin/opencode"),
        read_only_mount(profile.resolve(strict=True), "/opt/insight-opencode/profile"),
    ]
    return ["--mounts", json.dumps(mounts), "--ak", f"version={version}", "--ak", f"binary_source={source}"]


def harness_arguments(cache, task, agent, *, image_platform=None):
    if cache is None or (agent not in HARNESSES and agent not in (XIAOO_AGENT, JIUWEN_AGENT)) or os.name != "posix":
        return []
    system, _, architecture = (image_platform or docker_platform(task)).partition("/")
    architecture = architecture.split("/")[0]
    if agent == JIUWEN_AGENT:
        if system != "linux" or architecture not in ("amd64", "arm64"):
            return []
        runtime = cached_jiuwen_runtime(cache.resolve(), architecture)
        return mount_arguments(runtime, JIUWEN_RUNTIME, JIUWEN_VERSION) + ["--ak", "cached_runtime=true"]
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
