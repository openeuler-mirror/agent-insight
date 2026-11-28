"""Client-side relay configuration."""

import os
from pathlib import Path
from urllib.parse import urlsplit

from .bridge import private_json


def configuration():
    home = Path(os.environ.get("AGENT_INSIGHT_HOME", "~/.agent-insight")).expanduser()
    path = Path(os.environ.get("AGENT_INSIGHT_HARBOR_ENTERPRISE_CONFIG",
                               str(home / "client/harbor-enterprise.json"))).expanduser()
    config = private_json(path)
    url = urlsplit(config["url"])
    if (url.scheme not in ("https", "http") or not url.hostname or url.username or url.password or
            url.query or url.fragment or (url.scheme == "http" and url.hostname not in ("127.0.0.1", "::1", "localhost"))):
        raise ValueError("Enterprise Harbor relay requires HTTPS or a loopback endpoint")
    if len(config["clientToken"]) < 32 or not config["agentId"].startswith("jiuwen-ee-"):
        raise ValueError("Enterprise Harbor relay token or Agent ID is invalid")
    return config


