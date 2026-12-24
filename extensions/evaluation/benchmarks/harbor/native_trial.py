"""Build a local, answer-only Harbor Trial from a device command."""
import asyncio
import json
import os
from pathlib import Path
import sys

from harbor.models.trial.config import TrialConfig
from harbor.trial.trial import Trial


async def execute(root, request):
    task = root / "task"
    (task / "environment").mkdir(parents=True)
    (task / "tests").mkdir()
    (task / "tests/test.sh").write_text("exit 1\n")
    (task / "instruction.md").write_text(request["prompt"], encoding="utf-8")
    (task / "task.toml").write_text('schema_version = "1.4"\nartifacts = ["/tmp/answer.txt"]\n')
    config = TrialConfig(
        task={"path": task}, trials_dir=root, trial_name="source",
        agent={"import_path": request["harness"], "model_name": request.get("model"),
               "skills": request.get("skills", []),
               "skip_model_parsing": True, "kwargs": request["options"],
               "override_timeout_sec": request["timeoutMs"] / 1000},
        environment={"import_path": "insight_native:NativeEnvironment", "kwargs": {"client_fd": 3}},
        verifier={"disable": True},
    )
    trial = await Trial.create(config)
    result = await trial.run()
    if result.exception_info or result.verifier_result is not None or not result.agent_execution:
        raise RuntimeError("Device Trial did not complete")
    manifest = json.loads(trial.paths.artifacts_manifest_path.read_text())
    if not any(item["source"] == "/tmp/answer.txt" and item["status"] == "ok"
               and item["type"] == "file" for item in manifest):
        raise RuntimeError("Missing device answer artifact")


if __name__ == "__main__":
    os.umask(0o077)
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    asyncio.run(execute(Path.cwd(), json.load(sys.stdin)))
