"""Structured Harness operations shared by the paired device runtimes."""
import json
import tempfile


async def probe_device(environment, args):
    result = await environment.exec(json.dumps({"operation": "probe", "args": args, "stdin": ""}))
    if result.return_code or not (result.stdout or "").strip():
        raise RuntimeError("Device runtime unavailable")
    return result.stdout.strip()


async def run_device(environment, args, instruction, logs_dir, *, skills_dir=None):
    request = {"operation": "run", "args": args, "stdin": instruction}
    if skills_dir is not None:
        request["skills_dir"] = skills_dir
    result = await environment.exec(json.dumps(request))
    if result.return_code or not (result.stdout or "").strip():
        raise RuntimeError("Missing device answer")
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=logs_dir) as answer:
        answer.write(result.stdout)
        answer.flush()
        await environment.upload_file(answer.name, "/tmp/answer.txt")
