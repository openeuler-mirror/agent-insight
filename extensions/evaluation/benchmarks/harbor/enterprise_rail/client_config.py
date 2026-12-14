"""Client-side relay configuration."""

import os
from pathlib import Path
from urllib.parse import urlsplit

from .bridge import private_json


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
