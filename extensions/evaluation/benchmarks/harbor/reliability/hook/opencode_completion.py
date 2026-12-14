"""Export a compact OpenCode terminal-state receipt from the per-run session database."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys

FILENAME = "opencode-completion.json"


def completed_session(database, output):
    """Read the terminal state for the single session reported by the CLI.

    The runtime database is private to this invocation. Read it without
    creating a database or altering its state. Unexpected schemas fail closed.
    """
    sessions = set()
    with output.open(encoding="utf-8") as lines:
        for line in lines:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if not isinstance(event, dict):
                continue
            if event.get("type") == "error":
                return None
            session = event.get("sessionID")
            if isinstance(session, str) and session:
                sessions.add(session)
    if len(sessions) != 1 or not database.is_file():
        return None
    session, = sessions
    with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as conn:
        state = conn.execute(
            "SELECT time_idle, idle_outcome FROM session_v2 WHERE id = ?", (session,)
        ).fetchone()
        if not state or type(state[0]) is not int or state[1] != "succeeded":
            return None
        last = conn.execute(
            "SELECT data FROM session_message WHERE session_id = ? AND type = 'assistant' ORDER BY seq DESC LIMIT 1",
            (session,),
        ).fetchone()
        message = json.loads(last[0]) if last and isinstance(last[0], str) else None
    if not isinstance(message, dict) or message.get("error") or message.get("finish") != "stop":
        return None
    return {"sessionId": session, "outcome": "succeeded", "finish": "stop", "idleAtMs": state[0]}


def collect(database, output, destination):
    """Store only the successful terminal-state receipt, without copying the session database."""
    try:
        receipt = completed_session(database, output)
        if receipt:
            with destination.open("x", encoding="utf-8") as stream:
                json.dump(receipt, stream)
    except (OSError, ValueError, sqlite3.Error):
        pass


if __name__ == "__main__":
    collect(*(Path(value) for value in sys.argv[1:]))
