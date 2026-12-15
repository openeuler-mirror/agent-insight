"""Prepare a local, third-party-only SWR snapshot. Publishing is a separate operation."""
import argparse
import gzip
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

IMAGES_DIR = Path(__file__).resolve().parents[1] / "deploy" / "images"
sys.path.insert(0, str(IMAGES_DIR))

from offline_images import (DATABASES, DEPS, REPOSITORY, SWR, hex_id, read,
                            registry, require, sha)

DOCKERFILE = IMAGES_DIR / "Dockerfile"


def pinned_ubi(arch):
    reference = next(line.split("=", 1)[1] for line in DOCKERFILE.read_text().splitlines()
                     if line.startswith("ARG UBI_RUNTIME="))
    image, digest = reference.split("@")
    host, path = image.split("/", 1)
    get = registry(f"https://{host}/v2/{path}/")
    index = read(get("manifests", digest))
    platform = next(m for m in index["manifests"]
                    if m["platform"]["architecture"] == arch and m["platform"]["os"] == "linux")
    manifest = read(get("manifests", platform["digest"]))
    return get("blobs", manifest["config"]["digest"])


def extract_image(archive, entry, directory, arch, runtime):
    raw = archive.extractfile(entry["Config"]).read()
    config = json.loads(raw)
    require(config["architecture"] == arch and config["os"] == "linux", "Wrong platform")
    layers = config["rootfs"]["diff_ids"]
    require(len(layers) == len(entry["Layers"]), "Missing image layers")
    if runtime:
        history = [item["created_by"] for item in config["history"] if not item.get("empty_layer")]
        expected = ["microdnf install", "WORKDIR /app", "mkdir -p /data /tmp/agent-insight",
                    "COPY /opt/harbor-python /opt/harbor-python", "COPY /opt/harbor /opt/harbor"]
        require(len(layers) == 7 and layers[:2] == read(Path("ubi.json"))["rootfs"]["diff_ids"]
                and len(history) == 7 and all(text in cmd for text, cmd in zip(expected, history[2:7])),
                "Runtime must contain only pinned UBI, system dependencies and Harbor")
    for path, digest in zip(entry["Layers"], layers):
        dest = directory / hex_id(digest)
        if dest.exists():
            continue
        with archive.extractfile(path) as stream, dest.open("wb") as out:
            src = gzip.GzipFile(fileobj=stream) if stream.peek(2)[:2] == b"\x1f\x8b" else stream
            shutil.copyfileobj(src, out, 1024 * 1024)
        require(sha(dest) == dest.name, "Unsupported compression or layer mismatch")
        with tarfile.open(dest) as layer:
            for item in layer:
                name = item.name.lstrip("./")
                require(not name.startswith(("app/", "root/.docker/", "root/.ssh/"))
                        and (Path(item.name).name not in (".npmrc", ".env")
                             or name == "usr/lib/node_modules/npm/.npmrc"), "Unexpected application or local data")
    if runtime:
        return [hex_id(h) for h in layers]
    digest = hashlib.sha256(raw).hexdigest()
    (directory / digest).write_bytes(raw)
    return digest


def build(arch, extra):
    # A Dockerfile on stdin leaves the build context empty.
    dockerfile = DOCKERFILE.read_text()
    platform = "linux/" + arch
    docker = ["docker", "buildx", "build", "--platform", platform, "--provenance=false"]
    shutil.copyfile(pinned_ubi(arch), "ubi.json")
    selected = ["pg", "ck"] + (["mariadb", "opengauss"] if extra else [])
    DEPS.mkdir()
    meta = {"arch": arch, "ubi": sha(Path("ubi.json")), "db": {}}
    for key in ["runtime", *selected]:
        stage = dockerfile if key == "runtime" else "FROM " + DATABASES[key] + "\n"
        target = ["--target", "offline-deps"] if key == "runtime" else []
        subprocess.run(docker + target + ["--output", "type=docker,dest=base.tar", "-"],
                       input=stage.encode(), check=True)
        with tarfile.open("base.tar") as archive:
            entry, = json.load(archive.extractfile("manifest.json"))
            result = extract_image(archive, entry, DEPS, arch, key == "runtime")
            if key == "runtime":
                meta["runtime"] = result
            else:
                meta["db"][key] = result
        Path("base.tar").unlink()
    Path("deps.json").write_text(json.dumps(meta, sort_keys=True))
    tag = f"{SWR}/{REPOSITORY}:offline-{arch}-{sha(Path('deps.json'))[:12]}"
    Path(".dockerignore").write_text("*\n!ubi.json\n!deps.json\n!deps/\n!deps/*\n")
    Path("Dockerfile").write_text("FROM scratch\nCOPY --chmod=0644 deps.json ubi.json /\nCOPY deps/ /deps/\n")
    subprocess.run(docker + ["--load", "--network=none", "-t", tag, "."], check=True)
    print("Local snapshot:", tag)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("arch", choices=["amd64", "arm64"])
    parser.add_argument("--extra", action="store_true", help="Include MariaDB and openGauss")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        os.chdir(temp)
        build(args.arch, args.extra)
