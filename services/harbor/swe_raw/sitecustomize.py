"""Resolve SWE-bench's public, commit-pinned requirements during verification."""
import hashlib
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit


def install(requests, template, log_dir=Path("/logs/verifier")):
    original_get = requests.get
    raw_path = re.compile(r"/([\w.-]+)/([\w.-]+)/([\da-fA-F]{40})/(.+)")

    def get(url, *args, **kwargs):
        if not isinstance(url, str):
            return original_get(url, *args, **kwargs)
        parsed = urlsplit(url)
        match = raw_path.fullmatch(parsed.path)
        if (parsed.scheme != "https" or parsed.netloc != "raw.githubusercontent.com"
                or parsed.query or not match or args or kwargs.keys() - {"headers", "timeout"}):
            return original_get(url, *args, **kwargs)
        owner, repo, commit, path = match.groups()
        target = template.format(owner=owner, repo=repo, commit=commit, path=path)
        failure = log_dir / ("insight-raw-failure-" + hashlib.sha256(url.encode()).hexdigest())
        try:
            # SWE-bench supplies GitHub headers. Keep any GitHub credentials on their original host.
            response = original_get(target, timeout=(4, 12))
            if response.status_code == 200 and "text/html" not in response.headers.get("Content-Type", "").lower():
                failure.unlink(missing_ok=True)
                print(f"[SWE-bench Raw] {target} HTTP 200", file=sys.stderr, flush=True)
                return response
            response.close()
        except requests.RequestException:
            pass
        print(f"[SWE-bench Raw] falling back to {url}", file=sys.stderr, flush=True)
        try:
            response = original_get(url, **{**kwargs, "timeout": (5, 20)})
        except requests.RequestException:
            failure.touch()
            raise
        if response.status_code in (200, 404):
            failure.unlink(missing_ok=True)
        else:
            failure.touch()
        print(f"[SWE-bench Raw] {url} HTTP {response.status_code}", file=sys.stderr, flush=True)
        return response

    requests.get = get


if os.environ.get("INSIGHT_SWE_RAW_TEMPLATE"):
    try:
        import requests
    except ImportError:
        pass
    else:
        install(requests, os.environ["INSIGHT_SWE_RAW_TEMPLATE"])
