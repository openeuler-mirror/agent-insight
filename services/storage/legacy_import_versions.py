import json
import re

from .control import Conflict
from .legacy_import import _hash, _ms

VERSION_MODELS = frozenset({'EvaluationAssetHead', 'EvaluationAssetVersion', 'EvaluationAssetDraft'})


def business_key(principal, kind, business_id):
    return _hash([principal, kind, business_id])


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
            if not re.fullmatch('[a-f0-9]{64}', data.get('contentHash') or ''):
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
