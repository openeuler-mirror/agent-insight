"""Run a verifier-only Harbor Trial. The device never supplies executable configuration."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import socket
import sys
import tempfile
from uuid import uuid4

from harbor.environments.base import BaseEnvironment, ExecResult
from harbor.models.trial.config import TrialConfig
from harbor.models.verifier.result import VerifierResult
from harbor.trial.trial import Trial
from harbor.verifier.base import BaseVerifier

LIMIT = 128 * 1024 * 1024


class GradingEnvironment(BaseEnvironment):
    """One offline Docker process. Harbor restores only the required answer via upload_file."""
    process = None
    answer = None

    @staticmethod
    def type():
        return "insight-grading"

    def _validate_definition(self):
        if self._host_mounts or self.task_env_config.env:
            raise ValueError("Unexpected grading inputs")

    async def start(self, force_build):
        if force_build:
            raise ValueError("A prebuilt verifier image is required")
        # The nop phase has no program or image. Only the separate verifier runs Docker.
        if not self.task_env_config.docker_image:
            return
        # Only the API can select the stopped code carrier. Nothing in the
        # grading plan, device response or Skill snapshot controls this mount.
        if len(sys.argv) != 2 or not re.fullmatch(r"insight-grade-code-[0-9a-f-]{36}", sys.argv[1]):
            raise ValueError("Missing verifier code volume")
        self.name = "insight-grade-" + uuid4().hex
        self.process = await asyncio.create_subprocess_exec(
            "docker", "run", "--rm", "-i", "--init", "--pull=never", "--network=none",
            "--cap-drop=ALL", "--security-opt=no-new-privileges", "--read-only",
            "--volumes-from=" + sys.argv[1] + ":ro",
            "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=96m,mode=0700,uid=1000,gid=1000", "--user=1000:1000",
            "--memory=512m", "--cpus=1", "--pids-limit=96", "--log-driver=none",
            "--name", self.name,
            "--entrypoint=node", self.task_env_config.docker_image, "/app/verifier.mjs",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, limit=LIMIT)

    async def stop(self, delete):
        if self.process is None:
            return
        self.process.stdin.close()
        try:
            await asyncio.wait_for(self.process.wait(), 3)
        except asyncio.TimeoutError:
            self.process.kill()
            await self.process.wait()
        finally:
            if self.process.returncode:
                cleanup = await asyncio.create_subprocess_exec(
                    "docker", "rm", "-f", self.name,
                    stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
                await cleanup.wait()
            self.process = None

    # Files are streamed over stdin. No host mounts, extracted device archives or shell.
    async def ensure_dirs(self, dirs, *, chmod=True):
        pass

    async def empty_dirs(self, dirs, *, chmod=True):
        pass

    async def upload_file(self, source_path, target_path):
        if str(target_path) != "/tmp/answer.txt" or self.answer is not None:
            raise ValueError("Unexpected verifier artifact")
        self.answer = Path(source_path).read_bytes().decode("utf-8")

    async def upload_dir(self, source_dir, target_dir):
        if str(target_dir) != "/logs/artifacts" or any(Path(source_dir).iterdir()):
            raise ValueError("Unexpected verifier directory")

    async def download_dir(self, source_dir, target_dir):
        if not str(source_dir).startswith("/logs/"):
            raise FileNotFoundError(source_dir)

    async def download_file(self, source_path, target_path):
        raise FileNotFoundError(source_path)

    async def is_dir(self, path, user=None):
        return False

    async def is_file(self, path, user=None):
        return False

    async def exec(self, command, cwd=None, env=None, timeout_sec=None, user=None):
        if command != "/app/verifier.mjs" or not self.process:
            raise ValueError("Invalid verifier command")
        plan = json.loads((self.trial_paths.trial_dir.parent / "plan.json").read_bytes())
        for item in plan["items"]:
            if plan["regrade"]:
                if self.answer is None or self.answer != item["input"].get("output"):
                    raise ValueError("Restored answer mismatch")
                item["input"]["output"] = self.answer
        async with asyncio.timeout(timeout_sec):
            stream = self.process.stdin
            stream.write(json.dumps(plan, ensure_ascii=False).encode() + b"\n")
            await stream.drain()
            reader, writer = await asyncio.open_connection(sock=socket.socket(fileno=3), limit=LIMIT)
            try:
                while line := await self.process.stdout.readline():
                    message = json.loads(line)
                    if "results" in message:
                        stream.close()
                        if await self.process.wait() != 0:
                            raise RuntimeError("Verifier failed")
                        return ExecResult(return_code=0, stdout=line.decode())
                    writer.write(line)
                    await writer.drain()
                    response = await reader.readline()
                    if not response:
                        raise RuntimeError("Grading gateway disconnected")
                    stream.write(response)
                    await stream.drain()
                raise RuntimeError("No verifier results")
            finally:
                stream.close()
                writer.close()


class CaseVerifier(BaseVerifier):
    async def verify(self):
        result = await self.environment.exec("/app/verifier.mjs", timeout_sec=1800)
        rows = json.loads(result.stdout)["results"]
        if not rows:
            raise ValueError("No scores")
        (self.trial_paths.trial_dir / "scores.json").write_text(result.stdout)
        return VerifierResult(rewards={str(i): row["score"] for i, row in enumerate(rows)
                                       if row["status"] == "scored"})


async def grade(root, request, environment_path="grading_trial:GradingEnvironment"):
    task = root / "task"
    (task / "environment").mkdir(parents=True)
    (task / "tests").mkdir()
    (task / "tests/test.sh").write_text("exit 1\n")
    (task / "instruction.md").write_text("Score the supplied evidence.")
    source = request.get("source")
    (root / "plan.json").write_text(json.dumps({"items": request["items"], "regrade": bool(source)}))
    config = 'schema_version = "1.4"\n'
    origin = None
    if source:
        config += 'artifacts = ["/tmp/answer.txt"]\n'
        archive = root / "source"
        (archive / "artifacts/tmp").mkdir(parents=True)
        answer = source["answer"].encode()
        record = source["sourceTrial"]
        if hashlib.sha256(answer).hexdigest() != record["answerSha256"]:
            raise ValueError("Invalid source digest")
        (archive / "artifacts/tmp/answer.txt").write_bytes(answer)
        # Regenerate the allowlisted manifest. Device paths are never used for filesystem access.
        manifest = [{"source": "/logs/artifacts", "destination": "artifacts/logs/artifacts", "type": "directory", "status": "empty"},
                    {"source": "/tmp/answer.txt", "destination": "artifacts/tmp/answer.txt",
                     "type": "file", "status": "ok"}]
        (archive / "artifacts/manifest.json").write_text(json.dumps(manifest))
        (archive / "result.json").write_text(json.dumps(record["result"]))
        origin = dict(action="regrade", type="local", path=archive, trial_id=record["result"]["id"])
    if not request["image"] or request["image"].startswith("-"):
        raise ValueError("Invalid verifier image")
    config += '[verifier]\nenvironment_mode = "separate"\ntimeout_sec = 1800\n'
    config += '[verifier.environment]\ndocker_image = ' + json.dumps(request["image"]) + '\n'
    (task / "task.toml").write_text(config)
    trial = await Trial.create(TrialConfig(
        task={"path": task}, trial_name="grade", trials_dir=root, source_trial=origin,
        agent={"name": "nop"}, environment={"import_path": environment_path},
        verifier={"import_path": "grading_trial:CaseVerifier"}))
    result = await trial.run()
    if result.exception_info or result.verifier_result is None:
        raise RuntimeError(str(result.exception_info))
    scores = json.loads((trial.paths.trial_dir / "scores.json").read_bytes())
    return dict(**scores, trialId=str(result.id), rewards=result.verifier_result.rewards)


async def main(environment_path="grading_trial:GradingEnvironment"):
    asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, asyncio.current_task().cancel)
    with tempfile.TemporaryDirectory(prefix="insight-grade-") as directory:
        output = await grade(Path(directory), json.load(sys.stdin), environment_path)
        print(json.dumps(output, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    sys.modules["grading_trial"] = sys.modules[__name__]
    asyncio.run(main())
