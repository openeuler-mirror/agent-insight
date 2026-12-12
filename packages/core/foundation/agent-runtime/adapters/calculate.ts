import type { AgentRuntimeTool } from '../interfaces/agent-runtime';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CallContext } from '../../common/context/call-context';

const execute=promisify(execFile);
/** Bounded numeric checks run in a separate, permission-restricted process.
 * The VM receives no host objects or functions; Node permissions add process-level containment.
 */
export async function calculate(context:CallContext,source:unknown):Promise<string> {
  if(typeof source!=='string'||!source.trim()||source.length>12000)throw new Error('Provide at most 12000 characters of JavaScript.');
  const program=`const vm=require('node:vm');const source=Buffer.from(process.argv[1],'base64').toString();
const result=vm.runInNewContext(source,Object.create(null),{timeout:1000,contextCodeGeneration:{strings:false,wasm:false}});
const text=JSON.stringify(result);if(!text||text.length>16000)throw Error('Return a bounded JSON value.');process.stdout.write(text);`;
  const {stdout}=await execute(process.execPath,['--permission','--max-old-space-size=64','--disallow-code-generation-from-strings','-e',program,Buffer.from(source).toString('base64')],
    {timeout:2000,maxBuffer:20000,signal:context.signal,env:{}});
  return stdout;
}

/** Expose the same isolated numerical checker to both tool protocols. */
export const calculationTool: AgentRuntimeTool = {
  name: 'calculate', readOnly: true,
  description: 'Bounded JavaScript numerical check; no filesystem, network, processes or host bindings.',
  inputSchema: { type: 'object', properties: { source: { type: 'string', maxLength: 12000 } }, required: ['source'], additionalProperties: false },
  async invoke(context, input) { return { output: await calculate(context, input.source) }; },
};
