import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { cliTestArgs } from './cliTestArgs.js';
import { SessionStore } from '../utils/session-store.js';

it.each(['manual','auto'].flatMap(mode => ['only','review','ordinary'].map(route => ({mode,route}))))('uses one normal CLI request for $mode / $route', async ({mode,route}) => {
  const task = '跨三端改造权限并验证恢复';
  const prompt = route === 'ordinary' ? task : route === 'review' ? '/plan --review ' + task : '/plan ' + task;
  const root = await mkdtemp(join(tmpdir(), 'ocean-plan-cli-'));
  const home = join(root,'home');
  const workspace = join(root,'workspace');
  const requests: string[][] = [];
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
    res.end(chunk({role:'assistant',content:'PROPOSAL'},null) + chunk({},'stop') + 'data: [DONE]\n\n');
  });
  try {
    await mkdir(home);
    await mkdir(workspace);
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
    expect(JSON.parse((await launch).stdout)).toMatchObject({status:'succeeded', text:'PROPOSAL'});
    expect(requests).toHaveLength(1);
    if (route === 'ordinary') expect(requests[0]).toContain('Edit');
    else expect(requests).toEqual([['Read']]);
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
