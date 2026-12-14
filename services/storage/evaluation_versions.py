import json
import re
import uuid
from pathlib import Path

from .contracts import identifier
from .control import Conflict
from .datasets import DatasetStore, DatasetNotFound
from .evaluator_assets import EvaluatorAssets, _runtime
from .iam import IAMStore, Forbidden
from .legacy_import_versions import business_key, seal_version
from .web_accounts import timestamp


class EvaluationVersions:
    def __init__(self, control):
        self.control = control
        self.iam = IAMStore(control)

    def content(self, row):
        self.control._verify_artifact(row['payload_hash'], row['payload_ref'])
        encoded = json.loads(Path(row['payload_ref']).read_text())['contentJson']
        return {'contentJson': encoded, 'content': json.loads(encoded)}

    def head(self, row, user):
        return dict(id=row['id'], user=user, kind=row['kind'], businessId=row['business_id'], revision=row['revision'],
                    archived=bool(row['archived']), publishedVersion=row['published_version'],
                    createdAt=timestamp(row['created_ms']), updatedAt=timestamp(row['updated_ms']))

    def version(self, row, include_content=True):
        value = dict(id=row['id'], assetId=row['asset_id'], version=row['version'], contentHash=row['content_hash'],
                     source=row['source'], note=row['note'], createdAt=timestamp(row['created_ms']))
        if include_content:
            value.update(self.content(row))
        return value

    def draft(self, row):
        return dict(assetId=row['asset_id'], baseVersion=row['base_version'], revision=row['revision'],
                    updatedAt=timestamp(row['updated_ms']), **self.content(row)) if row else None

    def payload(self, encoded):
        if not isinstance(encoded, str) or not isinstance(json.loads(encoded), dict):
            raise ValueError('Version content must be an object')
        return self.control.persist_artifact({'contentJson': encoded})

    def publish(self, con, ws, head, spec, native, user):
        digest = spec['contentHash']
        if not re.fullmatch('[a-f0-9]{64}', digest) or len(spec.get('note', '')) > 2000:
            raise ValueError('Invalid asset version')
        now = self.control.clock()
        current = con.execute('SELECT * FROM evaluation_versions WHERE workspace_id=? AND asset_id=? AND version=?',
                              (ws, head['id'], head['published_version'])).fetchone()
        if current and current['content_hash'] == digest:
            return dict(head=self.head(head,user), version=self.version(current), created=False)
        if head['archived']:
            raise Conflict('Asset is archived')
        number = head['published_version'] + 1
        identity = str(uuid.uuid4())
        payload_hash, ref = self.payload(spec['contentJson'])
        if native is None:
            native=seal_version(self.control,con,ws,head,number,identity,spec['contentJson'],now)
        con.execute('INSERT INTO evaluation_versions(workspace_id,id,asset_id,version,content_hash,payload_hash,payload_ref,native_release_id,note,source,created_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                    (ws,identity,head['id'],number,digest,payload_hash,ref,native,spec.get('note',''),spec.get('source','manual'),now))
        con.execute('UPDATE evaluation_version_heads SET published_version=?,revision=revision+1,updated_ms=? WHERE workspace_id=? AND id=?',
                    (number,now,ws,head['id']))
        latest = con.execute('SELECT * FROM evaluation_versions WHERE workspace_id=? AND id=?',(ws,identity)).fetchone()
        head = con.execute('SELECT * FROM evaluation_version_heads WHERE workspace_id=? AND id=?',(ws,head['id'])).fetchone()
        return dict(head=self.head(head,user), version=self.version(latest), created=True)

    def dispatch(self, token, ws, body):
        kind = body.get('kind')
        action = body.get('action')
        key = identifier(body.get('businessId'))
        if kind not in {'agent','dataset','evaluator'} or action not in {'history','historical-content','resolve','view','ensure','draft-create','draft-save','draft-discard','publish'}:
            raise ValueError('Unsupported asset operation')
        user = identifier(body.get('user'))
        ds = DatasetStore(self.control)
        ev = EvaluatorAssets(self.control)
        scope = self.iam.scope(token)
        prepared = None
        if kind == 'dataset' and action == 'publish':
            record = body.get('dataset')
            if not isinstance(record,dict) or record.get('id') != key:
                raise ValueError('Dataset identity differs from publication')
            prepared = ds.prepare_for_save(token,ws,record)
        locks = [('evaluation',ws,scope.principal_id,kind,key)]
        if kind == 'dataset':
            locks.append(('dataset',ws,key))
        if kind == 'evaluator':
            from .evaluator_assets import _id
            locks.extend([('evaluator',ws,_id('evaluator-list',ws,scope.principal_id)),('asset',ws,ev._family(ws,scope.principal_id,key))])
        with self.control.transaction(*locks) as con:
            actor = self.iam._scope(con, token)
            self.iam._workspace(actor, ws, 'read')
            if actor.principal_id != scope.principal_id: raise Forbidden('Account changed')
            reading = action in {'history','historical-content','ensure','view','resolve'}
            if not reading: self.iam._workspace(actor,ws,'write')
            owner = actor.principal_id
            source = None
            native = None
            family = None
            inactive = False
            if kind == 'dataset':
                meta = con.execute('SELECT state FROM dataset_compat_heads WHERE workspace_id=? AND dataset_id=?',(ws,key)).fetchone()
                if meta:
                    source = ds._get_tx(con,token,ws,key,write=not reading,include_deleted=reading)
                    inactive = source['state'] != 'active'
                    family = source['asset_id']
                    owner = source['created_by']
                    native = source['release_id']
                    if not reading and (source['read_only'] or owner!=actor.principal_id):
                        raise Forbidden('Cannot modify this Dataset')
                    if action not in {'view','resolve'} and not inactive and body.get('sourceRelease') != native:
                        raise Conflict('Dataset release changed')
                elif action not in {'view','resolve'}: raise DatasetNotFound('Dataset unavailable')
            elif kind=='evaluator' and key.startswith('custom-'):
                family = ev._family(ws,owner,key)
                alias = ev._alias(con,ws,family)
                if alias:
                    self.iam._authorize(con,token,ws,'read' if reading else 'write','asset',family)
                    native = alias['release_id']
                _,list_id,list_head = ev._head(con,token,ws)
                members = ev._snapshot(list_id,list_head)['releases']
                inactive = not any(row['evaluator_id']==key for row in members)
                if not reading and inactive:raise Conflict('Evaluator unavailable')
                if action not in {'view','resolve'} and not inactive and (not native or body.get('sourceRelease')!=native):
                    raise Conflict('Evaluator release changed')
            lookup = business_key(owner,kind,key)
            head = con.execute('SELECT * FROM evaluation_version_heads WHERE workspace_id=? AND business_key=?',(ws,lookup)).fetchone()
            if family and reading and action in {'history','historical-content','ensure'}:
                releases = con.execute('SELECT r.* FROM asset_releases r JOIN asset_release_seals s ON s.workspace_id=r.workspace_id AND s.release_id=r.release_id WHERE r.workspace_id=? AND r.asset_id=?',(ws,family)).fetchall()
                releases = sorted((row for row in releases if row['version_label'].isdigit()),key=lambda row:int(row['version_label']))
                indexed = set()
                if head:
                    indexed = {row[0] for row in con.execute('SELECT native_release_id FROM evaluation_versions WHERE workspace_id=? AND asset_id=?',(ws,head['id'])).fetchall()}
                last = max((int(row['version_label']) for row in releases if row['release_id'] in indexed),default=0)
                if action == 'history':
                    return [row['release_id'] for row in releases if int(row['version_label'])>last]
                chosen = body.get('historicalRelease')
                if chosen is not None:
                    prior = next((row for row in releases if row['release_id']==chosen),None)
                    if prior is None:raise DatasetNotFound('Sealed asset release unavailable')
                    if action == 'historical-content':
                        if kind=='evaluator':return ev._load(prior['content_hash'],prior['manifest_ref'])['card']
                        return ds._envelope({'hash':prior['content_hash'],'ref':prior['manifest_ref']},ds._meta(source,ds._owner(con,ws,family)))['dataset']
                    if int(prior['version_label'])<=last:return self.head(head,user)
                    native = chosen
            if action in {'history','historical-content'}:raise DatasetNotFound('Asset history unavailable')
            if not head:
                if action not in {'ensure','publish'} or not body.get('version'):raise DatasetNotFound('Asset version unavailable')
                now = self.control.clock()
                con.execute('INSERT INTO evaluation_version_heads VALUES(?,?,?,?,?,?,0,0,0,?,?)',(ws,str(uuid.uuid4()),owner,lookup,key,kind,now,now))
                head = con.execute('SELECT * FROM evaluation_version_heads WHERE workspace_id=? AND business_key=?',(ws,lookup)).fetchone()
            if family and action=='view' and bool(head['archived'])!=inactive:
                con.execute('UPDATE evaluation_version_heads SET archived=? WHERE workspace_id=? AND id=?',(int(inactive),ws,head['id']))
                head = con.execute('SELECT * FROM evaluation_version_heads WHERE workspace_id=? AND id=?',(ws,head['id'])).fetchone()
            if family and action=='ensure' and head['archived'] and not inactive:
                con.execute('UPDATE evaluation_version_heads SET archived=0 WHERE workspace_id=? AND id=?',(ws,head['id']))
                head = con.execute('SELECT * FROM evaluation_version_heads WHERE workspace_id=? AND id=?',(ws,head['id'])).fetchone()
            asset = head['id']
            draft = con.execute('SELECT * FROM evaluation_version_drafts WHERE workspace_id=? AND asset_id=?',(ws,asset)).fetchone()
            if action == 'ensure':
                if head['archived'] or (kind=='agent' and head['published_version']):
                    return self.head(head,user)
                return self.publish(con,ws,head,body['version'],native,user)
            if action == 'resolve':
                selected=con.execute('SELECT * FROM evaluation_versions WHERE workspace_id=? AND asset_id=? AND id=?',(ws,asset,body.get('versionId'))).fetchone()
                if not selected:raise DatasetNotFound('Asset version unavailable')
                release=con.execute('SELECT * FROM asset_releases WHERE workspace_id=? AND release_id=?',(ws,selected['native_release_id'])).fetchone()
                if not release:raise Conflict('Version has no sealed release')
                self.iam._authorize(con,token,ws,'read','asset',release['asset_id'])
                result={'release_id':release['release_id'],'content_hash':release['content_hash'],'asset_id':release['asset_id'],'versionHash':selected['content_hash']}
                if kind=='evaluator':
                    card=ev._load(release['content_hash'],release['manifest_ref'])
                    if card.get('evaluator_id')!=key:raise Conflict('Evaluator identity differs')
                    result.update(card=card['card'],evaluator_id=key,origin='user')
                return result
            if action == 'view':
                rows = con.execute('SELECT * FROM evaluation_versions WHERE workspace_id=? AND asset_id=? ORDER BY version DESC',(ws,asset)).fetchall()
                choice = body.get('versionId')
                selected = next((row for row in rows if row['id']==choice),None) if choice else next(iter(rows),None)
                if choice and not selected: raise DatasetNotFound('Unknown asset version')
                return dict(head=self.head(head,user), versions=[self.version(row,False) for row in rows],
                            selectedVersion=self.version(selected) if selected else None,
                            draft=self.draft(draft) if owner==actor.principal_id else None,
                            readOnly=bool(head['archived'] or owner!=actor.principal_id or (kind=='dataset' and (not source or source['read_only'])) or (kind=='evaluator' and not key.startswith('custom-'))))
            if head['archived']:raise Conflict('Asset is archived')
            now = self.control.clock()
            if action.startswith('draft-') and kind!='dataset':raise ValueError('Only datasets have editable drafts')
            if action == 'draft-create':
                if not draft:
                    base = con.execute('SELECT * FROM evaluation_versions WHERE workspace_id=? AND asset_id=? AND version=?',(ws,asset,head['published_version'])).fetchone()
                    if not base:raise Conflict('Dataset has no published version')
                    con.execute('INSERT INTO evaluation_version_drafts VALUES(?,?,?,1,?,?,?)',(ws,asset,base['version'],base['payload_hash'],base['payload_ref'],now))
                    draft = con.execute('SELECT * FROM evaluation_version_drafts WHERE workspace_id=? AND asset_id=?',(ws,asset)).fetchone()
                return {'draft':self.draft(draft)}
            if kind=='dataset':
                if not draft or draft['revision'] != body.get('revision'):raise Conflict('Dataset draft changed')
                if action=='draft-save':
                    digest,ref=self.payload(body['contentJson'])
                    con.execute('UPDATE evaluation_version_drafts SET revision=revision+1,payload_hash=?,payload_ref=?,updated_ms=? WHERE workspace_id=? AND asset_id=?',(digest,ref,now,ws,asset))
                    return {'draft':self.draft(con.execute('SELECT * FROM evaluation_version_drafts WHERE workspace_id=? AND asset_id=?',(ws,asset)).fetchone())}
                con.execute('DELETE FROM evaluation_version_drafts WHERE workspace_id=? AND asset_id=?',(ws,asset))
                if action=='draft-discard':return {'discarded':True}
                if draft['base_version']!=head['published_version'] or self.content(draft)['contentJson']!=body['version']['contentJson']:raise Conflict('Published Dataset or draft changed')
                saved=ds._save_tx(con,token,ws,prepared,operation_key=str(uuid.uuid4()),expected_revision=source['revision'])
                native=saved['release_id']
            if kind=='evaluator':
                if not key.startswith('custom-'):raise Forbidden('Preset evaluator is read only')
                if head['published_version']!=body.get('baseVersion') or head['revision']!=body.get('revision'):
                    raise Conflict('Evaluator publication changed')
                _,list_id,prior=ev._head(con,token,ws,True)
                snapshot=ev._snapshot(list_id,prior)
                card=body['card']
                if snapshot['etag']!=body.get('listEtag') or card.get('id')!=key or not any(c['id']==key for c in snapshot['evaluators']):
                    raise Conflict('Evaluator list changed')
                artifact=ev._persist({'format':'agent-insight.evaluator-definition','version':1,'evaluator_id':key,'card':{**_runtime(card),'source':'custom'}})
                native,_=ev._publish(con,actor,token,ws,family,alias,artifact,now)
                members=[{**m,'release_id':native,'content_hash':artifact[0]} if m['evaluator_id']==key else m for m in snapshot['releases']]
                cards=[card if c['id']==key else c for c in snapshot['evaluators']]
                root=ev._persist({'format':'agent-insight.evaluator-list','version':1,'evaluators':cards,'releases':members})
                ev._publish(con,actor,token,ws,list_id,prior,root,now)
            return self.publish(con,ws,head,body['version'],native,user)
