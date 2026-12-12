"""Read owner-scoped skill and workspace history from an immutable Witty snapshot."""
from datetime import datetime, timezone
import json
from pathlib import Path, PurePosixPath
import re
import uuid


class Unsupported(ValueError):
    pass


def require(condition, reason='invalid-workspace-history'):
    if not condition:
        raise Unsupported(reason)


def identity(table, owner, value):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, json.dumps(['witty', table, owner, value], ensure_ascii=True)))


def timestamp(value):
    if type(value) is int:
        parsed = datetime.fromtimestamp(value / 1000, timezone.utc)
    else:
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
        require(parsed.tzinfo is not None)
    return parsed.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def relative_path(value):
    require(isinstance(value, str) and len(value) <= 512 and not re.search(r'[\\:\x00-\x1f\x7f]', value))
    require(all(part and not part.startswith('.') and part not in ('__proto__','constructor','prototype')
                for part in value.split('/')))
    return value


def text_file(value):
    require(isinstance(value, str) and '\0' not in value and len(value.encode()) <= 256 * 1024)
    return value


def workspace_files(raw, *, generator=False):
    files = {}
    for path, entry in json.loads(raw or '{}').items():
        key = relative_path(path.removeprefix('/workspace/'))
        require(key not in files)
        if generator:
            body = entry['content']
            if isinstance(body, list):
                require(all(isinstance(line, str) for line in body))
                body = '\n'.join(body)
            files[key] = dict(content=text_file(body), createdAt=timestamp(entry['created_at']),
                              modifiedAt=timestamp(entry['modified_at']))
        else:
            files[key] = text_file(entry)
    require(len(files) <= 128 and sum(len((v['content'] if generator else v).encode()) for v in files.values()) <= 1024 * 1024)
    require(not any(str(parent) in files for path in files for parent in PurePosixPath(path).parents))
    return files


def private_skill(db, row, asset_dir, represented, notes):
    versions = db.execute('SELECT * FROM SkillVersion WHERE skillId=? ORDER BY version', (row['id'],)).fetchall()
    require(row['visibility'] == 'private' and versions, 'unsupported-skill-catalog-history')
    require(row['isUploaded'] in (0, 1) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}', row['id']))
    numbers = [v['version'] for v in versions]
    shift = int(numbers[0] == 0)
    require(len(set(numbers)) == len(numbers) and all(type(n) is int and 0 < n + shift <= 2147483647 for n in numbers)
            and row['activeVersion'] in numbers)
    output = []
    for v in versions:
        require(v['verificationStatus'] == 'not_required' and not any(v[k] for k in
                ('verificationMode','verifiedAt','verifiedBy','verificationNote','enterpriseSkillId')), 'unsupported-skill-verification')
        names = json.loads(v['files'])
        require(isinstance(names,list) and 0 < len(names) <= 128 and 'SKILL.md' in names and len(set(names)) == len(names))
        folder = f"data/storage/skills/{row['id']}/v{v['version']}"
        require(v['assetPath'] == folder and asset_dir is not None, 'skill-version-source-files-required')
        base = Path(asset_dir).resolve(strict=True)
        files = {}
        for name in names:
            path = base / folder / relative_path(name)
            require(path.resolve() == path and base in path.parents and path.is_file(), 'skill-version-source-files-required')
            require(path.stat().st_size <= 256 * 1024)
            files[name] = text_file(path.read_bytes().decode('utf-8'))
        require(files['SKILL.md'] == v['content'], 'skill-version-main-content-mismatch')
        output.append(dict(version=v['version'] + shift, files=files, changeLog=v['changeLog'], createdAt=timestamp(v['createdAt'])))
    represented['SkillVersion'] = [v['id'] for v in versions]
    notes['skillOriginFromUploadFlag'] = 'uploaded' if row['isUploaded'] else 'generated'
    notes['unmappedSkillFields'] = [k for k in ('author', 'tags') if row[k] and row[k] != '[]']
    if any(v['semanticVersion'] for v in versions):
        notes['unmappedSkillFields'].append('SkillVersion.semanticVersion')
    notes['versions'] = [dict(source=n, target=n+shift) for n in numbers]
    return dict(id=identity('Skill',row['user'],row['id']), name=row['name'], description=row['description'] or '',
                category=row['category'] or '', enabled=bool(row['isUploaded']), activeVersion=row['activeVersion']+shift,
                createdAt=timestamp(row['createdAt']), updatedAt=timestamp(row['updatedAt']), versions=output)


def messages(db, table, row, represented, notes):
    result, blocks = [], []
    for m in db.execute(f'SELECT * FROM {table} WHERE sessionId=? ORDER BY createdAt,rowid', (row['id'],)):
        require(m['role'] in ('user','agent') and isinstance(m['content'],str) and len(m['content'].encode()) <= 512*1024)
        extra = json.loads(m['blocks'] or '[]')
        require(isinstance(extra,list))
        if extra:
            blocks.append(dict(messageId=m['id'], count=len(extra)))
        result.append(dict(id=m['id'],role=m['role'],content=m['content']))
    require(len(result)<=128 and sum(len(m['content'].encode()) for m in result)<=512*1024)
    represented[table] = [m['id'] for m in result]
    if result:
        notes['unmappedMessageFields'] = ['createdAt']
    if blocks:
        notes['unmappedMessageBlocks'] = blocks
    return result


def skill_base(db, row, version):
    base = db.execute('SELECT s.id,s.name,s.user,min(v.version) firstVersion FROM Skill s JOIN SkillVersion v ON v.skillId=s.id '
                      'WHERE s.user=? AND s.name=? AND s.visibility=? GROUP BY s.id,s.name,s.user',
                      (row['user'],row['skillName'],'private')).fetchall()
    require(len(base)==1 and type(version) is int and db.execute('SELECT 1 FROM SkillVersion WHERE skillId=? AND version=?',
            (base[0]['id'],version)).fetchone(), 'workspace-skill-version-not-identified')
    return dict(id=identity('Skill',row['user'],base[0]['id']), name=row['skillName'],
                version=version+int(base[0]['firstVersion']==0))


def optimization_plan(db, row, represented, notes, omissions):
    plans = db.execute('SELECT * FROM SkillOptPlan WHERE sessionId=? ORDER BY createdAt,id', (row['id'],)).fetchall()
    if not plans:
        return None
    by_plan = {plan['id']: db.execute('SELECT * FROM SkillOptPlanItem WHERE planId=? ORDER BY rank,id',
                                      (plan['id'],)).fetchall() for plan in plans}
    try:
        require(len(plans) == 1, 'multiple-optimization-plans')
        plan = plans[0]
        require(plan['status'] == 'applied', 'optimization-plan-status-not-representable')
        skill = db.execute("SELECT id FROM Skill WHERE user=? AND name=? AND visibility='private'",
                           (row['user'], row['skillName'])).fetchone()
        require(skill and plan['skillId'] == skill[0] and plan['baseVersion'] == row['baseVersion'],
                'workspace-skill-version-not-identified')
        items = []
        session_uuid = identity('SkillOptSession', row['user'], row['id'])
        for entry in by_plan[plan['id']]:
            require(entry['route'] in ('core', 'reference', 'backlog')
                    and entry['status'] in ('pending', 'dismissed', 'deferred', 'applied')
                    and type(entry['rank']) is int and isinstance(entry['title'], str),
                    'optimization-plan-item-not-representable')
            item_uuid = identity('SkillOptPlanItem', row['user'], entry['id'])
            fields = {k: entry[k] for k in ('rank', 'title', 'route', 'status', 'rationale', 'targetFile')}
            items.append(dict(id=f'skill-opt-item-{session_uuid}-{item_uuid}', **fields))
        require(len({x['rank'] for x in items}) == len(items), 'optimization-plan-item-not-representable')
    except Unsupported as exc:
        notes['unmappedPlans'] = [dict(id=p['id'], status=p['status']) for p in plans]
        omissions[str(exc)] = dict(SkillOptPlan=list(by_plan), SkillOptPlanItem=[
            entry['id'] for entries in by_plan.values() for entry in entries])
        return None
    represented.update(SkillOptPlan=[plan['id']], SkillOptPlanItem=[x['id'] for x in by_plan[plan['id']]])
    notes['planProjection'] = 'rank, title, route, status, rationale, targetFile'
    return dict(id='skill-opt-plan-' + identity('SkillOptPlan', row['user'], plan['id']), status='applied', items=items)


def session_payload(db, table, row, represented, notes, omissions):
    prefixes={'PlaygroundSession':'skill-generator-', 'SkillOptSession':'skill-opt-session-', 'SkillWorkbenchSession':'wb-native-session-'}
    out=dict(id=prefixes[table]+identity(table,row['user'],row['id']),title=row['title'],updatedAt=timestamp(row['updatedAt']))
    require(isinstance(row['title'],str) and 0<len(row['title'])<=120)
    notes['unmappedSessionFields'] = ['createdAt']
    if table in ('PlaygroundSession', 'SkillOptSession'):
        notes['unmappedSessionFields'].extend(k for k in ('opencodeSessionId', 'agentName', 'agentTraceSkill') if row[k])
    if table=='PlaygroundSession':
        out.update(files=workspace_files(row['files'],generator=True), messages=messages(db,'PlaygroundMessage',row,represented,notes))
        return out
    if table=='SkillOptSession':
        out.update(base=skill_base(db,row,row['baseVersion']),messages=messages(db,'SkillOptMessage',row,represented,notes))
        # Old private scratch files are distinct from a native optimization iteration.
        scratch = json.loads(row['files'] or '{}')
        if scratch:
            notes['unmappedOptimizationScratchFiles'] = len(scratch)
        plan = optimization_plan(db, row, represented, notes, omissions)
        if plan is not None:
            out['plan'] = plan
        return out
    require(row['stage'] in ('ready','empty') and row['activeView'] in ('detail','evaluation','experiment','optimization')
            and row['source'] in (None,'management','uploaded','generated'),'workbench-stage-not-representable')
    out.update(stage=row['stage'],activeView=row['activeView'],source=row['source'],files=workspace_files(row['filesJson']))
    if row['skillName'] is not None or row['workVersion'] is not None:
        out['base']=skill_base(db,row,row['workVersion'])
    for key, target in [('generatorSessionId','PlaygroundSession'),('optSessionId','SkillOptSession')]:
        if row[key]:
            require(db.execute(f'SELECT 1 FROM {target} WHERE id=? AND user=?',(row[key],row['user'])).fetchone(),
                    'workspace-session-link-unverified')
            out[key]=prefixes[target]+identity(target,row['user'],row[key])
    return out


def workspace_records(db, asset_dir):
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    for table in ('Skill','PlaygroundSession','SkillOptSession','SkillWorkbenchSession'):
        required={'Skill':{'SkillVersion'},'PlaygroundSession':{'PlaygroundMessage'},
                  'SkillOptSession':{'Skill','SkillVersion','SkillOptMessage','SkillOptPlan','SkillOptPlanItem'},
                  'SkillWorkbenchSession':{'Skill','SkillVersion','SkillOptSession','PlaygroundSession'}}[table]
        if table not in tables or not required.issubset(tables):
            continue
        children = {'Skill': ('SkillVersion', 'skillId'), 'PlaygroundSession': ('PlaygroundMessage', 'sessionId'),
                    'SkillOptSession': ('SkillOptMessage', 'sessionId')}
        for row in db.execute(f'SELECT * FROM {table} ORDER BY id'):
            key=table+'/'+row['id']
            represented={table:[row['id']]}
            notes, omissions = {}, {}
            try:
                value=private_skill(db,row,asset_dir,represented,notes) if table=='Skill' else session_payload(db,table,row,represented,notes,omissions)
                yield dict(kind='workspaceRecord',legacyId=key,owner=row['user'],table=table,value=value,
                           represented=represented,workspaceDetails=notes,workspaceOmissions=omissions)
            except (ValueError,TypeError,AttributeError,KeyError,IndexError,OSError,OverflowError) as err:
                if table in children:
                    child, parent_column = children[table]
                    represented[child] = [r[0] for r in db.execute(
                        f'SELECT id FROM {child} WHERE {parent_column}=?', (row['id'],))]
                if table == 'SkillOptSession':
                    represented['SkillOptPlan'] = [r[0] for r in db.execute(
                        'SELECT id FROM SkillOptPlan WHERE sessionId=?', (row['id'],))]
                    represented['SkillOptPlanItem'] = [r[0] for r in db.execute(
                        'SELECT i.id FROM SkillOptPlanItem i JOIN SkillOptPlan p ON i.planId=p.id WHERE p.sessionId=?',
                        (row['id'],))]
                yield dict(kind='deferred',workspaceRecord=key,represented=represented,
                           reason=str(err) if isinstance(err,Unsupported) else 'invalid-workspace-history')
