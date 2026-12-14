"""Test-only oracle: execute the preserved pre-migration scripts, never a runtime dependency."""
import sys,json,io,contextlib,importlib
from pathlib import Path
root=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(root/'extensions/diagnosis/skills/diagnosis/scripts'))
def call(c):
 m=importlib.import_module(c['module']);fn=getattr(m,c['function']);args=c.get('args',[])
 for i in c.get('paths',[]):args[i]=Path(args[i])
 for i in c.get('sets',[]):args[i]=set(args[i])
 if c['function']=='check_development':args[3]={int(k):v for k,v in args[3].items()}
 if c['function']=='parse_select':args[1]={int(k):v for k,v in args[1].items()}
 if c['function']=='check_point':args[1]={int(k):v for k,v in args[1].items()}
 buf=io.StringIO()
 try:
  with contextlib.redirect_stdout(buf):result=fn(*args,**c.get('kwargs',{}))
  if hasattr(result,'__next__'):result=list(result)
  if isinstance(result,set):result=sorted(result)
  if c.get('registry'):
   result={'vocab':result.vocab(),'errors':result.errors,'order':result.order,'post_order':result.post_order,'routable':result.routable_ids(),'non_routable':result.non_routable_ids()}
  return {'result':result,'stdout':buf.getvalue()}
 except (Exception,SystemExit) as e:return {'error':str(e),'exit':e.code if isinstance(e,SystemExit) and isinstance(e.code,int) else 1,'stdout':buf.getvalue()}
print(json.dumps([call(c) for c in json.load(sys.stdin)],ensure_ascii=False))
