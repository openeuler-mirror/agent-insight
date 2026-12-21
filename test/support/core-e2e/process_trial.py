"""Harbor environment for the core suite's built-in evaluators only."""
import asyncio
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "extensions/evaluation/benchmarks/harbor"))
import grading_trial


class ProcessEnvironment(grading_trial.GradingEnvironment):
    async def start(self, force_build):
        if not self.task_env_config.docker_image:  # Harbor's nop agent
            return
        if force_build or self.task_env_config.docker_image != "e2e-process":
            raise ValueError("Unexpected process verifier configuration")
        self.process = await asyncio.create_subprocess_exec(
            sys.argv[1], sys.argv[2], cwd=self.trial_paths.trial_dir.parent,
            env={"PATH": os.environ["PATH"]},
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, limit=grading_trial.LIMIT)

    async def stop(self, delete):
        if self.process is not None and self.process.returncode is None:
            self.process.kill()
            await self.process.wait()


if __name__ == "__main__":
    os.umask(0o077)
    asyncio.run(grading_trial.main("__main__:ProcessEnvironment"))
