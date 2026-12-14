"""Register deployment presets once and bind their frozen releases in each workspace."""
import hashlib
import json
import os
import re

from .benchmark_core import BenchmarkStore
from .control import Conflict

OWNER = '__agent_insight_system__'


def catalog_request(control, request):
    action = request.get('action')
    if action == 'lookup':
        name = request.get('name')
    elif action == 'register':
        body = request['preset']
        name = body['public_dataset']['name']
    else:
        raise ValueError('Unknown platform preset action')
    if not isinstance(name, str) or not name.strip():
        raise ValueError('Preset name required')
    identity = 'bp_' + hashlib.sha256(name.encode()).hexdigest()
    directory = control.artifact_directory / 'benchmark-presets'
    file = directory / (identity + '.json')
    if action == 'lookup':
        return json.loads(file.read_bytes())['summary'] if file.exists() else None

    if (body['dataset_id'] != identity or body['public_dataset']['id'] != 'public_' + identity
            or body['adapter_key'] != 'harbor' or not re.fullmatch('[a-f0-9]{64}', body['source']['datasetVersion'])):
        raise ValueError('Invalid platform Harbor preset')
    store = BenchmarkStore(control)
    public, _, digest, ref, content_hash = store._prepare_dataset(body)
    summary = {'id': identity, 'name': name, 'contentHash': 'sha256:' + content_hash,
               'caseCount': len(body['cases']), 'source': body['source']}
    public_ref = store._put({key: public[key] for key in ('record', 'root', 'artifacts')})
    entry = {'summary': summary, 'public': list(public_ref), 'private': [digest, ref]}
    _, manifest = control.persist_artifact(entry)
    directory.mkdir(mode=0o700, exist_ok=True)
    try:
        os.link(manifest, file)
    except FileExistsError:
        if json.loads(file.read_bytes()) != entry:
            raise Conflict('Platform preset name already registered with different content')
        return {**summary, 'reused': True}
    fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    return {**summary, 'reused': False}


def ensure_workspace_presets(control, token, workspace, dataset_id=None):
    directory = control.artifact_directory / 'benchmark-presets'
    if dataset_id is None:
        files = sorted(directory.glob('bp_*.json'))
    else:
        identity = str(dataset_id).removeprefix('public_')
        if not re.fullmatch(r'bp_[0-9a-f]{64}', identity):
            return
        file = directory / (identity + '.json')
        files = [file] if file.is_file() else []
    if not files:
        return
    store = BenchmarkStore(control)
    with control.read_transaction() as con:
        store._scope(con, token, workspace)
        installed = {row[0] for row in con.execute(
            'SELECT dataset_id FROM benchmark_dataset_heads WHERE workspace_id=? AND created_by=?',
            (workspace, OWNER))}
    for file in files:
        identity = file.stem
        if identity in installed:
            continue
        entry = json.loads(file.read_bytes())
        summary = entry['summary']
        content_hash = summary['contentHash'].removeprefix('sha256:')
        with control.transaction(('benchmark-presets', OWNER), ('benchmark', workspace), ('dataset', workspace)) as con:
            store._scope(con, token, workspace)
            head = con.execute('SELECT created_by,content_hash FROM benchmark_dataset_heads WHERE workspace_id=? AND dataset_id=?',
                               (workspace, identity)).fetchone()
            if head:
                if head[0] != OWNER or head[1] != content_hash:
                    raise Conflict('Platform preset identity already in use')
                continue
            # Keep existing shared imports and their Case IDs on upgrade.
            matches = con.execute(
                "SELECT h.* FROM benchmark_dataset_heads h JOIN iam_resource_access a ON "
                "a.workspace_id=h.workspace_id AND a.resource_id=h.public_asset_id AND a.resource_kind='asset' "
                "WHERE h.workspace_id=? AND h.adapter_key='harbor' AND h.content_hash=? AND h.state='active' "
                "AND a.visibility='group'", (workspace, content_hash))
            if any(prior['public_dataset']['name'] == summary['name'] and prior['source'] == summary['source']
                   for prior in (store._private_dataset(con, row) for row in matches)):
                continue
            owner = con.execute('SELECT normalized_login_name,status FROM iam_principals WHERE principal_id=?',
                                (OWNER,)).fetchone()
            if owner and (owner[0] != OWNER or owner[1] != 'disabled'):
                raise Conflict('Platform preset owner identity already in use')
            if not owner:
                now = control.clock()
                con.execute("INSERT INTO iam_principals VALUES(?,?,?,'disabled',1,?,?)",
                            (OWNER, OWNER, 'Platform Benchmarks', now, now))
            public = store._load(*entry['public'])
            store.datasets._persist_record_tx(con, workspace, public, OWNER, None, readonly=True)
            store._persist_benchmark_tx(con, workspace, identity, 'harbor', public['record']['id'],
                                        *entry['private'], content_hash, OWNER, publish=True)
