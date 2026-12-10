"""Extract file identities from verification and edit commands with explicit paths."""

import json
import posixpath
import re
import shlex

from signal_engine import is_masked_failure, result_text, tool_evidence

CD_PREFIX = re.compile(r"^cd +(/[-\w./+@]+) +&& +")
CWD = re.compile(r"^\[exit_code=-?\d+, working_dir=(/[^\]\n]+)\]$", re.M)
LITERAL_PATH = re.compile(r"[\w./+@-]+")
MISSING_RESULT = re.compile(
    r"^\s*(?:\((?:no observation found|command executed successfully with no output)|"
    r"\[(?:exit_code=|the command completed)|<returncode>)",
    re.I,
)
EDITOR_ACTION = re.compile(r"EDITOR_(?:CREATE|STR_REPLACE)\((.*)\)", re.S)
DELIVERABLE = re.compile(
    r"\b(?:save|write|export|store|output)\b[^\n.!?]{0,90}?\b(?:to|as|at|in)\s+"
    r"[`'\"]?(/[\w./+@-]+)|\b(?:generat(?:e|es)|produc(?:e|es))\s+"
    r"(?:(?:a|an|the)\s+)?[`'\"]?(/[\w./+@-]+)", re.I,
)
SHELL = {"bash", "sh", "shell", "terminal", "exec", "exec_command"}
EDIT = {"edit", "write", "write_file", "replace", "apply_edit"}
RESULT_FIELDS = {"stdout", "stderr", "output"}
RESULT_METADATA = {"exit_code", "exitCode", "returncode", "returnCode", "working_dir", "status"}


def empty_result_wrapper(result):
    if not result.startswith("{"):
        return False
    try:
        fields = json.loads(result)
    except ValueError:
        return False
    if not isinstance(fields, dict) or not (fields.keys() & RESULT_FIELDS):
        return False
    if fields.keys() - RESULT_FIELDS - RESULT_METADATA:
        return False
    if not (fields.keys() & RESULT_METADATA or {"stdout", "stderr"} <= fields.keys()):
        return False
    for key in RESULT_FIELDS:
        content = fields.get(key)
        if isinstance(content, str):
            content = content.strip()
        if content not in (None, ""):
            return False
    return True


def goal_artifacts(goal):
    return {posixpath.normpath((direct or generated).rstrip(".")) for direct, generated in DELIVERABLE.findall(goal)}


def path_of(value, cwd=None):
    if not isinstance(value, str) or not LITERAL_PATH.fullmatch(value):
        return None
    if value.startswith("/"):
        return posixpath.normpath(value)
    if cwd:
        return posixpath.normpath(posixpath.join(cwd, value))
    return None


def arguments(command):
    if not command or "\n" in command:
        return []
    lexer = shlex.shlex(command, posix=True, punctuation_chars=";&|<>")
    lexer.whitespace_split = True
    lexer.commenters = ""
    try:
        tokens = list(lexer)
    except ValueError:
        return []
    if any(token and all(char in ";&|<>" for char in token) for token in tokens):
        return []
    return tokens

def file_actions(event):
    """Yield (action, path) for observed reads, successful checks and edits."""
    status = event.get("status")
    if status == "failure" or event.get("error") or is_masked_failure(event):
        return
    tool, command, raw_result = tool_evidence(event)
    name = (tool or "").lower()
    if status == "success" and name in EDIT:
        path = path_of(command)
        if path:
            yield "edit", path
        return
    if name not in SHELL:
        return
    result = result_text(event)
    edit = EDITOR_ACTION.fullmatch(command)
    if edit:
        try:
            args = json.loads(edit.group(1))
        except ValueError:
            return
        path = path_of(args.get("path")) if isinstance(args, dict) else None
        if path and (status == "success" or re.search(r"(?m)^(?:File created successfully at:|The file .+ has been edited)", result)):
            yield "edit", path
        return

    cwd_match = CWD.search(result)
    cwd = cwd_match.group(1) if cwd_match else None
    if prefix := CD_PREFIX.match(command):
        cwd = prefix.group(1)
        command = command[prefix.end():]
    argv = arguments(command)
    if not argv:
        return
    if argv[0] == "cat" and len(argv) == 2:
        path = path_of(argv[1], cwd)
        observed = (raw_result.strip() and not MISSING_RESULT.match(raw_result) and not empty_result_wrapper(raw_result)
                    and "No such file" not in raw_result and "Permission denied" not in raw_result)
        if path and observed:
            yield "inspect", path
        return
    if status != "success":
        return
    if argv[:2] in (["test", "-f"], ["test", "-s"], ["test", "-x"]) and len(argv) == 3:
        if path := path_of(argv[2], cwd):
            yield "inspect", path
    elif argv[:2] == ["sed", "-i"] and len(argv) == 4:
        if path := path_of(argv[3], cwd):
            yield "edit", path
    else:
        target = None
        if len(argv) == 2 and argv[0] in ("pytest", "python", "python3", "bash", "sh", "node"):
            target = argv[1] if not argv[1].startswith("-") else None
        elif len(argv) == 4 and argv[0] in ("python", "python3") and argv[1:3] == ["-m", "pytest"]:
            target = argv[3]
        if path := path_of(target, cwd):
            yield "verify", path
