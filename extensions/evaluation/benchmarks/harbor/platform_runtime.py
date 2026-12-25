"""Select or provision the server Harbor environment for grading and Hub imports."""

import fcntl
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from benchmark import mirror_settings

# Keep the server bootstrap aligned with the API image. Existing installations
# are checked against the actual grading entry point, not the CLI version.
VERSION = "0.27.0"
PROBE = """
import inspect, runpy, sys
trial = runpy.run_path(sys.argv[1])
if not callable(trial["Trial"].create) or any(inspect.isabstract(trial[k]) for k in ("GradingEnvironment", "CaseVerifier")):
    sys.exit(1)
"""


def prepare_harbor(store, python=None, cli=None):
    env = {**os.environ, "LITELLM_LOCAL_MODEL_COST_MAP": "True"}

    def works(command, marker=b""):
        try:
            result = subprocess.run(command, env=env, capture_output=True, timeout=15)
            return result.returncode == 0 and marker in result.stdout
        except (OSError, subprocess.TimeoutExpired):
            return False

    def check_python(path):
        return works([path, "-I", "-B", "-c", PROBE, Path(__file__).with_name("grading_trial.py")])

    def check_cli(path):
        return works([path, "datasets", "download", "--help"], b"--export")

    def configured(name, value, check):
        path = shutil.which(value)
        if not path or not check(path):
            raise ValueError(f"{name} is unavailable or incompatible with server Harbor. Fix or unset the override.")
        return Path(path).absolute()

    if python:
        python = configured("EVALUATION_HARBOR_PYTHON", python, check_python)
    if cli:
        cli = configured("EVALUATION_HARBOR_CLI", cli, check_cli)

    checked = set()

    def pair(entry):
        if not entry or not Path(entry).is_file():
            return None
        binary = Path(entry).resolve()
        if binary in checked:
            return None
        checked.add(binary)
        if not cli and not check_cli(binary):
            return None
        # Resolve the CLI symlink, never the venv interpreter symlink.
        for candidate in (binary.with_name("python"), binary.with_name("python3"), Path(sys.executable)):
            if python or check_python(candidate):
                return python or candidate, cli or binary

    uv = shutil.which("uv")
    for entry in (cli, python and python.with_name("harbor"), shutil.which("harbor")):
        if runtime := pair(entry):
            return runtime
    if uv:
        directory = subprocess.run([uv, "tool", "dir"], capture_output=True, text=True, timeout=10)
        if directory.returncode == 0 and Path(directory.stdout.strip()).is_absolute():
            if runtime := pair(Path(directory.stdout.strip()) / "harbor/bin/harbor"):
                return runtime

    root = store / "platform-runtime"
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (root / "bootstrap.lock").open("a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        selected = root / f"harbor-{VERSION}"
        if runtime := pair(selected):
            return runtime
        print(f"Installing server Harbor {VERSION} in {root} ...", file=sys.stderr)
        stage = Path(tempfile.mkdtemp(prefix="runtime-", dir=root))
        interpreter = stage / "bin/python"
        try:
            env = {**mirror_settings({})["env"], **env}
            requirement = f"harbor=={VERSION}"
            if uv:
                commands = [[uv, "venv", "--python", "3.12", stage],
                            [uv, "pip", "install", "--python", interpreter, requirement]]
            elif base := shutil.which("python3.12") or (sys.version_info >= (3, 12) and sys.executable):
                commands = [[base, "-m", "venv", stage],
                            [interpreter, "-m", "pip", "install", "--no-input", requirement]]
            else:
                raise ValueError("Install uv or use Python 3.12 with venv and pip to prepare server Harbor.")
            for command in commands:
                subprocess.run(command, check=True, env=env, timeout=180, stdout=sys.stderr)
            binary = stage / "bin/harbor"
            if not check_python(interpreter) or not check_cli(binary):
                raise ValueError("Installed Harbor failed the grading or dataset export check.")
            link = stage / "harbor-link"
            link.symlink_to(binary)
            link.replace(selected)
        except BaseException:
            shutil.rmtree(stage)
            raise
        return python or interpreter, cli or binary


if __name__ == "__main__":
    try:
        runtime = prepare_harbor(Path(sys.argv[1]).resolve(), sys.argv[2], sys.argv[3])
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"Server Harbor setup failed: {error}")
    print(*runtime, sep="\t")
