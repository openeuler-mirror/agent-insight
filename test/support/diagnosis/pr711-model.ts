import type { ObservationSpan } from '../../../packages/core/observation/interfaces/trace-service';
export const traceId = 'ab'.repeat(16);
export const rootId = '11'.repeat(8);
export const context = { projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'diagnosis-original-request' };
export const spans: ObservationSpan[] = [
  { traceId, spanId: rootId, name: 'exporter', startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000004000000000',
    attributes: { kind: 'agent', requestMessages: [{role:'user',content:'Export all three rows.'}],
      'skill.name':'exporter', 'skill.version':2, 'skill.digest':'sha256:'+'e'.repeat(64) } },
  ...['Use only the first page.', 'Exported two rows.', 'The next batch will import the incomplete export.'].map((content,index) => ({
    traceId, spanId: String(index+2).repeat(16), parentSpanId: rootId, name:'model-'+index,
    startTimeUnixNano: String(1700000001000000000n+BigInt(index)*1000000000n), endTimeUnixNano: String(1700000001500000000n+BigInt(index)*1000000000n),
    attributes: {kind:'llm',output:content},
  })),
];
export function protocolModel(mode: 'empty' | 'finding' | 'invalid-quote' = 'finding', resume = false) {
  let index=0;
  let actions: object[]=[];
  let delegates=0;
  let initialized=false;
  return {
    get calls() { return index; }, get delegates() { return delegates; },
    async complete(_context: unknown, prompt: string) {
      const history=prompt.split('\nTool history:\n').at(-1)!;
      if (prompt.includes('\nIndependent read-only context;')) {
        if (!history) { delegates++; return {text:JSON.stringify({tool:'read',path:'trajectory.json'})}; }
        return {text:JSON.stringify({tool:'done',answer:'Independent search cites the first-page decision in the saved trajectory.'})};
      }
      if (index++===0) return {text:JSON.stringify({tool:'read',path:'trajectory.json'})};
      if (!initialized) {
        initialized=true;
        const trajectory=JSON.parse(JSON.parse(history.split('\n')[0]).output.content);
        const [requirement,root,manifestation,downstream]=trajectory.events;
        const point=(event: {event_id:string;step_index:number},note:string)=>({event_id:event.event_id,step_index:event.step_index,note});
        const c={candidate_id:'2:plan.req_omission',step_index:2,fm_id:'plan.req_omission',level:'高',note:'Missing one requested row'};
        const early={candidate_id:'2:input.error',step_index:2,fm_id:'input.error',level:'初筛排除',note:'Original requirement is complete',confirmed:false,
          reason:'The original request requires all three rows.',disposition:{status:'excluded',reason:'The original request requires all three rows.'},
          exclusion_evidence:[{event_id:requirement.event_id,quote:'Export all three rows.'}]};
        const finding={fm_type:'plan.req_omission',name:'Omitted records',level:'高',confidence:'高',lifecycle:'active',silent:true,
          summary:['The export included only two of the three requested rows.','It processed just the first page.'],
          development:{manifestation:point(manifestation,'Omitted one row'),direct_cause:point(root,'Only the first page was used'),root_cause:point(root,'Chosen first page'),
            additional_points:[{kind:'requirement',...point(requirement,'Export all rows')}]},
          evidence:[{event_id:root.event_id,quote:mode==='invalid-quote'?'An invented quotation.':'Use only the first page.',explanation:'The plan skipped later pages.'},
            {event_id:manifestation.event_id,quote:'Exported two rows.',explanation:'One requested row is missing.'}],
          impacts:[{kind:'observed',summary:'Delivery is one row short',evidence:[{event_id:manifestation.event_id,quote:'Exported two rows.'}]},
            {kind:'risk',summary:'The next batch may process incomplete data',evidence:[{event_id:downstream.event_id,quote:'The next batch will import the incomplete export.'}]}],
          fix:{actions:[{dimension:'skill',action:'Export every page'},{dimension:'harness',action:'Reject an incomplete export'}],verification:'Count three rows'}};
        const write=(path:string,body:unknown)=>({tool:'write',path,content:JSON.stringify(body)});
        const stage=(name:string)=>({tool:'javascript',script:'diagnosis_stage.js',args:[name,'--require-disposition']});
        actions=mode==='empty'?[write('candidates.json',[]),stage('scan')]:[
          write('candidates.json',[c,early]),stage('scan'),{tool:'delegate',task:'Independent linear root-cause search in trajectory.json for candidate 2:plan.req_omission.'},
          {tool:'delegate',task:'Independent bisection root-cause search in trajectory.json for candidate 2:plan.req_omission.'},
          write('candidates.json',[{...c,confirmed:true,disposition:{status:'reported'}},early]),write('output.json',[{step_index:2,event_id:manifestation.event_id,fm_list:[finding]}]),stage('review'),stage('verify'),
        ];
        if (resume) actions = actions.slice(2);
      }
      const action=actions.shift()??{tool:'javascript',script:'diagnosis_stage.js',args:['verify','--require-disposition']};
      return {text:JSON.stringify(action)};
    },
  };
}
