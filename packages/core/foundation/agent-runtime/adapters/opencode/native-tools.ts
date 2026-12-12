import { createServer, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import type { AgentRuntimeInput, AgentRuntimeOutput } from '../..';
import type { CallContext } from '../../../common/context/call-context';
import type { Logger } from '../../../common/logging/logger';
import { ApplicationError } from '../../../common/errors/runtime';
import { calculate } from './calculate';

export const maximumToolSessionMs = 60 * 60_000;

export interface NativeToolBridge {
  readonly url:string; readonly token:string;
  readonly tools:readonly string[]; readonly readOnlyTools:readonly string[];
}
const failure=(code:string,message:string)=>new ApplicationError({code,category:'upstream-failure',safeMessage:message,retryable:true});

/** The bridge exposes only declared tools. Model requests go directly through
 * the platform's existing, isolated OpenCode provider configuration. */
export async function runNativeToolSession(context:CallContext,input:AgentRuntimeInput,options:{
  execute(context:CallContext,input:AgentRuntimeInput,bridge:NativeToolBridge):Promise<{text:string;sessionId?:string}>;
  logger?:Logger;instanceId?:string;
}):Promise<AgentRuntimeOutput> {
  const timeout=input.timeoutMs??120000;
  if(!Number.isSafeInteger(timeout)||timeout<1||timeout>maximumToolSessionMs||!input.tools?.length||
    new Set(input.tools.map(tool=>tool.name)).size!==input.tools.length||
    input.tools.some(tool=>!/^[a-z_]{1,32}$/.test(tool.name)||tool.name==='calculate'))
    throw failure('AGENT_RUNTIME_INPUT_INVALID','Invalid native tool execution input.');
  const token=randomBytes(32).toString('hex'),id=randomBytes(16).toString('hex');
  const server=createServer();const completed=new AbortController();const deadline=AbortSignal.timeout(timeout);
  const scope={...context,signal:AbortSignal.any([...(context.signal?[context.signal]:[]),completed.signal,deadline])};
  let verified=false,count=0;const started=Date.now();
  const log=(level:'info'|'warn',message:string,code?:string)=>options.logger?.log(level,message,
    {requestId:context.requestId,module:'agent-runtime',instanceId:options.instanceId??'opencode',...(code&&{code})},
    {operation:'agent.tools.complete',toolCount:count,durationMs:Date.now()-started});
  const reply=(res:ServerResponse,status:number,value:unknown)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  server.on('request',async(req,res)=>{
    try {
      if(req.url!=='/'+id+'/mcp'||req.headers.authorization!=='Bearer '+token){reply(res,403,{error:'Forbidden'});return;}
      if(req.method!=='POST'){res.writeHead(405);res.end();return;}
      const chunks:Buffer[]=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>512*1024)throw failure('AGENT_RUNTIME_CONTEXT_LIMIT','Tool input exceeds its limit.');chunks.push(chunk);}
      const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(body.id===undefined){res.writeHead(202);res.end();return;}
      let result:unknown;
      if(body.method==='initialize')result={protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'platform-agent-tools',version:'1'}};
      else if(body.method==='ping')result={};
      else if(body.method==='tools/list')result={tools:[...input.tools!.map(tool=>({name:tool.name,description:tool.description,
        inputSchema:tool.inputSchema??{type:'object',additionalProperties:true}})),{name:'calculate',description:'Bounded JavaScript numerical check; no filesystem, network, processes or host bindings.',
        inputSchema:{type:'object',properties:{source:{type:'string',maxLength:12000}},required:['source'],additionalProperties:false}}]};
      else if(body.method==='tools/call'){
        const name=body.params?.name,args=body.params?.arguments??{};count++;
        try {
          scope.signal.throwIfAborted();
          let output:unknown;
          if(verified)output='Verification already succeeded. Finish now.';
          else if(name==='calculate')output=await calculate(scope,args.source);
          else {
            const tool=input.tools!.find(tool=>tool.name===name);
            if(!tool)throw failure('AGENT_RUNTIME_TOOL_REJECTED','Unknown tool.');
            const response=await tool.invoke(scope,args,{readOnly:false});output=response.output;
            if(response.completed)verified=true;
          }
          result={content:[{type:'text',text:typeof output==='string'?output:JSON.stringify(output)}]};
          await input.onEvent?.({kind:'tool',name,status:'completed'});
        } catch(error){
          const code=error instanceof ApplicationError?error.definition.code:'AGENT_RUNTIME_TOOL_REJECTED';
          log('warn','Agent native tool rejected',code);
          await input.onEvent?.({kind:'tool',name,status:'rejected',code});
          result={isError:true,content:[{type:'text',text:JSON.stringify({error:code,message:error instanceof ApplicationError?error.definition.safeMessage:'The tool failed.'})}]};
        }
      }else{reply(res,200,{jsonrpc:'2.0',id:body.id,error:{code:-32601,message:'Method not found'}});return;}
      // The trusted completion tool is the boundary. Stop the CLI before a
      // tool acknowledgement could start an unnecessary farewell model turn.
      if(verified){completed.abort();res.destroy();return;}
      reply(res,200,{jsonrpc:'2.0',id:body.id,result});
    }catch{if(!res.headersSent)reply(res,400,{error:'Invalid tool request'});else res.destroy();}
  });
  try {
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const address=server.address() as {port:number};
    const result=await options.execute(scope,input,{url:`http://127.0.0.1:${address.port}/${id}/mcp`,token,
      tools:[...input.tools.map(tool=>tool.name),'calculate'],readOnlyTools:[...input.tools.filter(tool=>tool.readOnly).map(tool=>tool.name),'calculate'],
    }).catch(error=>{
      if(verified&&!context.signal?.aborted)return {text:'Verified.'};
      if(deadline.aborted&&!context.signal?.aborted)throw failure('AGENT_RUNTIME_TIMEOUT','The agent exceeded its execution timeout.');
      throw error;
    });
    context.signal?.throwIfAborted();
    if(!verified&&input.requireToolCompletion!==false)throw failure('AGENT_RUNTIME_VERIFICATION_REQUIRED','The required verification tool did not complete.');
    return {...result,artifacts:[]};
  }finally{
    completed.abort();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    log('info','Agent native run settled');
  }
}
