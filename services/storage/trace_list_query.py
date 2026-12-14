"""Authorized batch snapshots and conservative Trace list query planning."""
import collections
import dataclasses
import json
import logging
import math
import time
import uuid
import threading
from pathlib import Path

from .collector_sources import NAMESPACE, CollectorSources, _source_state, check_receipts
from .observations import ObservationIngest
from .trace_refresh import SharedReads, measure, shared_reads

from .contracts import identifier, canonical_json, content_hash
from .control import Conflict
from .iam import Forbidden
from .read_transitions import TraceReadChanged


LOG = logging.getLogger(__name__)
BATCH_SIZE = 200
_execution_fields = SharedReads()


class UseCompatibility(Exception):
    pass


def agent_group_summary(groups):
    ranked = sorted(groups.items(), key=lambda item: (-item[1], *item[0]))
    return {'agentGroups': [
        {'agentName': agent, 'framework': framework, 'traces': count}
        for (agent, framework), count in ranked[:200]
    ]}


@dataclasses.dataclass
class ListPlan:
    mode: str
    page: int = 1
    size: int = 20
    direction: str = 'desc'
    filters: dict = dataclasses.field(default_factory=dict)
    facet: str = ''

    @classmethod
    def parse(cls, params, now):
        from .compatibility_list import _flag, _milliseconds
        allowed = {'user','workspace_id','paginated','databasePagination','page','pageSize','sort','dir','time','timeFrom','timeTo','status','anomaly','includeEvaluations','fields','includeTags','skipAutoEvalReady','collapseGoalPlusWorkers','ownership','listPart','framework','sourceKind','agentName','traceUser','tagIds','bizTag','includeSubagents','onlySubagents','summary','facet','column','kind'}
        if set(params) - allowed or params.get('sort','timestamp') != 'timestamp' or params.get('anomaly','all') not in ('all',''):
            raise UseCompatibility('complex_filter')
        mode = params.get('listPart')
        facet = params.get('facet')
        if facet == 'values' and params.get('column') in ('framework','sourceKind','user'):
            mode = 'facet'
        elif params.get('summary') == 'agents':
            mode = 'agents'
        elif params.get('summary') == 'agentGroups':
            mode = 'agentGroups'
        elif facet is not None or params.get('summary') is not None:
            raise UseCompatibility('unsupported_facet')
        elif mode not in ('records','stats') or not _flag(params.get('paginated')):
            raise UseCompatibility('unpaged_request')
        page, size = int(params.get('page',1)), int(params.get('pageSize',20))
        direction = params.get('dir','desc')
        if not 1 <= page <= 1000000 or not 1 <= size <= 100 or direction not in ('asc','desc'):
            raise ValueError('invalid existing pagination')
        filters = {k:params[k] for k in ('framework','sourceKind','agentName','ownership','status') if params.get(k)}
        if filters.get('status') in ('all',''):filters.pop('status',None)
        filters['subagents'] = 'only' if _flag(params.get('onlySubagents')) else 'all' if _flag(params.get('includeSubagents')) else 'main'
        windows = {'30m':1800000,'1h':3600000,'3h':10800000,'24h':86400000,'7d':604800000,'30d':2592000000}
        window = params.get('time','all')
        if window not in ('all','custom',*windows):raise ValueError('invalid time window')
        if window in windows:filters['from'] = now - windows[window]
        if params.get('timeFrom'):filters['from'] = _milliseconds(params['timeFrom'])
        if params.get('timeTo'):filters['to'] = _milliseconds(params['timeTo'])
        if any(not math.isfinite(filters[key]) for key in ('from','to') if key in filters):
            raise ValueError('invalid finite time boundary')
        if mode == 'facet':filters = {'subagents':'all'}
        return cls(mode,page,size,direction,filters,params.get('column',''))


# PostgreSQL row versions avoid repeatedly decoding large Collector histories.
# Cache only provenance needed for receipt checks, never grants or receipt states.
_states = collections.OrderedDict()
_state_lock = threading.Lock()


def collector_states(snapshot, con, group):
    ws = snapshot.workspace
    routes = snapshot.routes
    ids = [t for t in group if routes[t]['source_namespace']==NAMESPACE]
    if not ids:return
    control = snapshot.api.control
    keys = {}
    if getattr(control,'backend',None)=='postgresql' and not snapshot.enrich:
        marks = ','.join('?' for _ in ids)
        for row in con.execute('SELECT trace_id,xmin::text AS version,ctid::text AS pos FROM trace_annotations WHERE workspace_id=? AND trace_id IN ('+marks+')',(ws,*ids)):
            t = row['trace_id']
            key = (control,ws,t,row['version'],row['pos'],time.monotonic()//300)
            keys[t] = key
            snapshot.annotations[t] = (row['version'],row['pos'])
            with _state_lock:
                cached = _states.get(key)
            if cached and cached[0]==routes[t]:snapshot.collectors[t]=cached[1]
    missing = [t for t in ids if t not in snapshot.collectors]
    if missing:
        marks = ','.join('?' for _ in missing)
        annotations = {r['trace_id']:dict(r) for r in con.execute('SELECT * FROM trace_annotations WHERE workspace_id=? AND trace_id IN ('+marks+')',(ws,*missing))}
        for t in missing:
            state = _source_state(routes[t],annotations.get(t),routes[t]['owner_principal_id'])
            pending = state.get('pending')
            compact = {k:state.get(k) for k in ('pending','actor_id','snapshot_ref','execution_retired')}
            compact['operations'] = {pending:state.get('operations',{}).get(pending)} if pending else {}
            snapshot.collectors[t] = compact
            if t in keys:
                with _state_lock:
                    _states[keys[t]] = (routes[t],compact)
                    if len(_states)>4096:_states.popitem(last=False)
            else:snapshot.annotations[t]=annotations[t]
    batch_ids = list({ref['batch_id'] for t in ids for op in snapshot.collectors[t]['operations'].values()
                      if op and op['stage']=='committed' for ref in op['batch_refs']})
    batches = {}
    for i in range(0,len(batch_ids),BATCH_SIZE):
        chunk = batch_ids[i:i+BATCH_SIZE]
        marks = ','.join('?' for _ in chunk)
        for row in con.execute('SELECT batch_id,state,principal_id,packet_hash,trace_ids_json FROM ingest_batches WHERE workspace_id=? AND batch_id IN ('+marks+')',(ws,*chunk)):
            batches[row['batch_id']] = row
    sources = CollectorSources(control, snapshot.api.ingest or ObservationIngest(control, None))
    for t in ids:check_receipts(sources,con,ws,t,snapshot.collectors[t],batches)


class BatchSnapshot:
    def __init__(self, api, token, workspace, ids=None, *, enrich=False):
        self.api, self.token, self.workspace = api, token, workspace
        self.routes = {}
        self.collectors = {}
        self.projected = set()
        self.annotations = {}
        self.aliases = collections.defaultdict(list)
        self.heads = {}
        self.outcomes = {}
        self.links = collections.defaultdict(list)
        self.tags = collections.defaultdict(list)
        self.enrich = enrich
        self.pg_snapshot = None
        with api.control.read_transaction() as con:
            self.scope = api.iam._scope(con,token)
            self.grant = api.iam._workspace(self.scope,workspace,'read')
            access, values = api.queries._selection(con,self.scope,workspace)
            query = "SELECT t.*,a.owner_principal_id,p.normalized_login_name AS owner_login FROM trace_locators t JOIN iam_resource_access a ON a.workspace_id=t.workspace_id AND a.resource_kind='trace' AND a.resource_id=t.trace_id JOIN iam_principals p ON p.principal_id=a.owner_principal_id WHERE t.workspace_id=? AND t.state='active'" + access
            groups = [None] if ids is None else [list(ids)[i:i+BATCH_SIZE] for i in range(0,len(ids),BATCH_SIZE)]
            for group in groups:
                suffix = '' if group is None else ' AND t.trace_id IN ('+','.join('?' for _ in group)+')'
                for row in con.execute(query+suffix,tuple(values)+(tuple(group) if group is not None else ())):
                    self.routes[row['trace_id']] = dict(row)
            if ids is not None and set(ids) != set(self.routes):raise Forbidden('Trace access changed during batch read')
            if len(self.routes) > 100000:raise UseCompatibility('candidate_budget')
            if any(row['source_namespace'].startswith(('trace.bundle.','agent.record.')) for row in self.routes.values()):
                raise UseCompatibility('legacy_source')
            self._capture(con)
            if self.collectors and getattr(api.control,'backend',None)=='postgresql':
                self.pg_snapshot = con.execute('SELECT txid_current_snapshot()::text').fetchone()[0]

    def _capture(self, con):
        ws = self.workspace
        traces = list(self.routes)
        metadata = self.api.metadata
        counts = metadata._counts(con,self.scope,self.grant,ws) if self.enrich and metadata else {}
        for start in range(0,len(traces),BATCH_SIZE):
            group = traces[start:start+BATCH_SIZE]
            marks = ','.join('?' for _ in group)
            params = (ws,*group)
            for row in con.execute('SELECT * FROM deletion_requests WHERE workspace_id=? AND resource_kind=\'trace\' AND resource_id IN ('+marks+')',params):
                if str(row['incarnation']) == str(self.routes[row['resource_id']]['incarnation']):raise Conflict('Trace deletion barrier')
            collector_states(self,con,group)
            ordinary = [t for t in group if t not in self.collectors]
            if ordinary:
                placeholders = ','.join('?' for _ in ordinary)
                for row in con.execute('SELECT * FROM trace_annotations WHERE workspace_id=? AND trace_id IN ('+placeholders+')',(ws,*ordinary)):
                    self.annotations[row['trace_id']] = dict(row)
            for row in con.execute('SELECT * FROM trace_legacy_ids WHERE workspace_id=? AND trace_id IN ('+marks+') ORDER BY alias_kind,created_at_ms,alias_id',params):
                self.aliases[row['trace_id']].append(dict(row))
            for row in con.execute('SELECT * FROM trace_tag_links WHERE workspace_id=? AND trace_id IN ('+marks+') ORDER BY trace_id,tag_id',params):
                self.links[row['trace_id']].append(dict(row))
            for row in con.execute("SELECT trace_id,revision,source_revision,content_hash FROM obs_entity_heads WHERE workspace_id=? AND entity_kind='trace' AND trace_id=entity_id AND trace_id IN ("+marks+')',params):
                self.heads[row['trace_id']] = dict(row)
            identities = [str(uuid.uuid5(uuid.NAMESPACE_URL,canonical_json(['trace-outcome/v1',ws,self.routes[t]['owner_principal_id'],t,self.routes[t]['incarnation']]))) for t in group]
            for row in con.execute('SELECT * FROM experiment_heads WHERE workspace_id=? AND experiment_id IN ('+marks+')',(ws,*identities)):
                self.outcomes[row['experiment_id']] = dict(row)
            self.projected.update(t for t,k in zip(group,identities) if k in self.outcomes)
            if self.enrich and metadata:
                query = 'SELECT l.trace_id,t.*,p.normalized_login_name AS login_name FROM trace_tag_links l JOIN trace_tags t ON t.workspace_id=l.workspace_id AND t.tag_id=l.tag_id JOIN iam_principals p ON p.principal_id=t.owner_principal_id WHERE l.workspace_id=? AND l.trace_id IN ('+marks+') ORDER BY t.created_at_ms DESC,t.tag_id'
                for row in con.execute(query,params):self.tags[row['trace_id']].append(metadata._dto(row,counts.get(row['tag_id'],0)))
        if self.enrich:
            self.projected.update(t for t,row in self.annotations.items() if json.loads(row['extra_json']).get('outcome_reset') is not None)

    def recheck(self):
        # Identical MVCC visibility in two repeatable-read transactions means
        # every captured row is unchanged. Credentials can still expire.
        if self.pg_snapshot is not None:
            with self.api.control.read_transaction() as con:
                current_scope = self.api.iam._scope(con,self.token)
                self.api.iam._workspace(current_scope,self.workspace,'read')
                if current_scope.fingerprint != self.scope.fingerprint:
                    raise Forbidden('Authorization changed during batch read')
                if con.execute('SELECT txid_current_snapshot()::text').fetchone()[0]==self.pg_snapshot:
                    return
        try:current = BatchSnapshot(self.api,self.token,self.workspace,list(self.routes),enrich=bool(self.enrich and self.collectors))
        except UseCompatibility:raise Conflict('Trace source identity changed during batch read') from None
        if current.scope.fingerprint != self.scope.fingerprint:raise Forbidden('Authorization changed during batch read')
        if current.routes != self.routes or dict(current.aliases) != dict(self.aliases):raise Conflict('Trace identity changed during batch read')
        if current.annotations != self.annotations or current.heads != self.heads or current.outcomes != self.outcomes or dict(current.links) != dict(self.links):
            raise TraceReadChanged('Trace metadata changed during batch read')

    def select(self, params):
        selected = {t for t in self.routes if self.collectors.get(t,{}).get('execution_retired') is not True}
        if params.get('traceUser'):selected = {t for t in selected if self.routes[t]['owner_login'] == params['traceUser']}
        tags = set(filter(None,(params.get('tagIds') or params.get('bizTag') or '').split(',')))
        if tags:
            linked = {trace:{row['tag_id'] for row in links} for trace,links in self.links.items()}
            selected = {t for t in selected if tags <= linked.get(t,set())}
        return [dict(self.routes[t],_head_revision=self.heads.get(t,{}).get('revision')) for t in sorted(selected)]


def read_outcomes(api, token, workspace, traces):
    if not traces:
        return {}
    from .experiments import ExperimentStore
    from .trace_outcome import _lookup_tx
    store = ExperimentStore(api.control)
    with api.control.read_transaction() as con:
        return {t:_lookup_tx(store,con,token,workspace,{'trace_ref':t}) for t in sorted(traces)}


def optimized_read(api, token, workspace, params):
    from .compatibility_list import record_from_summary
    from .trace_metadata import TraceMetadata
    started = time.monotonic()
    facts = api.queries.facts
    if not getattr(api.queries,'optimize_lists',False) or not callable(getattr(facts,'query_trace_list',None)):
        return None
    try:
        if params.get('facet') == 'tags':
            return api.metadata.list_tags(token,workspace,params.get('kind')) if api.metadata else []
        plan = ListPlan.parse(params,api.control.clock())
        snapshot = BatchSnapshot(api,token,workspace)
        selected = snapshot.select({} if plan.mode=='facet' else params)
        ready = time.monotonic()
        measure(path='batch', mode=plan.mode, candidates=len(selected), snapshot_ms=round((ready-started)*1000))

        def load():
            return facts.query_trace_list(workspace,selected,plan)

        if snapshot.pg_snapshot and all(r['source_namespace']==NAMESPACE for r in selected):
            # Only share facts at the same MVCC version. Authorization, page
            # enrichment and the final snapshot check still run for each caller.
            key = (facts,workspace,snapshot.scope.principal_id,snapshot.scope.fingerprint,
                   snapshot.pg_snapshot,json.dumps([params,dataclasses.asdict(plan)],sort_keys=True,allow_nan=False))
            ttl = {'stats':5,'agents':30,'facet':30}.get(plan.mode,0)
            result = shared_reads.read(key,ttl,load)
        else:
            result = load()
        measure(facts_ms=round((time.monotonic()-ready)*1000))
        if plan.mode == 'records':
            rows = result['rows'][:plan.size]
            page = BatchSnapshot(api,token,workspace,[row['trace_id'] for row in rows],enrich=True)
            if page.scope.fingerprint != snapshot.scope.fingerprint:raise Forbidden('Authorization changed during pagination')
            ordinary = [r for t,r in page.routes.items() if t not in page.collectors]
            executions = facts.read_root_executions(workspace,ordinary) if api.analytics and ordinary else {}
            from .execution_metadata import select_execution
            from .trace_analytics import MAX_EXECUTION_SOURCE_BYTES, AnalyticsTooLarge
            budget = MAX_EXECUTION_SOURCE_BYTES
            ingest = api.ingest or ObservationIngest(api.control, None)
            artifact_start = time.monotonic()
            missing = set()
            for t,state in page.collectors.items():
                if not api.analytics:continue
                ref = state['snapshot_ref']
                if not ref:
                    missing.add(t)
                    continue
                budget -= Path(ref).stat().st_size
                if budget<0:raise AnalyticsTooLarge('Collector page exceeds source budget')
                # Revalidate the durable bytes even when the decoded projection is cached.
                api.control._verify_artifact(Path(ref).name, ref)
                key = (api.control, workspace, page.scope.principal_id, page.scope.fingerprint, t, ref)
                executions[t] = _execution_fields.read(
                    key, 30, lambda: select_execution(ingest._load(ref)['execution']))
            measure(artifact_ms=round((time.monotonic()-artifact_start)*1000), projected=len(page.projected))
            overrides = {}
            if missing:
                special,_ = api._records(token,workspace,sorted(missing))
                overrides = {r['_trace_id']:r for r in special}
                if set(overrides)!=missing:raise TraceReadChanged('Trace projection changed')
            projected = page.projected - missing
            outcomes = read_outcomes(api,token,workspace,projected)
            records = []
            for row in rows:
                trace = row['trace_id'];route = page.routes[trace]
                if row['trace_bucket'] != route['trace_bucket']:raise Forbidden('Trace bucket changed')
                if trace in page.collectors and (str(row.get('revision'))!=str(page.heads.get(trace,{}).get('revision')) or row.get('workspace_id')!=workspace or row.get('source_namespace')!=NAMESPACE or row.get('native_trace_id')!=route['native_trace_id']):
                    raise TraceReadChanged('Collector summary changed during pagination')
                aliases = {key:next((a['alias_id'] for a in page.aliases.get(trace,[]) if a['alias_kind']==kind),trace) for kind,key in [('task','task_id'),('execution','execution_id')]}
                properties = TraceMetadata._properties(page.annotations.get(trace),workspace,trace) if api.metadata else {}
                record = overrides.get(trace) or record_from_summary(dict(row,created_at_ms=route['created_at_ms'],owner_principal_id=route['owner_principal_id']),aliases,properties,page.tags[trace],route['owner_login'],executions.get(trace))
                if trace in outcomes:
                    from .trace_outcome_projection import overlay_record
                    record = overlay_record(record,outcomes[trace])
                records.append({key:value for key,value in record.items() if not key.startswith('_')})
            if projected:
                current = read_outcomes(api,token,workspace,projected)
                if any(current[t]['selection_hash']!=outcomes[t]['selection_hash'] for t in projected):
                    raise TraceReadChanged('Trace evaluation changed during pagination')
            page.recheck()
            output = dict(records=records,page=plan.page,pageSize=plan.size,hasMore=len(result['rows'])>plan.size,canViewAllTraces=snapshot.grant.role in ('owner','admin'))
        else:
            output = result
        snapshot.recheck()
        LOG.info('trace_list path=database mode=%s candidates=%d seconds=%.3f',plan.mode,len(selected),time.monotonic()-started)
        return output
    except UseCompatibility as error:
        measure(path='compatibility', reason=str(error)[:48])
        LOG.info('trace_list path=compatibility reason=%s',str(error))
        return None
