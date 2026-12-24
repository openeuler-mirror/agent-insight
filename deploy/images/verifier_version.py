"""Check the verifier release against the inputs used by both image builders."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
HISTORY = "extensions/evaluation/benchmarks/harbor/verifier-runtime.json"


def inputs():
    docker = (ROOT / "deploy/images/Dockerfile").read_text()
    stages = re.split(r"(?m)(?=^FROM )", docker)
    yield [line for line in stages[0].splitlines() if line.startswith(("ARG NODE_IMAGE=", "ARG UBI_RUNTIME="))]
    for name in ("node-base", "api-deps", "harbor-uv", "harbor-python", "offline-runtime",
                 "runtime", "evaluation-runtime", "harbor-verifier"):
        section, = [stage for stage in stages if stage.splitlines()[0].endswith(" AS " + name)]
        yield [line.strip() for line in section.splitlines() if line.strip() and not line.startswith("#")]
    lock = json.loads((ROOT / "package-lock.json").read_text())["packages"]
    yield json.loads((ROOT / "package.json").read_text())["dependencies"]["@opencode/cli"]
    for suffix in ("cli", "cli-linux-arm64", "cli-linux-x64-baseline"):
        yield lock["node_modules/@opencode/" + suffix]
    offline = (ROOT / "scripts/package-offline.sh").read_text()
    yield [line.strip() for line in offline.splitlines() if re.search(
        r"seccomp|root-verifier|cli=|python_bin=|^node=|node_sha=|verifier_tar", line)]
    assembler = (ROOT / "deploy/images/offline_images.py").read_text()
    yield assembler.split("BUNDLES = ", 1)[1].split("DATABASES = ", 1)[0]
    yield next(line for line in assembler.splitlines() if 'targets["verifier"] =' in line)


def check():
    history = json.loads((ROOT / HISTORY).read_text())
    versions = []
    for tag in history:
        if not re.fullmatch(r"v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", tag):
            sys.exit("Invalid verifier version: " + tag)
        version = tuple(map(int, tag[1:].split(".")))
        if versions and versions[-1] >= version:
            sys.exit("Append a higher verifier version")
        versions.append(version)
    # Compare with committed history on both a dirty checkout and a clean release.
    if (ROOT / ".git").exists():
        commits = subprocess.check_output(["git", "log", "-2", "--format=%H", "--", HISTORY],
                                          cwd=ROOT, text=True).splitlines()
        for commit in commits:
            previous = json.loads(subprocess.check_output(["git", "show", commit + ":" + HISTORY], cwd=ROOT))
            if list(previous.items()) != list(history.items())[:len(previous)]:
                sys.exit("Verifier versions are immutable. Append a new version to " + HISTORY)
    data = json.dumps(list(inputs()), sort_keys=True).encode()
    fingerprint = hashlib.sha256(data).hexdigest()
    if not versions or history[next(reversed(history))] != fingerprint:
        sys.exit("Verifier runtime changed. Append a higher version to " + HISTORY + " with SHA256 " + fingerprint)
    print(next(reversed(history)))


if __name__ == "__main__":
    check()
