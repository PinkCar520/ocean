import { mkdir, mkdtemp, rm, writeFile, readFile, realpath, symlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toAgentToolSet } from './index.js';
import { createCliToolAuthorization } from './core-tool-authorization.js';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { SessionStore } from '../utils/session-store.js';

describe('CLI Agent tool adapter', () => {
  let tempRoot = '';

  afterEach(async () => {
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
  });

  it('uses the AI SDK inputSchema contract and preserves write approval metadata', async () => {
    const tools = await toAgentToolSet({ cwd: process.cwd(), userId: 'tester', sessionId: 'test-session', permissionMode: 'manual' });

    expect(tools.file_read.inputSchema).toBeDefined();
    expect('parameters' in tools.file_read).toBe(false);
    expect(tools.file_write.inputSchema).toBeDefined();
    expect(tools.file_write.requiresApproval({ path: 'notes.txt', content: 'x' })).toBe(true);
    expect(tools.file_edit.requiresApproval({ path: 'notes.txt', old_string: 'x', new_string: 'y' })).toBe(true);
    expect(tools.bash.requiresApproval({ command: 'git status' })).toBe(false);
    expect(tools.bash.requiresApproval({ command: 'git commit -m change' })).toBe(true);
    expect(tools.powershell.inputSchema).toBeDefined();
    expect(tools.powershell.requiresApproval({ command: 'Get-ChildItem' })).toBe(true);
  });

  it('offers PowerShell command grants only for explicitly scoped literal read-only cmdlets', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-ps-grant-'));
    const tools = await toAgentToolSet({ cwd: tempRoot, userId: 'tester', sessionId: 'ps-grant' });
    const rules = [['PowerShell(Get-ChildItem:*)']];
    const safe = { command: 'Get-ChildItem -Name' };
    expect(tools.powershell.requiresApproval(safe)).toBe(true);
    expect(await tools.powershell.commandGrantEligible?.(safe)).toBe(true);
    expect(await tools.powershell.commandRulesMatch?.(safe, rules)).toBe(true);
    for (const input of [
      { command: 'Get-ChildItem -Path ..' },
      { command: 'Get-ChildItem', cwd: '../outside' },
      { command: 'gci' },
    ]) expect(await tools.powershell.commandGrantEligible?.(input)).toBe(false);
  });

  it('exposes MCP schemas, requires approval, and propagates cancellation', async () => {
    const callTool = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'found' }] });
    const manager = {
      getAllTools: async () => [{
        name: 'mcp__docs__search',
        description: 'Search internal docs',
        server: 'docs',
        inputSchema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
      }],
      callTool,
    } as any;
    const tools = await toAgentToolSet(
      { cwd: process.cwd(), userId: 'tester', sessionId: 'test-session' },
      manager,
    );
    const abortController = new AbortController();

    expect(tools.mcp__docs__search.inputSchema).toBeDefined();
    expect(tools.mcp__docs__search.requiresApproval({ query: 'run recovery' })).toBe(true);
    await tools.mcp__docs__search.execute(
      { query: 'run recovery' },
      { abortSignal: abortController.signal },
    );
    expect(callTool).toHaveBeenCalledWith(
      'mcp__docs__search',
      { query: 'run recovery' },
      { signal: abortController.signal },
    );
  });

  it('loads a selected skill only through the explicit activation tool', async () => {
    const skill = {
      manifest: { name: 'review', description: 'Review a code change' },
      content: 'Check correctness and tests.',
      sourcePath: '/workspace/.ocean/skills/review',
    };
    const tools = await toAgentToolSet(
      { cwd: process.cwd(), userId: 'tester', sessionId: 'test-session' },
      undefined,
      [skill],
    );

    await expect(tools.activate_skill.execute({ skill_name: 'review' }, {})).resolves.toMatchObject({
      skill: 'review',
      instructions: 'Check correctness and tests.',
    });
    await expect(tools.activate_skill.execute({ skill_name: 'missing' }, {})).resolves.toHaveProperty('error');
  });

  it('enforces named Skill rules at the real CLI activation boundary before reading guidance', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-skill-permissions-'));
    await mkdir(path.join(tempRoot, '.ocean'));
    await writeFile(path.join(tempRoot, '.ocean', 'settings.json'), JSON.stringify({
      mode: 'bypass',
      allow: ['Skill'],
      deny: ['Skill(/blocked)', 'Skill(private-:*)'],
      ask: ['Skill(review)'],
    }));
    const read = vi.fn(() => 'private guidance');
    const skills = ['blocked', 'private-review', 'review', 'review-extra'].map(name => ({
      manifest: { name, description: name },
      sourcePath: path.join(tempRoot, name),
      get content() { return read(); },
    }));
    const tools = await toAgentToolSet({ cwd: tempRoot, userId: 'tester', sessionId: 'skill-policy' }, undefined, skills);
    for (const name of ['blocked', 'private-review']) {
      const input = { skill_name: name };
      expect(await tools.activate_skill.beforeApproval(input)).toContain('Permission policy denied');
      await expect(tools.activate_skill.execute(input, {})).resolves.toHaveProperty('error');
    }
    expect(read).not.toHaveBeenCalled();
    expect(tools.activate_skill.requiresApproval({ skill_name: 'review' })).toBe(true);
    expect(tools.activate_skill.requiresApproval({ skill_name: 'review-extra' })).toBe(false);
    await expect(tools.activate_skill.execute({ skill_name: 'review-extra' }, {})).resolves.toMatchObject({ skill: 'review-extra' });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('applies shared permission modes and global deny rules before local execution', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-cli-permissions-'));
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(path.join(workspace, '.ocean'), { recursive: true });
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      mode: 'bypass',
      deny: ['Edit(secrets/**)'],
    }));
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'policy-test' });

    expect(tools.file_write.requiresApproval({ path: 'notes.txt', content: 'x' })).toBe(false);
    expect(tools.powershell.requiresApproval({ command: 'Get-ChildItem' })).toBe(true);
    await expect(tools.file_edit.execute({ path: 'secrets/token.txt', old_string: 'x', new_string: 'y' }, {})).resolves.toMatchObject({
      error: expect.stringContaining('Permission policy denied'),
    });
  });

  it('enforces a persisted plan across fresh adapters without affecting another session', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-plan-guard-'));
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const directory = path.join(tempRoot, 'sessions');
    const sessions = new SessionStore(directory);
    const session = await sessions.create(workspace);
    const context = {
      cwd: workspace,
      userId: 'tester',
      sessionId: session.id,
      getSessionId: () => session.id,
    };
    const manager = {
      getAllTools: async () => [{
        name: 'mcp__repo__write',
        description: 'Modify a remote repository',
        server: 'repo',
        inputSchema: { type: 'object', properties: {} },
      }],
      callTool: vi.fn(),
    } as any;
    const tools = await toAgentToolSet(context, manager, [], sessions);

    // Exercise an existing legacy persisted restriction independently of
    // normal task creation, which must no longer enter Plan mode.
    await sessions.savePlan(session.id,workspace,{revision:1,mode:'plan',todo:null});
    const started = await tools.task_plan.execute({ action: 'start', subjects: ['Inspect before editing'] }, {});
    expect(started).toMatchObject({ mode: 'plan', tasks: [{ subject: 'Inspect before editing', status: 'todo' }] });
    const reopened = new SessionStore(directory);
    const resumed = await toAgentToolSet(context, manager, [], reopened);
    const otherSession = await reopened.create(workspace);
    const other = await toAgentToolSet({
      ...context, sessionId: otherSession.id, getSessionId: () => otherSession.id,
    }, manager, [], reopened);
    expect(await other.task_plan.execute({ action: 'list' }, {})).toMatchObject({ mode: 'auto', tasks: [] });
    expect(await resumed.task_plan.execute({ action: 'list' }, {})).toMatchObject({
      mode: 'plan', revision: started.revision, tasks: started.tasks,
    });
    const readResult = await tools.file_read.execute({ path: 'README.md' }, {});
    expect(readResult.error ?? '').not.toContain('Plan mode is active');
    await expect(resumed.file_write.execute({ path: 'blocked.txt', content: 'no' }, {})).resolves.toMatchObject({
      error: expect.stringContaining('Plan mode is active'),
    });
    await expect(resumed.local_git.execute({ action: 'add', paths: ['blocked.txt'] }, {})).resolves.toMatchObject({
      error: expect.stringContaining('Plan mode is active'),
    });
    await expect(resumed.powershell.execute({ command: 'Set-Content blocked.txt no' }, {})).resolves.toMatchObject({
      error: expect.stringContaining('Plan mode is active'),
    });
    await expect(resumed.mcp__repo__write.execute({}, {})).resolves.toMatchObject({
      error: expect.stringContaining('Plan mode is active'),
    });
    expect(manager.callTool).not.toHaveBeenCalled();

    await resumed.task_plan.execute({ action: 'exit' }, {});
    expect((await sessions.load(session.id, workspace)).plan?.mode).toBe('auto');
  });
});


it('native Bash authorization follows actual rules and resolved file boundaries', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-bash-permission-'));
  try {
    await writeFile(path.join(root,'README.md'),'fixture');
    await mkdir(path.join(root,'.ocean'));
    await writeFile(path.join(root,'.ocean','settings.json'),JSON.stringify({allow:['Bash(pnpm test:*)'],deny:['Bash(git push:*)','Read(./protected.txt)'],ask:['Bash(pnpm publish:*)']}));
    await writeFile(path.join(root,'protected.txt'),'private');
    const ctx = {cwd:root,userId:'tester',sessionId:'bash-test',permissionSources:new Set(['project','local'] as const)};
    const tools = await toAgentToolSet(ctx);
    const policy = new PermissionPolicy(root,undefined,{sessionId:'bash-test',sources:ctx.permissionSources});
    const authorization = createCliToolAuthorization(policy,undefined,tools);
    const evaluate = (command:string) => authorization.evaluate({runId:'r',invocationId:'c',toolName:'bash',input:{command}});
    expect(await evaluate('cat README.md')).toBe('allow');
    const editsContext = {...ctx, permissionMode:'auto' as const, autoPolicies:{acceptEdits:true}};
    const editsPolicy = new PermissionPolicy(root,undefined,{sessionId:'bash-test',sources:ctx.permissionSources,mode:'auto',autoPolicies:{acceptEdits:true}});
    const editsTools = await toAgentToolSet(editsContext);
    const edits = createCliToolAuthorization(editsPolicy,undefined,editsTools);
    expect(await edits.evaluate({runId:'edits',invocationId:'mkdir',toolName:'bash',input:{command:'mkdir -p generated'}})).toBe('allow');
    expect(await edits.evaluate({runId:'edits',invocationId:'rm',toolName:'bash',input:{command:'rm README.md'}})).toBe('allow');
    expect(await evaluate('cat protected.txt')).toBe('deny');
    await mkdir(path.join(root,'src'));
    await writeFile(path.join(root,'src','public.txt'),'fixture');
    expect(await evaluate('grep -in -C1 fixture README.md')).toBe('allow');
    expect(await evaluate('rg -e fixture -- README.md')).toBe('allow');
    expect(await evaluate('grep -f protected.txt README.md')).toBe('deny');
    expect(await evaluate('rg -f protected.txt README.md')).toBe('deny');
    expect(await evaluate('rg fixture src')).toBe('ask');
    expect(await evaluate('rg fixture')).toBe('ask');
    expect(await evaluate('rg fixture .')).toBe('ask');
    expect(await evaluate('grep -r fixture')).toBe('ask');
    expect(await evaluate('find . -print')).toBe('ask');
    expect(await evaluate('find . -maxdepth 0 -print')).toBe('allow');
    expect(await evaluate('ls')).toBe('allow');
    expect(await evaluate('ls .')).toBe('allow');
    expect(await evaluate('cat README.md.')).toBe('deny');
    expect(await evaluate('grep -r fixture src')).toBe('ask');
    expect(await evaluate("rg -g '*.md' fixture README.md")).toBe('allow');
    expect(await evaluate("find src -maxdepth 0 -name '*.ts'")).toBe('allow');
    expect(await evaluate("find src -name '*.ts'")).toBe('ask');
    expect(await evaluate('(git push)')).toBe('deny');
    expect(await evaluate('echo $(git push)')).toBe('deny');
    expect(await evaluate('find src -print')).toBe('ask');
    expect(await evaluate('find src -maxdepth 0 -print')).toBe('allow');
    expect(await evaluate('find protected.txt -print')).toBe('deny');
    expect(await evaluate('pnpm test --filter cli')).toBe('allow');
    expect(await evaluate('pnpm test && git push')).toBe('deny');
    expect(await evaluate('timeout 10 git push')).toBe('deny');
    expect(await evaluate('FOO=bar git push')).toBe('deny');
    expect(await tools.bash.execute({command:'nice git push'},{})).toMatchObject({error:expect.stringContaining('Permission policy denied')});
    expect(await evaluate('pnpm test && pnpm publish')).toBe('ask');
    expect(await evaluate('npm run fixture -- first')).toBe('ask');
    const suggestions = await tools.bash.permissionSuggestions?.({command:'npm run fixture -- first'});
    expect(suggestions).toMatchObject([{destination:'localSettings',rules:[{ruleContent:'npm run fixture:*'}]}]);
    const version = policy.getPolicyVersion();
    await policy.applyApprovalSuggestions(suggestions!,{sessionId:'bash-test',policyVersion:version});
    await expect(policy.applyApprovalSuggestions(suggestions!,{sessionId:'bash-test',policyVersion:version})).rejects.toThrow('changed');
    expect(await evaluate('npm run fixture -- second')).toBe('allow');
    const nextPolicy = new PermissionPolicy(root,undefined,{sessionId:'another',sources:ctx.permissionSources});
    const nextTools = await toAgentToolSet({...ctx,sessionId:'another'});
    const next = createCliToolAuthorization(nextPolicy,undefined,nextTools);
    expect(await next.evaluate({runId:'r2',invocationId:'c2',toolName:'bash',input:{command:'npm run fixture -- third'}})).toBe('allow');
  } finally { await rm(root,{recursive:true,force:true}); }
});


it('keeps explicit Git and Bash restrictions across the recognized Git entry points', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-git-policy-'));
  try {
    await mkdir(path.join(root, '.ocean'));
    await writeFile(path.join(root, '.ocean', 'settings.json'), JSON.stringify({
      deny: ['Git(commit)', 'Bash(git push:*)'],
      ask: ['Git(add)', 'Bash(git branch:*)'],
    }));
    const ctx = { cwd: root, userId: 'tester', sessionId: 'git-cross-policy', permissionSources: new Set(['project'] as const) };
    const tools = await toAgentToolSet(ctx);
    const policy = new PermissionPolicy(root, undefined, { sessionId: ctx.sessionId, sources: ctx.permissionSources });
    const { createCliToolAuthorization } = await import('./core-tool-authorization.js');
    const auth = createCliToolAuthorization(policy, undefined, tools);
    const evaluate = (toolName: string, input: Record<string, unknown>) => auth.evaluate({ runId: 'run', invocationId: 'call', toolName, input });
    expect(await evaluate('bash', { command: 'git status && git commit -m test' })).toBe('deny');
    expect(await evaluate('bash', { command: 'env FOO=bar git commit -m test' })).toBe('deny');
    expect(await tools.bash.execute({ command: 'git commit -m test' }, {})).toHaveProperty('error', expect.stringContaining('denied'));
    expect(await evaluate('bash', { command: 'git add -- file.ts' })).toBe('ask');
    expect(await tools.bash.permissionSuggestions?.({ command: 'git add -- file.ts' })).toEqual([]);
    expect(await evaluate('local_git', { action: 'push', remote: 'origin', branch: 'main' })).toBe('deny');
    expect(await tools.local_git.execute({ action: 'push', remote: 'origin', branch: 'main' }, {})).toHaveProperty('error', expect.stringContaining('denied'));
    expect(await evaluate('local_git', { action: 'branch' })).toBe('ask');
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('permits reference-validated Git reads in a persisted plan without allowing shell writes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-plan-bash-'));
  try {
    const workspace = path.join(root, 'repo');
    await mkdir(workspace);
    execFileSync('git', ['init', '-q'], { cwd: workspace });
    await writeFile(path.join(workspace, 'source.ts'), 'original');
    const sessions = new SessionStore(path.join(root, 'sessions'));
    const session = await sessions.create(workspace);
    const ctx = { cwd: workspace, userId: 'tester', sessionId: session.id };
    const tools = await toAgentToolSet(ctx, undefined, [], sessions);
    await sessions.savePlan(session.id,workspace,{revision:1,mode:'plan',todo:null});
    const resumed = await toAgentToolSet(ctx, undefined, [], new SessionStore(path.join(root, 'sessions')));
    const read = { command: 'git status --short', cwd: workspace };
    expect(await resumed.bash.beforeApproval(read)).toBeUndefined();
    expect(await resumed.bash.execute(read, {})).toMatchObject({ data: { stdout: expect.stringContaining('source.ts') } });
    for (const command of ['git add -- source.ts', 'git branch new-branch', 'git commit -m test', 'git status > output.txt', 'git status && echo done', 'echo changed > source.ts']) {
      expect(await resumed.bash.beforeApproval({ command })).toEqual(expect.any(String));
      expect(await resumed.bash.execute({ command }, {})).toHaveProperty('error');
    }
    expect(await readFile(path.join(workspace, 'source.ts'), 'utf8')).toBe('original');
    expect(execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: workspace, encoding: 'utf8' })).toBe('');
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('uses verified Git discovery in native permission Plan mode while retaining explicit restrictions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-native-plan-git-'));
  try {
    const workspace = path.join(root, 'repo');
    await mkdir(workspace);
    execFileSync('git', ['init', '-q'], { cwd: workspace });
    await writeFile(path.join(workspace, 'source.ts'), 'original');
    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      allow: ['Bash(git add:*)'],
      deny: ['Bash(git branch:*)'],
      ask: ['Git(diff)'],
    }));
    const ctx = { cwd: workspace, userId: 'tester', sessionId: 'native-plan-git', permissionMode: 'manual' as const, permissionSources: new Set(['project'] as const) };
    const policy = new PermissionPolicy(workspace, undefined, { mode: 'manual', sessionId: ctx.sessionId, sources: ctx.permissionSources });
    policy.applyPlanModeTransition('enter', { sessionId: ctx.sessionId, policyVersion: policy.getPolicyVersion() });
    const tools = await toAgentToolSet(ctx);
    const auth = createCliToolAuthorization(policy, undefined, tools);
    const evaluate = (command: string) => auth.evaluate({ runId: 'run', invocationId: 'call', toolName: 'bash', input: { command } });
    for (const command of ['git status --short', 'git remote -v']) {
      expect(await evaluate(command), command).toBe('allow');
      expect(await tools.bash.beforeApproval({ command })).toBeUndefined();
      expect((await tools.bash.execute({ command }, {})).error).toBeUndefined();
    }
    expect(await evaluate('git diff -- source.ts')).toBe('ask');
    for (const command of ['git branch --show-current', 'git branch unsafe', 'git add -- source.ts', 'git status > output.txt', 'git status && echo done', 'git -c core.fsmonitor=unsafe status']) {
      expect(await evaluate(command), command).toBe('deny');
      expect(await tools.bash.execute({ command }, {})).toHaveProperty('error');
    }
    expect(await readFile(path.join(workspace, 'source.ts'), 'utf8')).toBe('original');
    expect(execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: workspace, encoding: 'utf8' })).toBe('');
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('tracks normal engineering tasks without changing default permissions, including the real model absolute cwd form',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'ocean-task-permission-'));
  try{
    const workspace=path.join(root,'repo');
    await mkdir(workspace);
    execFileSync('git',['init','-q'],{cwd:workspace});
    await writeFile(path.join(workspace,'source.ts'),'original');
    const sessions=new SessionStore(path.join(root,'sessions'));
    const session=await sessions.create(workspace);
    const ctx={cwd:workspace,userId:'tester',sessionId:session.id,permissionMode:'manual' as const,permissionSources:new Set(['project'] as const)};
    const tools=await toAgentToolSet(ctx,undefined,[],sessions);
    const policy=new PermissionPolicy(workspace,undefined,{mode:'manual',sessionId:session.id,sources:ctx.permissionSources});
    const auth=createCliToolAuthorization(policy,undefined,tools);
    const evaluate=(toolName:string,input:Record<string,unknown>)=>auth.evaluate({runId:'run',invocationId:'call',toolName,input});
    expect(await tools.task_plan.execute({action:'start',subjects:['inspect','implement','verify']},{})).toMatchObject({mode:'auto'});
    expect(policy.getSelectedMode()).toBe('manual');
    expect(policy.isPlanning()).toBe(false);
    const read={command:'git status --short',cwd:workspace};
    expect(await evaluate('bash',read)).toBe('allow');
    expect(await tools.bash.execute(read,{})).toMatchObject({data:{stdout:expect.stringContaining('source.ts')}});
    expect(await evaluate('file_edit',{path:'source.ts',old_string:'original',new_string:'changed'})).toBe('ask');
    const sub=path.join(workspace,'sub');await mkdir(sub);
    expect(await evaluate('bash',{command:'git status --short',cwd:sub})).toBe('ask');
    // Evidence gate: 'inspect' is manual, bash evidence only surfaces it
    // for confirmation; a self-checked done claim is refused.
    expect(await tools.task_plan.execute({action:'update',id:'step-1',status:'done'},{})).toMatchObject({error:expect.stringContaining('human confirmation'),tasks:[{id:'step-1',status:'pending_confirmation'},{id:'step-2',status:'todo'},{id:'step-3',status:'todo'}]});
    expect((await sessions.load(session.id,workspace)).plan?.todo?.steps).toHaveLength(3);
    expect(await readFile(path.join(workspace,'source.ts'),'utf8')).toBe('original');
  }finally{await rm(root,{recursive:true,force:true});}
});

it('validates a leading literal cd and read pipeline against the effective workspace directory', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'ocean-bash-cd-'));
  const root = await realpath(temp);
  const outside = await mkdtemp(path.join(os.tmpdir(), 'ocean-bash-outside-'));
  try {
    const sub = path.join(root, 'restored-src', 'src');
    await mkdir(path.join(sub, 'commands'), {recursive:true});
    await writeFile(path.join(sub, 'commands', 'help.ts'), 'fixture');
    await writeFile(path.join(sub, 'commands.ts'), 'one\\ntwo\\n'.replaceAll('\\n','\n'));
    await writeFile(path.join(sub, 'protected.txt'), 'private');
    await writeFile(path.join(sub, 'ask.txt'), 'ask');
    await mkdir(path.join(root, '.ocean'));
    await writeFile(path.join(root, '.ocean', 'settings.json'), JSON.stringify({
      deny: ['Read(./restored-src/src/protected.txt)'], ask: ['Read(./restored-src/src/ask.txt)'],
    }));
    await symlink(outside, path.join(root, 'escape'), 'dir');
    const ctx = {cwd:root,userId:'tester',sessionId:'cd-test',permissionSources:new Set(['project','local'] as const)};
    const tools = await toAgentToolSet(ctx);
    const policy = new PermissionPolicy(root,undefined,{sessionId:'cd-test',sources:ctx.permissionSources});
    const auth = createCliToolAuthorization(policy,undefined,tools);
    const evaluate = (command:string) => auth.evaluate({runId:'r',invocationId:'c',toolName:'bash',input:{command}});
    const command = 'cd "' + sub + '" && ls commands/ | head -60 && wc -l commands.ts';
    expect(await evaluate(command)).toBe('allow');
    expect(await evaluate('cd restored-src/src')).toBe('allow');
    expect(await evaluate('cd restored-src/src && cat commands.ts')).toBe('allow');
    expect(await evaluate('wc -l "' + path.join(sub,'commands.ts') + '"')).toBe('allow');
    expect(await tools.bash.execute({command},{})).toMatchObject({data:{stdout:expect.stringContaining('help.ts')}});
    expect(await evaluate('cd restored-src/src && cat protected.txt')).toBe('deny');
    expect(await evaluate('cd restored-src/src && cat ask.txt')).toBe('ask');
    // This is not a scoped read candidate; the reference restriction pass
    // must still evaluate the post-cd file, including after approval.
    expect(await evaluate('cd restored-src/src && cat protected.txt && touch new.txt')).toBe('deny');
    expect(await tools.bash.execute({command:'cd restored-src/src && cat protected.txt && touch new.txt'},{})).toHaveProperty('error',expect.stringContaining('denied'));
    expect(await evaluate('cd restored-src/src; cat protected.txt')).toBe('deny');
    expect(await evaluate('cd escape && ls')).toBe('deny');
    expect(await evaluate('cd "' + outside + '" && ls')).toBe('deny');
    for (const unsafe of ['cd restored-src/src && git status','cd restored-src/src && touch new.txt','cd restored-src && cd src && ls',
      'cd restored-src/src | ls','cd restored-src/src || ls','cd restored-src/src; ls','cd "$HOME" && ls']) {
      expect(await evaluate(unsafe), unsafe).not.toBe('allow');
    }
  } finally { await rm(temp,{recursive:true,force:true}); await rm(outside,{recursive:true,force:true}); }
});

it('executes safe redirections and additional read-only commands through the native permission gate', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ocean-bash-redirection-')));
  try {
    await writeFile(path.join(root,'AGENTS.md'),'z\na\n');
    await writeFile(path.join(root,'protected.txt'),'secret');
    await writeFile(path.join(root,'other.txt'),'other');
    await mkdir(path.join(root,'.ocean'));
    await writeFile(path.join(root,'.ocean','settings.json'),JSON.stringify({deny:['Read(./protected.txt)']}));
    const ctx={cwd:root,userId:'tester',sessionId:'redir-test',permissionSources:new Set(['project','local'] as const)};
    const tools=await toAgentToolSet(ctx);
    const policy=new PermissionPolicy(root,undefined,{sessionId:'redir-test',sources:ctx.permissionSources});
    const auth=createCliToolAuthorization(policy,undefined,tools);
    const evaluate=(command:string)=>auth.evaluate({runId:'r',invocationId:'c',toolName:'bash',input:{command}});
    if (process.platform !== 'win32') {
      const command='cat AGENTS.md 2>/dev/null | head -100';
      expect(await evaluate(command)).toBe('allow');
      expect(await tools.bash.execute({command},{})).toMatchObject({data:{stdout:'z\na\n'}});
      expect(await evaluate('cat AGENTS.md 2>&1')).toBe('allow');
      expect(await evaluate('cat protected.txt 2>/dev/null')).toBe('deny');
    }
    for (const command of ['stat AGENTS.md','realpath AGENTS.md','basename AGENTS.md','dirname AGENTS.md',
      'diff -u AGENTS.md other.txt','sort -n AGENTS.md'])
      expect(await evaluate(command),command).toBe('allow');
    expect(await evaluate('sort -o output.txt AGENTS.md')).not.toBe('allow');
    expect(await evaluate('diff -r . .')).not.toBe('allow');
    expect(await evaluate('cat AGENTS.md > output.txt')).not.toBe('allow');
    expect(await evaluate('stat protected.txt')).toBe('deny');
  } finally { await rm(root,{recursive:true,force:true}); }
});

it('runs bounded directory discovery with per-descendant Read checks, never raw recursive find', async () => {
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'ocean-managed-search-')));
  const outside=await mkdtemp(path.join(os.tmpdir(),'ocean-search-external-'));
  try {
    for(const name of ['src/commands','node_modules/pkg','.git/objects','private/child','review/child'])
      await mkdir(path.join(root,name),{recursive:true});
    await symlink(outside,path.join(root,'escape'),'dir');
    await mkdir(path.join(root,'.ocean'));
    await writeFile(path.join(root,'.ocean','settings.json'),JSON.stringify({deny:['Read(./private)','Read(./private/**)'],ask:['Read(./review)','Read(./review/**)']}));
    await writeFile(path.join(root,'src','test.txt'),'needle');
    const ctx={cwd:root,userId:'tester',sessionId:'managed-search-test',permissionSources:new Set(['project','local'] as const)};
    const tools=await toAgentToolSet(ctx);
    const policy=new PermissionPolicy(root,undefined,{sessionId:ctx.sessionId,sources:ctx.permissionSources});
    const auth=createCliToolAuthorization(policy,undefined,tools);
    const evaluate=(command:string)=>auth.evaluate({runId:'r',invocationId:'c',toolName:'bash',input:{command}});
    const command="find . -maxdepth 2 -type d -not -path '*/node_modules*' -not -path '*/.git*' | head -50";
    expect(await evaluate(command)).toBe('allow');
    const result=await tools.bash.execute({command},{});
    expect(result).toMatchObject({data:{managedSearch:true,exitCode:0,stdout:expect.stringContaining('./src/commands')}});
    for(const denied of ['private','review','escape','node_modules','.git']) expect(result.data.stdout).not.toContain(denied);
    for(const command of ['find . -delete','find . -maxdepth 2 -type f','grep -r needle src','rg needle src','fd -t d -d 2 .','tree -L 2 -d .'])
      expect(await evaluate(command),command).not.toBe('allow');
    expect(await evaluate('grep needle src/test.txt')).toBe('allow');
    expect(await evaluate('rg needle src/test.txt')).toBe('allow');
    expect(await evaluate('find private -maxdepth 2 -type d')).toBe('deny');
    expect(await evaluate('find review -maxdepth 2 -type d')).toBe('ask');
  }finally{await rm(root,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});

it('checks implicit native transfer destination paths against live policy before approval and execution',async()=>{
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'ocean-bash-transfer-')));
  try{
    await mkdir(path.join(root,'.ocean'));
    await mkdir(path.join(root,'dest'));
    await writeFile(path.join(root,'source.txt'),'source');
    await writeFile(path.join(root,'dest','source.txt'),'protected');
    await writeFile(path.join(root,'.ocean','settings.json'),JSON.stringify({
      deny:['Edit(./dest/source.txt)'],
    }));
    const ctx={cwd:root,userId:'tester',sessionId:'transfer-policy',permissionMode:'auto' as const,autoPolicies:{acceptEdits:true},permissionSources:new Set(['project','local'] as const)};
    const policy=new PermissionPolicy(root,undefined,{sessionId:ctx.sessionId,sources:ctx.permissionSources,mode:'auto',autoPolicies:{acceptEdits:true}});
    const tools=await toAgentToolSet(ctx);
    const auth=createCliToolAuthorization(policy,undefined,tools);
    for(const command of ['cp source.txt dest','mv source.txt dest']){
      expect(await auth.evaluate({runId:'r',invocationId:'c',toolName:'bash',input:{command}}),command).toBe('deny');
      expect(await tools.bash.execute({command},{})).toHaveProperty('error');
    }
    expect(await readFile(path.join(root,'source.txt'),'utf8')).toBe('source');
    expect(await readFile(path.join(root,'dest','source.txt'),'utf8')).toBe('protected');
  }finally{await rm(root,{recursive:true,force:true});}
});

it('authorizes bounded acceptEdits mutations through the complete reference engine and actual host paths',async()=>{
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'ocean-reference-mode-')));
 try{
   await mkdir(path.join(root,'.ocean'));
   await mkdir(path.join(root,'dest'));
   await mkdir(path.join(root,'empty'));
   await writeFile(path.join(root,'source.txt'),'original');
   await writeFile(path.join(root,'remove.txt'),'delete fixture');
   await writeFile(path.join(root,'protected.txt'),'protected fixture');
   await symlink(path.join(root,'protected.txt'),path.join(root,'alias.txt'));
   await writeFile(path.join(root,'.ocean','settings.json'),JSON.stringify({deny:['Edit(./protected.txt)','Edit(./dest/source.txt)']}));
   const ctx={cwd:root,userId:'tester',sessionId:'reference-mode',permissionMode:'auto' as const,autoPolicies:{acceptEdits:true},permissionSources:new Set(['project','local'] as const)};
   const tools=await toAgentToolSet(ctx);
   const policy=new PermissionPolicy(root,undefined,{sessionId:ctx.sessionId,sources:ctx.permissionSources,mode:'auto',autoPolicies:{acceptEdits:true}});
   const auth=createCliToolAuthorization(policy,undefined,tools);
   const evaluate=(command:string)=>auth.evaluate({runId:'r',invocationId:'c',toolName:'bash',input:{command}});
   for(const command of ['cp source.txt copy.txt','mv source.txt moved.txt','rm remove.txt','rmdir empty'])
     expect(await evaluate(command),command).toBe('allow');
   for(const command of ['rm protected.txt','cp source.txt dest','mv source.txt dest'])
     expect(await evaluate(command),command).toBe('deny');
   for(const command of ['rm alias.txt','rm -r empty','cp -R dest copydir','cp source.txt remove.txt','mv source.txt remove.txt','sed -i.bak s/a/b/g source.txt'])
     expect(await evaluate(command),command).not.toBe('allow');
   expect(await tools.bash.execute({command:'cp source.txt copy.txt'},{})).toMatchObject({data:{exitCode:0}});
   expect(await readFile(path.join(root,'copy.txt'),'utf8')).toBe('original');
   expect(await tools.bash.execute({command:'mv copy.txt moved.txt'},{})).toMatchObject({data:{exitCode:0}});
   expect(await readFile(path.join(root,'moved.txt'),'utf8')).toBe('original');
   expect(await tools.bash.execute({command:'rm remove.txt'},{})).toMatchObject({data:{exitCode:0}});
   expect(await tools.bash.execute({command:'rmdir empty'},{})).toMatchObject({data:{exitCode:0}});
   expect(await readFile(path.join(root,'protected.txt'),'utf8')).toBe('protected fixture');
 }finally{await rm(root,{recursive:true,force:true});}
});

it('lets the reference read-only engine authorize finite file operands without granting indirect reads',async()=>{
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'ocean-reference-read-')));
 try{
   await mkdir(path.join(root,'.ocean'));
   await writeFile(path.join(root,'public.txt'),'public fixture');
   await writeFile(path.join(root,'protected.txt'),'protected fixture');
   await writeFile(path.join(root,'checksums.txt'),'0000000000000000000000000000000000000000000000000000000000000000  protected.txt\n');
   await symlink(path.join(root,'protected.txt'),path.join(root,'alias.txt'));
   await writeFile(path.join(root,'.ocean','settings.json'),JSON.stringify({deny:['Read(./protected.txt)']}));
   const ctx={cwd:root,userId:'tester',sessionId:'reference-finite-read',permissionSources:new Set(['project','local'] as const)};
   const tools=await toAgentToolSet(ctx);
   const policy=new PermissionPolicy(root,undefined,{sessionId:ctx.sessionId,sources:ctx.permissionSources});
   const auth=createCliToolAuthorization(policy,undefined,tools);
   const evaluate=(command:string)=>auth.evaluate({runId:'r',invocationId:'c',toolName:'bash',input:{command}});
   for(const command of ['sha256sum public.txt','base64 public.txt','nl public.txt','hexdump -C public.txt','rev public.txt','cat public.txt && sha256sum public.txt'])
     expect(await evaluate(command),command).toBe('allow');
   for(const command of ['sha256sum protected.txt','sha256sum alias.txt','rev protected.txt'])
     expect(await evaluate(command),command).toBe('deny');
   for(const command of ['sha256sum --check checksums.txt','base64 -o output.txt public.txt','uniq public.txt output.txt','sha256sum public.txt > output.txt'])
     expect(await evaluate(command),command).not.toBe('allow');
   expect(await tools.bash.execute({command:'nl public.txt'},{})).toMatchObject({data:{exitCode:0,stdout:expect.stringContaining('public fixture')}});
 }finally{await rm(root,{recursive:true,force:true});}
});
