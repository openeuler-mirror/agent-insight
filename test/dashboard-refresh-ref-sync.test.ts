/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { pollDashboard } from '../src/lib/client/dashboard-read';

test('dashboard polls after completion, retains the last result on temporary failure and clears errors on recovery',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  Object.defineProperty(globalThis,'document',{configurable:true,value:{visibilityState:'visible'}});
  t.after(()=>Reflect.deleteProperty(globalThis,'document'));
  let resolve!:(value:Response)=>void;
  let calls=0;
  const states:Array<{data:unknown;preparing:boolean;error:string|null}>=[];
  const stop=pollDashboard('/api/fleet/trends',state=>states.push(state),async()=>{
    calls++;
    return new Promise<Response>(accept=>{resolve=accept;});
  });
  t.after(stop);
  t.mock.timers.tick(60_000);
  assert.equal(calls,1);
  resolve(Response.json({},{status:503}));await setImmediate();
  assert.equal(states.at(-1)?.error,null);
  t.mock.timers.tick(1000);
  resolve(Response.json({code:'ANALYTICS_PREPARING'},{status:202,headers:{'retry-after':'5'}}));
  await setImmediate();
  assert.equal(states.at(-1)?.preparing,true);
  t.mock.timers.tick(5000);
  resolve(Response.json({traces:2}));await setImmediate();
  t.mock.timers.tick(30_000);
  resolve(Response.json({},{status:503}));await setImmediate();
  assert.deepEqual(states.at(-1)?.data,{traces:2});assert.match(states.at(-1)?.error??'',/503/);
  t.mock.timers.tick(5000);resolve(Response.json({traces:3}));await setImmediate();
  assert.equal(states.at(-1)?.error,null);assert.deepEqual(states.at(-1)?.data,{traces:3});
  t.mock.timers.tick(30_000);resolve(Response.json({},{status:403}));await setImmediate();
  assert.equal(states.at(-1)?.data,null);
  t.mock.timers.tick(5000);const count=states.length;
  stop();resolve(Response.json({wrongAccount:true}));await setImmediate();
  assert.equal(states.length,count);
});
