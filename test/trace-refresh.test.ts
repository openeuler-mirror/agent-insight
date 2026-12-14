import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchTracePage, refreshDelay} from '../src/lib/client/trace-refresh';

test('polling slows down for settled lists and repeated failures',()=>{
    assert.deepEqual([refreshDelay(true,9,0),refreshDelay(false,0,0),refreshDelay(false,2,0),refreshDelay(true,0,10)],
        [5000,15000,30000,60000]);
});

test('transient failures recover with one request ID and bounded retry-after delays',async t=>{
    const delays:number[]=[], ids:string[]=[], attempts:string[]=[];
    t.mock.method(globalThis,'fetch',async (_url:string,init:RequestInit)=>{
        const h=new Headers(init.headers);
        ids.push(h.get('x-trace-request-id')!);
        attempts.push(h.get('x-trace-attempt')!);
        if(ids.length===1)throw new TypeError('network');
        return ids.length===2 ? new Response(null,{status:503,headers:{'retry-after':'2'}}) : Response.json({records:[]});
    });
    const r=await fetchTracePage('/',{},()=>{},async ms=>{delays.push(ms);});
    assert.equal(r.status,200);
    assert.equal(new Set(ids).size,1);
    assert.deepEqual(attempts,['0','1','2']);
    assert.equal(delays[1],2000);
});

test('permanent errors stop immediately, transient failures stop after four attempts',async t=>{
    let status=401;
    const f=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status}));
    for(status of [401,403,400,413,503]){
        f.mock.resetCalls();
        assert.equal((await fetchTracePage('/',{},()=>{},async()=>{})).status,status);
        assert.equal(f.mock.callCount(),status===503?4:1);
    }
});

test('navigation during backoff cancels the next request',async t=>{
    const c=new AbortController();
    const f=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:502}));
    await assert.rejects(fetchTracePage('/',{signal:c.signal},()=>c.signal.throwIfAborted(),async()=>c.abort()));
    assert.equal(f.mock.callCount(),1);
});
