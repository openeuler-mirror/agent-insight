"""OpenCode tool operations invoked inside the Harbor Trial environment."""

import base64
import difflib
from functools import lru_cache
import json
import mimetypes
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
from uuid import uuid4


@lru_cache(maxsize=128)
def path_pattern(pattern):
    """Match globs against relative paths, with globstar crossing directories."""
    tokens = re.split(r"(\*\*/|\*\*|\*|\?|\[[^\]]+\])", pattern)
    parts = {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]"}
    return re.compile("".join(parts.get(token, token if token.startswith("[") and token.endswith("]") else re.escape(token))
                              for token in tokens) + r"\Z")


def sandbox_path(value):
    return Path(os.path.abspath(value))


def walk_files(root, hidden=False):
    if root.is_file():
        yield root
        return
    if not root.is_dir():
        raise ValueError(f"Search path does not exist: {root}")
    for folder, dirs, files in os.walk(root):
        dirs[:] = sorted(d for d in dirs if d != ".git" and (hidden or not d.startswith(".")))
        for name in [*dirs, *sorted(files)]:
            if hidden or not name.startswith("."):
                yield Path(folder, name)


def path_matches(pattern, path):
    expanded = re.search(r"\{([^{}]+,[^{}]+)\}", pattern)
    if expanded:
        return any(path_matches(pattern[:expanded.start()] + value + pattern[expanded.end():], path)
                   for value in expanded[1].split(","))
    return path_pattern(pattern).fullmatch(path) is not None


def entry(path):
    return {"path": str(path), "type": "directory" if path.is_dir() else "file"}


def find_paths(args, search_lines=False):
    root = sandbox_path(args.get("path") or ".")
    limit = args.get("limit") or 100
    matches = []
    if search_lines:
        pattern = args["pattern"]
        matcher = re.compile(re.escape(pattern) if args.get("literal") else pattern,
                             0 if args.get("caseSensitive", True) else re.IGNORECASE)
    for path in walk_files(root, args.get("hidden", False)):
        relative = path.name if root == path else path.relative_to(root).as_posix()
        if not search_lines:
            if path_matches(args["pattern"], relative):
                matches.append(entry(path))
        elif path.is_file() and not path.is_symlink():
            include = args.get("include")
            if include and not path_matches(include, relative) and not path_matches(include, path.name):
                continue
            try:
                with path.open("r", encoding="utf-8", newline="") as stream:
                    offset = 0
                    for number, raw in enumerate(stream, 1):
                        if "\0" in raw:
                            break
                        line = raw.rstrip("\r\n")
                        hits = [{"text": m[0], "start": len(line[:m.start()].encode()),
                                 "end": len(line[:m.end()].encode())} for m in matcher.finditer(line)]
                        if hits:
                            matches.append({"entry": entry(path), "line": number, "offset": offset,
                                            "text": line, "submatches": hits})
                        if len(matches) >= limit:
                            break
                        offset += len(raw.encode())
            except (OSError, UnicodeError):
                continue
        if len(matches) >= limit:
            break
    if search_lines:
        content = "\n".join(f"{m['entry']['path']}:{m['line']}: {m['text']}" for m in matches)
    else:
        content = "\n".join(m["path"] for m in matches)
    return {"output": matches, "content": content or "No matches found"}


def read(args):
    path = sandbox_path(args["path"])
    offset, limit = args.get("offset", 1), args.get("limit", 2000)
    if path.is_dir():
        names = sorted(path.iterdir(), key=lambda child: child.name)
        entries = [{"path": child.name, "type": "symlink" if child.is_symlink() else entry(child)["type"]}
                   for child in names[offset - 1:offset - 1 + limit]]
        output = {"type": "list-page", "entries": entries, "truncated": offset - 1 + limit < len(names)}
        if output["truncated"]:
            output["next"] = offset + len(entries)
        return {"output": output, "content": "\n".join(
            row["path"] + ("/" if row["type"] == "directory" else "") for row in entries
        ) or "Directory is empty"}
    mime = mimetypes.guess_type(path)[0] or "text/plain"
    if mime in ("application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"):
        if path.stat().st_size > 20 * 1024 * 1024:
            raise ValueError("File exceeds the OpenCode media limit")
        value = base64.b64encode(path.read_bytes()).decode()
        uri = f"data:{mime};base64,{value}"
        return {"content": [{"type": "file", "uri": uri, "mime": mime, "name": path.name}],
                "output": {"type": "file", "uri": uri, "mime": mime, "name": path.name,
                           "content": value, "encoding": "base64"}}
    rows = []
    size = 0
    next_line = None
    with path.open(encoding="utf-8-sig") as stream:
        for number, line in enumerate(stream, 1):
            if number < offset:
                continue
            if "\0" in line:
                raise ValueError("Cannot read this binary file as text")
            text = line.rstrip("\r\n")[:2000]
            size += len(text.encode()) + 1
            if len(rows) >= limit or size > 50 * 1024:
                next_line = number
                break
            rows.append(text)
    page = {"type": "text-page", "content": "\n".join(rows), "mime": mime,
            "offset": offset, "truncated": next_line is not None}
    if next_line:
        page["next"] = next_line
    content = f"<path>{path}</path>\n" + "\n".join(
        f"{number}: {line}" for number, line in enumerate(rows, offset)
    )
    if next_line:
        content += f"\nContinue reading at offset {next_line}."
    return {"output": page, "content": content}


def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content.encode())


def preview(path, before, after, status):
    lines = list(difflib.unified_diff(before.splitlines(keepends=True), after.splitlines(keepends=True)))
    patch = "".join(lines)
    return {"file": str(path), "patch": patch[:16000], "status": status,
            "additions": sum(line.startswith("+") for line in lines[2:]),
            "deletions": sum(line.startswith("-") for line in lines[2:]),
            **({"more": True} if len(patch) > 16000 else {})}


def edit(args):
    path = sandbox_path(args["path"])
    before = path.read_bytes().decode()
    old, new = args["oldString"], args["newString"]
    count = before.count(old) if old else 0
    if old == new or not count or (count != 1 and not args.get("replaceAll")):
        raise ValueError(f"Expected distinct strings and a unique match, found {count} at {path}")
    after = before.replace(old, new)
    write(path, after)
    return {"output": {"files": [preview(path, before, after, "modified")], "replacements": count},
            "content": f"Edited {path} ({count} replacements)"}


def patch_hunks(before, body):
    lines = before.splitlines()
    cursor = 0
    while body:
        header = body.pop(0)
        if not header.startswith("@@"):
            raise ValueError("Expected an OpenCode patch hunk")
        anchor = header[2:].strip()
        if anchor:
            try:
                cursor = lines.index(anchor, cursor) + 1
            except ValueError as error:
                raise ValueError("Patch hunk anchor not found") from error
        chunk = []
        while body and not body[0].startswith("@@") and body[0] != "*** End of File":
            line = body.pop(0)
            if not line or line[0] not in " +-":
                raise ValueError("Invalid patch hunk line")
            chunk.append(line)
        at_end = bool(body and body[0] == "*** End of File")
        if at_end:
            body.pop(0)
        old = [line[1:] for line in chunk if line[0] != "+"]
        new = [line[1:] for line in chunk if line[0] != "-"]
        start = len(lines) - len(old) if at_end else cursor
        found = next((i for i in range(start, len(lines) - len(old) + 1) if lines[i:i + len(old)] == old), None)
        if found is None or found < cursor:
            raise ValueError("Patch hunk context not found")
        lines[found:found + len(old)] = new
        cursor = found + len(new)
    return "\n".join(lines) + ("\n" if lines else "")


def patch(args):
    lines = args["patchText"].strip("\n").splitlines()
    if len(lines) < 3 or lines[0] != "*** Begin Patch" or lines[-1] != "*** End Patch":
        raise ValueError("Expected OpenCode patchText with Begin Patch and End Patch")
    operations, files, applied = [], [], []
    cursor = 1
    while cursor < len(lines) - 1:
        match = re.fullmatch(r"\*\*\* (Add|Update|Delete) File: (.+)", lines[cursor])
        if not match:
            raise ValueError("Invalid patch file header")
        op, source = match[1].lower(), sandbox_path(match[2])
        cursor += 1
        target = source
        if lines[cursor].startswith("*** Move to: "):
            if op != "update":
                raise ValueError("Only an update can move a file")
            target = sandbox_path(lines[cursor].removeprefix("*** Move to: "))
            cursor += 1
        body = []
        while cursor < len(lines) - 1 and not re.match(r"\*\*\* (Add|Update|Delete) File: ", lines[cursor]):
            body.append(lines[cursor])
            cursor += 1
        before = source.read_bytes().decode() if op != "add" else ""
        status = {"add": "added", "update": "modified", "delete": "deleted"}[op]
        if op == "add":
            if any(not line.startswith("+") for line in body):
                raise ValueError("Invalid added file contents")
            after = "\n".join(line[1:] for line in body) + ("\n" if body else "")
        elif op == "update":
            after = patch_hunks(before, body)
        else:
            if body:
                raise ValueError("Unexpected delete body")
            after = ""
        operations.append((source, target, after, op))
        files.append(preview(target, before, after, status))
        applied.append({"type": op, "resource": str(source), "target": str(target)})
    if len({p for source, target, _, _ in operations for p in {source, target}}) != sum(
        1 if source == target else 2 for source, target, _, _ in operations
    ):
        raise ValueError("A patch cannot target the same path twice")
    for source, target, after, op in operations:
        if op != "delete":
            write(target, after)
        if op == "delete" or source != target:
            source.unlink()
    return {"output": {"applied": applied, "files": files},
            "content": "\n".join(f"{op}: {target}" for _, target, _, op in operations)}


def shell(args):
    shell_id = str(uuid4())
    log = Path(__file__).parent / (shell_id + ".log")
    timeout = args.get("timeout")
    background = args.get("background", False)
    deadline = timeout / 1000 if timeout else (None if background else 120)
    command = ["/bin/bash", "-c", args["command"]]
    output = {"exit": 0, "signal": "", "shellID": shell_id, "truncated": False,
              "timeout": False, "output": "", "status": "running" if background else "completed"}
    if background and deadline is not None:
        command = ["timeout", "--kill-after=2s", str(deadline), *command]
    with log.open("wb") as stream:
        child = subprocess.Popen(command, cwd=args.get("workdir"), stdin=subprocess.DEVNULL,
                                 stdout=stream, stderr=subprocess.STDOUT, start_new_session=True)
        if background:
            return {"output": output, "content": f"Shell {shell_id} started. Output: {log}"}
        try:
            output["exit"] = child.wait(timeout=deadline)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait()
            output.update(exit=124, timeout=True, signal="SIGKILL")
        if output["exit"] < 0:
            output["signal"] = signal.Signals(-output["exit"]).name
    with log.open("rb") as stream:
        size = stream.seek(0, os.SEEK_END)
        stream.seek(max(0, size - 32000))
        output["output"] = stream.read().decode(errors="replace")
    output["truncated"] = size > 32000
    suffix = f"\nFull output: {log}" if output["truncated"] else ""
    return {"output": output, "content": f"{output['output']}\nExit status: {output['exit']}" + suffix}


def main():
    tool = sys.argv[1]
    if len(sys.argv) > 2:
        request = Path(sys.argv[2])
        args = json.loads(request.read_text())
        request.unlink()
    else:
        args = json.load(sys.stdin)
    try:
        if tool == "write":
            path = sandbox_path(args["path"])
            existed = path.exists()
            write(path, args["content"])
            result = {"content": f"Wrote {path}",
                      "output": {"operation": "write", "resource": args["path"], "target": str(path), "existed": existed}}
        elif tool in ("grep", "glob"):
            result = find_paths(args, search_lines=tool == "grep")
        else:
            result = {"read": read, "edit": edit, "patch": patch, "shell": shell}[tool](args)
        print(json.dumps({"ok": True, "result": result}))
    except (OSError, ValueError, re.error) as error:
        print(json.dumps({"ok": False, "text": str(error)}))


if __name__ == "__main__":
    main()
