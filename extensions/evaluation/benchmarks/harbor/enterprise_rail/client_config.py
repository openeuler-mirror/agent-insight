"""Client-side relay configuration."""

from hashlib import sha256
import hmac
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

from .bridge import identifier, post, private_json


def config_path():
    home = Path(os.environ.get("AGENT_INSIGHT_HOME", "~/.agent-insight")).expanduser()
    explicit = os.environ.get("AGENT_INSIGHT_HARBOR_ENTERPRISE_CONFIG")
    if explicit:
        return Path(explicit).expanduser()
    default = home / "client/harbor-enterprise.json"
    account = os.environ.get("AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG")
    if account and not default.exists():
        sibling = Path(account).expanduser().with_name("harbor-enterprise.json")
        if sibling.exists():
            return sibling
    return default


def configuration(selected_agent=None):
    config = private_json(config_path())
    if selected_agent:
        config["agentId"] = selected_agent
    url = urlsplit(config["url"])
    if (url.scheme not in ("https", "http") or not url.hostname or url.username or url.password or
            url.query or url.fragment or (url.scheme == "http" and url.hostname not in ("127.0.0.1", "::1", "localhost"))):
        raise ValueError("Enterprise Harbor relay requires HTTPS or a loopback endpoint")
    if len(config["clientToken"]) < 32 or not config["agentId"].startswith("jiuwen-ee-"):
        raise ValueError("Enterprise Harbor relay token or Agent ID is invalid")
    return config


def trace_registration(session):
    token = os.environ.get("INSIGHT_HARBOR_TRACE_TOKEN")
    if token is None:
        return {}
    proof = hmac.new(token.encode(), identifier(session).encode(), sha256).hexdigest()
    return {"traceRoute": sha256(token.encode()).hexdigest(), "traceProof": proof}


if __name__ == "__main__":
    # Ordinary evaluations use the same authenticated relay, without binding any Harbor tools.
    session, agent = sys.argv[1:]
    cfg = configuration(agent)
    payload = {"session": session, **trace_registration(session)}
    receipt = post(cfg["url"], cfg["clientToken"], "trace", payload, 5)
    if receipt.get("traceRoute") != payload["traceRoute"]:
        raise ValueError("Enterprise Trace registration failed")
    print("registered")
