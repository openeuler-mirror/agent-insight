"""Convert completed, owner-matched execution diagnosis reports to the Web report contract."""
import json
import uuid


def columns(row, strings='', integers='', booleans=''):
    out = {}
    for names, t in ((strings, str), (integers, int), (booleans, bool)):
        for key in names.split():
            if type(row.get(key)) is not t:
                raise ValueError('invalid-debug-report-field')
            out[key] = row[key]
    if 'severity' in out and out['severity'] not in ('low', 'medium', 'high'):
        raise ValueError('unknown-debug-severity')
    return out


def diagnosis_records(db, selected):
    for row in db.execute("""SELECT r.*,e.user AS executionOwner FROM AgentDebugReport r
                          LEFT JOIN Execution e ON e.id=r.executionId ORDER BY r.id"""):
        subject = row['executionId']
        if selected is not None and subject not in selected:
            continue
        try:
            if row['user'] != row['executionOwner']:
                raise ValueError('debug-execution-owner-mismatch')
            if row['status'] != 'done' or not row['reportJson']:
                raise ValueError('no-completed-debug-report')
            old = json.loads(row['reportJson'])
            report = columns(old, 'executionId generatedAt interactionHash')
            if report['executionId'] != subject:
                raise ValueError('debug-execution-id-mismatch')
            if isinstance(old.get('modelLabel'), str):
                report['modelLabel'] = old['modelLabel']
            report['rootCause'] = None if old['rootCause'] is None else columns(old['rootCause'],
                'criticalModule criticalErrorType summary evidence correctionGuidance')
            report['stats'] = columns(old['stats'], integers='stepCount candidateWindowCount issueCount llmCallCount durationMs')
            report['issues'] = [columns(v, 'id module errorType severity evidence reasoning', 'step') for v in old['issues']]
            report['findings'] = [columns(v, 'id severity summary evidence correctionGuidance') for v in old['findings']]
            report['detectorFindings'] = []
            for v in old.get('detectorFindings', []):
                evidence = v.get('evidence')
                if not isinstance(evidence, str):
                    evidence = '\n'.join(v.get('facts', []))
                report['detectorFindings'].append(columns({**v, 'evidence': evidence}, 'id severity summary evidence correctionGuidance'))
            for key, strings, integers, booleans in (
                    ('phase1Grid', 'module errorType evidence reasoning', 'step', 'errorDetected'),
                    ('stepRecords', 'title inputContext agentOutput environmentResponse', 'step', '')):
                if key in old:
                    report[key] = [columns(v, strings, integers, booleans) for v in old[key]]
            yield dict(kind='debugReport', legacyId=row['id'], owner=row['user'], report=report, original=old,
                       jobId='diagnostic-job-' + str(uuid.uuid5(uuid.NAMESPACE_URL, 'witty:debug:' + row['id'])))
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            reason = str(exc) if type(exc) is ValueError else 'invalid-legacy-debug-report'
            yield dict(kind='deferred', debugReport=row['id'], reason=reason)


def match_records(db, selected, iso_millis):
    for row in db.execute("""SELECT m.*, e.user AS executionOwner,
                          count(*) OVER (PARTITION BY m.user,m.executionId) AS versions
                          FROM ExecutionMatch m LEFT JOIN Execution e ON e.id=m.executionId ORDER BY m.id"""):
        subject = row['executionId']
        if selected is not None and subject not in selected:
            continue
        try:
            if row['user'] != row['executionOwner'] or row['versions'] != 1 or row['mode'] not in ('dynamic', 'compare'):
                raise ValueError('ambiguous-or-unowned-execution-match')
            match = json.loads(row['matchJson'])
            if not isinstance(match, dict) or not isinstance(row['interactionCount'], int):
                raise ValueError('invalid-execution-match')
            result = dict(analyzed=True, mode=row['mode'], interactionCount=row['interactionCount'], match=match,
                          matchedAt=iso_millis(row['matchedAt']))
            for key in ('analysisText', 'extractedSteps', 'staticMermaid', 'dynamicMermaid'):
                if isinstance(row[key], str):
                    result[key] = row[key]
            yield dict(kind='executionMatch', legacyId=row['id'], subject=subject, owner=row['user'], result=result)
        except (ValueError, TypeError, OverflowError) as exc:
            yield dict(kind='deferred', executionMatch=row['id'], reason='invalid-or-ambiguous-execution-match')
