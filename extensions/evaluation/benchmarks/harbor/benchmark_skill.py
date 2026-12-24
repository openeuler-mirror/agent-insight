"""Per-Trial Skill injection and evidence for the existing Harbor Harnesses."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import tempfile


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def stage_snapshot(work, plan):
    snapshot = plan.get("agentSkill")
    groups = [case.get("skillGroup") for case in plan["cases"]]
    if snapshot is None and all(group is None for group in groups):
        return None
    if (not isinstance(snapshot, dict) or any(group not in ("control", "skill") for group in groups)
            or any(case.get("reliability") for case in plan["cases"])):
        raise ValueError("Invalid Benchmark Skill selection")
    if "groups" not in snapshot:
        return stage_files(work / "benchmark-skills", snapshot)
    pair = snapshot["groups"]
    if not isinstance(pair, dict) or set(pair) != {"control", "skill"}:
        raise ValueError("Invalid Benchmark Skill groups")
    enabled = [entry for entry in pair.values() if entry is not None]
    if (not enabled or any(not isinstance(entry, dict) for entry in enabled)
            or len({entry["name"] for entry in enabled}) != 1
            or len({entry["version"] for entry in enabled}) != len(enabled)):
        raise ValueError("Invalid Benchmark Skill pair")
    return {group: stage_files(work / "benchmark-skills" / group, entry) if entry is not None else None
            for group, entry in pair.items()}


def stage_files(work, snapshot):
    if (not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}", snapshot["name"])
            or type(snapshot["version"]) is not int or not 0 <= snapshot["version"] <= 2147483647):
        raise ValueError("Invalid Benchmark Skill selection")
    files = snapshot["files"]
    if (not isinstance(files, dict) or not files.get("SKILL.md", "").strip() or len(files) > 1000
            or len(json.dumps(files, ensure_ascii=False, separators=(",", ":")).encode()) > 65536):
        raise ValueError("Invalid Benchmark Skill snapshot")
    root = work / snapshot["name"]
    root.mkdir(parents=True, mode=0o700)
    for name, content in files.items():
        if (not isinstance(content, str) or len(name) > 512 or "\\" in name or "\0" in name or
                any(part in ("", ".", "..") for part in name.split("/"))):
            raise ValueError("Invalid Benchmark Skill file")
        file = root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        with file.open("x", encoding="utf-8") as stream:
            stream.write(content)
        file.chmod(0o700 if name.startswith("scripts/") else 0o600)
    return root


def bind_skill(trial, root, snapshot, group):
    # Harbor resolves the Job's common agents before on_job_start. Set each
    # Trial's own local source here, before Trial.create performs the upload.
    ref = {"group": group}
    if "groups" in snapshot:
        root = root[group]
        snapshot = snapshot["groups"][group]
        ref["loaded"] = snapshot is not None
    elif group == "control":
        root = None
    trial.agent.skills = [str(root)] if root else []
    if snapshot is not None:
        ref.update(name=snapshot["name"], version=snapshot["version"],
                   contentSha256=digest(snapshot["files"]["SKILL.md"]))
    trial.agent.kwargs["benchmark_skill"] = ref


async def read_file(environment, path):
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / "payload"
        await environment.download_file(str(path), target)
        if target.stat().st_size > 32 * 1024**2:
            raise ValueError("Oversized Skill evidence")
        return target.read_bytes().decode()


async def prepare(agent, environment, instruction, tool):
    ref = agent.options.benchmark_skill
    if not ref.get("loaded", ref["group"] == "skill"):
        return "Do not load or read any Skill.\n\n" + instruction, None, None
    directory = PurePosixPath(agent.skills_dir) / ref["name"]
    path = str(directory / "SKILL.md")
    markdown = await read_file(environment, path)
    if digest(markdown) != ref["contentSha256"]:
        raise ValueError("Harbor uploaded a different Skill")
    if tool == "read_file":
        action = f"read_file with file_path {json.dumps(path)}"
    else:
        parameter = "skill" if tool == "xiaoo" else "id"
        action = f"the skill tool with {parameter} {json.dumps(ref['name'])} and no other arguments"
    return (f"First call {action}. Follow that Skill only. Resolve its resources relative to {directory}.\n\n"
            + instruction, path, markdown)


def attest(agent, loaded):
    ref = agent.options.benchmark_skill
    if loaded is not ref.get("loaded", ref["group"] == "skill"):
        raise ValueError("Benchmark Skill load was not verified")
    agent.logs_dir.mkdir(parents=True, exist_ok=True)
    (agent.logs_dir / "benchmark-skill.json").write_text(json.dumps({**ref, "loaded": loaded}))


def verify_receipt(packet, request):
    ref = request.get("expectedSkill")
    group = request.get("skillGroup")
    if ref is None and group is None and "skillEvidence" not in packet:
        return
    evidence = packet.get("skillEvidence")
    if group not in ("skill", "control") or not isinstance(evidence, dict) or "expectedSkill" not in request:
        raise ValueError("Benchmark Skill evidence differs from the frozen Case")
    if ref is None:
        expected = {"group": group, "loaded": False}
    else:
        expected = {**ref, "group": group, "loaded": ref.get("loaded", group == "skill")}
        if type(evidence.get("version")) is not int:
            raise ValueError("Benchmark Skill evidence differs from the frozen Case")
    if type(evidence.get("loaded")) is not bool or evidence != expected:
        raise ValueError("Benchmark Skill evidence differs from the frozen Case")


def check_read(tool, path, expected, content, markdown):
    if tool in ("skill", "skill_tool"):
        raise ValueError("Unexpected installed Skill")
    if tool != "read_file" or PurePosixPath(path or "").name.lower() != "skill.md":
        return False
    if not expected or path != expected:
        raise ValueError("Unexpected Skill path")
    numbered = "\n".join(f"{n:>6}\t{line}" for n, line in enumerate(markdown.splitlines(), 1))
    if content not in (markdown, numbered):
        raise ValueError("Unexpected Skill content")
    return True


def opencode_loaded(events, path, markdown):
    loaded = False
    observed = False
    for line in events.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        observed |= event.get("type") in ("step_finish", "text", "tool_use")
        part = event.get("part", {})
        if not isinstance(part, dict):
            continue
        state = part.get("state") or {}
        if state.get("status") != "completed":
            continue
        args = state.get("input") or {}
        if part.get("tool") in ("read", "read_file"):
            check_read("read_file", args.get("filePath") or args.get("file_path"), None, None, None)
        if part.get("tool") != "skill":
            continue
        meta = state.get("metadata") or {}
        # OpenCode v2's JSON CLI wraps the tool metadata in provider metadata.
        meta = meta.get("metadata", meta)
        output = state.get("output", "")
        directory = str(PurePosixPath(path).parent) if path else None
        name = meta.get("name")
        prefix = f'<skill_content name="{name}">\n# Skill: {name}\n\n'
        suffix = f"\n\nBase directory for this skill: {directory}\nRelative paths in this skill "
        if (not path or name != PurePosixPath(directory).name or args.get("id", args.get("name")) != name
                or meta.get("directory") != directory or meta.get("truncated") is not False
                or not output.startswith(prefix) or suffix not in output or not output.endswith("</skill_content>")):
            raise ValueError("Unexpected OpenCode Skill")
        body = re.sub(r"^\s*---\r?\n[\s\S]*?\n---(?:\r?\n|$)", "", markdown)
        if output[len(prefix):output.rindex(suffix)].strip().replace("\r\n", "\n") != body.strip().replace("\r\n", "\n"):
            raise ValueError("Unexpected OpenCode Skill body")
        loaded = True
    if not observed:
        raise ValueError("Missing OpenCode tool log")
    return loaded


def xiaoo_loaded(trace, path, markdown):
    loaded = False
    observed = False
    for resource in json.loads(trace)["resourceSpans"]:
        for scope in resource["scopeSpans"]:
            for span in scope["spans"]:
                observed = True
                fields = {a["key"]: a["value"].get("stringValue") for a in span["attributes"]}
                if fields.get("tool.status") != "success":
                    continue
                if fields.get("tool.name") in ("file_read", "read_file", "read") and "skill.md" in fields["tool.arguments"].lower():
                    # xiaoO may re-open SKILL.md after the skill tool has loaded it.
                    # A read alone must never count as registration or proof of loading.
                    if not loaded or json.loads(fields["tool.arguments"]).get("file_path") != path:
                        raise ValueError("Unexpected direct Skill read")
                    result = json.loads(fields.get("output.value") or "{}")
                    if result.get("filePath") != path or result.get("content") != markdown:
                        raise ValueError("Unexpected xiaoO Skill re-read")
                    continue
                if fields.get("tool.name") != "skill":
                    continue
                if not path or json.loads(fields["tool.arguments"]).get("skill") != PurePosixPath(path).parent.name:
                    raise ValueError("Unexpected xiaoO Skill")
                body = re.sub(r"^\s*---\r?\n[\s\S]*?\n---(?:\r?\n|$)", "", markdown)
                marker = f"<indicator>skill loaded from {PurePosixPath(path).parent}</indicator>"
                if not body.strip() or fields.get("agent_insight.skill.output_sha256") not in {
                        digest(body.strip()), digest(body.strip() + "\n" + marker), digest(body.lstrip() + "\n" + marker)}:
                    raise ValueError("Unexpected xiaoO Skill body")
                loaded = True
    if not observed:
        raise ValueError("Missing xiaoO spans")
    return loaded


class SessionReads:
    """Check tool results from the personal gateway after session/request filtering."""

    def __init__(self, binding):
        self.entry = binding["path"]
        self.markdown = Path(self.entry).read_bytes().decode() if self.entry else None
        if self.entry and digest(self.markdown) != binding["contentSha256"]:
            raise ValueError("Jiuwen Skill snapshot mismatch")
        self.loaded = False
        self.pending = set()

    def observe(self, event, payload):
        if event == "chat.tool_call":
            call = payload.get("tool_call", payload)
            tool = call.get("name") or call.get("tool_name")
            if tool in ("skill", "skill_tool"):
                raise ValueError("Unexpected installed Skill")
            if tool != "read_file":
                return
            args = call["arguments"]
            path = (json.loads(args) if isinstance(args, str) else args).get("file_path")
            if PurePosixPath(path or "").name.lower() != "skill.md":
                return
            key = call.get("tool_call_id") or call.get("id")
            if not key or path != self.entry:
                raise ValueError("Unexpected Jiuwen Skill path")
            self.pending.add(key)
        elif event == "chat.tool_result":
            key = payload.get("tool_call_id")
            if payload.get("tool_name") in ("skill", "skill_tool"):
                raise ValueError("Unexpected installed Skill")
            if key not in self.pending:
                return
            self.pending.remove(key)
            raw = payload.get("raw_output") or {}
            raw = raw if isinstance(raw, dict) else {}
            data = raw.get("data") or raw
            if (payload.get("tool_name") != "read_file" or payload.get("success") is False or payload.get("is_error")
                    or raw.get("success") is False or data.get("file_path", self.entry) != self.entry):
                raise ValueError("Jiuwen Skill read failed")
            content = data.get("content", payload.get("rendered_result", payload.get("result")))
            self.loaded |= check_read("read_file", self.entry, self.entry, content, self.markdown)

    def result(self):
        if self.pending or self.loaded != bool(self.entry):
            raise ValueError("Missing Jiuwen Skill read")
        return self.loaded
