"""Select terminal Harbor records representable from a standalone witty snapshot."""
import hashlib
import json
import re


def latest_run(runs, parent_field='retryOfRunId'):
    """A final result belongs to the sole leaf of an unbroken, single retry chain."""
    if not runs:
        raise ValueError('missing-case-attempt')
    if len(runs) == 1:
        if runs[0][parent_field]:
            raise ValueError('incomplete-case-retry-chain')
        return runs[0]
    by_id = {row['id']: row for row in runs}
    leaves = set(by_id) - {row[parent_field] for row in runs}
    if len(leaves) != 1:
        raise ValueError('ambiguous-case-retry-chain')
    latest = by_id[leaves.pop()]
    current = latest
    visited = set()
    while current and current['id'] not in visited:
        visited.add(current['id'])
        parent = current[parent_field]
        if parent is None:
            break
        current = by_id.get(parent)
    if not current or current[parent_field] is not None or visited != set(by_id):
        raise ValueError('incomplete-case-retry-chain')
    return latest


def harbor_records(db, iso_millis, include_files=False):
    heads = db.execute("""
        SELECT e.id, e.user, e.name, e.status, e.createdAt, b.runConfigJson, b.datasetId,b.adapterKey,
               d.name AS datasetName, d.sourceJson
        FROM Experiment e JOIN BenchmarkExperimentBinding b ON e.id=b.experimentId
        JOIN BenchmarkDataset d ON d.id=b.datasetId AND d.contentHash=b.datasetContentHash
        WHERE b.adapterKey=d.adapterKey AND (b.adapterKey='harbor' OR (? AND b.adapterKey IN ('bbeh','bbeh-mini','zsoft-l1')))
          AND e.deletedAt IS NULL ORDER BY e.id""", (int(include_files),))
    for head in heads:
        try:
            yield harbor_record(db, head, iso_millis, include_files)
        except ValueError as error:
            yield dict(kind='deferred', experiment=head['id'], adapterKey=head['adapterKey'], reason=str(error))
        except (TypeError, KeyError, IndexError, AttributeError, OverflowError):
            yield dict(kind='deferred', experiment=head['id'], adapterKey=head['adapterKey'], reason='invalid-legacy-benchmark-fields')


def frozen_swe_records(db, iso_millis, include_files):
    """The old system kept the selection in Experiment and copied the actual task into each run."""
    for head in db.execute("""SELECT e.* FROM Experiment e WHERE e.scope='benchmark' AND e.deletedAt IS NULL
            AND NOT EXISTS (SELECT 1 FROM BenchmarkExperimentBinding b WHERE b.experimentId=e.id)
            ORDER BY e.id"""):
        try:
            cfg = json.loads(head['configSnapshotJson'])
            if cfg.get('adapterKey') != 'swe-bench':
                continue
            if head['status'] != 'done':
                raise ValueError('native-generic-benchmark-cannot-preserve-source-state-' + str(head['status']))
            if (cfg['evaluatorKey'] != 'swe-bench' or cfg['evaluatorIds'] != ['benchmark:swe-bench']
                    or json.loads(head['evaluatorIdsJson']) != cfg['evaluatorIds']
                    or not re.fullmatch(r'sha256:[0-9a-f]{64}', cfg['datasetContentHash'])
                    or not isinstance(cfg['datasetId'], str) or not cfg['datasetId']):
                raise ValueError('invalid-frozen-benchmark-configuration')
            selected = cfg['caseIds']
            if not isinstance(selected, list) or not selected or any(not isinstance(s, str) or not s for s in selected) or len(set(selected)) != len(selected):
                raise ValueError('invalid-frozen-case-selection')
            cases = db.execute('SELECT count(*) FROM ExperimentCase WHERE experimentId=?', (head['id'],)).fetchone()[0]
            if cases != len(selected):
                raise ValueError('frozen-selection-case-count-differs')
            recovered = dict(head, adapterKey=cfg['adapterKey'], datasetId=cfg['datasetId'], datasetName=cfg['datasetId'],
                             runConfigJson=json.dumps(cfg['runConfig']), sourceJson='{}')
            yield harbor_record(db, recovered, iso_millis, include_files, frozen=cfg)
        except (TypeError, KeyError, IndexError, AttributeError, ValueError, OverflowError) as exc:
            reason = str(exc) if type(exc) is ValueError else 'invalid-frozen-benchmark-fields'
            yield dict(kind='deferred', experiment=head['id'], adapterKey='swe-bench', reason=reason)


def check_frozen_case(cfg, row, run, evaluation, result, used):
    ordinal = run['ordinal']
    envelope = json.loads(run['taskEnvelopeJson'] or 'null')
    public = json.loads(run['publicPayloadJson'])
    if not isinstance(envelope, dict) or not isinstance(public, dict):
        raise ValueError('missing-frozen-case-envelope')
    context = envelope['context']
    if (type(ordinal) is not int or not 0 <= ordinal < len(cfg['caseIds']) or ordinal in used
            or run['datasetCaseId'] not in (None, cfg['caseIds'][ordinal])
            or run['adapterKey'] != cfg['adapterKey'] or run['clientId'] != cfg['clientId']
            or envelope['benchmark']['key'] != cfg['adapterKey'] or context['runId'] != run['id']
            or any(envelope['agentConfig'].get(k) != v for k, v in cfg['runConfig'].items())
            or context['caseId'] != row['id'] or context['experimentId'] != run['experimentId']
            or public != json.loads(row['caseValuesJson']) or public != envelope['task']['benchmarkPayload']
            or not isinstance(public.get('instanceId'), str) or not public['instanceId']):
        raise ValueError('frozen-case-identity-mismatch')
    used.add(ordinal)
    if not evaluation or evaluation['status'] != 'completed' or result['status'] != 'done' or run['status'] != 'evaluated':
        raise ValueError('frozen-case-lacks-consistent-final-evaluation')
    request = json.loads(evaluation['requestJson'])
    ctx = request['context']
    if (evaluation['adapterKey'] != cfg['adapterKey'] or evaluation['evaluatorKey'] != cfg['evaluatorKey']
            or request['benchmark']['key'] != cfg['adapterKey'] or request['evaluator']['key'] != cfg['evaluatorKey']
            or ctx['datasetContentHash'] != cfg['datasetContentHash'] or ctx['caseId'] != row['id']
            or ctx['experimentId'] != run['experimentId'] or request['executionRunId'] != run['id']
            or request['evaluationId'] != evaluation['id']):
        raise ValueError('frozen-evaluation-identity-mismatch')
    normalized = json.loads(evaluation['normalizedResultJson'])
    if any(k not in normalized or normalized[k] != result[k] for k in ('score', 'verdict', 'summary')):
        raise ValueError('frozen-evaluation-result-mismatch')
    if not isinstance(json.loads(run['privatePayloadJson'] or 'null'), dict):
        raise ValueError('missing-frozen-evaluation-payload')
    return public['instanceId']


def harbor_record(db, head, iso_millis, include_files=False, frozen=None):
    experiment_id = head['id']
    adapter = head['adapterKey']
    generic = adapter != 'harbor'
    if head['status'] not in ('done', 'failed'):
        raise ValueError('nonterminal-or-partial-experiment')
    if generic and head['status'] != 'done':
        raise ValueError('generic-benchmark-cannot-preserve-failed-experiment-state')
    counts = db.execute("""
        SELECT (SELECT count(*) FROM BenchmarkArtifact a JOIN BenchmarkCaseRun r ON r.id=a.runId
                  WHERE r.experimentId=?)
             + (SELECT count(*) FROM BenchmarkEvaluationArtifact a JOIN BenchmarkEvaluation v ON v.id=a.evaluationId
                  JOIN BenchmarkCaseRun r ON r.id=v.caseRunId WHERE r.experimentId=?),
               (SELECT count(*) FROM ExperimentEvalComment WHERE experimentId=?)""",
                        (experiment_id,) * 3).fetchone()
    if counts[0] and not include_files:
        raise ValueError('external-artifact-content-required')
    if counts[1] and not frozen:
        raise ValueError('comment-mapping-required')
    config = json.loads(head['runConfigJson'])
    source = json.loads(head['sourceJson'])
    cases = []
    clients = set()
    files = []
    manifest_cases = []
    required_files = None
    represented = {'BenchmarkCaseRun': [], 'ExperimentCase': [], 'ExperimentEvalResult': [],
                   'BenchmarkEvaluation': [], 'BenchmarkArtifact': [], 'BenchmarkEvaluationArtifact': []}
    ordinals = set()
    for row in db.execute('SELECT * FROM ExperimentCase WHERE experimentId=? ORDER BY id',
                          (experiment_id,)):
        if row['deletedAt'] is not None:
            raise ValueError('case-deletion-history')
        if frozen:
            runs = db.execute('SELECT * FROM BenchmarkCaseRun WHERE experimentCaseId=? AND experimentId=?',
                              (row['id'], experiment_id)).fetchall()
        else:
            runs = db.execute("""
                SELECT r.*, d.externalCaseId FROM BenchmarkCaseRun r JOIN BenchmarkDatasetCase d
                ON d.id=r.datasetCaseId AND d.datasetId=? WHERE r.experimentCaseId=? AND r.experimentId=?""",
                              (head['datasetId'], row['id'], experiment_id)).fetchall()
        run = latest_run(runs)
        slots = db.execute('SELECT * FROM ExperimentEvalResult WHERE experimentId=? AND caseId=?',
                           (experiment_id, row['id'])).fetchall()
        if len(slots) != 1 or slots[0]['evaluatorId'] != 'benchmark:' + adapter or slots[0]['humanScore'] is not None:
            raise ValueError('additional-or-reviewed-result')
        result = slots[0]
        if result['status'] not in ('failed', 'done'):
            raise ValueError('nonterminal-case')
        evaluations = db.execute('SELECT * FROM BenchmarkEvaluation WHERE caseRunId=?', (run['id'],)).fetchall()
        if len(evaluations) > 1 and not frozen:
            raise ValueError('multiple-evaluation-attempts')
        evaluation = latest_run(evaluations, 'retryOfEvaluationId') if frozen and evaluations else next(iter(evaluations), None)
        represented['BenchmarkCaseRun'].append(run['id'])
        represented['ExperimentCase'].append(row['id'])
        represented['ExperimentEvalResult'].append(result['id'])
        if evaluation:
            represented['BenchmarkEvaluation'].append(evaluation['id'])
        if counts[0]:
            for table, parent, ident, slot in (
                    ('BenchmarkArtifact', 'runId', run['id'], 'submissions'),
                    ('BenchmarkEvaluationArtifact', 'evaluationId', evaluation['id'] if evaluation else None, 'evidence')):
                for f in db.execute(f'SELECT * FROM {table} WHERE {parent}=? ORDER BY id', (ident,)):
                    represented[table].append(f['id'])
                    files.append(dict(caseId=row['id'], slot=slot, id=f['id'], name=f['name'],
                                      mediaType=f['mediaType'], sizeBytes=f['sizeBytes'], sha256=f['sha256'],
                                      path=f['storagePath'], kind=f['kind'] if slot == 'evidence' else None))
        machine = json.loads(evaluation['normalizedResultJson'] or '{}') if evaluation else {}
        public = json.loads(run['publicPayloadJson'])
        if frozen:
            task_id = check_frozen_case(frozen, row, run, evaluation, result, ordinals)
        else:
            task_id = run['externalCaseId'] if generic else public['taskId']
        if generic:
            envelope = json.loads(run['taskEnvelopeJson'])
            required = envelope['submission']['requiredArtifacts']
            if not isinstance(required, list) or not required:
                raise ValueError('invalid-frozen-submission-contract')
            required = [x['name'] if isinstance(x, dict) else x for x in required]
            if not all(isinstance(x, str) and x for x in required):
                raise ValueError('invalid-frozen-submission-contract')
            if required_files is not None and required != required_files:
                raise ValueError('mixed-benchmark-submission-contracts')
            required_files = required
            manifest_cases.append(dict(id=row['id'], externalCaseId=task_id, input=row['input'],
                                       executionPayload=public, evaluationPayload=json.loads(run['privatePayloadJson'])))
        case = dict(id=row['id'], input=row['input'], taskId=task_id, datasetVersion=public.get('datasetVersion',''),
                    runId=run['id'], runState=run['status'], officialResultId=result['id'],
                    officialCompleted=result['status'] == 'done', summary=result['summary'], verdict=result['verdict'])
        if evaluation:
            case['evaluationId'] = evaluation['id']
        for key in ('primaryMetric', 'nativeMetrics'):
            if machine.get(key) is not None:
                case[key] = machine[key]
        if result['status'] == 'done' and result['score'] is not None:
            case['score'] = result['score']
        if public.get('metricDefinitions'):
            case['metricDefinitions'] = public['metricDefinitions']
        if run['failureCode'] or result['errorMessage']:
            case['failure'] = dict(code=run['failureCode'] or 'LEGACY_EVALUATION_FAILED',
                                   message=run['failureMessage'] or result['errorMessage'])
        clients.add(run['clientId'])
        cases.append(case)
    if not cases or len(clients) != 1:
        raise ValueError('empty-or-multi-device-history')
    key = hashlib.sha256(experiment_id.encode()).hexdigest()[:32]
    record = dict(id='bexp_' + key, name=head['name'], createdAt=iso_millis(head['createdAt']), state=head['status'],
                  runId='legacy-' + key, datasetId=head['datasetId'], datasetName=head['datasetName'],
                  clientId=clients.pop(), platform=config['platform'], agent=config['agent'], model=config.get('model',''),
                  timeoutSeconds=config['timeoutSeconds'], concurrency=config['executionConcurrency'], cases=cases)
    if source.get('benchmarkKey'):
        record['benchmarkKey'] = source['benchmarkKey']
    if generic:
        record['genericManifest'] = dict(id=head['datasetId'], name=head['datasetName'], revision='1',
                                         createdAt=record['createdAt'], adapterKey=adapter, evaluatorKey=adapter,
                                         requiredArtifacts=required_files, cases=manifest_cases)
    item = dict(kind='benchmarkHistory' if generic else 'harbor', owner=head['user'], legacyId=experiment_id, record=record,
                files=files, represented=represented)
    if frozen:
        item['sourceDatasetHash'] = frozen['datasetContentHash']
        if counts[1]:
            item['skippedCommentIds'] = [r[0] for r in db.execute(
                'SELECT id FROM ExperimentEvalComment WHERE experimentId=? ORDER BY id', (experiment_id,))]
    return item
