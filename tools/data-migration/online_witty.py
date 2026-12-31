"""Import supported Witty records through the storage adapters used by a running API."""
import argparse
from collections import Counter, deque
from contextlib import closing
import fcntl
from functools import cache
import itertools
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
from time import monotonic
import uuid

from collaboration_history import collaboration_records
from debug_history import diagnosis_records, match_records
from harbor_history import frozen_swe_records
from score_history import score_histories
from workspace_history import workspace_records
from skip_report import explain_skips, format_skips
from migrate_witty import benchmark_question_sets, bundle, dataset_records, execution_forest, fingerprint, harbor_records, iso_millis, verify_records


def write_json(stream, obj):
    stream.write(json.dumps(obj, ensure_ascii=True, separators=(',', ':')) + '\n')


def artifact_settings(source):
    adapter = source.get('STORAGE_ARTIFACT_ADAPTER', '')
    settings = {'STORAGE_ARTIFACT_ADAPTER': adapter}
    if adapter == 's3':
        for key in ('OBS_URL', 'OBS_BUCKET', 'OBS_ACCESS_KEY', 'OBS_SECRET_KEY', 'OBS_REGION', 'OBS_SECURE', 'OBS_TLS_VERIFY'):
            if key in source:
                settings[key] = source[key]
    return settings


def runtime(api, artifact_dir=None):
    if not api:
        candidates = subprocess.check_output(['docker', 'ps', '--filter', 'label=com.docker.compose.service=api',
                                              '--format', '{{.Names}}'], text=True).splitlines()
        if len(candidates) != 1:
            raise ValueError('Select --api-container from the running Compose API services: ' +
                             (', '.join(sorted(candidates)) or '(none)'))
        api = candidates[0]
    info, = json.loads(subprocess.check_output(['docker', 'inspect', '--type', 'container', api]))
    state = info['State']
    if not state['Running'] or state.get('Health', {}).get('Status') != 'healthy':
        raise ValueError('The API must be running and healthy for online indexing')
    cfg = info['Config']
    if cfg['Labels'].get('com.docker.compose.service') != 'api':
        raise ValueError('Expected the platform Compose api service')
    volume, = [v for v in info['Mounts'] if v['Destination'] == '/data' and v['RW']]
    environment = os.environ.copy()
    environment.pop('WITTY_EXPECT_TARGET', None)
    environment['WITTY_DEPLOYMENT'] = json.dumps({
        'project': cfg['Labels'].get('com.docker.compose.project'), 'api': info['Name'].lstrip('/'),
        'containerId': info['Id'], 'dataMount': volume['Source'],
        'sharedMounts': sorted(v['Destination'] for v in info['Mounts'] if v['Type'] in ('volume','bind')),
    })
    directory = Path(__file__).resolve().parent
    command = ['docker', 'run', '--rm', '-i', '--network', 'container:' + info['Id'],
               '--volumes-from', info['Id'], '-v', f'{directory}:/app/tools/data-migration:ro',
               '-w', '/app', '--user', cfg['User'] or '0', '-e', 'WITTY_DEPLOYMENT', '-e', 'WITTY_EXPECT_TARGET']
    if artifact_dir:
        directory = artifact_dir.resolve(strict=True)
        if not directory.is_dir() or ':' in str(directory):
            raise ValueError('Expected a legacy attachment directory')
        command.extend(['-v', f'{directory}:/witty-artifacts:ro'])
    source = dict(entry.split('=', 1) for entry in cfg['Env'] if '=' in entry)
    prefixes = ('STORAGE_', 'PLATFORM_', 'CLICKHOUSE_', 'SQLITE_', 'POSTGRESQL_', 'OPENGAUSS_', 'MARIADB_')
    settings = {key: value for key, value in source.items() if key.startswith(prefixes)}
    settings.update(artifact_settings(source))
    if settings['STORAGE_ARTIFACT_ADAPTER'] == 's3':
        # The account ledger must survive the one-off worker, even with a source deployment's relative data path.
        settings['PLATFORM_DATA_DIRECTORY'] = volume['Destination']
    environment.update(settings)
    for key in settings:
        command.extend(['-e', key])
    command.extend([info['Image'], 'node', '--import', 'tsx', 'tools/data-migration/import-records.ts'])
    return command, environment, Path(volume['Source'])


def inspect_target(command, env, *, check_import=False):
    options = ['--show-target', '--check-import'] if check_import else ['--show-target']
    result = subprocess.run([*command, *options], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            env=env, text=True, check=True, timeout=60)
    target = json.loads(result.stdout)
    if not target.get('confirmation'):
        raise ValueError('The worker did not return a target identity')
    return target


def run_worker(command, environment, report, header, records):
    with report.open('x') as out:
        write_json(out, header)
        out.flush()
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=out, text=True, env=environment) as worker:
            try:
                for item in records:
                    write_json(worker.stdin, item)
                write_json(worker.stdin, {'kind': 'end'})
                worker.stdin.close()
            except BrokenPipeError:
                # A worker can exit with a recorded failure while input is buffered.
                try:
                    worker.stdin.close()
                except BrokenPipeError:
                    pass
                return worker.wait() or 1
            except BaseException:
                if worker.poll() is None:
                    worker.terminate()
                raise
            return worker.wait()


def select_records(db, groups, owners, limit, artifact_dir=None):
    users = [dict(r) for r in db.execute('SELECT username,disabledAt FROM User ORDER BY username')]
    harbor = harbor_records(db, iso_millis, bool(artifact_dir))
    frozen = ()
    scores = ()
    experiment_columns = {r[1] for r in db.execute('PRAGMA table_info(Experiment)')}
    if {'scope', 'configSnapshotJson', 'evaluatorIdsJson'}.issubset(experiment_columns):
        frozen = frozen_swe_records(db, iso_millis, bool(artifact_dir))
        if {'watchMode', 'type'}.issubset(experiment_columns):
            scores = score_histories(db, iso_millis)
    datasets = dataset_records(db)
    if db.execute("SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('BenchmarkDataset','BenchmarkDatasetCase')").fetchone()[0] == 2:
        datasets = itertools.chain(datasets, benchmark_question_sets(db))
    required = ('Collaboration', 'CollaborationEvent', 'CollaborationSessionBinding')
    has_collaborations = db.execute(
        "SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN (?,?,?)", required).fetchone()[0] == len(required)
    collaborations = collaboration_records(db, iso_millis) if has_collaborations else ()
    account_header = {'kind': 'accounts', 'online': True}
    if limit is not None:
        groups = groups[:limit]
        sampled_executions = {key for group in groups for key in group}
        scores = itertools.islice((r for r in scores if r['kind'] == 'scoreHistory'
                                  and all(c['executionId'] in sampled_executions for c in r['cases'])), limit)
        harbor = list(itertools.islice((r for r in harbor if r['kind'] == 'harbor'), limit))
        frozen = list(itertools.islice((r for r in frozen if r['kind'] == 'benchmarkHistory'
                                        and len(r['record']['cases']) <= 5), limit))
        datasets = list(itertools.islice((r for r in datasets if r.get('kind') != 'deferred' and len(r['document']['cases']) <= 5), limit))
        sample = []
        counts = Counter()
        for r in collaborations:
            kind = r['kind']
            if kind != 'deferred' and counts[kind] < limit:
                sample.append(r)
                counts[kind] += 1
            if len(sample) == 2 * limit:
                break
        collaborations = sample
        selected = {owners[group[0]] for group in groups}
        selected.update(r['owner'] for r in [*harbor, *frozen, *datasets, *collaborations])
        # Resolve aliases against the entire snapshot without provisioning unsampled users.
        account_header['sourceUsernames'] = [u['username'] for u in users]
        users = [u for u in users if u['username'] in selected]
    yield {**account_header, 'users': users}
    yield from harbor
    yield from frozen
    yield from datasets
    yield from collaborations
    for group in groups:
        try:
            tree = bundle(db, group)
        except (ValueError, KeyError, TypeError, OverflowError):
            yield dict(kind='deferred', root=group[0], reason='invalid-or-ambiguous-execution-session')
            continue
        yield {'kind': 'execution', 'owner': owners[group[0]], 'bundle': tree}
    yield from scores
    if limit is None:
        yield from workspace_records(db, artifact_dir)
    selected_executions = {key for group in groups for key in group} if limit is not None else None
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ExecutionSkill'").fetchone():
        skill_rows = db.execute('SELECT id, user, executionId, skillName FROM ExecutionSkill ORDER BY id')
        candidates = (dict(kind='executionSkill', legacyId=ident, owner=owner, executionId=execution, skillName=name)
                      for ident, owner, execution, name in skill_rows
                      if selected_executions is None or execution in selected_executions)
        yield from itertools.islice(candidates, limit)
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='AgentDebugReport'").fetchone():
        yield from itertools.islice(diagnosis_records(db, selected_executions), limit)
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ExecutionMatch'").fetchone():
        yield from itertools.islice(match_records(db, selected_executions, iso_millis), limit)


KEYS = ('root', 'experiment', 'dataset', 'account', 'collaborationEvent', 'collaborationBinding', 'debugReport','executionMatch', 'executionSkill', 'workspaceRecord')
STATES = ('succeeded', 'failed', 'skipped', 'pending')

# Explain the transfer policy even when a table has no importer. Unknown source tables stay visible in coverage.
SKIPPED_TABLE_REASONS = {
    'BenchmarkDispatchOutbox': 'historical-dispatch-queue-not-replayed',
    'BenchmarkEvaluationDispatchOutbox': 'historical-dispatch-queue-not-replayed',
    'ReliabilityCommand': 'historical-device-command-not-replayed',
    'CollaborationEndpointResolution': 'legacy-endpoint-resolution-cache-not-copied',
    'ReliabilityInstallToken': 'legacy-device-authorization-not-transferred',
    'ReliabilityClientCredential': 'legacy-device-authorization-not-transferred',
    'ExperimentCancellation': 'historical-cancellation-not-reissued',
    'FaultInjectionWorker': 'legacy-worker-liveness-not-transferred',
    'ReliabilityClientConfig': 'device-configuration-requires-native-device-binding',
    'ReliabilityClient': 'device-identity-requires-native-device-binding',
    'RegisteredAgent': 'registered-agent-identity-not-mapped',
    'TraceDatasetOperationReceipt': 'source-operation-receipt-not-reused',
    'ExperimentTraceAttempt': 'historical-trace-attempt-not-mapped',
    'EvaluationAssetHead': 'published-asset-version-not-mapped',
    'EvaluationAssetVersion': 'published-asset-version-not-mapped',
    'UserSettings': 'private-settings-and-secret-references-not-mapped',
    'Skill': 'versioned-skill-files-not-mapped',
    'SkillVersion': 'versioned-skill-files-not-mapped',
    'ParsedFlow': 'versioned-skill-flow-not-mapped',
    'TraceThread': 'framework-thread-identity-not-mapped',
    'CustomEvaluatorList': 'versioned-evaluator-catalogue-not-mapped',
    'ExperimentEvalComment': 'source-experiment-comment-not-mapped',
    'GrayscaleTask': 'grayscale-task-plan-and-results-not-mapped',
    'AgentDebugSkillsAnalysis': 'debug-skill-analysis-history-not-mapped',
    'PlaygroundSession': 'generator-session-history-not-mapped',
    'PlaygroundMessage': 'generator-message-history-not-mapped',
    'FaultDiagnosisSession': 'diagnosis-conversation-not-mapped',
    'FaultDiagnosisMessage': 'diagnosis-conversation-not-mapped',
    'Evaluation': 'skill-quality-evaluation-not-mapped',
    'SkillIssue': 'skill-quality-evaluation-not-mapped',
    'SkillWorkbenchSession': 'skill-workbench-session-not-mapped',
    'SkillWorkbenchTask': 'skill-workbench-task-history-not-mapped',
    'SkillOptSession': 'skill-optimization-history-not-mapped',
    'SkillOptMessage': 'skill-optimization-history-not-mapped',
    'SkillOptPlan': 'skill-optimization-history-not-mapped',
    'SkillOptPlanItem': 'skill-optimization-history-not-mapped',
    'SkillOptimizationRecord': 'optimization-repair-history-not-mapped',
    'SkillSnapshotEvaluation': 'skill-quality-evaluation-not-mapped',
}


def receipts(path):
    rows = {key: {} for key in KEYS}
    summary = {}
    if path.is_file():
        with path.open() as stream:
            for line in stream:
                if not line.endswith('\n'):
                    break  # A killed worker may leave an incomplete last line.
                item = json.loads(line)
                for key in KEYS:
                    if key in item:
                        rows[key][item[key]] = item
                        break
                else:
                    if 'indexed' in item or ('verified' in item and 'state' not in item):
                        summary = item
    return rows, summary


def coverage(db, groups, report_dir, tables, digest, verify_path, *, error=None, prefix='', apply_path=None, target=None,
             elapsed_seconds=None):
    """Count each source row once; success means the supported projection was confirmed."""
    results, applied = receipts(apply_path or report_dir / 'apply.jsonl')
    checks, verified = receipts(verify_path)
    outcomes = Counter(dict.fromkeys(('created', 'reused', 'partial', 'skipped', 'failed', 'pending'), 0))
    success = {'succeeded', 'created', 'reused', 'partial'}
    projected = {}
    for key in KEYS:
        projected[key] = values = {}
        for ident, row in results[key].items():
            check = checks[key].get(ident, {})
            if row.get('state') == 'failed' or check.get('state') == 'verify-failed':
                result = ('failed', check.get('error') or row.get('error') or row.get('reason'))
            elif row.get('state') == 'deferred' or row.get('kind') == 'deferred':
                result = ('skipped', row.get('reason', 'incompatible source record'))
            elif check.get('state') == 'verified' or key == 'account' and row.get('state') == 'identity-only':
                action = row.get('action') or row.get('result') or row.get('state')
                outcome = {'created': 'created', 'duplicate': 'reused', 'reused': 'reused'}.get(action, 'partial')
                if row.get('skippedCases') or row.get('skippedCommentIds') or row.get('workspaceDetails'):
                    outcome = 'partial'
                reason = row.get('projection')
                if action == 'identity-only':
                    reason = 'native-owner-identity-only; login not provisioned before target administrator initialization'
                result = (outcome, reason)
            else:
                result = ('pending', 'write recorded; read-back not confirmed')
            values[ident] = result

    identities = {name for name, row in results['account'].items() if row.get('state') == 'identity-only'}
    if identities:
        represented_owners = set()
        if any(checks.values()):
            for item in verify_records(db, apply_path or report_dir / 'apply.jsonl', digest, None):
                record = item['record']
                if any(key in record and checks[key].get(record[key], {}).get('state') == 'verified' for key in KEYS):
                    represented_owners.add(item['owner'])
        for name in identities - represented_owners:
            projected['account'][name] = ('skipped', 'no-verified-business-record-for-identity') if verified else (
                'pending', 'identity projection awaiting verified business records')

    def prefer(old, new):
        order = ['created', 'reused', 'partial', 'succeeded', 'failed', 'pending', 'skipped']
        return new if old is None or order.index(new[0]) < order.index(old[0]) else old

    executions = {key: projected['root'][group[0]] for group in groups if group[0] in projected['root'] for key in group}
    executions.update(projected['root'])
    sessions = {}
    for row in db.execute('SELECT e.id,s.id FROM Execution e JOIN Session s ON s.taskId=e.taskId AND s.user=e.user'):
        if row[0] in executions:
            sessions[row[1]] = prefer(sessions.get(row[1]), executions[row[0]])
    if applied:
        for ident, owner_exists in db.execute("""
                SELECT s.id, EXISTS(SELECT 1 FROM User u WHERE u.username=s.user) FROM Session s
                WHERE NOT EXISTS(SELECT 1 FROM Execution e WHERE e.taskId=s.taskId AND e.user=s.user)"""):
            sessions[ident] = ('skipped', 'session-without-owned-execution' if owner_exists
                               else 'session-without-account-or-owned-execution')
    parents = {}
    for kind in ('collaborationEvent','collaborationBinding'):
        for ident, row in results[kind].items():
            if row.get('parentId'):
                parent = row['parentId']
                parents[parent] = prefer(parents.get(parent), projected[kind][ident])

    mappings = {
        'User': ('username', projected['account'], 'account identity; password and privileges not copied'),
        'Execution': ('id', executions, 'execution converted to trace/spans'),
        'Session': ('id', sessions, 'associated trace inputs; no standalone session'),
        'AgentEvalDataset': ('id', projected['dataset'], 'native dataset projection'),
        'Experiment': ('id', projected['experiment'], 'terminal Harbor history projection'),
        'CollaborationEvent': ('id', projected['collaborationEvent'], 'owner-scoped collaboration event'),
        'CollaborationSessionBinding': ('id', projected['collaborationBinding'], 'owner-scoped session binding'),
        'Collaboration': ('id', parents, 'collaboration identity represented by its imported children'),
        'AgentDebugReport': ('id', projected['debugReport'], 'historical execution diagnosis and archived original report'),
        'ExecutionMatch': ('id', projected['executionMatch'], 'owner-scoped historical workflow analysis'),
        'ExecutionSkill': ('id', projected['executionSkill'], 'skill name in original owner execution span'),
    }
    for table in ('BenchmarkExperimentBinding', 'ExperimentCase', 'BenchmarkCaseRun', 'ExperimentEvalResult'):
        mappings[table] = ('experimentId', projected['experiment'], 'selected fields in Harbor history')

    # New receipts explicitly identify each represented child. Older reports only know the parent.
    explicit = {}
    for key in ('experiment','dataset','workspaceRecord'):
        for ident, row in results[key].items():
            for table, ids in row.get('represented', {}).items():
                group = explicit.setdefault(table, {})
                state, reason = projected[key][ident]
                for child in ids:
                    group[child] = (state, reason or ('attachment linked and content verified' if table.endswith('Artifact')
                                                       else 'selected fields in owner-visible history'))

    for row in results['workspaceRecord'].values():
        for reason, tables_by_id in row.get('workspaceOmissions', {}).items():
            for table, ids in tables_by_id.items():
                for child in ids:
                    explicit.setdefault(table, {}).setdefault(child, ('skipped', reason))

    # Explain untouched rows using their source relationships. Only write/read-back receipts can credit a row.
    omissions = {}
    skipped_comments = {comment for row in results['experiment'].values() for comment in row.get('skippedCommentIds', [])}
    if skipped_comments:
        explicit['ExperimentEvalComment'] = {ident: ('skipped', 'native-generic-benchmark-comment-unsupported')
                                             for ident in skipped_comments}
    benchmark_tables = {'BenchmarkExperimentBinding', 'Experiment', 'BenchmarkCaseRun', 'BenchmarkEvaluation',
                        'BenchmarkArtifact', 'BenchmarkEvaluationArtifact'}
    if applied and benchmark_tables.issubset(tables):
        parents = {}
        for ident, status, deleted, adapter in db.execute("""SELECT e.id,e.status,e.deletedAt,b.adapterKey
                FROM Experiment e LEFT JOIN BenchmarkExperimentBinding b ON b.experimentId=e.id"""):
            if ident in projected['experiment']:
                state, reason = projected['experiment'][ident]
                reason = reason if state == 'skipped' else 'outside verified experiment results or earlier retry'
            elif deleted is not None:
                reason = 'source experiment was deleted'
            elif status not in ('done', 'failed'):
                reason = 'nonterminal-or-partial-experiment'
            elif adapter is None:
                reason = 'no frozen benchmark experiment binding'
            elif adapter != 'harbor':
                reason = 'no historical importer for benchmark adapter ' + str(adapter)
            else:
                reason = 'benchmark dataset binding missing or revision differs'
            parents[ident] = reason
        omissions['Experiment'] = parents
        for table in ('BenchmarkExperimentBinding','ExperimentCase','BenchmarkCaseRun','ExperimentEvalResult'):
            if table in tables:
                omissions[table] = parents  # these mappings use experimentId
        for table, query in (
            ('BenchmarkArtifact', 'SELECT a.id,r.experimentId FROM BenchmarkArtifact a LEFT JOIN BenchmarkCaseRun r ON r.id=a.runId'),
            ('BenchmarkEvaluation', 'SELECT v.id,r.experimentId FROM BenchmarkEvaluation v LEFT JOIN BenchmarkCaseRun r ON r.id=v.caseRunId'),
            ('BenchmarkEvaluationArtifact', '''SELECT a.id,r.experimentId FROM BenchmarkEvaluationArtifact a
                LEFT JOIN BenchmarkEvaluation v ON v.id=a.evaluationId LEFT JOIN BenchmarkCaseRun r ON r.id=v.caseRunId''')):
            omissions[table] = {key: parents.get(parent, 'missing parent experiment') for key, parent in db.execute(query)}
    totals = Counter(dict.fromkeys(STATES, 0))
    skipped_reasons = Counter()
    by_table = {}
    with (report_dir / (prefix + 'coverage.jsonl')).open('x') as output:
        write_json(output, {'source_sha256': digest, 'source_tables': tables, 'locator': 'SQLite rowid in this snapshot'})
        for table in tables:
            quoted = '"' + table.replace('"', '""') + '"'
            mapped = mappings.get(table)
            cols = 'rowid' + (', "' + mapped[0] + '"' if mapped else '') + (', id' if table in explicit or table in omissions and not mapped else '')
            by_table[table] = counter = Counter(dict.fromkeys(STATES, 0))
            for row in db.execute('SELECT ' + cols + ' FROM ' + quoted):
                state, reason = 'skipped', SKIPPED_TABLE_REASONS.get(table, 'no native row mapping')
                if table in ('BenchmarkArtifact', 'BenchmarkEvaluationArtifact'):
                    reason = 'external attachment body not imported'
                elif table in ('BenchmarkDataset', 'BenchmarkDatasetCase', 'BenchmarkEvaluation'):
                    reason = 'no standalone mapping; selected fields can contribute to Harbor history'
                if mapped:
                    default = ('skipped', 'outside supported projection') if applied else ('pending', 'apply did not finish')
                    if table.startswith('Collaboration') and applied and 'collaborationEvents' not in applied:
                        default = ('pending', 'collaboration conversion was not in this version of the importer')
                    state, reason = mapped[1].get(row[1], default)
                    reason = reason or mapped[2]
                    if (table in explicit and mapped[0] == 'experimentId' and state in success
                            and 'represented' in results['experiment'].get(row[1], {})
                            and row[-1] not in explicit[table]):
                        state, reason = 'skipped', 'child outside verified Harbor projection'
                if table in explicit and row[-1] in explicit[table]:
                    state, reason = explicit[table][row[-1]]
                if state == 'skipped':
                    if table in omissions and reason in ('outside supported projection', 'child outside verified Harbor projection',
                            'external attachment body not imported', 'no standalone mapping; selected fields can contribute to Harbor history'):
                        reason = omissions[table].get(row[1], reason)
                    skipped_reasons[reason] += 1
                outcome = 'partial' if state in success and table == 'Session' else state
                if state in success:
                    state = 'succeeded'
                outcomes[outcome] += 1
                write_json(output, {'table': table, 'rowid': row[0], 'state': state, 'outcome': outcome, 'reason': reason})
                counter[state] += 1
            if sum(counter.values()) != tables[table]:
                raise RuntimeError('Source row coverage count differs: ' + table)
            totals.update(counter)
    complete = bool(applied and verified and not error and not totals['pending'])
    result = dict(source_sha256=digest, source_tables=len(tables), source_rows=sum(tables.values()),
                  counts=dict(totals), outcomes=dict(outcomes), by_table=by_table,
                  account_actions=dict(Counter(row['state'] for row in results['account'].values() if 'state' in row)), scan_complete=complete,
                  write_summary=applied, verification_summary=verified, skipped_by_reason=dict(skipped_reasons.most_common()), error=error,
                  target=target)
    details = []
    for ident, row in results['dataset'].items():
        if row.get('skippedCases'):
            state = projected['dataset'][ident][0]
            details.append(dict(table='AgentEvalDataset', id=ident, state=state, sourceCases=row['sourceCaseCount'],
                                verifiedCases=row['cases'] if state in success else 0, skippedCases=row['skippedCases']))
    for ident, row in results['experiment'].items():
        if row.get('skippedCommentIds'):
            details.append(dict(table='Experiment', id=ident, state=projected['experiment'][ident][0],
                                skippedComments=row['skippedCommentIds'], reason='native-generic-benchmark-comment-unsupported'))
    for ident, row in results['workspaceRecord'].items():
        if row.get('workspaceDetails'):
            table, _, old_id = ident.partition('/')
            details.append(dict(table=table, id=old_id, state=projected['workspaceRecord'][ident][0],
                                workspaceDetails=row['workspaceDetails']))
    result['partial_projections'] = details
    result['skip_breakdown'] = explain_skips(result, report_dir / (prefix + 'coverage.jsonl'))
    explanation = format_skips(result, result['skip_breakdown'])
    if elapsed_seconds is not None:
        result['elapsed_seconds'] = elapsed_seconds()
    dest = report_dir / (prefix + 'summary.json')
    with dest.open('x') as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2)
    reason_path = report_dir / (prefix + 'skipped-reasons.txt')
    with reason_path.open('x', encoding='utf-8') as stream:
        stream.write(explanation)
    print('旧库共 {} 行；已适配 {}，失败 {}，跳过 {}，待确认 {}。'.format(
        result['source_rows'], *(totals[k] for k in STATES)), flush=True)
    print('按旧库行核对：新增 {created}，复用 {reused}，部分适配 {partial}，跳过 {skipped}，失败 {failed}，未处理 {pending}。'.format(**outcomes), flush=True)
    print('最终报告:', dest, flush=True)
    print(explanation, end='', flush=True)
    print('跳过原因文件:', reason_path, flush=True)
    if details:
        print('部分适配明细见 partial_projections：可靠性用例回读 {} 个，跳过 {} 个，实验评论跳过 {} 条。'.format(
            sum(x.get('verifiedCases', 0) for x in details), sum(len(x.get('skippedCases', [])) for x in details),
            sum(len(x.get('skippedComments', [])) for x in details)), flush=True)
    return result


def verify_applied(db, apply_report, output, digest, command, env):
    with apply_report.open() as stream:
        header = json.loads(next(stream))
        accounts = 0
        summary = {}
        for line in stream:
            summary = json.loads(line)
            if 'account' in summary and summary.get('state') in ('created', 'reused'):
                accounts += 1
    if header.get('source_sha256') != digest:
        raise ValueError('Report and source snapshot digests differ')
    if not all(isinstance(summary.get(k), int) for k in ('indexed', 'datasets', 'harbor', 'failed')):
        raise RuntimeError('Incomplete import report: missing terminal counts')
    records = verify_records(db, apply_report, digest, None)
    print('Read-back report:', output, flush=True)
    status = run_worker(command, env, output, header, itertools.chain([dict(kind='verify-header', source=digest, detailed=True)], records))
    with output.open() as stream:
        final = json.loads(deque(stream, maxlen=1).pop())
    expected = sum(summary.get(k, 0) for k in ('indexed', 'datasets', 'harbor', 'benchmarkExperiments', 'scoreExperiments', 'collaborationEvents', 'collaborationBindings', 'debugReports', 'executionMatches', 'executionSkillNames', 'workspaceRecords'))
    if 'verified' not in final or final['verified'] + final.get('verifyFailed', 0) != expected + accounts:
        raise RuntimeError('Read-back count differs from imported object count')
    print(json.dumps({**summary, **final}, ensure_ascii=False))
    return int(bool(status or summary['failed'] or final.get('verifyFailed')))


def migrate(args, direct_connection=None):
    if getattr(args, 'show_target', False):
        return _migrate(args, direct_connection, None)
    started = monotonic()

    @cache
    def elapsed_seconds():
        # The summary and the terminal use the same measurement, taken after row reconciliation.
        return round(monotonic() - started, 3)

    try:
        return _migrate(args, direct_connection, elapsed_seconds)
    finally:
        seconds = elapsed_seconds()
        hours, minutes = divmod(int(seconds) // 60, 60)
        label = '回读校验耗时' if args.verify_report else '迁移总耗时'
        print(f'{label} {hours:02d}:{minutes:02d}:{seconds % 60:06.3f}（{seconds:.3f} 秒）', flush=True)


def _migrate(args, direct_connection, elapsed_seconds):
    command, env, volume = direct_connection or runtime(args.api_container, args.artifact_dir)
    if not direct_connection:
        target = inspect_target(command, env)
        if args.show_target:
            print(json.dumps(target, indent=2, ensure_ascii=False))
            return 0
        if args.confirm_target != target['confirmation'] and (args.confirm_target or not args.verify_report):
            raise ValueError('Target confirmation missing or different. Review --show-target before using --confirm-target.')
        env['WITTY_EXPECT_TARGET'] = target['confirmation']
    source = args.source.resolve(strict=True)
    wal = Path(str(source) + '-wal')
    if wal.exists() and wal.stat().st_size:
        raise ValueError('Supply a consistent offline SQLite snapshot')
    os.umask(0o077)
    lock = os.open(volume, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with closing(sqlite3.connect(source.as_uri() + '?mode=ro&immutable=1', uri=True)) as db:
            db.row_factory = sqlite3.Row
            if [r[0] for r in db.execute('PRAGMA integrity_check')] != ['ok']:
                raise ValueError('Source SQLite integrity check failed')
            digest = fingerprint(source)
            tables = {}
            for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"):
                ident = '"' + table.replace('"', '""') + '"'
                db.execute('SELECT rowid FROM ' + ident + ' LIMIT 0')
                tables[table] = db.execute('SELECT count(*) FROM ' + ident).fetchone()[0]
            if direct_connection:
                if not args.verify_report:
                    subprocess.run([*command, '--prepare-direct'], env=env, stdin=subprocess.DEVNULL, check=True)
                target = inspect_target(command, env, check_import=not args.verify_report)
                env['WITTY_EXPECT_TARGET'] = target['confirmation']
            header = dict(source_sha256=digest, source_tables=tables, scope='direct-supported-history' if direct_connection else 'online-supported-history',
                          sample_per_kind=args.sample, completeSnapshotImport=False, target=target)
            if args.verify_report:
                apply_report = args.verify_report.resolve(strict=True)
                report_dir = args.report_parent or apply_report.parent
                prefix = 'recheck-' + uuid.uuid4().hex + '-'
                with apply_report.open() as stream:
                    saved = json.loads(next(stream))
                if saved.get('target', {}).get('confirmation', target['confirmation']) != target['confirmation']:
                    raise ValueError('Apply report belongs to another target deployment')
                if not saved.get('target') and not direct_connection and args.confirm_target != target['confirmation']:
                    raise ValueError('Older report has no target identity. Check --show-target and provide --confirm-target.')
                if saved.get('source_sha256') != digest or saved.get('source_tables') != tables:
                    raise ValueError('Report does not match the source snapshot')
                full = saved.get('sample_per_kind') is None
            else:
                report_dir = Path(tempfile.mkdtemp(prefix='witty-online-', dir=args.report_parent or source.parent))
                apply_report = report_dir / 'apply.jsonl'
                prefix = ''
                full = args.all_supported
            print('Report directory:', report_dir, flush=True)
            verify_path = report_dir / (prefix + 'verify.jsonl')
            error = None
            groups = []
            try:
                invalid = {}
                groups, owners = execution_forest(db, invalid)
                if not args.verify_report:
                    items = select_records(db, groups, owners, args.sample, args.artifact_dir)
                    first = next(items)
                    first['source'] = digest
                    first['systemDatasetOwner'] = getattr(args, 'system_dataset_owner', None)
                    excluded = (dict(kind='deferred', root=k, reason=v) for k,v in invalid.items() if full)
                    status = run_worker(command, env, apply_report, header, itertools.chain([first], excluded, items))
                    if status not in (0, 1, 2):
                        raise RuntimeError('Import worker did not complete')
                status = verify_applied(db, apply_report, verify_path, digest, command, env)
            except (Exception, KeyboardInterrupt) as exc:
                error = type(exc).__name__
                raise
            finally:
                if full:
                    report = coverage(db, groups, report_dir, tables, digest, verify_path,
                                      error=error, prefix=prefix, apply_path=apply_report, target=target,
                                      elapsed_seconds=elapsed_seconds)
            return int(bool(status or (full and (not report['scan_complete'] or report['counts']['failed']))))
    finally:
        os.close(lock)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path)
    parser.add_argument('--artifact-dir', type=Path, help='Read-only legacy data directory containing referenced attachment files')
    parser.add_argument('--system-dataset-owner', help='Assign only old system-owned public Benchmark questions to the named deployment administrator')
    parser.add_argument('--api-container', help='Deployed Compose API service container; required when several services are running')
    parser.add_argument('--confirm-target', help='Confirmation fingerprint from --show-target')
    parser.add_argument('--report-parent', type=Path)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument('--show-target', action='store_true', help='Only inspect the actual databases used by this API')
    selection.add_argument('--sample', type=int, help='At most N per supported object type, using small datasets')
    selection.add_argument('--all-supported', action='store_true', help='Process all supported rows and inventory every legacy row')
    selection.add_argument('--verify-report', type=Path, help='Only recheck objects from an existing successful apply.jsonl')
    args = parser.parse_args()
    if not args.show_target and not args.source:
        parser.error('--source is required for migration or verification')
    if args.sample is not None and args.sample < 1:
        parser.error('--sample must be positive')
    try:
        raise SystemExit(migrate(args))
    except (ValueError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        parser.exit(1, str(exc) + '\n')
