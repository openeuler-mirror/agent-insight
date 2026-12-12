"""Keep OTLP span components attributable to the personal Jiuwen Trial."""

from collections import defaultdict
import sys


def retain_trial_spans(trace, session=None):
    """Keep ancestors and descendants connected to the Trial's native Agent spans."""
    groups = trace["resourceSpans"]
    neighbors = defaultdict(set)
    seeds = set()
    for group in groups:
        service = next((a["value"].get("stringValue") for a in group.get("resource", {}).get("attributes", [])
                        if a.get("key") == "service.name"), None)
        for scope in group.get("scopeSpans", []):
            for span in scope.get("spans", []):
                key = span["spanId"]
                adjacent = neighbors[key]
                parent = span.get("parentSpanId")
                if parent:
                    adjacent.add(parent)
                if service == "jiuwenswarm" and (session is None or any(
                    a.get("key") == "openjiuwen.execution.subject.session_id"
                    and a.get("value", {}).get("stringValue") == session for a in span.get("attributes", [])
                )):
                    seeds.add(key)
    if not seeds:
        raise ValueError("Missing JiuwenSwarm Trial Agent span")
    edges = [(child, parent) for child, parents in neighbors.items() for parent in parents if parent in neighbors]
    for child, parent in edges:
        neighbors[parent].add(child)
    kept = set(seeds)
    pending = list(seeds)
    while pending:
        for related in neighbors[pending.pop()]:
            if related in neighbors and related not in kept:
                kept.add(related)
                pending.append(related)
    skipped = 0
    for group in groups:
        for scope in group.get("scopeSpans", []):
            spans = scope.get("spans", [])
            scope["spans"] = [span for span in spans if span["spanId"] in kept]
            skipped += len(spans) - len(scope["spans"])
        group["scopeSpans"] = [scope for scope in group.get("scopeSpans", []) if scope["spans"]]
    groups[:] = [group for group in groups if group["scopeSpans"]]
    if skipped:
        print(f"JiuwenSwarm Trace skipped {skipped} spans without a parent path to the Trial", file=sys.stderr)
