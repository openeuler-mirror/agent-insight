"""Exercise the client Trial transport without downloading Harbor during unit tests."""
import json
from pathlib import Path
import shutil
import socket
import sys

request = json.load(sys.stdin)
workspace = Path.cwd() / "native-test/workspace"
workspace.mkdir(parents=True)
options = request["options"]
model = request.get("model") or ""
agent = options.get("device_agent")
probe = ["--version"]
if agent == "xiaoo":
    args = ["--cli", "run", "--format", "json", "--agent", "defaultagent"]
    if model:
        provider, name = model.split("/", 1)
        args.extend(["--provider", provider, "--model", name])
elif agent:
    probe = []
    args = [agent, model]
else:
    args = ["run", "--standalone", "--format", "json", "--session", options["device_session"],
            "--agent", options["native_agent"], "--model", model]

with socket.socket(fileno=3) as channel:
    stream = channel.makefile("rb")
    for operation, argv, stdin in [("probe", probe, ""), ("run", args, request["prompt"])]:
        packet = dict(operation=operation, cwd=str(workspace), args=argv, stdin=stdin)
        if operation == "run" and request.get("skills"):
            target = workspace.parent / "injected"
            for source_dir in request["skills"]:
                shutil.copytree(source_dir, target / Path(source_dir).name)
            packet["skillsDir"] = str(target)
        channel.sendall((json.dumps(packet) + "\n").encode())
        answer = json.loads(stream.readline())["stdout"]
    source = Path("source")
    (source / "artifacts/tmp").mkdir(parents=True)
    (source / "artifacts/tmp/answer.txt").write_text(answer)
    (source / "artifacts/manifest.json").write_text("[]")
    (source / "result.json").write_text(json.dumps({"id": "fixture", "config": {"task": {}}}))
