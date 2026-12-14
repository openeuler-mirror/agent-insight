"""Search entry point executed by Python inside the bound Trial environment."""

import heapq
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryFile
from time import monotonic


MAX_BYTES = 64 * 1024
VCS_DIRS = (".git", ".svn", ".hg", ".bzr", ".jj", ".sl")


def glob_patterns(pattern):
    patterns = [pattern]
    while any(re.search(r"{[^{}]*}", item) for item in patterns):
        expanded = []
        for item in patterns:
            group = re.search(r"{([^{}]*)}", item)
            if not group:
                expanded.append(item)
                continue
            for option in group[1].split(","):
                expanded.append(item[:group.start()] + option.strip() + item[group.end():])
                if len(expanded) > 128:
                    raise ValueError("Too many glob alternatives")
        patterns = expanded
    return patterns


def glob_files(root, pattern):
    started = monotonic()
    if not root.is_dir():
        raise ValueError("Search path must be a directory")
    files = set()
    for item in glob_patterns(pattern):
        if Path(item).is_absolute() or ".." in Path(item).parts:
            raise ValueError("Glob pattern must be relative to the search path")
        paths = (str(p) for p in root.rglob(item) if p.is_file())
        files.update(heapq.nsmallest(101, paths))
    matches = sorted(files)[:100]
    return {"durationMs": int((monotonic() - started) * 1000), "numFiles": len(matches),
            "filenames": [str(Path(p).relative_to(root)) for p in matches],
            "matching_files": matches, "count": len(matches), "truncated": len(files) > 100}


def grep_files(root, pattern, args):
    mode = args.get("output_mode") or "content"
    if mode not in ("content", "count", "files_with_matches"):
        raise ValueError("Unsupported grep output_mode")
    rg = shutil.which("rg")
    file_type = args.get("type")
    if not rg and (file_type or args.get("multiline")):
        raise ValueError("The type and multiline options require ripgrep in the task image")
    command = [rg, "--hidden", "--color=never", "--max-columns=500"] if rg else ["grep", "-r", "-E", "-I"]
    for directory in VCS_DIRS:
        command += ["-g", "!" + directory] if rg else ["--exclude-dir=" + directory]
    if file_type:
        aliases = {"python": "py", "rs": "rust", "typescript": "ts", "javascript": "js",
                   "md": "markdown", "rb": "ruby", "yml": "yaml", "golang": "go",
                   "jsx": "js", "tsx": "ts", "kt": "kotlin", "bash": "sh", "zsh": "sh",
                   "cc": "cpp", "cxx": "cpp", "h": "c"}
        command += ["--type", aliases.get(file_type.lower().lstrip("."), file_type)]
    if args.get("multiline"):
        command += ["-U", "--multiline-dotall"]
    if args.get("-i", args.get("ignore_case")):
        command.append("-i")
    for group in (args.get("glob") or "").split():
        for item in ([group] if "{" in group else group.split(",")):
            if rg:
                command += ["-g", item]
            else:
                command.extend("--include=" + pat for pat in glob_patterns(item))
    if mode == "content":
        command.append("-H")
        if args.get("-n", True):
            command.append("-n")
        context = args.get("context", args.get("-C"))
        controls = {"-C": context} if context is not None else {k: args.get(k) for k in ("-A", "-B")}
        for key, value in controls.items():
            if value is not None:
                command.extend([key, str(max(0, int(value)))])
    else:
        command.extend(["-H", "-c"] if mode == "count" else ["-l"])
    directory = root if root.is_dir() else root.parent
    command.extend(["-e", pattern, "--", "." if root.is_dir() else "./" + root.name])
    offset = max(0, int(args.get("offset") or 0))
    limit = max(0, int(args.get("head_limit", 250)))
    lines = []
    total_bytes = 0
    truncated = False
    with TemporaryFile() as errors, subprocess.Popen(command, cwd=directory, stdout=subprocess.PIPE,
                                                      stderr=errors) as proc:
        try:
            skipped = 0
            for raw in iter(lambda: proc.stdout.readline(MAX_BYTES + 1), b""):
                if len(raw) > MAX_BYTES:
                    raise ValueError("Grep result line exceeds 64 KiB; narrow the search")
                line = raw.decode("utf-8", errors="replace").rstrip("\n")
                if not rg and mode == "count" and line.endswith(":0"):
                    continue
                if skipped < offset:
                    skipped += 1
                    continue
                total_bytes += len(raw)
                if (limit and len(lines) >= limit) or total_bytes > MAX_BYTES:
                    truncated = True
                    break
                lines.append(line[2:] if line.startswith("./") else line)
        finally:
            if truncated or sys.exc_info()[0]:
                proc.kill()
            proc.stdout.close()
        code = proc.wait()
        if not truncated and code not in (0, 1):
            errors.seek(0)
            raise ValueError(errors.read(2048).decode(errors="replace") or "Search failed")
    content = "\n".join(lines)
    data = {"stdout": content, "stderr": "", "exit_code": 0 if truncated else code, "mode": mode,
            "appliedOffset": offset or None, "appliedLimit": len(lines) if truncated else None,
            "filenames": [], "numFiles": 0, "count": len(lines)}
    if mode == "files_with_matches":
        data.update(filenames=lines, numFiles=len(lines))
    elif mode == "count":
        count = sum(int(line.rsplit(":", 1)[1]) for line in lines)
        data.update(content=content, numFiles=len(lines), numMatches=count, count=count)
    else:
        data.update(content=content, numLines=len(lines))
    return data


def search(tool, args):
    root = Path(args.get("path") or ".").resolve(strict=True)
    pattern = args.get("pattern")
    if not isinstance(pattern, str) or not pattern:
        raise ValueError("Search pattern is required")
    return glob_files(root, pattern) if tool == "glob" else grep_files(root, pattern, args)


if __name__ == "__main__":
    try:
        data = search(sys.argv[1], json.loads(sys.argv[2]))
        print(json.dumps({"success": True, "data": data}, ensure_ascii=False))
    except (OSError, ValueError, TypeError, RuntimeError) as exc:
        print(json.dumps({"success": False, "error": str(exc)[:2048]}))
