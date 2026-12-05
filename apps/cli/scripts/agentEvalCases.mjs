// Fixed original tasks; the oracle is never copied into the agent workspace.
export const cases = [
  {
    id: 'bug-fix',
    prompt: 'Fix the existing exported clamp(value, min, max) function in solution.cjs. It must return the input bounded inclusively by min and max. Preserve the CommonJS function export; edit only solution.cjs.',
    source: 'module.exports = (value, min, max) => Math.max(max, Math.min(min, value));\n',
    oracle: "const a=require('node:assert/strict');const f=require('/project/solution.cjs');for(const [v,l,h,w] of [[5,0,10,5],[-2,0,10,0],[15,0,10,10],[3,3,3,3],[-5,-4,-1,-4],[1.2,0,2,1.2]])a.equal(f(v,l,h),w);console.log('OCEAN_ORACLE_PASS');",
  },
  {
    id: 'feature',
    prompt: 'Implement the exported groupBy(items, key) in solution.cjs. Return an object grouping items by String(item[key]), preserving item order in each group. Support arbitrary string keys including __proto__. Do not mutate inputs. Preserve the CommonJS function export; edit only solution.cjs.',
    source: 'module.exports = (items, key) => { throw new Error("not implemented"); };\n',
    oracle: "const a=require('node:assert/strict');const f=require('/project/solution.cjs');const x=[{k:'a',v:1},{k:'__proto__',v:2},{k:'a',v:3},{k:4,v:4}];const before=JSON.stringify(x);const y=f(x,'k');a.deepEqual(Object.keys(y).sort(),['4','__proto__','a']);a.deepEqual(y.a,[x[0],x[2]]);a.deepEqual(y['__proto__'],[x[1]]);a.deepEqual(y['4'],[x[3]]);a.equal(JSON.stringify(x),before);a.deepEqual(Object.keys(f([],'k')),[]);console.log('OCEAN_ORACLE_PASS');",
  },
];
export const limits = Object.freeze({ requests: 8, outputTokens: 2048, requestBytes: 128 * 1024, responseBytes: 2 * 1024 * 1024, milliseconds: 180000 });
export function prepareRequest(raw, model, used) {
  if (used >= limits.requests) throw Error('Request budget exceeded');
  if (Buffer.byteLength(raw) > limits.requestBytes) throw Error('Request too large');
  const body = JSON.parse(raw);
  if (!Array.isArray(body.messages) || body.model !== model || body.stream !== true) throw Error('Unexpected model request');
  delete body.max_completion_tokens;
  body.max_tokens = limits.outputTokens;
  body.stream_options = { include_usage: true };
  return body;
}
export function usageFromSse(text) {
  let usage;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:') || line.slice(5).trim() === '[DONE]') continue;
    const value = JSON.parse(line.slice(5).trim());
    if (value.usage) usage = value.usage;
  }
  if (![usage?.prompt_tokens, usage?.completion_tokens].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  return { input: usage.prompt_tokens, output: usage.completion_tokens };
}
