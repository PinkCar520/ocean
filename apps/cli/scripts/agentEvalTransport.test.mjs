import { test } from 'vitest';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvalProvider } from './agentEvalProvider.mjs';
import { createEvalRelay, modelRoute } from './agentEvalTransport.mjs';
import { cases, limits } from './agentEvalTask.mjs';

const fakeKey='test-host-only-key';
const model='fixed-test-model';
const upstream='https://example.invalid/v1/chat/completions';
const sse='data: {"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\ndata: [DONE]\n\n';
async function close(server) {
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
async function withRelay(action, injected = async () => new Response(sse,{headers:{'content-type':'text/event-stream'}})) {
  const dir=await mkdtemp(join(tmpdir(),'ocean-relay-'));
  const socket=join(dir,'model.sock');
  const stats={requests:0,inputTokens:0,outputTokens:0,usageComplete:true};
  const provider={acceptedResponses:0,rejectedResponses:0,proxyErrors:0,lastRejectedStatus:null};
  const calls=[], diagnostics=[];
  let host, relay;
  try {
    host=createEvalProvider({task:cases[0],mode:'real',model,key:fakeKey,upstream,stats,provider,
      onDiagnostic: entry=>diagnostics.push(entry),
      fetchUpstream:async (url,options)=>{
        calls.push({url,options,body:JSON.parse(options.body)});
        return injected(url,options);
      }});
    host.listen(socket);
    await once(host,'listening');
    relay=createEvalRelay(socket);
    relay.listen(0,'127.0.0.1');
    await once(relay,'listening');
    const base='http://127.0.0.1:'+relay.address().port;
    const send=(body={model,messages:[],stream:true},path=modelRoute,headers={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
    await action({send,base,calls,stats,provider,diagnostics});
  } finally {
    await close(relay);
    await close(host);
    await rm(dir,{recursive:true,force:true});
  }
}
const unixTest=process.platform==='win32'?test.skip:test;
unixTest('model-only Unix socket relay keeps credential and fixed upstream on the host',async()=>{
  await withRelay(async ({send,calls,stats,provider})=>{
    const response=await send({model,messages:[],stream:true,max_tokens:999999},modelRoute,{authorization:'Bearer untrusted'});
    assert.equal(response.status,200);
    const body=await response.text();
    assert.equal(body,sse);
    assert.ok(!body.includes(fakeKey));
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,upstream);
    assert.equal(calls[0].options.redirect,'error');
    assert.equal(calls[0].options.headers.authorization,'Bearer '+fakeKey);
    assert.equal(calls[0].body.max_tokens,limits.outputTokens);
    assert.equal(stats.requests,1);
    assert.equal(stats.inputTokens,12);
    assert.equal(stats.outputTokens,3);
    assert.equal(provider.acceptedResponses,1);
  });
});
unixTest('rejects unexpected routes, model, multiple completions and oversized payload before upstream',async()=>{
  await withRelay(async({send,base,calls,stats})=>{
    assert.equal((await send(undefined,'/other')).status,404);
    assert.equal((await fetch(base+modelRoute)).status,404);
    assert.equal((await send({model:'other',messages:[],stream:true})).status,502);
    assert.equal((await send({model,messages:[],stream:true,n:2})).status,502);
    // A bounded chunk reader may close an oversized request rather than send an HTTP error.
    try { const r=await send({model,messages:[{content:'x'.repeat(limits.requestBytes+1)}],stream:true}); assert.notEqual(r.status,200); }
    catch (error) { if (!(error instanceof TypeError)) throw error; }
    assert.equal(calls.length,0);
    assert.equal(stats.requests,0);
  });
});
unixTest('host request budget cannot be exceeded through relay',async()=>{
  await withRelay(async({send,calls,stats})=>{
    for(let i=0;i<limits.requests;i++) assert.equal((await send()).status,200);
    assert.equal((await send()).status,502);
    assert.equal(calls.length,limits.requests);
    assert.equal(stats.requests,limits.requests);
  });
});
test('real host provider rejects untrusted endpoint schemes and URL credentials',()=>{
  const config={task:cases[0],mode:'real',model,key:fakeKey,stats:{},provider:{}};
  for(const url of ['http://example.invalid/chat/completions','https://u:p@example.invalid/chat/completions','https://example.invalid/chat/completions?redirect=1']) assert.throws(()=>createEvalProvider({...config,upstream:url}));
});

const secretMarker='PRIVATE_RAW_ERROR_TEXT';
const failWith = (code) => async () => { throw new TypeError(secretMarker, {cause:Object.assign(new Error(secretMarker),{code})}); };
for(const [label,inject,stage,code] of [
  ['DNS',failWith('ENOTFOUND'),'upstream_fetch','UPSTREAM_DNS'],
  ['TLS',failWith('CERT_HAS_EXPIRED'),'upstream_fetch','UPSTREAM_TLS'],
  ['connection',failWith('ECONNRESET'),'upstream_fetch','UPSTREAM_CONNECTION'],
  ['timeout',async()=>{throw new DOMException(secretMarker,'TimeoutError')},'upstream_fetch','UPSTREAM_TIMEOUT'],
  ['aggregate connection',async()=>{throw new TypeError(secretMarker,{cause:new AggregateError([Object.assign(new Error(secretMarker),{code:'ECONNREFUSED'})])})},'upstream_fetch','UPSTREAM_CONNECTION'],
  ['unknown cause',failWith(secretMarker),'upstream_fetch','UPSTREAM_FETCH_FAILED'],
  ['stream read',async()=>new Response(new ReadableStream({start(c){c.error(new Error(secretMarker))}})),'upstream_read','UPSTREAM_READ_FAILED'],
  ['stream size',async()=>new Response(new Uint8Array(limits.responseBytes+1)),'upstream_size','UPSTREAM_RESPONSE_LIMIT'],
  ['invalid SSE',async()=>new Response('data: '+secretMarker+'\n\n'),'upstream_sse','UPSTREAM_SSE_INVALID'],
]) unixTest('redacts '+label+' failure and preserves host accounting',async()=>{
  await withRelay(async({send,calls,stats,provider,diagnostics})=>{
    const response=await send();
    assert.equal(response.status,502);
    assert.doesNotMatch(await response.text(),/PRIVATE_RAW_ERROR_TEXT|test-host-only-key/);
    assert.equal(calls.length,1);
    assert.equal(stats.requests,1);
    assert.equal(provider.acceptedResponses,0);
    assert.equal(provider.proxyErrors,1);
    assert.deepEqual(diagnostics,[{stage,code,attempt:1}]);
    assert.doesNotMatch(JSON.stringify(diagnostics),/PRIVATE_RAW_ERROR_TEXT|test-host-only-key/);
  },inject);
});
unixTest('records fixed HTTP status without response content',async()=>{
  await withRelay(async({send,provider,diagnostics})=>{
    const response=await send();
    assert.equal(response.status,502);
    assert.equal(provider.rejectedResponses,1);
    assert.equal(provider.proxyErrors,0);
    assert.deepEqual(diagnostics,[{stage:'upstream_http',code:'UPSTREAM_HTTP_REJECTED',attempt:1,status:429}]);
    assert.doesNotMatch(await response.text(),/PRIVATE_RAW_ERROR_TEXT/);
  },async()=>new Response(secretMarker,{status:429}));
});
unixTest('records missing usage without making the response a successful Eval',async()=>{
  await withRelay(async({send,stats,provider,diagnostics})=>{
    assert.equal((await send()).status,200);
    assert.equal(stats.usageComplete,false);
    assert.equal(provider.acceptedResponses,1);
    assert.deepEqual(diagnostics,[{stage:'upstream_sse',code:'UPSTREAM_USAGE_MISSING',attempt:1}]);
  },async()=>new Response('data: {"choices":[]}\n\ndata: [DONE]\n\n'));
});

test('recovery fixture cannot select a real model or feature task',()=>{
  const config={task:cases[0],mode:'--offline-recovery',model:'ocean-eval-offline-fixture',stats:{},provider:{}};
  assert.throws(()=>createEvalProvider({...config,key:fakeKey,upstream}));
  assert.throws(()=>createEvalProvider({...config,model:'qwen4-max'}));
  assert.throws(()=>createEvalProvider({...config,task:cases[1]}));
});
