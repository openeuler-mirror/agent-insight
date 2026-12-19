"""Harbor environment for a single trusted device task. No OS-level isolation."""
import asyncio
import json
import os
from pathlib import Path, PurePosixPath
import shlex
import shutil
import socket
import stat
import tempfile

from harbor.environments.base import BaseEnvironment, ExecResult


MAX_BYTES = 64 * 1024 * 1024


def _copy(source: Path, target: Path, *, directory: bool, preserve_exec=False):
    """Copy private files, rejecting links, special files and oversized trees."""
    remaining = MAX_BYTES
    entries = 0

    def visit(src, dst, is_dir):
        nonlocal remaining, entries
        entries += 1
        if entries > 4096 or src.is_symlink() or dst.is_symlink():
            raise ValueError("Unsupported device transfer")
        info = src.lstat()
        if is_dir:
            if not stat.S_ISDIR(info.st_mode):
                raise NotADirectoryError(src)
            dst.mkdir(mode=0o700, parents=True, exist_ok=True)
            for child in src.iterdir():
                visit(child, dst / child.name, child.is_dir())
            return
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > remaining:
            raise ValueError("Invalid or oversized device file")
        dst.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with src.open("rb") as stream, tempfile.NamedTemporaryFile(dir=dst.parent, delete=False) as out:
            try:
                while chunk := stream.read(65536):
                    remaining -= len(chunk)
                    if remaining < 0:
                        raise ValueError("Device transfer exceeds size limit")
                    out.write(chunk)
                out.flush()
                if preserve_exec and info.st_mode & stat.S_IXUSR:
                    os.fchmod(out.fileno(), 0o700)
                os.replace(out.name, dst)
            finally:
                Path(out.name).unlink(missing_ok=True)

    visit(source, target, directory)


class NativeEnvironment(BaseEnvironment):
    """Map Harbor paths into a private tree. Only the paired client may launch a process."""
    _root = None
    _writer = None

    def __init__(self, *args, client_fd=None, **kwargs):
        super().__init__(*args, **kwargs)
        self._client_fd = client_fd
        self._uploaded_dirs = []

    @staticmethod
    def type():
        return "insight-native"

    def _validate_definition(self):
        if self._host_mounts or self.task_env_config.docker_image or self.task_env_config.env:
            raise ValueError("Device tasks cannot specify mounts, images or environment variables")

    async def start(self, force_build):
        if force_build or self._root is not None:
            raise ValueError("Native environments do not support builds or reuse")
        self._root = Path(tempfile.mkdtemp(prefix="native-", dir=self.trial_paths.trial_dir.parent))
        for directory in ("workspace", "tmp", "logs/agent", "logs/artifacts"):
            (self._root / directory).mkdir(mode=0o700, parents=True)

    async def stop(self, delete):
        if self._writer is not None:
            self._writer.close()
            self._writer = None
        if self._root is not None and delete:
            shutil.rmtree(self._root)
            self._root = None

    def _path(self, value):
        if self._root is None or self._root.is_symlink():
            raise RuntimeError("Device workspace is unavailable")
        path = PurePosixPath(value)
        if path.anchor != "/" or ".." in path.parts or "\\" in str(path):
            raise ValueError("Expected an absolute workspace path")
        current = self._root
        for part in path.parts[1:]:
            current /= part
            if current.is_symlink():
                raise ValueError("Symlinks are not allowed in workspace transfers")
        return current

    async def upload_file(self, source_path, target_path):
        _copy(Path(source_path), self._path(target_path), directory=False)

    async def upload_dir(self, source_dir, target_dir):
        _copy(Path(source_dir), self._path(target_dir), directory=True, preserve_exec=True)
        self._uploaded_dirs.append(str(target_dir))

    async def empty_dirs(self, dirs, *, chmod=True):
        # Harbor clears each injected Skill before upload. Preserve directory roots without invoking a shell.
        self._uploaded_dirs.clear()
        for path in dirs:
            target = self._path(path)
            if target == self._root:
                raise ValueError("Cannot empty the native environment root")
            target.mkdir(parents=True, exist_ok=True, mode=0o700)
            if chmod:
                target.chmod(0o700)
            for child in target.iterdir():
                if child.is_symlink() or not child.is_dir():
                    child.unlink()
                else:
                    shutil.rmtree(child)
        return ExecResult(return_code=0)

    async def download_file(self, source_path, target_path):
        _copy(self._path(source_path), Path(target_path), directory=False)

    async def download_dir(self, source_dir, target_dir):
        _copy(self._path(source_dir), Path(target_dir), directory=True)

    async def is_dir(self, path, user=None):
        return self._path(path).is_dir()

    async def is_file(self, path, user=None):
        return self._path(path).is_file()

    async def exec(self, command, cwd=None, env=None, timeout_sec=None, user=None):
        # Harbor 0.27 requests cross-user access after Skill upload. The paired process
        # already owns the private copies. Acknowledge only this exact batch, once.
        if self._uploaded_dirs and user == "root" and not env and cwd is None and (
            command == "chmod -R a+rX " + " ".join(map(shlex.quote, self._uploaded_dirs))
        ):
            self._uploaded_dirs.clear()
            return ExecResult(return_code=0)
        # Only structured requests from a registered Harness, never a shell string.
        if self._resolve_user(user) is not None or env or cwd not in (None, "/workspace"):
            raise ValueError("Unsupported device execution options")
        request = json.loads(command)
        skills_dir = request.pop("skills_dir", None) if isinstance(request, dict) else None
        if (not isinstance(request, dict) or set(request) != {"operation", "args", "stdin"}
                or not isinstance(request["stdin"], str)
                or request["operation"] not in ("probe", "run") or not isinstance(request["args"], list)
                or not all(isinstance(arg, str) and "\\0" not in arg for arg in request["args"])):
            raise ValueError("Invalid device operation")
        request["cwd"] = str(self._path("/workspace"))
        if skills_dir is not None:
            if request["operation"] != "run" or not isinstance(skills_dir, str):
                raise ValueError("Invalid Skill registration")
            directory = self._path(skills_dir)
            if directory == self._root or not directory.is_dir():
                raise ValueError("Missing injected skills directory")
            request["skillsDir"] = str(directory)
        if self._client_fd != 3:
            raise RuntimeError("Native execution requires a paired client")
        async with asyncio.timeout(timeout_sec):
            if self._writer is None:
                self._reader, self._writer = await asyncio.open_connection(
                    sock=socket.socket(fileno=self._client_fd), limit=2 * 1024 * 1024)
            self._writer.write(json.dumps(request).encode() + b"\n")
            await self._writer.drain()
            return ExecResult.model_validate_json(await self._reader.readline())
