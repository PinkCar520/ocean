import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { cliTestArgs } from './cliTestArgs.js';
import { SessionStore } from '../utils/session-store.js';

const readVersion = {name:'Read', input:{file_path:'package.json'}};
const statusChange = [
  {name:'Read', input:{file_path:'status.txt'}},
  {name:'Edit', input:{path:'status.txt',old_string:'fixture-model',new_string:'Model: fixture-model'}},
  {name:'Bash', input:{command:'node verify.cjs'}},
];
const scenarios = [
  { prompt: '读根目录 package.json，告诉我版本', restricted: false, calls: [readVersion] },
  { prompt: '给状态栏模型名前加 Model 标签并运行测试', restricted: false, calls: statusChange },
  { prompt: '跨三端改造权限并验证恢复', restricted: false, calls: [] },
  { prompt: '/plan 只给迁移方案，不改代码', restricted: true, calls: [readVersion] },
  { prompt: '/plan --review 先给方案，等我批准再改', restricted: true, calls: [readVersion] },
];

it.each(['manual','auto'].flatMap(mode => scenarios.map(scenario => ({mode,...scenario}))))(
  'checks the noninteractive tool scope for $mode / $prompt', async ({mode,prompt,restricted,calls}) => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-plan-cli-'));
  const home = join(root,'home');
  const workspace = join(root,'workspace');
  const requests: string[][] = [];
  const receipts: string[] = [];
  const server = createServer(async (req,res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    requests.push((body.tools ?? []).map((tool: any) => tool.function.name));
    const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
      id:'plan-fixture', object:'chat.completion.chunk', created:1, model:body.model,
      choices:[{index:0,delta,finish_reason}],
    }) + '\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    const last = body.messages.at(-1);
    if (last.role === 'tool') receipts.push(JSON.stringify(last.content));
    const call = calls[requests.length - 1];
    const delta = call ? {role:'assistant',tool_calls:[{index:0,id:'step-' + requests.length,type:'function',
      function:{name:call.name,arguments:JSON.stringify(call.input)}}]} : {role:'assistant',content:'DONE'};
    res.end(chunk(delta,null) + chunk({},call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  try {
    await mkdir(home);
    await mkdir(workspace);
    await writeFile(join(workspace,'package.json'), '{"version":"1.2.3"}');
    await writeFile(join(workspace,'status.txt'), 'fixture-model');
    await writeFile(join(workspace,'verify.cjs'), `require('node:assert/strict').equal(require('node:fs').readFileSync('status.txt','utf8'),'Model: fixture-model');console.log('STATUS_VERIFIED')`);
    server.listen(0, '127.0.0.1');
    await once(server,'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing test provider');
    const launch = promisify(execFile)(process.execPath, [
      ...cliTestArgs(), '-p', '--output-format','json','--workspace',workspace,
      '--permission-mode',mode,'--user','fixture','--model','plan-fixture',
      '--tools','file_read,file_edit,bash','--setting-sources','',
      '--allow-tool','file_edit','--allow-tool','bash',prompt,
    ], { cwd:workspace, timeout:25000, encoding:'utf8', env:{ ...process.env, HOME:home, USERPROFILE:home,
      OCEAN_API_KEY:'fixture', OCEAN_GATEWAY_URL:'http://127.0.0.1:1', DEFAULT_AI_PROVIDER:'local',
      LOCAL_API_KEY:'fixture', LOCAL_MODEL:'plan-fixture', LOCAL_BASE_URL:'http://127.0.0.1:'+address.port+'/v1' } });
    launch.child.stdin?.end();
    expect(JSON.parse((await launch).stdout)).toMatchObject({status:'succeeded', text:'DONE'});
    expect(requests).toHaveLength(calls.length + 1);
    expect(receipts).toHaveLength(calls.length);
    for (const tools of requests) {
      if (restricted) expect(tools).toEqual(['Read']);
      else expect(tools).toContain('Edit');
    }
    const edited = calls === statusChange;
    expect(await readFile(join(workspace,'status.txt'),'utf8')).toBe(edited ? 'Model: fixture-model' : 'fixture-model');
    if (edited) expect(receipts.at(-1)).toContain('STATUS_VERIFIED');
    else if (calls.length) expect(receipts[0]).toContain('1.2.3');
  } finally {
    server.close();
    await rm(root,{recursive:true,force:true});
  }
}, 30000);

it('keeps an interrupted planning reservation read-only across a store restart', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ocean-plan-resume-'));
  try {
    const dir = join(workspace,'sessions');
    const store = new SessionStore(dir);
    const session = await store.create(workspace);
    await store.claimCoreTurn(session, 'review', 'inspect', [], true);
    await store.releaseCoreTurn(session.id, workspace, 'review');
    const reopened = new SessionStore(dir);
    const saved = await reopened.loadPersisted(session.id,workspace);
    await reopened.claimCoreTurn(saved,'review');
    expect((await reopened.loadPersisted(session.id,workspace)).coreTurn?.restrictedPlanning).toBe(true);
  } finally { await rm(workspace,{recursive:true,force:true}); }
});
