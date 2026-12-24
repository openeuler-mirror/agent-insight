"""Produce both Linux client bundles without executing any target binaries."""
import hashlib
import json
import os
import shutil
import sys
import tarfile
import tempfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

LOCK = Path(__file__).with_name("harbor-runtime.lock")
CACHE = Path(os.getenv("XDG_CACHE_HOME", Path.home() / ".cache")) / "pip" / "insight-harbor"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def fetch(entry):
    _, checksum, url = entry
    target = CACHE / checksum
    if target.is_file() and digest(target) == checksum:
        return target
    for attempt in range(3):
        try:
            with tempfile.TemporaryDirectory(dir=CACHE) as temp:
                partial = Path(temp) / "download"
                with urllib.request.urlopen(url, timeout=90) as response, partial.open("wb") as out:
                    shutil.copyfileobj(response, out, 1024 * 256)
                if digest(partial) != checksum:
                    raise ValueError(f"Digest mismatch: {url}")
                partial.replace(target)
            return target
        except (OSError, ValueError) as error:
            if attempt == 2:
                raise RuntimeError(f"Cannot prepare Harbor dependency: {url}") from error
            time.sleep(2 ** attempt)


def package(output, arch, sources):
    filename = f"linux-{arch}.tar.gz"
    target = output / ("harbor-runtime-" + filename)
    # The inner tarball and wheels are already compressed.
    with tarfile.open(target, "w:gz", compresslevel=1) as archive:
        for (platform, _, url), path in sources.items():
            if platform not in ("both", arch):
                continue
            name = "python.tar.gz" if url.endswith(".tar.gz") else "wheels/" + url.split("/")[-1]
            info = tarfile.TarInfo(name)
            info.size = path.stat().st_size
            info.mode = 0o600
            with path.open("rb") as stream:
                archive.addfile(info, stream)
    return dict(key="harbor-runtime", file=filename, path=target.name, sha256=digest(target))


def main(output):
    CACHE.mkdir(parents=True, exist_ok=True)
    entries = [tuple(line.split()) for line in LOCK.read_text().splitlines() if line and not line.startswith("#")]
    with ThreadPoolExecutor(max_workers=8) as pool:
        sources = dict(zip(entries, pool.map(fetch, entries), strict=True))
    manifest = output / "manifest.json"
    data = json.loads(manifest.read_text())
    data["assets"] = [item for item in data["assets"] if item["key"] != "harbor-runtime"]
    data["assets"].extend(package(output, arch, sources) for arch in ("amd64", "arm64"))
    manifest.write_text(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
