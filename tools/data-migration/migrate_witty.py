"""Import local accounts and historical execution trees into an isolated deployment.

Run against an offline SQLite snapshot. Tools send only mapped records to the
same platform adapters used by the API. Unmapped tables remain in the snapshot.
"""
import argparse
import collections
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import uuid

from harbor_history import harbor_records


def fingerprint(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def execution_forest(db, invalid=None):
    owners = {}
    parents = {}
    children = collections.defaultdict(list)
    for row in db.execute('SELECT id, parentExecutionId, user FROM Execution ORDER BY id'):
        key, parent, owner = row
        owners[key] = owner
        parents[key] = parent
        children[parent].append(key)
    for key, parent in parents.items():
        if invalid is None and parent is not None and (parent not in parents or owners[parent] != owners[key]):
            raise ValueError('Execution has a missing or cross-account parent: ' + key)
    groups = []
    visited = set()
    for root in children[None]:
        stack = [root]
        group = []
        while stack:
            key = stack.pop()
            visited.add(key)
            group.append(key)
            stack.extend(reversed(children[key]))
        if invalid is not None and any(owners[key] != owners[root] for key in group):
            invalid.update(dict.fromkeys(group, 'cross-account-execution-tree'))
        else:
            groups.append(group)
    if len(visited) != len(owners):
        if invalid is None:
            raise ValueError('Execution parent cycle')
        invalid.update(dict.fromkeys(owners.keys() - visited, 'missing-parent-or-cyclic-execution-tree'))
    return groups, owners


def iso_millis(value):
    if isinstance(value, int):
        return datetime.datetime.fromtimestamp(value / 1000, datetime.timezone.utc).isoformat(timespec='milliseconds')
    return value


def bundle(db, group):
    nodes = []
    for key in group:
        execution = dict(db.execute('SELECT * FROM Execution WHERE id=?', (key,)).fetchone())
        execution['timestamp'] = iso_millis(execution['timestamp'])
        sessions = db.execute('SELECT * FROM Session WHERE user=? AND taskId=?',
                              (execution['user'], execution['taskId'])).fetchall()
        if len(sessions) > 1:
            raise ValueError('Ambiguous session for execution: ' + key)
        session = dict(sessions[0]) if sessions else None
        if session:
            for field in ('interactions', 'langfuseTraceNodes'):
                if isinstance(session[field], str):
                    session[field] = json.loads(session[field])
        nodes.append(dict(execution=execution, session=session))
    return dict(format='agent-insight.trace-bundle', version=1, rootExecutionId=group[0], executions=nodes)


def dataset_records(db):
    query = "SELECT * FROM AgentEvalDataset WHERE datasetKind IN ('ideal_output','reliability','trajectory') ORDER BY id"
    for row in db.execute(query):
        try:
            yield dataset_record(row)
        except (TypeError, ValueError, KeyError, AttributeError, OverflowError):
            yield dict(kind='deferred', dataset=row['id'], reason='invalid-legacy-dataset-payload')


def dataset_record(row):
    document = {key: row[key] or '' for key in ('name', 'description', 'targetAgent', 'targetSkill', 'datasetKind')}
    document['tags'] = json.loads(row['tagsJson'] or '[]')
    fields = {}
    for field in json.loads(row['fieldsJson'] or '[]'):
        if not field.get('system'):
            fields[field['key']] = {key: field[key] for key in ('key', 'type', 'label')}
    cases = []
    for old in json.loads(row['casesJson'] or '[]'):
        core_fields = ('id', 'input', 'expectedOutput', 'evaluationFocus', 'tags', 'trajectory', 'values')
        case = {key: old[key] for key in core_fields if old.get(key) is not None}
        values = dict(case.get('values', {}))
        metadata = {key: value for key, value in old.items() if key not in core_fields}
        if metadata:
            if 'legacy_case_metadata' in values:
                raise ValueError('Legacy metadata field conflict')
            values['legacy_case_metadata'] = metadata
        for key in values:
            if key not in fields and key not in ('fault_injection_type', 'submode'):
                fields[key] = dict(key=key, label=key, type='json')
        case['values'] = values
        cases.append(case)
    if len(cases) != row['caseCount']:
        raise ValueError('Dataset case count mismatch: ' + row['id'])
    document.update(fields=list(fields.values()), cases=cases)
    return dict(kind='dataset', owner=row['user'], legacyId=row['id'],
               targetId=str(uuid.uuid5(uuid.NAMESPACE_URL, 'agent-insight:witty:dataset:' + row['id'])),
               createdAt=iso_millis(row['createdAt']), document=document)


def benchmark_question_sets(db):
    """Only the owner-visible question, never the evaluator's private answer or execution handoff."""
    for head in db.execute("""SELECT a.*, b.id AS benchmarkId, b.adapterKey, b.caseCount AS benchmarkCount,
               b.user AS benchmarkOwner FROM AgentEvalDataset a JOIN BenchmarkDataset b ON b.agentEvalDatasetId=a.id
               WHERE a.datasetKind='benchmark' ORDER BY a.id,b.id"""):
        try:
            if head['user'] != head['benchmarkOwner']:
                raise ValueError('benchmark-owner-mismatch')
            if db.execute('SELECT count(*) FROM BenchmarkDataset WHERE agentEvalDatasetId=?', (head['id'],)).fetchone()[0] != 1:
                raise ValueError('ambiguous-benchmark-version')
            cases = []
            for row in db.execute('SELECT * FROM BenchmarkDatasetCase WHERE datasetId=? ORDER BY ordinal,id',
                                  (head['benchmarkId'],)):
                public = json.loads(row['publicPayloadJson'])
                question = public.get('input') or public.get('description') or public.get('title')
                if not question and head['adapterKey'] == 'harbor':
                    question = json.loads(row['rawCaseJson']).get('input')
                if not isinstance(question, str) or not question.strip():
                    raise ValueError('missing-public-benchmark-question')
                cases.append(dict(id=row['id'], input=question, values={'external_case_id': row['externalCaseId']}))
            if not cases or len(cases) != head['benchmarkCount']:
                raise ValueError('benchmark-case-count-mismatch')
            document = dict(name=head['name'], description=head['description'] or '', tags=['历史 Benchmark 题面'],
                            targetAgent=head['targetAgent'] or '', targetSkill=head['targetSkill'] or '',
                            datasetKind='ideal_output', fields=[dict(key='external_case_id', label='Benchmark Case ID',
                                                                   type='text')], cases=cases)
            yield dict(kind='dataset', legacyId=head['id'], owner=head['user'], document=document,
                       targetId=str(uuid.uuid5(uuid.NAMESPACE_URL, 'agent-insight:witty:benchmark-questions:' + head['id'])),
                       createdAt=iso_millis(head['createdAt']), projection='owner-visible-benchmark-questions',
                       represented={'BenchmarkDataset': [head['benchmarkId']], 'BenchmarkDatasetCase': [c['id'] for c in cases]})
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            reason = str(exc) if type(exc) is ValueError else 'invalid-benchmark-question-data'
            yield dict(kind='deferred', dataset=head['id'], reason=reason)


def verify_records(db, path, digest, limit):
    if not path:
        raise ValueError('verify requires --input-report from apply')
    with path.open() as stream:
        if json.loads(next(stream)).get('source_sha256') != digest:
            raise ValueError('Report and source snapshot digests differ')
        count = 0
        principals = {}
        identities = set()
        legacy_groups = None
        for line in stream:
            record = json.loads(line)
            if record.get("account") and record.get("principal"):
                principals[record["account"]] = record["principal"]
                if record.get('state') == 'identity-only':
                    identities.add(record['account'])
            if 'account' in record and record.get('state') in ('created', 'reused'):
                yield dict(kind='verify', owner=record['account'], record=record)
                continue
            detail = {}
            workspace_id = None
            if record.get('state') == 'indexed':
                if limit is not None and count >= limit:
                    continue
                table, key = 'Execution', 'root'
                if not record.get('spanDigest'):
                    if legacy_groups is None:
                        legacy_groups = {group[0]: group for group in execution_forest(db, {})[0]}
                    detail['bundle'] = bundle(db, legacy_groups[record['root']])
                count += 1
            elif record.get('state') == 'adapted' and 'workspaceRecord' in record:
                key = 'workspaceRecord'
                table, _, workspace_id = record[key].partition('/')
                if table not in ('Skill', 'PlaygroundSession', 'SkillOptSession', 'SkillWorkbenchSession') or not workspace_id:
                    raise ValueError('Invalid workspace source reference')
                if record['workspaceReceipt']['table'] != table:
                    raise ValueError('Workspace receipt table mismatch')
            elif record.get('state') == 'adapted' and 'collaborationEvent' in record:
                table, key = 'CollaborationEvent', 'collaborationEvent'
            elif record.get('state') == 'adapted' and 'collaborationBinding' in record:
                table, key = 'CollaborationSessionBinding', 'collaborationBinding'
            elif record.get('state') == 'adapted' and 'debugReport' in record:
                table, key = 'AgentDebugReport', 'debugReport'
            elif record.get('state') == 'adapted' and 'executionMatch' in record:
                table, key = 'ExecutionMatch', 'executionMatch'
            elif record.get('state') == 'adapted' and 'executionSkill' in record:
                table, key = 'ExecutionSkill', 'executionSkill'
                skill = db.execute('SELECT executionId, skillName FROM ExecutionSkill WHERE id=?',
                                   (record[key],)).fetchone()
                if not skill:
                    raise ValueError('Report references unknown source skill relation')
                detail = dict(executionId=skill[0], skillName=skill[1])
            elif 'dataset' in record and 'target' in record:
                table, key = 'AgentEvalDataset', 'dataset'
            elif 'experiment' in record and 'experimentId' in record:
                table, key = 'Experiment', 'experiment'
            else:
                continue
            owner = db.execute('SELECT user FROM ' + table + ' WHERE id=?', (workspace_id or record[key],)).fetchone()
            if not owner:
                raise ValueError('Report references unknown source record')
            principal = owner[0]
            if record.get('targetOwner'):
                if key != 'dataset' or principal != '__agent_insight_system__' or record.get('projection') != 'owner-visible-benchmark-questions':
                    raise ValueError('Unexpected owner override in migration report')
                principal = record['targetOwner']
            if principal in principals:
                detail['ownerPrincipalId'] = principals[principal]
            if principal in identities and not record.get('targetOwner'):
                detail['identityOnly'] = True
            yield dict(kind='verify', owner=principal, record=record, **detail)


def run(args):
    source = args.source.resolve(strict=True)
    if Path(str(source) + '-wal').exists() and Path(str(source) + '-wal').stat().st_size:
        raise ValueError('Supply a checkpointed SQLite backup, not a live WAL database')
    db = sqlite3.connect(source.as_uri() + '?mode=ro&immutable=1', uri=True)
    db.row_factory = sqlite3.Row
    if [r[0] for r in db.execute('PRAGMA integrity_check')] != ['ok']:
        raise ValueError('Source SQLite integrity check failed')
    digest = fingerprint(source)
    tables = {}
    for name, in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"):
        quoted = '"' + name.replace('"', '""') + '"'
        tables[name] = db.execute('SELECT COUNT(*) FROM ' + quoted).fetchone()[0]
    groups, owners = execution_forest(db)
    users = [dict(r) for r in db.execute('SELECT username, disabledAt FROM User ORDER BY username')]
    summary = dict(source_sha256=digest, source_tables=tables, execution_trees=len(groups),
                   sessions_without_execution=db.execute('SELECT COUNT(*) FROM Session s WHERE NOT EXISTS '
                       '(SELECT 1 FROM Execution e WHERE e.taskId=s.taskId AND e.user=s.user)').fetchone()[0])
    summary['scope'] = 'partial-native-history'
    summary['other_data_retained_in_source'] = True
    summary['harbor_preflight'] = dict(collections.Counter(
        record.get('reason', 'eligible') for record in harbor_records(db, iso_millis)))
    summary['manual_dataset_candidates'] = db.execute(
        "SELECT count(*) FROM AgentEvalDataset WHERE datasetKind IN ('ideal_output','trajectory','reliability')"
    ).fetchone()[0]
    if args.mode == 'plan':
        print(json.dumps(summary, indent=2))
        return
    if not args.report:
        raise ValueError('apply and verify require --report (new private file)')
    directory = Path(__file__).resolve().parent
    # The Compose wrapper selects the dedicated project, mounts, image and DB configuration.
    compose = [str(args.compose.resolve(strict=True))] if args.compose else ['docker', 'compose']
    command = [*compose, 'run', '--rm', '-T', '--no-deps',
               '-v', f'{directory}:/app/tools/data-migration:ro', 'migrate',
               'node', '--import', 'tsx', 'tools/data-migration/import-records.ts']
    os.umask(0o077)
    with args.report.open('x') as report:
        report.write(json.dumps(summary) + '\n')
        report.flush()
        with (args.compose or source).open('rb') as lock:
            lock_mode = fcntl.LOCK_SH if args.mode == 'verify' else fcntl.LOCK_EX
            fcntl.flock(lock, lock_mode | fcntl.LOCK_NB)
            with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=report, text=True) as proc:
                try:
                    def send(value):
                        proc.stdin.write(json.dumps(value, ensure_ascii=True, separators=(',', ':')) + '\n')
                    if args.mode == 'verify':
                        send(dict(kind='verify-header', source=digest))
                        for record in verify_records(db, args.input_report, digest, args.limit):
                            send(record)
                    else:
                        send(dict(kind='accounts', source=digest, users=users))
                        for record in harbor_records(db, iso_millis):
                            send(record)
                        for record in dataset_records(db):
                            send(record)
                        for group in groups[:args.limit]:
                            send(dict(kind='execution', owner=owners[group[0]], bundle=bundle(db, group)))
                    send(dict(kind='end'))
                    proc.stdin.close()
                except BaseException:
                    proc.terminate()
                    raise
                status = proc.wait()
                if status == 2:
                    print('Partial native import; see the source inventory and deferred records in', args.report,
                          file=sys.stderr)
                    return 2
                if status:
                    raise RuntimeError('Import did not complete; inspect the private report and container diagnostics')
                return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['plan', 'apply', 'verify'])
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--compose', type=Path)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--input-report', type=Path, help='Existing import report for read-only verification')
    parser.add_argument('--limit', type=int, help='Only import the first N execution trees, in stable root ID order')
    args = parser.parse_args()
    if args.limit is not None and args.limit < 1:
        parser.error('--limit must be positive')
    sys.exit(run(args))
