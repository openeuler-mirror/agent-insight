"""Native score-only history with an owned, identifiable execution for every case."""
import json
import math
import uuid


def score_histories(db, iso_millis):
    for head in db.execute("""SELECT e.* FROM Experiment e WHERE e.deletedAt IS NULL AND e.scope IN ('','skill-workbench')
            AND NOT EXISTS (SELECT 1 FROM BenchmarkExperimentBinding b WHERE b.experimentId=e.id) ORDER BY e.id"""):
        try:
            if head['scope'] == 'skill-workbench':
                raise ValueError('native-skill-workbench-history-not-mapped')
            config = json.loads(head['configSnapshotJson'])
            if config['traceSource'] != 'existing':
                exists = db.execute('SELECT 1 FROM AgentEvalDataset WHERE id=?', (config.get('datasetId'),)).fetchone()
                raise ValueError('native-execution-plan-not-reconstructed' if exists else 'original-execution-dataset-missing')
            if (head['status'] != 'done' or head['type'] != 'single' or config['watchMode']
                    or config.get('datasetId') or head['watchMode'] or len(head['name']) > 100):
                raise ValueError('unsupported-score-only-plan')
            if db.execute('SELECT 1 FROM ExperimentEvalComment WHERE experimentId=?', (head['id'],)).fetchone():
                raise ValueError('comment-mapping-required')
            expected = config['evaluatorIds']
            if not expected or len(set(expected)) != len(expected) or json.loads(head['evaluatorIdsJson']) != expected:
                raise ValueError('score-only-evaluators-differ')
            if len(expected) > 3:
                raise ValueError('original-evaluator-count-exceeds-native-limit-of-three')
            cards = config.get('customEvaluatorSnapshots', {}).get('cards', {})
            # Same unversioned custom evaluator convention as the platform's legacy Harbor importer.
            if any(not key.startswith('custom-') or cards.get(key, {}).get('scoreRange') != '0-100' for key in expected):
                raise ValueError('score-only-evaluator-range-not-frozen')
            refs = [dict(key=key, version='legacy') for key in expected]
            cases, results, execution_ids = [], [], set()
            represented = {'ExperimentCase': [], 'ExperimentEvalResult': [], 'BenchmarkCaseRun': []}
            for case in db.execute("""SELECT c.*, x.user executionOwner FROM ExperimentCase c LEFT JOIN Execution x
                    ON x.id=c.executionId WHERE c.experimentId=? ORDER BY c.id""", (head['id'],)):
                if (case['deletedAt'] is not None or head['user'] != case['executionOwner'] or not case['executionId']
                        or not all(isinstance(case[k], str) for k in ('input','actualOutput','referenceOutput'))):
                    raise ValueError('score-only-case-evidence-missing')
                execution_ids.add(case['executionId'])
                cases.append(dict(id=case['id'], executionId=case['executionId'], input=case['input'],
                                  output=case['actualOutput'], reference=case['referenceOutput']))
                represented['ExperimentCase'].append(case['id'])
                slots = db.execute('SELECT * FROM ExperimentEvalResult WHERE experimentId=? AND caseId=? ORDER BY evaluatorId',
                                   (head['id'], case['id'])).fetchall()
                if sorted(expected) != [s['evaluatorId'] for s in slots]:
                    raise ValueError('incomplete-score-only-evaluator-results')
                for slot in slots:
                    score = slot['score']
                    if (slot['status'] != 'done' or slot['humanScore'] is not None or slot['humanReason'] or slot['humanBy']
                            or type(score) not in (int, float) or not math.isfinite(score) or not 0 <= score <= 100):
                        raise ValueError('unsupported-score-only-result')
                    evidence = {k: slot[k] for k in ('id','summary','verdict','createdAt','updatedAt','attempts','durationMs')}
                    for field in ('pointsJson','evidenceJson'):
                        evidence[field] = json.loads(slot[field]) if slot[field] else None
                    results.append(dict(caseId=case['id'], evaluator=dict(key=slot['evaluatorId'], version='legacy'),
                                        status='scored', score=score, minimum=0, maximum=100, evidence=evidence))
                    represented['ExperimentEvalResult'].append(slot['id'])
            if (not 0 < len(cases) <= 100 or len(cases) != len(execution_ids)
                    or sorted(execution_ids) != sorted(config['caseIds'])):
                raise ValueError('score-only-trace-selection-differs')
            yield dict(kind='scoreHistory', owner=head['user'], legacyId=head['id'], represented=represented,
                       id=str(uuid.uuid5(uuid.NAMESPACE_URL, 'witty:score-experiment:' + head['id'])),
                       jobId=str(uuid.uuid5(uuid.NAMESPACE_URL, 'witty:score-run:' + head['id'])),
                       createdAt=iso_millis(head['createdAt']), name=head['name'], evaluators=refs, cases=cases, results=results)
        except (TypeError, ValueError, KeyError, IndexError, AttributeError, OverflowError) as error:
            yield dict(kind='deferred', experiment=head['id'], adapterKey='score_only',
                       reason=str(error) if type(error) is ValueError else 'invalid-score-only-history')
