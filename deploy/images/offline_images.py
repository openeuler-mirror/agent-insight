"""Build a Docker 27 load archive without a Docker daemon on the Actions runner."""
import argparse
import copy
import datetime
import gzip
import hashlib
import json
import re
import shutil
import subprocess
import tarfile
import time
import urllib.request as http
from http.client import HTTPException
from pathlib import Path

SWR = "swr.cn-east-3.myhuaweicloud.com"
REPOSITORY = "agent-insight-2/agent-insight-build-deps"
BUNDLES = {
    "amd64": "27a924d9daa9d21974a8d8e2edca71dccad0672c76faa30c81aea09487e0a042",
    "arm64": "59ff1fdf962ee99da295fba731a78e55a2531fe0e70012ce7f14da8b005ed5b6",
}
DATABASES = {
    "pg": "postgres:16.16-alpine",
    "ck": "clickhouse/clickhouse-server:26.8.1.2041",
    "mariadb": "mariadb:11.4",
    "opengauss": "opengauss/opengauss-server:7.0.0-RC3.B025",
}
# These optional images are not in the first SWR snapshots.
OPTIONAL = {
    "mariadb": {
        "amd64": "27531ed8ecf140e69be6bbdf4f73cae8567825e6397a86d5c0507b9e64bd2b72",
        "arm64": "e903bc71fb41c0d27f65b7c06ec124de12f665a7bd850f2a28c732f076f73d64",
    },
    "opengauss": {
        "amd64": "fb96626a24a0a5778f5566e361372c20567dad8f60159357a8425cb2f17d3511",
        "arm64": "e96faa9d1d24db97650865a340e24ace934c913866f1fc2c3956c5a745eee354",
    },
}
DEPS = Path("deps")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def hex_id(digest):
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", digest), "Invalid sha256 digest")
    return digest[7:]


def read(path):
    return json.loads(path.read_bytes())


class SecureRedirect(http.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, url):
        require(url.startswith("https://"), "Insecure redirect")
        return super().redirect_request(req, fp, code, msg, headers, url)


def registry(base, token=None):
    opener = http.build_opener(SecureRedirect())

    def download(kind, digest, size=None):
        target = Path(hex_id(digest))
        if target.exists() and sha(target) == target.name:
            return target
        part = target.with_suffix(".part")
        for attempt in range(6):
            req = http.Request(base + kind + "/" + digest)
            if kind == "manifests":
                req.add_header("Accept", "application/vnd.oci.image.index.v1+json,"
                               "application/vnd.docker.distribution.manifest.list.v2+json,"
                               "application/vnd.oci.image.manifest.v1+json,"
                               "application/vnd.docker.distribution.manifest.v2+json")
            if token:
                req.add_unredirected_header("Authorization", "Bearer " + token)
            offset = part.stat().st_size if part.is_file() and size else 0
            if size and 0 < offset < size:
                req.add_header("Range", f"bytes={offset}-")
            try:
                if not token and size:
                    subprocess.run(["curl", "-qfsSL", "--proto", "=https", "--proto-redir", "=https",
                                    "--max-time", "900", "-C", "-" if offset < size else "0",
                                    "-o", str(part), req.full_url], check=True)
                else:
                    with opener.open(req, timeout=120) as res:
                        if res.status == 206:
                            require(res.headers.get("Content-Range", "").startswith(f"bytes {offset}-"),
                                    "Unexpected range")
                        with part.open("ab" if res.status == 206 else "wb") as out:
                            shutil.copyfileobj(res, out, 1024 * 1024)
                require(sha(part) == target.name, "Checksum failed: " + target.name)
                part.replace(target)
                return target
            except (OSError, HTTPException, ValueError, subprocess.CalledProcessError) as error:
                if attempt == 5:
                    raise
                print(f"Retry {target.name[:12]} ({type(error).__name__})", flush=True)
                time.sleep(min(2 ** (attempt + 1), 30))
    return download


def fetch_bundle(arch):
    url = f"https://{SWR}/swr/auth/v2/registry/auth/?service=dockyard&scope=repository:{REPOSITORY}:pull"
    with http.build_opener(SecureRedirect()).open(url, timeout=30) as res:
        token = json.load(res)["token"]
    download = registry(f"https://{SWR}/v2/{REPOSITORY}/", token)
    manifest = read(download("manifests", "sha256:" + BUNDLES[arch]))
    config = read(download("blobs", manifest["config"]["digest"]))
    require(config["architecture"] == arch and config["os"] == "linux", "Wrong SWR platform")
    DEPS.mkdir(exist_ok=True)
    for layer in manifest["layers"]:
        with tarfile.open(download("blobs", layer["digest"], layer["size"])) as tar:
            for item in tar:
                if item.isdir() and item.name == "deps":
                    continue
                require(item.isfile() and re.fullmatch(r"deps/[0-9a-f]{64}|ubi\.json|deps\.json", item.name),
                        "Unexpected SWR entry: " + item.name)
                with open(item.name, "wb") as out:
                    shutil.copyfileobj(tar.extractfile(item), out, 1024 * 1024)
    meta = read(Path("deps.json"))
    require(meta["arch"] == arch and sha(Path("ubi.json")) == meta["ubi"], "Invalid SWR metadata")
    runtime = meta["runtime"]
    require(len(runtime) == 7 and all(re.fullmatch("[0-9a-f]{64}", h) for h in runtime), "Invalid runtime")
    require(sha(DEPS / runtime[5]) == runtime[5], "Invalid Python runtime")
    Path("python-layer").write_text("deps/" + runtime[5] + "\n")
    print("Verified SWR bundle", arch, BUNDLES[arch], flush=True)
    return meta


def fetch_database(name, arch):
    repo = DATABASES[name].split(":")[0]
    if "/" not in repo:
        repo = "library/" + repo
    download = registry("https://mirror.gcr.io/v2/" + repo + "/")
    info = read(download("manifests", "sha256:" + OPTIONAL[name][arch]))
    config = download("blobs", info["config"]["digest"])
    layers = read(config)["rootfs"]["diff_ids"]
    require(len(layers) == len(info["layers"]), "Incomplete database image")
    for layer, diff in zip(info["layers"], layers):
        dest = DEPS / hex_id(diff)
        if not dest.exists():
            src = download("blobs", layer["digest"], layer["size"])
            with gzip.open(src, "rb") as stream, dest.open("wb") as out:
                shutil.copyfileobj(stream, out, 1024 * 1024)
        require(sha(dest) == dest.name, "Invalid database layer")
    shutil.copyfile(config, DEPS / config.name)
    return config.name


def app_config(base, arch, target, layers, revision):
    cfg = copy.deepcopy(base["config"])
    cfg.pop("Entrypoint", None)
    cfg.pop("Healthcheck", None)
    env = dict(pair.split("=", 1) for pair in cfg["Env"])
    text = Path("source/deploy/images/Dockerfile").read_text().replace("\\\n", " ")
    # Keep the application command and ports, but use the UBI runtime user and home.
    verifier = target == "verifier"
    if verifier:
        cfg.pop("Cmd", None)
        cfg.pop("ExposedPorts", None)
    stages = ("offline-runtime", "harbor-verifier") if verifier else (target, "offline-runtime")
    for stage in stages:
        section = text.split(" AS " + stage + "\n", 1)[1].split("\nFROM ", 1)[0]
        for line in section.splitlines():
            if line.startswith("ENV "):
                env.update(pair.split("=", 1) for pair in line[4:].split())
            elif verifier and line.startswith("ENTRYPOINT "):
                cfg["Entrypoint"] = json.loads(line[11:])
            elif line.startswith("CMD "):
                cfg["Cmd"] = json.loads(line[4:])
            elif line.startswith("EXPOSE "):
                cfg.setdefault("ExposedPorts", {})[line[7:] + "/tcp"] = {}
            elif line.startswith("USER "):
                cfg["User"] = line[5:]
            elif line.startswith("WORKDIR "):
                cfg["WorkingDir"] = line[8:]
    if verifier:
        require(cfg.get("Entrypoint") == ["node"], "Unexpected verifier entry point")
    require(cfg["User"] == ("1000:1000" if verifier else "1000:0") and cfg["WorkingDir"] == "/app",
            "Unexpected runtime")
    cfg["Env"] = [k + "=" + v for k, v in env.items()]
    cfg["Labels"].update({"org.opencontainers.image.revision": revision,
                          "org.opencontainers.image.source": "https://gitcode.com/openeuler/agent-insight"})
    image = {
        "architecture": arch, "os": "linux", "config": cfg,
        "created": "1970-01-01T00:00:00Z" if verifier else datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "rootfs": {"type": "layers", "diff_ids": ["sha256:" + h for h in layers]},
    }
    data = json.dumps(image, separators=(",", ":")).encode()
    digest = hashlib.sha256(data).hexdigest()
    (DEPS / digest).write_bytes(data)
    return digest


def manifest_id(blobs):
    # containerd imports the uncompressed Docker archive as a schema 2 manifest.
    def descriptor(digest, kind):
        return {"mediaType": "application/vnd.docker." + kind,
                "digest": "sha256:" + digest, "size": (DEPS / digest).stat().st_size}

    manifest = {"schemaVersion": 2, "mediaType": "application/vnd.docker.distribution.manifest.v2+json",
                "config": descriptor(blobs[0], "container.image.v1+json"),
                "layers": [descriptor(h, "image.rootfs.diff.tar") for h in blobs[1:]]}
    return "sha256:" + hashlib.sha256(json.dumps(manifest, separators=(",", ":")).encode()).hexdigest()


def assemble(arch, databases, revision, verifier=True):
    require(re.fullmatch("[0-9a-f]{40}", revision), "Invalid Git revision")
    base = read(Path("ubi.json"))
    meta = read(Path("deps.json"))
    runtime = meta["runtime"]
    require(base["architecture"] == meta["arch"] == arch and base["os"] == "linux", "Wrong architecture")
    require(sha(Path("ubi.json")) == meta["ubi"] and
            [hex_id(h) for h in base["rootfs"]["diff_ids"]] == runtime[:2], "UBI base mismatch")

    def layer(name):
        path = Path(name + ".tar")
        digest = sha(path)
        path.replace(DEPS / digest)
        return digest

    images = {}
    # Web uses UBI/Node, the verifier also needs Python, and only the API needs Harbor.
    targets = {
        "api": runtime + [layer("api")],
        "web": runtime[:5] + [layer("web"), layer("cache")],
    }
    if verifier:
        targets["verifier"] = runtime[:6] + [layer("verifier")]
    for target, layers in targets.items():
        # Without grading the API omits the Docker CLI. Keep the two API tags distinct.
        variant = "-no-verifier" if target == "api" and not verifier else ""
        tag = f"agent-insight-{target}:{revision[:12]}{variant}-{arch}"
        if target == "verifier":
            releases = read(Path("source/extensions/evaluation/benchmarks/harbor/verifier-runtime.json"))
            version = next(reversed(releases))
            tag = f"agent-insight-verifier:{version}-ubi9-{arch}"
            images[tag] = app_config(base, arch, target, layers, version)
        else:
            images[tag] = app_config(base, arch, target, layers, revision)
    for db in databases:
        images[DATABASES[db]] = meta["db"][db]

    entries = []
    with open("images.list", "w") as out, tarfile.open("images.tar", "w", format=tarfile.GNU_FORMAT) as archive:
        seen = set()
        for tag, digest in images.items():
            cfg = read(DEPS / hex_id("sha256:" + digest))
            require(cfg["architecture"] == arch and cfg["os"] == "linux", "Wrong platform: " + tag)
            blobs = [digest] + [hex_id(h) for h in cfg["rootfs"]["diff_ids"]]
            paths = ["blobs/sha256/" + h for h in blobs]
            entries.append({"Config": paths[0], "RepoTags": [tag], "Layers": paths[1:]})
            print("sha256:" + digest, tag, manifest_id(blobs), file=out)
            for blob, path in zip(blobs, paths):
                if blob not in seen:
                    require(sha(DEPS / blob) == blob, "Corrupt layer: " + blob)
                    archive.add(DEPS / blob, arcname=path)
                    seen.add(blob)
        Path("manifest.json").write_text(json.dumps(entries))
        archive.add("manifest.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["fetch", "assemble"])
    parser.add_argument("arch", choices=BUNDLES)
    parser.add_argument("transactional", choices=["postgresql", "sqlite", "mariadb", "opengauss"])
    parser.add_argument("analytics", choices=["clickhouse", "external"])
    parser.add_argument("revision", nargs="?", default="")
    parser.add_argument("--verifier", choices=["true", "false"], default="true")
    args = parser.parse_args()
    selected = []
    if args.transactional != "sqlite":
        selected.append("pg" if args.transactional == "postgresql" else args.transactional)
    if args.analytics == "clickhouse":
        selected.append("ck")
    if args.action == "fetch":
        metadata = fetch_bundle(args.arch)
        for db in selected:
            if db not in metadata["db"]:
                metadata["db"][db] = fetch_database(db, args.arch)
        Path("deps.json").write_text(json.dumps(metadata))
    else:
        assemble(args.arch, selected, args.revision, args.verifier == "true")
