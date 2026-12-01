import hashlib
import json
import re
import uuid

from .control import Conflict
from .legacy_import import _hash, _ms

VERSION_MODELS = frozenset({'EvaluationAssetHead', 'EvaluationAssetVersion', 'EvaluationAssetDraft'})


def historical_content_hash(kind, encoded):
    # The source contentJson already uses ECMAScript number spelling. Keep it when removing transient fields.
    class NumberToken(str):
        pass
    def canonical(value):
        if isinstance(value, NumberToken): return str(value)
        if isinstance(value, list): return '['+','.join(canonical(i) for i in value)+']'
        if isinstance(value, dict):
            keys=sorted(value,key=lambda key:key.encode('utf-16-be','surrogatepass'))
            return '{'+','.join(canonical(key)+':'+canonical(value[key]) for key in keys)+'}'
        return json.dumps(value,ensure_ascii=False,allow_nan=False,separators=(',',':'))
    value=json.loads(encoded,parse_int=NumberToken,parse_float=NumberToken)
    for key in ('createdAt','updatedAt','lastSeenAt','startedAt','finishedAt','generationStatus','generationProgress','progress','runtimeStatus','runStatus'):
        value.pop(key,None)
    if kind=='agent':value.pop('status',None)
    if kind=='dataset' and isinstance(value.get('cases'),list):
        for case in value['cases']:
            if not isinstance(case,dict):continue
            for key in ('rootCauses','rootCauseMeta','createdAt','updatedAt'):case.pop(key,None)
            if isinstance(case.get('traceSource'),dict):case['traceSource'].pop('capturedAt',None)
    text=canonical(value)
    text=re.sub(r'[\ud800-\udfff]',lambda m:'\\u%04x'%ord(m[0]),text)
    return hashlib.sha256(text.encode()).hexdigest()


def business_key(principal, kind, business_id):
    return _hash([principal, kind, business_id])


def seal_version(control, con, ws, head, number, identity, encoded, now):
    from .iam import IAMStore
    from .datasets import DatasetStore
    from .evaluator_assets import EvaluatorAssets, _runtime
    native_id = str(uuid.uuid5(uuid.NAMESPACE_URL, business_key(ws, 'evaluation-version', head['id'])))
    release_id = str(uuid.uuid5(uuid.NAMESPACE_URL, business_key(ws, 'evaluation-seal', identity)))
    if not con.execute('SELECT 1 FROM asset_identities WHERE workspace_id=? AND asset_id=?',(ws,native_id)).fetchone():
        con.execute('INSERT INTO asset_identities(workspace_id,asset_id,kind,name,created_at_ms,updated_at_ms) VALUES(?,?,?,?,?,?)',
                    (ws,native_id,head['kind'],'version:'+native_id,now,now))
        IAMStore(control)._record_resource(con,ws,'asset',native_id,head['owner_principal_id'],'private',invalidate_policy=False)
    content=json.loads(encoded)
    if head['kind']=='dataset':
        store=DatasetStore(control)
        if content.get('id')!=head['business_id']:raise Conflict('Dataset version identity differs')
        prepared=store._prepare_record(content)
        store._artifacts_tx(con,ws,prepared['artifacts'])
        digest,ref=prepared['root']['hash'],prepared['root']['ref']
    elif head['kind']=='evaluator':
        if content.get('id')!=head['business_id']:raise Conflict('Evaluator version identity differs')
        digest,ref=EvaluatorAssets(control)._persist({'format':'agent-insight.evaluator-definition','version':1,
            'evaluator_id':head['business_id'],'card':_runtime(content)})
    else:
        digest,ref=control.persist_artifact({'contentJson':encoded})
    con.execute('INSERT INTO asset_releases(workspace_id,release_id,asset_id,version_label,content_hash,manifest_ref,schema_version,publisher_id,created_at_ms) VALUES(?,?,?,?,?,?,1,?,?)',
                (ws,release_id,native_id,str(number),digest,ref,head['owner_principal_id'],now))
    con.execute('INSERT INTO asset_release_seals VALUES(?,?,?,0,?)',(ws,release_id,native_id,now))
    return release_id


class VersionHistory:
    def __init__(self, importer):
        self.importer = importer

    def issues(self, row):
        data = row['data']
        model = row['model']
        if model == 'EvaluationAssetHead':
            published = data.get('publishedVersion')
            versions = self.importer.lookup_rows('EvaluationAssetVersion', ['assetId'], [data['id']])
            labels = sorted(item['data']['version'] for item in versions)
            if data.get('kind') not in {'agent', 'dataset', 'evaluator'} or labels != list(range(1, len(labels)+1)) or published != len(labels):
                return ['evaluation_version_chain_invalid']
            return []
        try:
            if not isinstance(json.loads(data['contentJson']), dict):
                return ['evaluation_version_content_invalid']
        except (ValueError, TypeError):
            return ['evaluation_version_content_invalid']
        heads = self.importer.lookup_rows('EvaluationAssetHead', ['id'], [data['assetId']])
        if len(heads) != 1:
            return ['evaluation_version_head_missing']
        if model == 'EvaluationAssetVersion':
            if historical_content_hash(heads[0]['data']['kind'],data['contentJson']) != data.get('contentHash'):
                return ['evaluation_version_hash_invalid']
        elif heads[0]['data']['kind'] != 'dataset' or len(self.importer.lookup_rows('EvaluationAssetVersion', ['assetId', 'version'], [data['assetId'], data['baseVersion']])) != 1:
            return ['evaluation_draft_base_missing']
        return []

    def values(self, row, ws, principal):
        d = row['data']
        if row['model'] == 'EvaluationAssetHead':
            return 'evaluation_version_heads', dict(workspace_id=ws, id=d['id'], owner_principal_id=principal,
                business_key=business_key(principal, d['kind'], d['businessId']), business_id=d['businessId'], kind=d['kind'],
                published_version=d['publishedVersion'], revision=d['revision'], archived=int(d['archived']),
                created_ms=_ms(d['createdAt']), updated_ms=_ms(d['updatedAt']))
        if row['model'] == 'EvaluationAssetVersion':
            return 'evaluation_versions', dict(workspace_id=ws, id=d['id'], asset_id=d['assetId'], version=d['version'],
                content_hash=d['contentHash'], note=d['note'], source=d['source'], created_ms=_ms(d['createdAt']))
        return 'evaluation_version_drafts', dict(workspace_id=ws, asset_id=d['assetId'], base_version=d['baseVersion'],
            revision=d['revision'], updated_ms=_ms(d['updatedAt']))

    def write(self, con, row, ws, principal):
        table, values = self.values(row, ws, principal)
        if 'contentJson' in row['data']:
            digest, ref = self.importer.control.persist_artifact({'contentJson': row['data']['contentJson']})
            values.update(payload_hash=digest, payload_ref=ref)
        if row['model']=='EvaluationAssetVersion':
            head=con.execute('SELECT * FROM evaluation_version_heads WHERE workspace_id=? AND id=?',(ws,values['asset_id'])).fetchone()
            values['native_release_id']=seal_version(self.importer.control,con,ws,head,values['version'],values['id'],row['data']['contentJson'],values['created_ms'])
        fields = ','.join(values)
        con.execute(f"INSERT INTO {table} ({fields}) VALUES ({','.join('?' for _ in values)})", tuple(values.values()))
        return {'domain': 'evaluation_versions'}

    def verify(self, con, row, ws, principal):
        table, values = self.values(row, ws, principal)
        column = 'id' if 'id' in values else 'asset_id'
        target = con.execute(f'SELECT * FROM {table} WHERE workspace_id=? AND {column}=?', (ws, values[column])).fetchone()
        if not target or any(target[k] != v for k, v in values.items()):
            raise Conflict('Historical evaluation version changed')
        if 'contentJson' in row['data']:
            from pathlib import Path
            self.importer.control._verify_artifact(target['payload_hash'], target['payload_ref'])
            if json.loads(Path(target['payload_ref']).read_text()) != {'contentJson': row['data']['contentJson']}:
                raise Conflict('Historical evaluation version content changed')
        return True
