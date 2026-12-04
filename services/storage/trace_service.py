import base64
import time
import uuid
from .trace_refresh import metrics, measure
import hashlib
import hmac
import json
import logging
from pathlib import Path

from .contracts import canonical_json, content_hash, identifier
from .control import StorageError, Conflict
from .iam import IAMStore, Forbidden
from .read_transitions import TraceIndexing, TraceReadChanged


class CursorExpired(StorageError):
    pass


class TraceQueries:
    def __init__(self, control, facts, *, cursor_secret):
        if not isinstance(cursor_secret,bytes) or len(cursor_secret)<24:
            raise ValueError('cursor signing secret must contain at least24 bytes')
        self.control=control
        self.facts=facts
        self.iam=IAMStore(control)
        self.secret=cursor_secret

    def _encode(self, value):
        body=canonical_json(value).encode()
        signature=hmac.new(self.secret,body,hashlib.sha256).digest()
        return base64.urlsafe_b64encode(body+signature).decode().rstrip('=')

    def _decode(self, cursor, scope, query):
        try:
            if not isinstance(cursor,str) or not 1<=len(cursor)<=8192:
                raise ValueError()
            raw=base64.b64decode(cursor+'='*(-len(cursor)%4),altchars=b'-_',validate=True)
            if base64.urlsafe_b64encode(raw).decode().rstrip('=')!=cursor:raise ValueError()
            body,signature=raw[:-32],raw[-32:]
            if len(signature)!=32 or not hmac.compare_digest(signature,hmac.new(self.secret,body,hashlib.sha256).digest()):
                raise ValueError()
            value=json.loads(body)
            if value['version']!=1 or value['scope']!=scope or value['query']!=query:
                raise ValueError()
            if type(value['created_at_ms']) is not int or value['created_at_ms']<0:
                raise ValueError()
            identifier(value['trace_id'])
            return value['created_at_ms'],value['trace_id']
        except (ValueError,TypeError,KeyError,UnicodeError):
            raise CursorExpired('pagination scope changed or cursor is invalid; refresh the list') from None

    def _selection(self, con, scope, workspace_id):
        grant=self.iam._workspace(scope,workspace_id,'read')
        params=[workspace_id]
        access=''
        if grant.role not in {'owner','admin','personal'}:
            access=" AND (a.owner_principal_id=? OR a.visibility='group' OR EXISTS(SELECT 1 FROM iam_resource_grants g WHERE g.workspace_id=a.workspace_id AND g.resource_kind=a.resource_kind AND g.resource_id=a.resource_id AND g.grantee_principal_id=?))"
            params.extend([scope.principal_id,scope.principal_id])
        if con.execute('SELECT 1 FROM schema_meta WHERE version=10').fetchone():
            access+=' AND NOT EXISTS(SELECT 1 FROM experiment_judge_traces j WHERE j.workspace_id=t.workspace_id AND j.trace_id=t.trace_id AND j.owner_principal_id<>?)'
            params.append(scope.principal_id)
        if con.execute('SELECT 1 FROM schema_meta WHERE version=11').fetchone():
            access+=' AND NOT EXISTS(SELECT 1 FROM diagnosis_judge_traces j WHERE j.workspace_id=t.workspace_id AND j.trace_id=t.trace_id AND j.owner_principal_id<>?)'
            params.append(scope.principal_id)
        return access,params

    def _candidates(self, credential, workspace_id, after, limit):
        with self.control.read_transaction() as con:
            scope=self.iam._scope(con,credential)
            return scope,self._candidate_rows(con,scope,workspace_id,after,limit)

    def _candidate_rows(self,con,scope,workspace_id,after,limit):
        access,params=self._selection(con,scope,workspace_id)
        if after is not None:
            access+=' AND (t.created_at_ms<? OR (t.created_at_ms=? AND t.trace_id<?))'
            params.extend([after[0],after[0],after[1]])
        params.append(limit)
        rows=con.execute("""SELECT t.*,a.owner_principal_id,p.display_name AS owner_display_name FROM trace_locators t
            JOIN iam_resource_access a ON a.workspace_id=t.workspace_id AND a.resource_kind='trace' AND a.resource_id=t.trace_id
            JOIN iam_principals p ON p.principal_id=a.owner_principal_id
            WHERE t.workspace_id=? AND t.state='active'"""+access+' ORDER BY t.created_at_ms DESC,t.trace_id DESC LIMIT ?',tuple(params)).fetchall()
        return [dict(r) for r in rows]

    def _trace_rows(self, workspace_id, candidates, *, status, agent, search, credential=None, scope=None, read_boundaries=None):
        if not candidates:
            return {}
        from .collector_sources import indexed_boundary, CollectorSourcePending
        boundary_candidates=candidates
        source_boundary=indexed_boundary(self.control,workspace_id,boundary_candidates)
        def recheck():
            if credential is not None and scope is not None:
                with self.control.read_transaction() as con:
                    current=self.iam._scope(con,credential);self.iam._workspace(current,workspace_id,'read')
                    if current.fingerprint!=scope.fingerprint:raise Forbidden('Authorization changed during collector query')
                    for trace in source_boundary:self.iam._authorize_scope(con,current,workspace_id,'read','trace',trace)
            after=indexed_boundary(self.control,workspace_id,boundary_candidates,identities={trace:value['identity'] for trace,value in source_boundary.items()})
            if after==source_boundary:return
            if credential is not None and scope is not None and set(after)==set(source_boundary) and all(after[trace].get('retired')==before.get('retired') for trace,before in source_boundary.items()):
                raise TraceReadChanged('Collector source changed during query')
            raise Conflict('Collector source identity changed during query')
        candidates=[candidate for candidate in candidates if not source_boundary.get(candidate['trace_id'],{}).get('retired')]
        if not candidates:
            recheck()
            return {}
        params={'workspace_id':workspace_id}
        pairs=[]
        for i,row in enumerate(candidates):
            params['trace_'+str(i)]=row['trace_id']
            params['bucket_'+str(i)]=row['trace_bucket']
            pairs.append('(trace_id={trace_'+str(i)+':String} AND trace_bucket={bucket_'+str(i)+':Date})')
        predicates=['workspace_id={workspace_id:String}','is_deleted=0','('+' OR '.join(pairs)+')']
        if status:
            predicates.append('execution_status={status:String}')
            params['status']=status
        if agent:
            predicates.append('positionCaseInsensitiveUTF8(agent_name,{agent:String})>0')
            params['agent']=agent
        if search:
            predicates.append('positionCaseInsensitiveUTF8(concat(trace_id,\' \',native_trace_id,\' \',agent_name),{search:String})>0')
            params['search']=search
        sql='SELECT * FROM obs_trace_current FINAL WHERE '+' AND '.join(predicates)+' FORMAT JSONEachRow'
        raw=self.facts._request(sql,parameters=params)
        rows=[json.loads(line) for line in raw.splitlines() if line]
        recheck()
        expected_ids={trace for trace,value in source_boundary.items() if value['revision'] is not None and not value.get('retired')}
        missing=expected_ids-{row.get('trace_id') for row in rows}
        verified=[]
        if missing and (status or agent or search):
            presence_params={'workspace_id':workspace_id};presence_pairs=[]
            for index,candidate in enumerate(candidates):
                if candidate['trace_id'] not in missing:continue
                presence_params['trace_'+str(index)]=candidate['trace_id'];presence_params['bucket_'+str(index)]=candidate['trace_bucket'];presence_pairs.append(pairs[index])
            presence_sql='SELECT * FROM obs_trace_current FINAL WHERE workspace_id={workspace_id:String} AND is_deleted=0 AND ('+' OR '.join(presence_pairs)+') FORMAT JSONEachRow'
            raw=self.facts._request(presence_sql,parameters=presence_params)
            verified=[json.loads(line) for line in raw.splitlines() if line]
            recheck()
        selected={candidate['trace_id']:candidate for candidate in candidates}
        for group,allowed in ((rows,set(selected)),(verified,missing)):
            for row in group:
                if source_boundary and row.get('trace_id') not in allowed:raise CollectorSourcePending('Collector summary escaped its selected source query')
                expected=source_boundary.get(row.get('trace_id'))
                if expected:
                    candidate=selected[row['trace_id']]
                    if (expected['revision'] is None or str(row.get('revision'))!=expected['revision'] or row.get('workspace_id')!=workspace_id
                            or row.get('trace_bucket')!=expected['bucket'] or row.get('source_namespace')!=candidate['source_namespace']
                            or row.get('native_trace_id')!=candidate['native_trace_id']):raise CollectorSourcePending('Collector summary is not at its indexed source revision')
        if expected_ids-{row.get('trace_id') for row in rows+verified}:raise CollectorSourcePending('Indexed collector summary is unavailable')
        if read_boundaries is not None:read_boundaries.update(source_boundary)
        return {(r['trace_bucket'],r['trace_id']):r for r in rows if r['workspace_id']==workspace_id}

    def list_traces(self, credential, workspace_id, *, limit=50, cursor=None, status=None, agent=None, search=None, read_boundaries=None):
        identifier(workspace_id)
        if type(limit) is not int or not 1<=limit<=200:
            raise ValueError('Trace page size must be1..200')
        if status not in (None,'','done','failed','running','unknown'):
            raise ValueError('invalid Trace status')
        for value in (agent,search):
            if value is not None and (not isinstance(value,str) or len(value)>256):
                raise ValueError('invalid bounded Trace filter')
        query=content_hash({'workspace_id':workspace_id,'status':status or '', 'agent':agent or '', 'search':search or ''})
        scope,_=self._candidates(credential,workspace_id,None,1)
        after=self._decode(cursor,scope.fingerprint,query) if cursor else None
        items=[];scanned=0;position=after;exhausted=False
        while len(items)<limit and scanned<2000:
            current,candidates=self._candidates(credential,workspace_id,position,min(200,2000-scanned))
            if current.fingerprint!=scope.fingerprint:
                raise CursorExpired('authorization changed while listing; refresh')
            if not candidates:
                exhausted=True;break
            facts=self._trace_rows(workspace_id,candidates,status=status,agent=agent,search=search,credential=credential,scope=scope,read_boundaries=read_boundaries)
            for candidate in candidates:
                scanned+=1
                position=(candidate['created_at_ms'],candidate['trace_id'])
                row=facts.get((candidate['trace_bucket'],candidate['trace_id']))
                if row:
                    items.append(dict(row,owner_principal_id=candidate['owner_principal_id'],owner_display_name=candidate['owner_display_name'],created_at_ms=candidate['created_at_ms']))
                    if len(items)==limit:
                        break
        if not exhausted and position is not None:
            _,remaining=self._candidates(credential,workspace_id,position,1)
            exhausted=not remaining
        with self.control.read_transaction() as con:
            current=self.iam._scope(con,credential)
            self.iam._workspace(current,workspace_id,'read')
            if current.fingerprint!=scope.fingerprint:
                raise Forbidden('authorization changed during Trace query')
            for row in items:
                self.iam._authorize(con,credential,workspace_id,'read','trace',row['trace_id'])
                active=con.execute("SELECT 1 FROM trace_locators WHERE workspace_id=? AND trace_id=? AND state='active'",(workspace_id,row['trace_id'])).fetchone()
                if not active:
                    raise Forbidden('Trace deletion state changed during query')
        next_cursor=None if exhausted or position is None else self._encode({'version':1,'scope':scope.fingerprint,'query':query,'created_at_ms':position[0],'trace_id':position[1]})
        return {'items':items,'next_cursor':next_cursor,'partial':scanned>=2000 and not exhausted,'scanned':scanned,'project_id':scope.project_id}

    def route(self, credential, workspace_id, trace_id):
        with self.control.read_transaction() as con:
            self.iam._authorize(con,credential,workspace_id,'read','trace',trace_id)
            row=con.execute("SELECT * FROM trace_locators WHERE workspace_id=? AND trace_id=? AND state='active'",(workspace_id,trace_id)).fetchone()
            if not row:
                raise Forbidden('Trace route is not available')
            return dict(row)

    def summary(self, credential, workspace_id, trace_id, *, read_boundaries=None):
        route=self.route(credential,workspace_id,trace_id)
        scope=self.iam.scope(credential)
        rows=self._trace_rows(workspace_id,[route],status=None,agent=None,search=None,credential=credential,scope=scope,read_boundaries=read_boundaries)
        row=rows.get((route['trace_bucket'],trace_id))
        with self.control.read_transaction() as con:
            self.iam._authorize(con,credential,workspace_id,'read','trace',trace_id)
            active=con.execute("SELECT trace_bucket FROM trace_locators WHERE workspace_id=? AND trace_id=? AND state='active'",(workspace_id,trace_id)).fetchone()
            if not active or active[0]!=route['trace_bucket']:raise Forbidden('Trace route changed during query')
            owner=con.execute("SELECT a.owner_principal_id,p.display_name AS owner_display_name FROM iam_resource_access a JOIN iam_principals p ON p.principal_id=a.owner_principal_id WHERE a.workspace_id=? AND a.resource_kind='trace' AND a.resource_id=?",(workspace_id,trace_id)).fetchone()
        return {'trace':dict(row,**dict(owner)),'state':'indexed'} if row else {'trace':None,'state':'accepted'}


class TraceRuntime:
    def __init__(self, control, facts, *, cursor_secret, default_workspace=None, controller_key_file=None):
        import threading
        from .authorized import AuthorizedStorage
        from .observations import ObservationIngest
        self.control=control;self.facts=facts;self.iam=IAMStore(control)
        self.queries=TraceQueries(control,facts,cursor_secret=cursor_secret)
        self.authorized=AuthorizedStorage(self.iam,facts)
        self.ingest=ObservationIngest(control,facts)
        self.default_workspace=default_workspace;self.controller_key_file=controller_key_file
        self.stop=threading.Event();self.worker=None;self.last_worker_error=None
        self.login_lock=threading.Lock();self.login_attempts=[]

    def readiness(self):
        state = {'status': 'unavailable', 'schema_version': None, 'clickhouse': 'unavailable',
                 'worker_enabled': self.worker is not None}
        try:
            plan = self.control.migration_plan()
            state['schema_version'] = plan['current_version']
            if plan['pending']:
                return 503, state
            analytical = self.facts.check_schema()
        except Exception:
            return 503, state
        return 200, {**state, 'status': 'ready', 'clickhouse': analytical,
                     'worker_error': self.last_worker_error}

    def profile(self, token):
        with self.control.read_transaction() as con:
            scope=self.iam._scope(con,token)
            row=con.execute('SELECT normalized_login_name,display_name FROM iam_principals WHERE principal_id=?',(scope.principal_id,)).fetchone()
            workspaces=[]
            for grant in scope.grants:
                name=con.execute('SELECT name FROM workspaces WHERE workspace_id=?',(grant.workspace_id,)).fetchone()[0]
                workspaces.append({'workspace_id':grant.workspace_id,'name':name,'role':grant.role})
            selected=self.default_workspace if self.default_workspace in scope.allowed_workspace_ids else (scope.allowed_workspace_ids[0] if scope.allowed_workspace_ids else '')
            legacy=con.execute("SELECT legacy_username FROM platform_control_records WHERE kind='user' AND owner_principal_id=? AND state='active' ORDER BY record_id",(scope.principal_id,)).fetchall() if con.execute('SELECT 1 FROM schema_meta WHERE version=19').fetchone() else []
            return {**({'legacy_username':legacy[0][0]} if len(legacy)==1 else {}),'username':row['normalized_login_name'],'principal_id':scope.principal_id,'display_name':row['display_name'],'project_id':scope.project_id,'workspace_id':selected,'workspaces':workspaces}

    def workspace(self, token, explicit, capability):
        scope=self.iam.scope(token)
        selected=explicit or (self.default_workspace if self.default_workspace in scope.allowed_workspace_ids else None)
        if not selected and len(scope.allowed_workspace_ids)==1:selected=scope.allowed_workspace_ids[0]
        if not selected:raise ValueError('an explicit workspace selection is required')
        if capability is None:
            if selected not in scope.allowed_workspace_ids:raise Forbidden('workspace membership is not granted')
        else:self.iam._workspace(scope,selected,capability)
        return selected

    def login(self, username, password):
        import time
        now=time.monotonic()
        with self.login_lock:
            self.login_attempts=[stamp for stamp in self.login_attempts if now-stamp<60]
            if len(self.login_attempts)>=60:raise RateLimited('login rate exceeded')
            self.login_attempts.append(now)
        token=self.iam.login(username,password,ttl_ms=86_400_000)
        try:return {'session_token':token,'profile':self.profile(token)}
        except BaseException:
            self.iam.revoke_credential(token)
            raise

    def start_worker(self):
        import threading,uuid
        if self.worker is not None:raise ValueError('worker is already started')
        stages=[self.ingest.work_once]
        version=self.control.migration_plan()['current_version']
        if version>=8:
            from .datasets import DatasetStore
            datasets=DatasetStore(self.control)
            stages.append(lambda worker:datasets.project_once(self.facts,worker))
        if version>=10:
            from .experiments import ExperimentStore
            experiments=ExperimentStore(self.control,facts=self.facts)
            stages.append(lambda worker:experiments.project_once(self.facts,worker))
        if version>=18:
            from .infra import InfraStore
            infra=InfraStore(self.control,self.facts)
            stages.append(infra.project_once)
        worker_id='trace-http-'+uuid.uuid4().hex
        def work():
            while not self.stop.is_set():
                progressed=False;errors=[]
                for stage in stages:
                    try:progressed=stage(worker_id) or progressed
                    except Exception as exc:errors.append(type(exc).__name__)
                self.last_worker_error=errors[0] if errors else None
                if not progressed:self.stop.wait(.25)
        self.worker=threading.Thread(target=work,name='trace-materializer',daemon=True);self.worker.start()

    def close(self):
        self.stop.set()
        if self.worker:self.worker.join(timeout=35)
        close=getattr(self.control,'close',None)
        if callable(close):close()


class RateLimited(StorageError):
    pass


DEFAULT_REQUEST_CAPACITY = 64


def request_capacity(value, *, warn=True):
    if type(value) in (int, float) and 1 <= value <= 256 and value == int(value):
        return int(value)
    if warn:
        logging.getLogger(__name__).warning(
            'max_concurrent_requests 需要 1–256 的整数，本次已使用默认值 %d。', DEFAULT_REQUEST_CAPACITY)
    return DEFAULT_REQUEST_CAPACITY


def create_server(runtime, *, host='127.0.0.1', port=0):
    import http.server
    import re
    import socketserver
    import time
    import threading
    import urllib.parse
    from .control import Conflict
    from .clickhouse import ClickHouseError,ClickHouseResponseTooLarge
    from .iam import Unauthorized

    if host!='127.0.0.1':raise ValueError('Trace service must bind to IPv4 loopback')

    capacity=request_capacity(getattr(runtime,'max_concurrent_requests',DEFAULT_REQUEST_CAPACITY))

    class Server(socketserver.ThreadingMixIn,http.server.HTTPServer):
        daemon_threads=True
        request_queue_size=capacity
        def __init__(self,*args,**kwargs):
            self.slots=threading.BoundedSemaphore(capacity)
            self.metrics_lock=threading.Lock()
            self.metrics=dict(capacity=capacity,active=0,peak=0,rejected=0,completed=0,duration_ms_total=0,duration_ms_max=0)
            super().__init__(*args,**kwargs)
        def http_metrics(self):
            with self.metrics_lock:return dict(self.metrics)
        def release_slot(self,started):
            elapsed=round((time.monotonic()-started)*1000,3)
            with self.metrics_lock:
                self.metrics['active']-=1
                self.metrics['completed']+=1
                self.metrics['duration_ms_total']+=elapsed
                self.metrics['duration_ms_max']=max(self.metrics['duration_ms_max'],elapsed)
            self.slots.release()
        def process_request(self,request,address):
            if not self.slots.acquire(blocking=False):
                with self.metrics_lock:self.metrics['rejected']+=1
                raw=b'{"error":"Storage core busy; retry shortly","code":"CORE_BUSY"}'
                try:
                    request.settimeout(1)
                    request.sendall(b'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nRetry-After: 1\r\nX-Storage-Retry: core-busy\r\nContent-Length: '+str(len(raw)).encode()+b'\r\n\r\n'+raw)
                except OSError:pass
                finally:self.shutdown_request(request)
                return
            started=time.monotonic()
            with self.metrics_lock:
                self.metrics['active']+=1
                self.metrics['peak']=max(self.metrics['peak'],self.metrics['active'])
            try:
                thread=threading.Thread(target=self.process_request_thread,args=(request,address,started),daemon=self.daemon_threads)
                thread.start()
            except BaseException:
                self.release_slot(started)
                raise
        def process_request_thread(self,request,address,started):
            try:super().process_request_thread(request,address)
            finally:self.release_slot(started)

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version='HTTP/1.1'
        def setup(self):
            super().setup();self.connection.settimeout(15)
        def log_message(self,*args):pass
        def reply(self,status,value,*,max_bytes=4*1024*1024):
            raw=json.dumps(value,ensure_ascii=False,allow_nan=False,separators=(',',':')).encode('utf-8')
            if len(raw)>max_bytes:
                status=413;raw=b'{"error":"Response exceeds bounded page size"}'
            if metrics.get() is not None:
                measure(status=status,bytes=len(raw),ms=round((time.monotonic()-self.list_started)*1000))
                print(json.dumps(metrics.get()),flush=True)
            self.send_response(status)
            for name,value in [('Content-Type','application/json; charset=utf-8'),('Content-Length',str(len(raw))),('Cache-Control','no-store'),('Connection','close'),('X-Content-Type-Options','nosniff')]:self.send_header(name,value)
            self.end_headers();self.close_connection=True;self.wfile.write(raw)
        def token(self):
            values=self.headers.get_all('Authorization') or []
            if len(values)!=1 or not re.fullmatch(r'Bearer (session|api)_[A-Za-z0-9_-]{43}',values[0]):raise Unauthorized('Bearer credential required')
            return values[0][7:]
        def body(self,max_bytes=4*1024*1024):
            if self.headers.get('Content-Type','').split(';')[0].strip().lower()!='application/json':
                return None,415
            lengths=self.headers.get_all('Content-Length') or []
            if self.headers.get('Transfer-Encoding') or len(lengths)!=1 or not lengths[0].isdigit():raise ValueError('explicit content length required')
            size=int(lengths[0])
            if size>max_bytes:return None,413
            raw=self.rfile.read(size)
            if len(raw)!=size:raise ValueError('incomplete request')
            self.request_body_hash=hashlib.sha256(raw).hexdigest()
            value=json.loads(raw.decode('utf-8'),parse_constant=lambda _:(_ for _ in ()).throw(ValueError('nonfinite JSON')))
            if not isinstance(value,dict):raise ValueError('JSON object required')
            return value,None
        def run_request(self):
            if self.command!='GET' or self.path.split('?',1)[0]!='/v1/compat/observe/data':
                return self.run_dispatch()
            request_id = self.headers.get('x-trace-request-id','')
            if not re.fullmatch('[a-f0-9]{32}',request_id):
                request_id = uuid.uuid4().hex
            self.list_started = time.monotonic()
            context = metrics.set(dict(event='trace_read',id=request_id))
            try:
                self.run_dispatch()
            finally:
                metrics.reset(context)

        def run_dispatch(self):
            try:
                self.dispatch()
            except Unauthorized:self.reply(401,{'error':'Authentication required'})
            except Forbidden:self.reply(403,{'error':'Forbidden'})
            except RateLimited:self.reply(429,{'error':'Too many login attempts'})
            except TraceReadChanged:self.reply(409,{'error':'Trace read changed; retry the complete read','code':'TRACE_READ_CHANGED'})
            except TraceIndexing:self.reply(503,{'error':'Trace is indexing; retry the complete read','code':'TRACE_INDEXING'})
            except (CursorExpired,Conflict) as exc:
                code=getattr(exc,'code',None)
                if code is None and str(exc) in ('IDEMPOTENCY_CONFLICT','ALREADY_COMPLETED'):code=str(exc)
                status=410 if code=='REQUEST_EXPIRED' else 429 if code=='QUEUE_LIMIT' else 409
                self.reply(status,{'error':'State conflict; refresh or inspect batch status',**({'code':code} if code in ('REQUEST_EXPIRED','QUEUE_LIMIT','IDEMPOTENCY_CONFLICT','ALREADY_COMPLETED') or code=='TRIGGER_READ_CHANGED' and self.path.split('?',1)[0]=='/v1/compat/experiments' else {})})
            except (ValueError,KeyError,TypeError,UnicodeError,RecursionError) as exc:
                code=getattr(exc,'code',None);status=413 if getattr(exc,'status',None)==413 else 422 if code=='SOURCE_NOT_AVAILABLE' else 400
                self.reply(status,{'error':'Request exceeds budget' if status==413 else 'Invalid bounded request',**({'code':code} if code=='SOURCE_NOT_AVAILABLE' else {})})
            except ClickHouseResponseTooLarge:self.reply(413,{'error':'Analytics page exceeds budget; request fewer traces'})
            except ClickHouseError:self.reply(503,{'error':'Analytical storage unavailable'})
            except Exception as exc:
                status=getattr(exc,'status',503)
                self.reply(status if status in (400,403,404,409,413,503) else 503,{'error':'Storage compatibility request failed' if status!=503 else 'Storage service unavailable'})
        do_GET=run_request
        do_POST=run_request
        do_PUT=run_request
        do_PATCH=run_request
        do_DELETE=run_request
        def dispatch_compat(self,token,pieces,params):
            from .trace_metadata import TraceMetadata
            from .compatibility import LegacyTraceReads
            from .compatibility_list import LegacyTraceList
            compat_path=pieces[2:]
            if compat_path == ['evaluation-versions']:
                if self.command != 'POST': raise ValueError('Evaluation versions POST required')
                from .controller_protocol import verify_controller_proof
                from .evaluation_versions import EvaluationVersions
                value,error = self.body(max_bytes=64*1024*1024)
                if error:
                    self.reply(error, {'error':'Bounded asset request required'})
                    return
                workspace = runtime.workspace(token,params.get('workspace_id'),None)
                principal = runtime.iam.scope(token).principal_id
                if not verify_controller_proof(runtime.controller_key_file,'evaluation-versions/v1',principal,workspace,self.request_body_hash,self.headers.get('x-storage-controller-proof')):
                    raise Forbidden('Verified asset controller required')
                self.reply(200,{'value':EvaluationVersions(runtime.control).dispatch(token,workspace,value)},max_bytes=64*1024*1024)
                return
            if compat_path==['semantic-usage']:
                if self.command!='POST':self.reply(404,{'error':'Unknown semantic route'});return
                value,error=self.body(max_bytes=32*1024*1024)
                if error:self.reply(error,{'error':'Bounded semantic JSON required'});return
                workspace=runtime.workspace(token,params.get('workspace_id'),None)
                from .controller_protocol import verify_controller_proof
                principal=runtime.iam.scope(token).principal_id
                if not verify_controller_proof(runtime.controller_key_file,'semantic-usage/v1',principal,workspace,self.request_body_hash,self.headers.get('x-storage-controller-proof')):raise Forbidden('Private semantic attestation required')
                if not isinstance(value,dict) or set(value)!={'action','payload'}:raise ValueError('Fixed semantic action required')
                from .semantic_usage import SemanticUsageStore
                result=SemanticUsageStore(runtime.control,runtime.facts).dispatch(token,workspace,value['action'],value['payload'])
                self.reply(200,{'value':result},max_bytes=32*1024*1024);return
            if compat_path==['infra']:
                if self.command!='POST':self.reply(404,{'error':'Unknown Infra route'});return
                value,error=self.body(max_bytes=8*1024*1024+65536)
                if error:self.reply(error,{'error':'Bounded Infra JSON required'});return
                workspace=runtime.workspace(token,params.get('workspace_id'),None)
                from .controller_protocol import verify_controller_proof
                principal=runtime.iam.scope(token).principal_id
                if not verify_controller_proof(runtime.controller_key_file,'infra/v1',principal,workspace,self.request_body_hash,self.headers.get('x-storage-controller-proof')):raise Forbidden('Private Infra attestation required')
                from .infra import InfraStore
                store=InfraStore(runtime.control,runtime.facts,queries=runtime.queries,authorized=runtime.authorized);action=value.get('action');payload=value.get('payload',{})
                if not isinstance(payload,dict) or set(value)!={'action','payload'}:raise ValueError('Infra action required')
                if action=='scope':
                    with runtime.control.read_transaction() as con:store._scope(con,token,workspace,payload.get('capability','read'))
                    result={'authorized':True}
                elif action=='ingest_source':result=store.ingest_source(token,workspace,payload.get('endpoint'),payload.get('model'))
                elif action=='list':result=store.list_sources(token,workspace,**payload)
                elif action=='pollable':result=store.assert_pollable(token,workspace,payload['source_id'])
                elif action=='get':result=store.get_source(token,workspace,**payload)
                elif action=='ensure':result=store.ensure_source(token,workspace,payload)
                elif action=='patch':result=store.patch_source(token,workspace,payload['id'],payload['data'])
                elif action=='delete':result=store.delete_source(token,workspace,**payload)
                elif action=='accept':
                    result=store.accept_sample(token,workspace,payload['source_id'],payload['operation'],payload['sample_json']);store.project_once('infra-inline-'+__import__('uuid').uuid4().hex)
                elif action=='status':result=store.sample_status(token,workspace,payload['source_id'],payload['operation'])
                elif action=='samples':result=store.query_samples(token,workspace,payload.pop('source_id'),**payload)
                elif action=='endpoints':result=store.endpoints(token,workspace,payload['items'])
                elif action=='get_links':result=store.get_links(token,workspace,payload['execution_id'])
                elif action=='set_links':store.set_links(token,workspace,payload['execution_id'],payload['links']);result={'ok':True}
                else:raise ValueError('Unknown Infra action')
                self.reply(200,{'value':result},max_bytes=16*1024*1024);return
            if compat_path==['platform-control']:
                if self.command!='POST':raise ValueError('Control POST required')
                value,error=self.body(max_bytes=128*1024*1024)
                if error:self.reply(error,{'error':'Bounded control JSON required'});return
                from .controller_protocol import verify_controller_proof
                from .platform_controls import PlatformControls
                action=value.pop('action',None);mode=value.pop('access','request');capability='write' if action=='records_batch' or mode in ('collector-preparation','write-prior') else 'read'
                workspace=runtime.workspace(token,params.get('workspace_id'),None if action=='scope' else capability);principal=runtime.iam.scope(token).principal_id
                purpose='platform-control-prepare/v1' if mode=='collector-preparation' else 'platform-control-write/v1' if mode=='write-prior' else 'platform-control/v1'
                if mode not in ('request','collector-preparation','write-prior'):raise ValueError('Invalid control access mode')
                verified=verify_controller_proof(runtime.controller_key_file,purpose,principal,workspace,self.request_body_hash,self.headers.get('x-storage-controller-proof'))
                if not verified:raise Forbidden('Private control producer required')
                result=PlatformControls(runtime.control).dispatch(token,workspace,action,value,trusted=True,preparation=mode=='collector-preparation',write_prior=mode=='write-prior')
                self.reply(200,{'value':result},max_bytes=128*1024*1024);return
            if compat_path==['collector-source']:
                if self.command!='POST':self.reply(404,{'error':'Unknown collector route'});return
                if not token.startswith('api_'):raise Forbidden('Collector API credential required')
                from .collector_sources import CollectorSources, MAX_INPUT_BYTES, MAX_PLAN_BYTES
                value,error=self.body(max_bytes=MAX_PLAN_BYTES*2+65536)
                if error:self.reply(error,{'error':'Bounded collector JSON required'});return
                action=value.get('action')
                if action=='scope':
                    if int(self.headers['Content-Length'])>4096:self.reply(413,{'error':'Bounded collector scope JSON required'});return
                    if set(value)!={'action','operation'} or value['operation'] not in ('snapshot','complete'):raise ValueError('Invalid collector scope request')
                    workspace=runtime.workspace(token,params.get('workspace_id'),'write')
                    with runtime.control.read_transaction() as con:
                        scope=runtime.iam._scope(con,token)
                        runtime.iam._workspace(scope,workspace,'write')
                        response={'authorized':True,'operation':value['operation'],'principal_id':scope.principal_id,'workspace_id':workspace}
                    self.reply(200,{'value':response});return
                preparation_actions=('owned_session','mutate_session','collector_logs','collector_jobs','query_sessions','normalize_history','model_scope','begin_preparation','seal_capture','seal_plan','commit_prepared','preparation_status','capture_graph_context')
                if action not in ('reserve','commit','complete','status','reject_preparation')+preparation_actions:raise ValueError('Invalid collector source action')
                if action not in preparation_actions and int(self.headers['Content-Length'])>MAX_INPUT_BYTES:self.reply(413,{'error':'Bounded collector JSON required'});return
                workspace=runtime.workspace(token,params.get('workspace_id'),'write')
                from .controller_protocol import verify_controller_proof
                principal=runtime.iam.scope(token).principal_id
                if not verify_controller_proof(runtime.controller_key_file,'collector-source/v1',principal,workspace,self.request_body_hash,self.headers.get('x-storage-controller-proof')):raise Forbidden('Private collector source attestation required')
                payload={key:item for key,item in value.items() if key!='action'}
                if action in ('owned_session','mutate_session','collector_logs','collector_jobs','query_sessions','normalize_history','model_scope'):
                    from .collector_public import CollectorPublic
                    public=CollectorPublic(runtime.control,runtime.ingest)
                    response=public.owned_session(token,workspace,payload['task_id']) if action=='owned_session' else public.mutate_session(token,workspace,payload) if action=='mutate_session' else public.query_sessions(token,workspace,payload,owned=True) if action=='query_sessions' else public.normalize_history(token,workspace,payload) if action=='normalize_history' else public.model_scope(token,workspace,payload) if action=='model_scope' else public.logs(token,workspace,payload['log_action'],payload.get('value',{})) if action=='collector_logs' else public.jobs(token,workspace,payload['job_action'],payload.get('value',{}))
                    self.reply(200,{'value':response},max_bytes=MAX_PLAN_BYTES*4);return
                service=CollectorSources(runtime.control,runtime.ingest)
                if action in preparation_actions:
                    from .collector_preparations import CollectorPreparations
                    service=CollectorPreparations(runtime.control,runtime.ingest)
                response=getattr(service,action)(token,workspace,payload)
                self.reply(200,{'value':response},max_bytes=MAX_PLAN_BYTES*4 if action in preparation_actions else MAX_INPUT_BYTES*3+4096);return
            report_path=compat_path[:2]==['observe','reports']
            dataset_path=compat_path[:1] in (['datasets'],['experiments'],['evaluators'],['diagnosis-runs'],['benchmarks'],['analytics'])
            deleting_root=self.command=='DELETE' and (report_path or compat_path==['observe','data'] or (len(compat_path)==2 and compat_path[0]=='tags'))
            workspace=runtime.workspace(token,params.get('workspace_id'),None if compat_path in (['benchmarks'],['experiments'],['analytics']) and self.command=='POST' else 'read' if self.command=='GET' or dataset_path else 'delete' if deleting_root else 'execute' if report_path else 'write')
            metadata=TraceMetadata(runtime.control)
            from .trace_analytics import TraceAnalytics
            listing=LegacyTraceList(runtime.queries,metadata,analytics=TraceAnalytics(runtime.queries,runtime.authorized),ingest=runtime.ingest)
            reads=LegacyTraceReads(runtime.queries,runtime.authorized)
            path=pieces[2:]
            def respond(value,status=200,limit=4*1024*1024):self.reply(status,{'value':value},max_bytes=limit)
            def body():
                value,error=self.body()
                if error:self.reply(error,{'error':'JSON body required or body too large'});return None
                return value
            if path==['observe','session-source'] and self.command=='GET':
                from .collector_public import CollectorPublic
                reference=params.get('taskId') or params.get('executionId')
                if not reference:raise ValueError('Session identity required')
                respond(CollectorPublic(runtime.control,runtime.ingest).session(token,workspace,reference),limit=128*1024*1024);return
            if path==['observe','session-sources'] and self.command=='GET':
                from .collector_public import CollectorPublic
                respond(CollectorPublic(runtime.control,runtime.ingest).query_sessions(token,workspace,json.loads(params.get('query','{}'))),limit=128*1024*1024);return
            if path==['observe','session-relations'] and self.command=='GET':
                from .collector_public import CollectorPublic
                respond(CollectorPublic(runtime.control,runtime.ingest).relations(token,workspace,json.loads(params.get('task_ids','[]'))));return
            if path==['analytics'] and self.command=='POST':
                from .trace_analytics import TraceAnalytics
                from .controller_protocol import verify_controller_proof
                value,error=self.body(max_bytes=4*1024*1024)
                if error:self.reply(error,{'error':'Bounded analytics JSON required'});return
                action=value.get('action')
                if action in {'prepare','publish','ras_ingest','ras_delete','prepare_sources'}:
                    principal=runtime.iam.scope(token).principal_id
                    if not verify_controller_proof(runtime.controller_key_file,'trace-analytics/v1',principal,workspace,self.request_body_hash,self.headers.get('x-storage-controller-proof')):raise Forbidden('Private analytics controller attestation required')
                result=TraceAnalytics(runtime.queries,runtime.authorized).dispatch(action,token,workspace,value)
                respond(result,limit=256*1024*1024 if action=='prepare' else 16*1024*1024);return
            if path==['benchmarks'] and self.command=='POST':
                from .benchmark_core import BenchmarkStore
                from .trace_evidence import TraceEvidence
                from .controller_protocol import verify_controller_proof
                value,error=self.body(max_bytes=128*1024*1024)
                if error:self.reply(error,{'error':'Bounded Benchmark JSON required'});return
                action=value.get('action');verified=False
                if action in {'dataset_list','dataset_read','dataset_load','create'}:
                    from .benchmark_presets import ensure_workspace_presets
                    ensure_workspace_presets(runtime.control,token,workspace,None if action=='dataset_list' else value.get('dataset_id',''))
                if action in {'dataset_import','create','start','checkpoint','dispatch_checkpoint','evaluation_prepare','retry_case','retry_evaluation','continuation_finish','load_work','load_dispatch','resume_work','claim_intents','finish_intent','classify_failure','import_submissions','prepare_evaluation_retry','prepare_case_retry','cancel_request','cancel_load','cancel_dispatch_bind','cleanup_confirm','cancel_control'}:
                    principal=runtime.iam.scope(token).principal_id
                    verified=verify_controller_proof(runtime.controller_key_file,'experiment-frozen-assets/v1',principal,workspace,self.request_body_hash,self.headers.get('x-storage-controller-proof'))
                    if not verified:raise Forbidden('Private Benchmark definition attestation required')
                result=BenchmarkStore(runtime.control,controller_key_file=runtime.controller_key_file,definitions_verifier=(lambda *_:True) if verified else None,evidence=TraceEvidence(runtime.queries,runtime.authorized),facts=runtime.facts).dispatch(action,token,workspace,value)
                respond(result,limit=128*1024*1024);return
            if path in (['experiments'],['evaluators'],['diagnosis-runs']) and self.command=='POST':
                value,error=self.body(max_bytes=24*1024*1024 if path in (['evaluators'],['diagnosis-runs']) else 64*1024*1024)
                if error:self.reply(error,{'error':'JSON body required or domain request exceeds budget'});return
                if path==['experiments']:
                    from .experiments import ExperimentStore
                    from .trace_evidence import TraceEvidence
                    action=value.get('action');purpose=None
                    config=value.get('config',{})
                    if action=='cancellation_update':purpose='experiment-cancellation/v1'
                    elif action in {'execute_start','execute_complete','execute_fail'} or action=='start' and value.get('source_execution_run_id') is not None or action=='checkpoint' and isinstance(value.get('checkpoint'),dict) and (value['checkpoint'].get('cleanup_confirmed') is True or any(name in value['checkpoint'] for name in ('runtime_started_at_ms','runtime_finished_at_ms'))):purpose='experiment-execution/v1'
                    elif action in {'outcome_begin','outcome_query','trigger_begin','trigger_cleanup','trigger_delete_draft_cleanup'} or action=='checkpoint' and isinstance(value.get('checkpoint'),dict) and (any(name in value['checkpoint'] for name in ('trigger_samples','trigger_started_at_ms','trigger_finished_at_ms','trigger_runtime_closed')) or value.get('trigger_draft') is True and '_flow_model_calls' in value['checkpoint']) or action=='complete' and isinstance(value.get('result'),dict) and isinstance(value['result'].get('evidence'),dict) and isinstance(value['result']['evidence'].get('json'),dict) and any(name in value['result']['evidence']['json'] for name in ('coreOutcome','coreTriggerResult','coreTriggerDraft')) or action=='derived_issue_resolve' or action=='start' and isinstance(config,dict) and (config.get('derived_skill_ids') or 'core_flow_analysis' in config):purpose='experiment-frozen-assets/v1'
                    if purpose:
                        from .controller_protocol import verify_controller_proof
                        principal=runtime.iam.scope(token).principal_id
                        if not verify_controller_proof(runtime.controller_key_file,purpose,principal,workspace,self.request_body_hash,self.headers.get('x-storage-controller-proof')):raise Forbidden('Private controller attestation required')
                    result=ExperimentStore(runtime.control,evidence=TraceEvidence(runtime.queries,runtime.authorized),facts=runtime.facts,cancellation_verifier=(lambda *_:True) if purpose=='experiment-cancellation/v1' else None,frozen_assets_verifier=(lambda *_:True) if purpose in {'experiment-frozen-assets/v1','experiment-execution/v1'} else None).dispatch(action,token,workspace,value)
                elif path==['diagnosis-runs']:
                    from .diagnosis_runs import DiagnosisRuns
                    from .trace_evidence import TraceEvidence
                    from .trace_reports import TraceReports
                    action=value.get('action');verified=False
                    if action in {'preview','submit'}:
                        from .controller_protocol import verify_controller_proof
                        principal=runtime.iam.scope(token).principal_id
                        verified=verify_controller_proof(runtime.controller_key_file,'experiment-frozen-assets/v1',principal,workspace,self.request_body_hash,self.headers.get('x-storage-controller-proof'))
                        if not verified:raise Forbidden('Private controller attestation required')
                    result=DiagnosisRuns(runtime.control,evidence=TraceEvidence(runtime.queries,runtime.authorized),trace_reports=TraceReports(runtime.queries,runtime.authorized),frozen_assets_verifier=(lambda *_:True) if verified else None).dispatch(action,token,workspace,value)
                else:
                    from .evaluator_assets import EvaluatorAssets
                    result=EvaluatorAssets(runtime.control).dispatch(token,workspace,value.get('action'),value)
                respond(result,limit=8*1024*1024 if path==['evaluators'] else 64*1024*1024);return
            if path in (['datasets'],['datasets','generation']) and self.command=='POST':
                from .datasets import DatasetStore
                value,error=self.body(max_bytes=64*1024*1024)
                if error:self.reply(error,{'error':'JSON body required or Dataset exceeds budget'});return
                datasets=DatasetStore(runtime.control);action=value.get('action')
                if path==['datasets'] and action in {'list','get','versions'}:
                    from .benchmark_presets import ensure_workspace_presets
                    ensure_workspace_presets(runtime.control,token,workspace,None if action=='list' else value.get('dataset_id',''))
                if path==['datasets','generation']:
                    from .dataset_generation import DatasetGeneration
                    result=DatasetGeneration(runtime.control,datasets,runtime.queries,runtime.authorized).dispatch(token,workspace,action,value)
                elif action=='list':
                    result=datasets.list(token,workspace,view=value.get('view','full'),target_skill=value.get('target_skill'),include_trace=value.get('include_trace',True),include_metadata=value.get('include_metadata',False))
                elif action=='get':result=datasets.get(token,workspace,value.get('dataset_id'),version=value.get('version'),_view=value.get('view','full'),_case_id=value.get('case_id'))
                elif action=='lookup':result=datasets.lookup_operation(token,workspace,value.get('operation_kind'),value.get('operation_key'),value.get('operation_request'))
                elif action=='record_operation':
                    result=datasets.record_operation(token,workspace,value.get('dataset_id'),operation_key=value.get('operation_key'),operation_kind=value.get('operation_kind'),operation_request=value.get('operation_request'),operation_result=value.get('operation_result'),expected_revision=value.get('expected_revision'))
                elif action=='save':
                    result=datasets.save(token,workspace,value.get('record'),operation_key=value.get('operation_key'),expected_revision=value.get('expected_revision'),operation_kind=value.get('operation_kind','save'),operation_result=value.get('operation_result'),operation_request=value.get('operation_request'))
                elif action in ('remove','restore'):
                    result=getattr(datasets,action)(token,workspace,value.get('dataset_id'),operation_key=value.get('operation_key'),expected_revision=value.get('expected_revision'),operation_request=value.get('operation_request'))
                elif action=='versions':result=datasets.versions(token,workspace,value.get('dataset_id'),view=value.get('view','full'))
                elif action=='cache_root_causes':
                    result=datasets.cache_root_causes(token,workspace,value.get('dataset_id'),value.get('case_id'),value.get('expected_output'),value.get('root_causes'),expected_revision=value.get('expected_revision'),root_cause_meta=value.get('root_cause_meta'))
                else:raise ValueError('unsupported Dataset operation')
                respond(result,limit=64*1024*1024);return
            if path[:2]==['fault','diagnosis'] and len(path)==3:
                from .diagnosis import TraceDiagnosis,UNSET,MAX_HISTORY_BYTES
                diagnosis=TraceDiagnosis(runtime.control);action=path[2]
                def diagnosis_reply(result):
                    for item in [result.get('session'),result.get('turn'),result.get('user_message'),result.get('assistant_message'),*result.get('messages',[])]:
                        if item:
                            for key in ('revision','seq','fence','lease_expires_at_ms'):
                                if type(item.get(key)) is int:item[key]=str(item[key])
                    respond(result,limit=MAX_HISTORY_BYTES+1024)
                if action=='session' and self.command=='GET':
                    diagnosis_reply(diagnosis.get_session(token,workspace,params.get('executionId')));return
                if self.command!='POST':self.reply(405,{'error':'Method not allowed'});return
                value,error=self.body(max_bytes=9*1024*1024)
                if error:self.reply(error,{'error':'Bounded diagnosis body required'});return
                for key in ('revision','expected_revision','turn_fence'):
                    number=value.get(key)
                    if number is None:continue
                    if isinstance(number,str) and re.fullmatch('[1-9][0-9]{0,18}',number):value[key]=int(number)
                    elif type(number) is not int or not 0<=number<=9007199254740991:raise ValueError('Exact decimal revision required')
                if action=='session':
                    result=diagnosis.ensure_session(token,workspace,value.get('executionId'),opencode_session_id=value.get('opencodeSessionId',UNSET),expected_revision=value.get('revision'))
                    diagnosis_reply(result);return
                if action=='begin':
                    result=diagnosis.begin_turn(token,workspace,value.get('executionId'),request_key=value.get('request_key'),message=value.get('message'),evidence_hash=value.get('evidence_hash'),lease_owner=value.get('lease_owner'),
                        opencode_session_id=value.get('opencode_session_id',UNSET),model_key=value.get('model_key'),context_hash=value.get('context_hash'),expected_revision=value.get('expected_revision'))
                    diagnosis_reply(result);return
                handle=dict(request_key=value.get('request_key'),lease_owner=value.get('lease_owner'),turn_fence=value.get('turn_fence'))
                if action=='renew':result=diagnosis.renew(token,workspace,value.get('session_id'),**handle)
                elif action=='checkpoint':result=diagnosis.checkpoint(token,workspace,value.get('session_id'),**handle,expected_revision=value.get('expected_revision'),content=value.get('content'))
                elif action=='finish':
                    upstream=value.get('opencode_session_id');proof=value.get('trace_receipt')
                    with runtime.control.read_transaction() as con:
                        session=con.execute('SELECT trace_id FROM trace_diagnosis_sessions WHERE workspace_id=? AND session_id=?',(workspace,value.get('session_id'))).fetchone()
                        known=upstream is not None and con.execute("SELECT 1 FROM trace_diagnosis_messages WHERE workspace_id=? AND session_id=? AND role='assistant' AND state<>'streaming' AND opencode_session_id=?",(workspace,value.get('session_id'),upstream)).fetchone()
                    if proof is not None or value.get('state')=='done' or (upstream is not None and not known):
                        if session is None or not isinstance(proof,dict) or not isinstance(upstream,str):raise Conflict('Indexed Agent receipt required')
                        from .agent_traces import AgentTraceRecorder
                        AgentTraceRecorder(runtime.control,runtime.ingest).verify_receipt(token,workspace,proof,context=dict(parent_trace_id=session['trace_id'],diagnosis_session_id=value.get('session_id'),request_key=value.get('request_key')),task_id=upstream)
                    result=diagnosis.finish_turn(token,workspace,value.get('session_id'),**handle,expected_revision=value.get('expected_revision'),content=value.get('content'),opencode_session_id=upstream,state=value.get('state'),error_code=value.get('error_code'))
                else:self.reply(404,{'error':'Unknown diagnosis action'});return
                diagnosis_reply(result);return
            if path[:2]==['observe','reports'] and len(path) in (3,4):
                from .trace_reports import TraceReports,MAX_REPORT_BYTES,MAX_PROGRESS_BYTES
                reports=TraceReports(runtime.queries,runtime.authorized);kind=path[2]
                def report_reply(result):
                    if result.get('row') and type(result['row'].get('revision')) is int:result['row']['revision']=str(result['row']['revision'])
                    respond(result,limit=MAX_REPORT_BYTES+MAX_PROGRESS_BYTES+1024*1024)
                if len(path)==3 and self.command=='GET':report_reply(reports.read(token,workspace,params.get('executionId'),kind));return
                if len(path)==3 and self.command=='DELETE' and kind=='agent-debug':respond(reports.delete(token,workspace,params.get('executionId')));return
                value,error=self.body(max_bytes=50*1024*1024)
                if error:self.reply(error,{'error':'Bounded report body required'});return
                if len(path)==3 and self.command=='POST':
                    report_reply(reports.begin(token,workspace,value.get('executionId'),kind,expected_snapshot_hash=value.get('expectedSnapshotHash'),interactions_hash=value.get('interactionsHash'),generator=value.get('generator'),force=value.get('force',False),request_key=value.get('requestKey'),payload=value.get('payload'),lease_token=value.get('leaseToken')));return
                if len(path)==4 and self.command=='PATCH':
                    number=value.get('revision')
                    if isinstance(number,str) and re.fullmatch('[1-9][0-9]{0,18}',number):number=int(number)
                    elif type(number) is not int or not 1<=number<=9007199254740991:raise ValueError('Exact decimal revision required')
                    report_reply(reports.update(token,workspace,path[3],number,value.get('leaseToken'),payload=value.get('payload'),progress=value.get('progress'),status=value.get('status'),error_message=value.get('errorMessage'),request_key=value.get('requestKey')));return
                self.reply(405,{'error':'Method not allowed'});return
            if path==['observe','evidence'] and self.command=='GET':
                from .trace_evidence import TraceEvidence, MAX_EVIDENCE_BYTES
                view=params.get('view')
                if view not in (None,'execution','outcome-edit'):raise ValueError('Unsupported evidence view')
                evidence=TraceEvidence(runtime.queries,runtime.authorized,allow_missing_session=view=='outcome-edit')
                read=evidence.read_execution if view=='execution' else evidence.read
                respond(read(token,workspace,task_id=params.get('taskId'),execution_id=params.get('executionId'),trace_ref=params.get('traceRef')),limit=MAX_EVIDENCE_BYTES+1024);return
            if path==['observe','agent-traces'] and self.command=='POST':
                import time
                from .agent_traces import AgentTraceRecorder,AgentTracePending,MAX_RECORD_BYTES
                value,error=self.body(max_bytes=MAX_RECORD_BYTES+4096)
                if error:self.reply(error,{'error':'Bounded Agent snapshot required'});return
                context=value.get('context',{})
                if not isinstance(context,dict):raise ValueError('Agent context required')
                def verify_turn():
                    if context.get('experiment_id'):
                        if context.get('diagnosis_run_id') or context.get('diagnosis_session_id') or context.get('report_run_id'):raise ValueError('Agent recording has conflicting origins')
                        from .experiments import ExperimentStore
                        ExperimentStore(runtime.control).authorize_recording(token,workspace,{'experiment_id':context['experiment_id'],'attempt_id':context.get('experiment_attempt_id'),'fence':context.get('experiment_fence'),'lease_owner':context.get('experiment_lease_owner')},public_execution=context.get('experiment_recording_kind')=='execution')
                    if context.get('diagnosis_run_id'):
                        if any(context.get(key) for key in ('experiment_id','diagnosis_session_id','report_run_id')):raise ValueError('Agent recording has conflicting origins')
                        from .diagnosis_runs import DiagnosisRuns
                        DiagnosisRuns(runtime.control).authorize_recording(token,workspace,{'diagnosis_id':context['diagnosis_run_id'],'attempt_id':context.get('diagnosis_attempt_id'),'fence':context.get('diagnosis_fence'),'lease_owner':context.get('diagnosis_lease_owner')})
                    if context.get('diagnosis_session_id'):
                        from .diagnosis import TraceDiagnosis
                        renewed=TraceDiagnosis(runtime.control).renew(token,workspace,context['diagnosis_session_id'],request_key=context.get('request_key'),lease_owner=context.get('lease_owner'),turn_fence=int(context.get('turn_fence')))
                        if renewed['trace_id']!=context.get('parent_trace_id'):raise Forbidden('Agent parent does not match diagnosis')
                    if context.get('report_run_id'):
                        if context.get('diagnosis_session_id'):raise ValueError('Agent recording has conflicting origins')
                        from .trace_reports import TraceReports
                        report=TraceReports(runtime.queries,runtime.authorized).authorize_recording(token,workspace,context['report_run_id'],context.get('report_lease_token'))
                        if report['parent_trace_id']!=context.get('parent_trace_id'):raise Forbidden('Agent parent does not match report')
                verify_turn()
                recorder=AgentTraceRecorder(runtime.control,runtime.ingest);result=recorder.record(token,workspace,value)
                deadline=time.monotonic()+290
                for batch in result['batch_refs']:
                    while True:
                        receipt=runtime.ingest.batch_status(token,workspace,batch['batch_id'])
                        if receipt['state']=='indexed':break
                        if receipt['state']=='failed' or time.monotonic()>=deadline:raise AgentTracePending('Agent snapshot is not indexed; retry identical input')
                        runtime.stop.wait(.1)
                        if runtime.stop.is_set():raise AgentTracePending('Agent snapshot is pending')
                verify_turn();result['state']='indexed';respond(result);return
            if path[:3]==['observe','traces','import'] and len(path)==3 and self.command=='POST':
                import time
                from .trace_transfer import LegacyTraceTransfer, TraceTransferPending
                value,error=self.body(max_bytes=50*1024*1024)
                if error:self.reply(error,{'error':'JSON bundle required or body too large'});return
                transfer=LegacyTraceTransfer(runtime.control,runtime.queries,runtime.authorized,metadata,runtime.ingest)
                result=transfer.import_bundle(token,workspace,value.get('bundle'),receipt_key=self.headers.get('Idempotency-Key'))
                deadline=time.monotonic()+290
                for batch in result.batch_refs:
                    while True:
                        receipt=runtime.ingest.batch_status(token,workspace,batch['batch_id'])
                        if receipt['state']=='indexed':break
                        if receipt['state']=='failed' or time.monotonic()>=deadline:raise TraceTransferPending(result.batch_refs)
                        runtime.stop.wait(.1)
                        if runtime.stop.is_set():raise TraceTransferPending(result.batch_refs)
                transfer.mark_completed(token,workspace,result)
                respond(dict(success=True,fileName=value.get('fileName') if isinstance(value.get('fileName'),str) else None,**result));return
            if path==['observe','traces','export'] and self.command=='GET':
                from .trace_transfer import LegacyTraceTransfer
                if not params.get('executionId'):raise ValueError('executionId required')
                transfer=LegacyTraceTransfer(runtime.control,runtime.queries,runtime.authorized,metadata,runtime.ingest)
                respond(transfer.export(token,workspace,params['executionId']),limit=128*1024*1024);return
            if path==['observe','data']:
                if self.command=='GET':
                    size = str(params.get('pageSize',''))
                    measure(size=int(size) if re.fullmatch('[0-9]{1,3}',size) else 0)
                    respond(listing.read(token,workspace,params))
                    return
                value=body()
                if value is None:return
                ref=value.get('upload_id') or value.get('task_id')
                kind='execution' if value.get('upload_id') else 'task'
                if not ref:raise ValueError('explicit Trace identity is required')
                if self.command=='DELETE':
                    with runtime.control.read_transaction() as con:
                        alias=con.execute('SELECT trace_id FROM trace_legacy_ids WHERE workspace_id=? AND alias_kind=? AND alias_id=?',(workspace,kind,ref)).fetchone()
                    deleted=metadata.delete(token,workspace,alias[0] if alias else ref)
                    respond({'success':True,'count':int(deleted)});return
                if self.command=='PATCH':
                    route=metadata.resolve(token,workspace,ref,kind)
                    key='user_feedback' if 'user_feedback' in value else 'label' if 'label' in value else 'query' if isinstance(value.get('query'),str) else 'final_result' if isinstance(value.get('final_result'),str) else None
                    changes={key:value[key]} if key else {}
                    # Result editing also schedules evaluation in the existing workflow; that handoff must precede publishing an edit.
                    if 'final_result' in changes:raise Conflict('result editing requires the evaluation handoff to be configured')
                    if key=='query':
                        raise Forbidden('Query editing requires the private frozen routing handoff')
                    else:metadata.patch(token,workspace,route['trace_id'],changes)
                    records=listing.read(token,workspace,{'executionId':route['execution_id']})
                    record=records[0] if records else dict(task_id=route['task_id'],upload_id=route['execution_id'],**changes)
                    respond({'success':True,'record':record,'message':'用户反馈已更新' if 'user_feedback' in changes else 'Label 已更新' if 'label' in changes else 'Query 已更新'});return
            if path==['observe','session'] and self.command=='GET':
                ref=params.get('taskId')
                if not ref:raise ValueError('taskId required')
                route=metadata.resolve(token,workspace,ref)
                view=params.get('view','full');index=params.get('index')
                if index is not None:
                    if not re.fullmatch(r'[0-9]{1,8}',index):raise ValueError('invalid interaction index')
                    index=int(index)
                if params.get('paged')=='1' and (view not in ('interaction','interactions') or params.get('spanId')):
                    result=reads.session_page(token,workspace,route['trace_id'],params.get('cursor'),params.get('spanId'),index or 0)
                else:
                    result=reads.session(token,workspace,route['trace_id'],view=view,index=index)
                annotations=metadata.properties(token,workspace,route['trace_id'])
                for key in ('label','query'):
                    if key in annotations.get('override_fields',[]):result[key]=annotations.get(key)
                result['taskId']=route['task_id']
                if isinstance(result.get('execution'),dict):result['execution'].update(id=route['execution_id'],taskId=route['task_id'])
                respond(result,limit=128*1024*1024);return
            if path==['tags']:
                if self.command=='GET':respond(metadata.list_tags(token,workspace,params.get('kind')));return
                if self.command=='POST':
                    value=body()
                    if value is not None:respond(metadata.create_tag(token,workspace,value),201)
                    return
            if len(path)==2 and path[0]=='tags':
                if self.command=='DELETE':metadata.delete_tag(token,workspace,path[1]);respond({'success':True});return
                if self.command in ('PUT','PATCH'):
                    value=body()
                    if value is not None:respond(metadata.update_tag(token,workspace,path[1],value))
                    return
            if len(path)==3 and path[0]=='executions' and path[2]=='tags':
                route=metadata.resolve(token,workspace,path[1],'execution');trace=route['trace_id']
                if self.command=='GET':respond({'tags':metadata.get_trace_tags(token,workspace,trace)});return
                if self.command=='DELETE':
                    if not params.get('tagId'):raise ValueError('tagId required')
                    respond({'tags':metadata.remove_trace_tag(token,workspace,trace,params['tagId'])});return
                if self.command in ('PUT','POST'):
                    value=body()
                    if value is not None:
                        method=metadata.replace_trace_tags if self.command=='PUT' else metadata.add_trace_tags
                        respond({'tags':method(token,workspace,trace,value.get('tagIds',[]))})
                    return
            self.reply(404,{'error':'Unknown compatibility route'})

        def dispatch(self):
            parsed=urllib.parse.urlsplit(self.path)
            if len(self.path)>16384 or parsed.scheme or parsed.netloc:raise ValueError('invalid path')
            query=urllib.parse.parse_qs(parsed.query,keep_blank_values=True,max_num_fields=32)
            if any(len(values)!=1 for values in query.values()):raise ValueError('duplicate query field')
            params={key:values[0] for key,values in query.items()}
            pieces=[urllib.parse.unquote(p,errors='strict') for p in parsed.path.split('/') if p]
            def number(name,default):
                value=params.get(name)
                if value is None:return default
                if not re.fullmatch(r'-?[0-9]{1,20}',value):raise ValueError('invalid number')
                return int(value)
            if self.command=='GET' and pieces==['v1','health']:
                status, health = runtime.readiness()
                self.reply(status, {**health,'http':self.server.http_metrics()});return
            if self.command=='POST' and pieces==['v1','compat','benchmarks'] and params=={'catalog':'platform'}:
                from .benchmark_presets import catalog_request
                from .controller_protocol import verify_controller_proof
                value,error=self.body(max_bytes=128*1024*1024)
                if error:self.reply(error,{'error':'Bounded preset JSON required'});return
                if not verify_controller_proof(runtime.controller_key_file,'benchmark-presets/v1','platform-presets','platform-presets',self.request_body_hash,self.headers.get('x-storage-controller-proof')):
                    raise Forbidden('Platform preset controller required')
                self.reply(200,{'value':catalog_request(runtime.control,value)});return
            if self.command=='POST' and pieces==['v1','compat','platform-control-capability']:
                from .controller_protocol import verify_controller_proof
                from .platform_controls import PlatformControls
                value,error=self.body(max_bytes=128*1024*1024)
                if error:self.reply(error,{'error':'Bounded control capability JSON required'});return
                if not verify_controller_proof(runtime.controller_key_file,'platform-control-bootstrap/v1','platform-capability','platform-capability',self.request_body_hash,self.headers.get('x-storage-controller-proof')):raise Forbidden('Verified control capability producer required')
                self.reply(200,{'value':PlatformControls(runtime.control).capability_dispatch(value)},max_bytes=128*1024*1024);return
            if self.command == 'POST' and pieces == ['v1', 'compat', 'web-accounts']:
                from .controller_protocol import verify_controller_proof
                from .platform_controls import PlatformControls
                from .web_accounts import WebAccounts
                value, error = self.body(max_bytes=16384)
                if error:
                    self.reply(error, {'error': 'Bounded account request required'})
                    return
                if not isinstance(value, dict):
                    raise ValueError('Invalid account request')
                if not verify_controller_proof(runtime.controller_key_file, 'web-accounts/v1', 'web-accounts', 'web-accounts', self.request_body_hash, self.headers.get('x-storage-controller-proof')):
                    raise Forbidden('Verified Web account controller required')
                token = self.token() if value.get('authority') == 'admin' else None
                result = WebAccounts(PlatformControls(runtime.control)).dispatch(value, token)
                self.reply(200, {'value': result})
                return
            if self.command=='POST' and pieces==['v1','compat','platform-control-bootstrap']:
                from .controller_protocol import verify_controller_proof
                from .platform_controls import PlatformControls
                value,error=self.body(max_bytes=16384)
                if error:self.reply(error,{'error':'Bounded login assertion required'});return
                if not isinstance(value,dict):raise ValueError('Fixed private control action required')
                background=value.get('action') in {'background_actors','background_actor'}
                producer='platform-background' if background else 'platform-login'
                if not verify_controller_proof(runtime.controller_key_file,'platform-control-bootstrap/v1',producer,producer,self.request_body_hash,self.headers.get('x-storage-controller-proof')):raise Forbidden('Verified private control producer required')
                controls=PlatformControls(runtime.control);result=controls.background_actors(value) if background else controls.bootstrap_login(value)
                self.reply(200,{'value':result},max_bytes=4*1024*1024);return
            if self.command=='POST' and pieces==['v1','auth','login']:
                body,error=self.body()
                if error:self.reply(error,{'error':'JSON body required or body too large'});return
                self.reply(200,runtime.login(body.get('username'),body.get('password')));return
            if self.command=='POST' and pieces==['v1','compat','benchmark-callback']:
                import base64
                from .benchmark_core import BenchmarkStore
                from .trace_evidence import TraceEvidence
                from .controller_protocol import verify_controller_proof
                capabilities=self.headers.get_all('x-agent-insight-callback-token') or []
                if len(capabilities)!=1 or not re.fullmatch(r'bcap_[A-Za-z0-9_-]+\.[a-f0-9]{64}',capabilities[0]) or len(capabilities[0])>4096:raise Unauthorized('Benchmark callback capability required')
                value,error=self.body(max_bytes=128*1024*1024)
                if error:self.reply(error,{'error':'Bounded Benchmark callback JSON required'});return
                encoded=capabilities[0][5:].split('.')[0]
                try:
                    identity=json.loads(base64.b64decode(encoded+'='*(-len(encoded)%4),altchars=b'-_',validate=True));principal=identity['principal_id'];workspace=identity['workspace_id']
                except (ValueError,KeyError,TypeError):raise Unauthorized('Invalid Benchmark callback capability') from None
                action=value.get('action');verified=False;device=None
                if action in {'load_work','load_next_work','load_normalization_work','evaluation_prepare','normalize_commit','load_child_dispatch','child_dispatch_checkpoint','normalization_fail','submission_reject','claim_next_execution','execution_stage'}:
                    verified=verify_controller_proof(runtime.controller_key_file,'experiment-frozen-assets/v1',principal,workspace,self.request_body_hash,self.headers.get('x-storage-controller-proof'))
                    if not verified:raise Forbidden('Private Benchmark definition attestation required')
                supplied=self.headers.get_all('x-benchmark-device-client') or []
                if supplied or 'verified_device_client_id' in value:
                    if len(supplied)!=1 or not supplied[0] or supplied[0]!=value.get('verified_device_client_id') or not verify_controller_proof(runtime.controller_key_file,'benchmark-device/v1',principal,workspace,self.request_body_hash,self.headers.get('x-storage-benchmark-device-proof')):raise Forbidden('Private Benchmark device attestation required')
                    device=supplied[0]
                result=BenchmarkStore(runtime.control,controller_key_file=runtime.controller_key_file,definitions_verifier=(lambda *_:True) if verified else None,device_verifier=(lambda client,_:client==device) if device else None,evidence=TraceEvidence(runtime.queries,runtime.authorized),facts=runtime.facts).callback(action,capabilities[0],value,verified_device_client_id=device)
                self.reply(200,{'value':result},max_bytes=128*1024*1024);return
            if self.command=='POST' and pieces==['v1','compat','fault-injection']:
                from .controller_protocol import verify_controller_proof
                from .fault_injection import FaultInjection
                value,error=self.body(max_bytes=16*1024*1024)
                if error:self.reply(error,{'error':'Bounded FI JSON required'});return
                if set(value)-{'action','payload','username','capability'}:raise ValueError('Fixed FI request required')
                capability=value.get('capability');service=FaultInjection(runtime.control)
                if capability:
                    if not isinstance(capability,dict) or set(capability)-{'type','credential_hash','client_id'} or capability.get('type')!='device' or not re.fullmatch('[a-f0-9]{64}',capability.get('credential_hash','')):raise Forbidden('Actual device capability required')
                    service.records.capability=capability
                    with runtime.control.read_transaction() as con:
                        scope,row=service.records._capability_scope(con);workspace=row['workspace_id'];username=row['legacy_username']
                    principal='device:'+capability['credential_hash'];token='internal-fi-device'
                    if params.get('workspace_id') and params['workspace_id']!=workspace:raise Forbidden('Device workspace differs')
                else:
                    token=self.token();workspace=runtime.workspace(token,params.get('workspace_id'),None);scope=runtime.iam.scope(token);principal=scope.principal_id;username=value.get('username')
                if not verify_controller_proof(runtime.controller_key_file,'fault-injection/v1',principal,workspace if not capability or value.get('action')!='identity' else 'device',self.request_body_hash,self.headers.get('x-storage-controller-proof')):raise Forbidden('Private FI controller attestation required')
                result=service.dispatch(token,workspace,value.get('action'),value.get('payload',{}),username=username,capability=capability)
                self.reply(200,{'value':result},max_bytes=16*1024*1024);return
            token=self.token()
            if pieces[:2]==['v1','compat']:
                self.dispatch_compat(token,pieces,params);return
            if self.command=='GET' and pieces==['v1','auth','me']:
                self.reply(200,runtime.profile(token));return
            if self.command=='POST' and pieces==['v1','auth','logout']:
                runtime.iam.revoke_credential(token);self.reply(200,{'ok':True});return
            if self.command=='POST' and pieces==['v1','ingest','otlp']:
                if not token.startswith('api_'):raise Forbidden('API credential required')
                workspace=runtime.workspace(token,self.headers.get('X-Workspace-Id'),'write')
                body,error=self.body()
                if error:self.reply(error,{'error':'JSON body required or body too large'});return
                receipt=runtime.ingest.accept(token,workspace,body,receipt_key=self.headers.get('Idempotency-Key'))
                self.reply(409 if receipt['state']=='failed' else 200,receipt);return
            if self.command!='GET':self.reply(404,{'error':'Unknown route'});return
            if len(pieces)==3 and pieces[:2]==['v1','batches']:
                # The batch API permits write-only collectors to inspect their own durable receipts.
                scope=runtime.iam.scope(token)
                explicit=params.get('workspace_id')
                workspace=explicit or (runtime.default_workspace if runtime.default_workspace in scope.allowed_workspace_ids else None)
                if not workspace and len(scope.allowed_workspace_ids)==1:workspace=scope.allowed_workspace_ids[0]
                if not workspace:raise ValueError('workspace selection required')
                self.reply(200,runtime.ingest.batch_status(token,workspace,pieces[2]));return
            if pieces[:2]!=['v1','traces']:self.reply(404,{'error':'Unknown route'});return
            workspace=runtime.workspace(token,params.get('workspace_id'),'read')
            if len(pieces)==2:
                self.reply(200,runtime.queries.list_traces(token,workspace,limit=number('limit',50),cursor=params.get('cursor') or None,status=params.get('status') or None,agent=params.get('agent') or None,search=params.get('search') or None));return
            trace=identifier(pieces[2]);route=runtime.queries.route(token,workspace,trace);bucket=route['trace_bucket']
            if len(pieces)==3:self.reply(200,runtime.queries.summary(token,workspace,trace));return
            if pieces[3]!='spans':self.reply(404,{'error':'Unknown route'});return
            if len(pieces)==4:
                limit=number('limit',200)
                if not 1<=limit<=200:raise ValueError('Span page size must be1..200')
                after=params.get('after_span_id','');status=params.get('status') or None
                if status not in (None,'done','failed','running','unknown'):raise ValueError('invalid Span status')
                search=params.get('search') or None
                if search and len(search)>256:raise ValueError('search too long')
                rows=runtime.authorized.read_spans(token,workspace,bucket,trace,limit=limit,after_span_id=after,status=status,parent_span_id=params.get('parent_span_id'),search=search)
                self.reply(200,{'items':rows,'next_span_id':rows[-1]['span_id'] if len(rows)==limit else None});return
            span=identifier(pieces[4])
            if len(pieces)==5:
                self.reply(200,{'span':runtime.authorized.read_span(token,workspace,bucket,trace,span)});return
            if len(pieces)==6 and pieces[5]=='payload':
                rev=params.get('revision');section=params.get('section')
                if not rev or not section:raise ValueError('exact payload revision and section required')
                limit=number('limit',4)
                if not 1<=limit<=4:raise ValueError('payload page size must be1..4')
                self.reply(200,runtime.authorized.read_payload(token,workspace,bucket,trace,span,rev,section,after_chunk=number('after_chunk',-1),limit=limit));return
            self.reply(404,{'error':'Unknown route'})
    return Server((host,port),Handler)


def runtime_from_config(path, *, warn_invalid_capacity=True):
    from .control import SQLiteControlStore
    from .clickhouse import ClickHouseStore
    from .migrations import load_migrations
    target=Path(path)
    if target.is_symlink() or not target.is_file() or target.stat().st_mode & 0o077:raise ValueError('config must be a private regular file')
    config=json.loads(target.read_text())
    capacity=request_capacity(config.get('max_concurrent_requests', DEFAULT_REQUEST_CAPACITY), warn=warn_invalid_capacity)
    backend=config['control']['backend']
    if backend=='sqlite' and 'endpoint' in config['control']:
        from .sqlite_network import NetworkSQLiteStore
        control = NetworkSQLiteStore(config['control'])
    elif backend=='sqlite':
        database=Path(config['control']['database'])
        if not database.is_absolute() or not database.is_file():raise ValueError('existing explicit absolute database required')
        control=SQLiteControlStore(database)
    elif backend=='mariadb':
        from .mariadb import MariaDBControlStore
        settings=config['control']
        if set(settings)-{'backend','dsn','artifacts'}:raise ValueError('MariaDB requires a database in its DSN')
        control=MariaDBControlStore.from_dsn(settings['dsn'],artifact_directory=settings['artifacts'])
    elif backend in ('postgresql','opengauss'):
        from .relational import PostgreSQLControlStore,OpenGaussControlStore
        cls=PostgreSQLControlStore if backend=='postgresql' else OpenGaussControlStore
        pool=config['control'].get('connection_pool',{} if backend=='postgresql' else None)
        control=cls.from_dsn(config['control']['dsn'],schema=config['control']['schema'],artifact_directory=config['control']['artifacts'],connection_pool=pool)
    else:raise ValueError('unknown transactional backend')
    try:
        pending_limit=config.get('max_pending_ingest_batches',256)
        if type(pending_limit) is not int or not 1<=pending_limit<=10000:raise ValueError('max_pending_ingest_batches must be between 1 and 10000')
        control.max_pending_ingest_batches=pending_limit
        if backend=='mariadb' and control.inspect()=='empty':raise ValueError('explicit schema initialization is required before service startup')
        plan=control.migration_plan()
        if plan['current_version']!=len(load_migrations(backend)) or plan['pending']:raise ValueError('explicit schema upgrade is required before service startup')
        facts=ClickHouseStore(**config['clickhouse'])
        facts.check_schema()
        runtime=TraceRuntime(control,facts,cursor_secret=bytes.fromhex(config['cursor_secret_hex']),default_workspace=config.get('default_workspace'),controller_key_file=config.get('controller_key_file'))
        runtime.max_concurrent_requests=capacity
        optimization=config.get('trace_list_optimization',{})
        if not isinstance(optimization,dict) or set(optimization)-{'enabled'} or type(optimization.get('enabled',True)) is not bool:
            raise ValueError('invalid trace_list_optimization options')
        runtime.queries.optimize_lists=optimization.get('enabled',True)
        return runtime,config
    except BaseException:
        close=getattr(control,'close',None)
        if callable(close):close()
        raise


def main(argv=None):
    import argparse,signal,threading
    parser=argparse.ArgumentParser(description='Loopback Trace ingestion and query service; requires an explicitly initialized isolated target')
    parser.add_argument('--config',required=True)
    args=parser.parse_args(argv)
    runtime,config=runtime_from_config(args.config)
    server=create_server(runtime,port=config['port'])
    if config.get('worker_enabled',True):runtime.start_worker()
    def stop(*_):threading.Thread(target=server.shutdown,daemon=True).start()
    signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
    try:server.serve_forever()
    finally:server.server_close();runtime.close()


if __name__=='__main__':main()
