"""Build the source-free AutoGen Trace installation artifact; never runs inside the server."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import tomllib
import zipfile
import venv

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    output = (args.output or root / "public/autogen/packages").resolve()
    version = tomllib.loads((root / "scripts/autogen_trace/pyproject.toml").read_text())["project"]["version"]
    artifacts = []
    with tempfile.TemporaryDirectory(prefix="autogen-wheel-build-") as folder:
        stage = Path(folder)
        environment = stage / "builder"
        venv.EnvBuilder(with_pip=True).create(environment)
        python = environment / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
        source = stage / "source"
        shutil.copytree(root / "scripts/autogen_trace", source,
                        ignore=shutil.ignore_patterns("build", "dist", "__pycache__", "*.egg-info"))
        subprocess.run([str(python), "-m", "pip", "wheel", "--no-deps", "--wheel-dir", str(stage), str(source)], check=True)
        for wheel in sorted(stage.glob("*.whl")):
            with zipfile.ZipFile(wheel) as archive:
                from email.parser import BytesParser
                metadata = BytesParser().parsebytes(archive.read(next(n for n in archive.namelist() if n.endswith(".dist-info/METADATA"))))
            artifacts.append({"distribution": metadata["Name"], "version": metadata["Version"], "filename": wheel.name,
                              "sha256": hashlib.sha256(wheel.read_bytes()).hexdigest()})
        if len(artifacts) != 1 or artifacts[0]["distribution"] != "agent-insight-autogen" or artifacts[0]["version"] != version:
            raise RuntimeError("Exactly one AutoGen Trace wheel must be built")
        destination = output / version
        destination.mkdir(parents=True, exist_ok=True)
        for item in artifacts:
            shutil.copyfile(stage / item["filename"], destination / item["filename"])
        manifest = {"schema": 1, "version": version, "artifacts": artifacts}
        temporary = output / "manifest.json.tmp"
        temporary.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        os.replace(temporary, output / "manifest.json")
    print("Installation artifacts:", output)

if __name__ == "__main__":
    main()
