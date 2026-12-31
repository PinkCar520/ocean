import { expect, it } from 'vitest';
import { referenceFiniteReadOperands, resolveHostedBashPermission, collectBashHostAuthorizationEvidence, bashToolHasPermission, bashToolCheckExactMatchPermission, checkBashPermissionMode, getBashAutoAllowedCommands, checkBashPathConstraints, checkBashReadOnlyConstraints, bashCommandIsSafe_DEPRECATED, bashCommandIsSafeAsync_DEPRECATED, checkSedConstraints, parseSedEditCommand, applySedSubstitution, sedCommandIsAllowedByAllowlist, ParsedCommand, splitCommandWithOperators, extractOutputRedirections, tryQuoteShellArgs, containsHeredoc, reduceBashCommandRestrictions, analyzeBashSecurity, analyzeSed, agreesWithBashStructure, parseBashCommandStructure, literalBashReadOnly, splitLiteralBash, collectShellRestrictionCommands, analyzeReferenceBash, referenceBashCreatePaths } from '@ocean/core';
import { inspectBashCommand, hardenedBashCommand, bashPermissionSuggestions, intersectReferenceBashSuggestions, scopedBashRead } from '@ocean/local-tools/tools/bash-approval.js';
import { createCliToolAuthorization } from './core-tool-authorization.js';
import type { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';

it('automatically approves only simple read-only Bash commands and applies per-segment denies', async () => {
  const policy = {
    evaluate: () => 'ask',
    evaluateDecision: (_name: string, input: { command: string }) =>
      input.command === 'git push' ? { action: 'deny', source: 'rule' } : { action: 'ask', source: 'default' },
  } as unknown as PermissionPolicy;
  const authorization = createCliToolAuthorization(policy, undefined, { bash: { requiresApproval: true } });
  const evaluate = (command: string, cwd?: string) =>
    authorization.evaluate({ runId: 'run', invocationId: 'call', toolName: 'bash', input: { command, cwd } });
  expect(await evaluate('git remote -v && echo "---" && git log --oneline -5 | head -3')).toBe('allow');
  expect(await evaluate('git status && git pull --ff-only')).toBe('ask');
  expect(await evaluate('git status && git push')).toBe('deny');
  expect(await evaluate('git status', '../another')).toBe('ask');
  expect(inspectBashCommand({ command: 'git status > result.txt' }).reason).toBeDefined();
});

it('honors an exact Bash session grant while retaining forced approval', async () => {
  const policy = { evaluate: () => 'allow', evaluateDecision: () => ({ action: 'allow', source: 'session' }) } as unknown as PermissionPolicy;
  const context = { runId: 'run', invocationId: 'call', toolName: 'bash', input: { command: 'git pull --ff-only' } };
  const authorization = createCliToolAuthorization(policy, undefined, { bash: { requiresApproval: true } });
  expect(await authorization.evaluate(context)).toBe('allow');
  expect(await authorization.evaluate({ ...context, input: { command: 'git status > result.txt' } })).toBe('ask');
  expect(await createCliToolAuthorization(policy, undefined, {
    bash: { requiresApproval: true, additionalPermission: async () => 'ask' },
  }).evaluate(context)).toBe('ask');
});


it('honors scoped rules per literal segment, not a prefix of a compound command', async () => {
  const decide = (command: string) => command.startsWith('pnpm test') ? { action:'allow',source:'rule' } :
    command === 'git push' ? {action:'deny',source:'deny-rule'} : {action:'ask',source:'default'};
  const policy = { evaluate: () => 'allow', evaluateDecision: (_:string,input:{command:string}) => decide(input.command) } as unknown as PermissionPolicy;
  const authorization = createCliToolAuthorization(policy,undefined,{bash:{requiresApproval:true}});
  const evaluate = (command:string) => authorization.evaluate({runId:'r',invocationId:'i',toolName:'bash',input:{command}});
  expect(await evaluate('pnpm test --filter cli')).toBe('allow');
  expect(await evaluate('pnpm test && git diff --stat')).toBe('allow');
  expect(await evaluate('pnpm test && git push')).toBe('deny');
  expect(await evaluate('pnpm test && npm install')).toBe('ask');
  expect(await evaluate('pnpm test $(other)')).toBe('ask');
  expect(await evaluate('git diff --output=out')).toBe('ask');
  expect(await evaluate('git branch newbranch')).toBe('ask');
  expect(await evaluate('ls -la && cat README.md')).toBe('allow');
  expect(inspectBashCommand({command:"rg 'a|b' README.md"}).segments).toEqual(["rg 'a|b' README.md"]);
  expect(hardenedBashCommand({command:"echo 'git status' | head -1"})).toBe("echo 'git status' | head -1");
  expect(hardenedBashCommand({command:"git diff --stat"})).toContain("diff --no-ext-diff --no-textconv --stat");
});


it('suggests narrow project-local rules only for unresolved literal commands', () => {
  const policy = { evaluateDecision: () => ({action:'ask',source:'default'}) } as unknown as PermissionPolicy;
  expect(bashPermissionSuggestions({command:'pnpm test --filter cli && git diff --stat'},policy))
    .toEqual([{type:'addRules',behavior:'allow',destination:'localSettings',rules:[{toolName:'Bash',ruleContent:'pnpm test:*'}]}]);
  expect(bashPermissionSuggestions({command:'pnpm run check --fast'},policy)[0]).toMatchObject({rules:[{ruleContent:'pnpm run check:*'}]});
  for (const command of ['bash -c echo','git push','pnpm test > result','pnpm test $(other)','cd sub && pnpm test'])
    expect(bashPermissionSuggestions({command},policy)).toEqual([]);
});


it('retains Deny/Ask through reference wrapper/env normalization without granting wrapper Allows', async () => {
  const decide = (command: string) => /^git push(?: |$)/.test(command) ? { action:'deny',source:'deny-rule' } :
    /^pnpm publish(?: |$)/.test(command) ? { action:'ask',source:'rule' } :
    /^pnpm test(?: |$)/.test(command) ? { action:'allow',source:'rule' } : { action:'ask',source:'default' };
  const policy = { evaluate: () => 'ask', evaluateDecision: (_:string,input:{command:string}) => decide(input.command) } as unknown as PermissionPolicy;
  const authorization = createCliToolAuthorization(policy,undefined,{bash:{requiresApproval:true}});
  const evaluate = (command:string) => authorization.evaluate({runId:'r',invocationId:'i',toolName:'bash',input:{command}});
  for (const command of ['timeout 10 git push','nice -n 5 git push','nohup git push',
    'FOO=bar git push','env -u FOO git push','command -- git push',
    "'git' push",'echo ok && FOO=bar git push','stdbuf -o L git push']) {
    expect(await evaluate(command), command).toBe('deny');
  }
  for (const command of ['timeout 10 pnpm publish','env FOO=bar pnpm publish','nice pnpm publish']) {
    expect(await evaluate(command), command).toBe('ask');
    expect(bashPermissionSuggestions({command},policy),command).toEqual([]);
  }
  expect(await evaluate('timeout 10 pnpm test')).toBe('ask');
  expect(await evaluate('echo "git push"')).toBe('allow');
});


it('extracts search operands using the actual value-taking flag grammar', () => {
  const classify = (command:string) => {
    const segments = splitLiteralBash(command);
    return segments?.length === 1 ? literalBashReadOnly(segments[0]) : undefined;
  };
  expect(classify('rg -in -C2 -e pattern src/file.ts')).toEqual({paths:['src/file.ts'],filesOnly:true});
  expect(classify('rg --regexp=pattern --max-count=3 README.md')).toEqual({paths:['README.md'],filesOnly:true});
  expect(classify('grep -n -f patterns.txt -- README.md')).toEqual({paths:['patterns.txt','README.md'],filesOnly:true});
  expect(classify('grep -e pattern -fpatterns.txt README.md')).toEqual({paths:['patterns.txt','README.md'],filesOnly:true});
  expect(classify('grep -- pattern README.md')).toEqual({paths:['README.md'],filesOnly:true});
  expect(classify('find README.md -type f -print')).toEqual({paths:['README.md'],filesOnly:true});
  expect(classify('find src -maxdepth 0 -type d -print')).toEqual({paths:['src'],filesOnly:false});
  expect(classify('rg pattern')).toEqual({paths:['.'],filesOnly:true});
  expect(classify('grep -r pattern')).toEqual({paths:['.'],filesOnly:true});
  expect(classify("find src -maxdepth 1 -name '*.ts'")).toEqual({paths:['src'],filesOnly:true});
  expect(classify("find src -maxdepth 0 -name '*.ts'")).toEqual({paths:['src'],filesOnly:false});
  expect(classify("rg -g '*.ts' pattern README.md")).toEqual({paths:['README.md'],filesOnly:true});
  for (const command of ['rg --pre helper pattern README.md','rg -L pattern src',
    'rg -f ../patterns.txt README.md','grep --exclude-from=patterns.txt pattern README.md',
    'grep -R pattern src','grep -e pattern','grep -C -n README.md',
    'grep pattern README.md -f patterns.txt','rg pattern -- README.md',
    'find -L src -print','find src -delete','find src -newer /tmp/reference',
    'find src -fprint result.txt','find src -maxdepth 0 -maxdepth 2','find src -name *.ts']) {
    expect(classify(command),command).toBeUndefined();
  }
});


it('uses actual nested AST commands only as restriction evidence', async () => {
  const decide = (command:string) => /^git push(?: |$)/.test(command) ? {action:'deny',source:'rule'} :
    /^pnpm test(?: |$)/.test(command) ? {action:'allow',source:'rule'} : {action:'ask',source:'default'};
  const policy = {evaluate:()=> 'ask',evaluateDecision:(_:string,input:{command:string})=>decide(input.command)} as unknown as PermissionPolicy;
  const auth = createCliToolAuthorization(policy,undefined,{bash:{requiresApproval:true}});
  const evaluate = (command:string) => auth.evaluate({runId:'r',invocationId:'i',toolName:'bash',input:{command}});
  for (const command of ['(git push)','if true; then git push; fi','echo $(git push)','git push > result.txt']) {
    expect(collectShellRestrictionCommands(command),command).toContain('git push');
    expect(await evaluate(command),command).toBe('deny');
  }
  expect(collectShellRestrictionCommands("echo 'git push'")).not.toContain('git push');
  expect(await evaluate('(pnpm test)')).toBe('ask');
  expect(await evaluate('cat README.md\u00a0')).toBe('ask');
  expect(await evaluate("rg 'a*b' README.md")).toBe('allow');
});


it('adapts the complete reference parser and its path/semantic analysis at the live decision boundary', async () => {
  const evidence = analyzeReferenceBash('timeout 5 cat README.md && mkdir -p generated');
  expect(evidence.kind).toBe('simple');
  if (evidence.kind !== 'simple') throw Error(evidence.reason);
  expect(evidence.commands.map(c=>c.argv[0])).toEqual(['cat','mkdir']);
  expect(evidence.commands[0].paths).toContainEqual({path:'README.md',operation:'read'});
  expect(evidence.commands[1].paths).toContainEqual({path:'generated',operation:'create'});
  expect(analyzeReferenceBash('eval "echo ok"').kind).toBe('review');
  expect(referenceBashCreatePaths({mode:'auto',autoPolicies:{acceptEdits:true}},['mkdir','-p','generated'])).toEqual(['generated']);
  expect(referenceBashCreatePaths({mode:'manual'},['mkdir','generated'])).toBeUndefined();
  expect(referenceBashCreatePaths({mode:'auto',autoPolicies:{acceptEdits:true}},['touch','../other'])).toBeUndefined();
  expect(referenceBashCreatePaths({mode:'auto',autoPolicies:{acceptEdits:true}},['rm','README.md'])).toBeUndefined();
});


it('uses host cwd evidence without replacing the caller permission policy or explicit rules',async()=>{
  const input={command:'git status --short',cwd:'/trusted/workspace'};
  const context={runId:'run',invocationId:'call',toolName:'bash',input};
  const makePolicy=(action:'allow'|'ask'|'deny',source:string)=>({
    evaluate:()=>action,evaluateDecision:()=>({action,source}),getSelectedMode:()=> 'manual',getAutoPolicies:()=>({}),isPlanning:()=>false,
  }) as unknown as PermissionPolicy;
  const tools={bash:{verifyBashDefaultCwd:async()=>true}};
  expect(await createCliToolAuthorization(makePolicy('ask','default'),undefined,tools).evaluate(context)).toBe('allow');
  expect(await createCliToolAuthorization(makePolicy('deny','deny-rule'),undefined,tools).evaluate(context)).toBe('deny');
  expect(await createCliToolAuthorization(makePolicy('ask','rule'),undefined,tools).evaluate(context)).toBe('ask');
  expect(await createCliToolAuthorization(makePolicy('ask','default'),undefined,{bash:{verifyBashDefaultCwd:async()=>{throw new Error('cwd unavailable');}}}).evaluate(context)).toBe('ask');
});

it('requires Host proof for cwd-changing reads and preserves explicit restrictions', async () => {
  const command = 'cd src && ls | head -60 && wc -l index.ts';
  expect(scopedBashRead({command})?.cd).toBe(true);
  const context={runId:'r',invocationId:'c',toolName:'bash',input:{command}};
  const policy=(source:string,action:string)=>({evaluate:()=>action,evaluateDecision:()=>({source,action}),getSelectedMode:()=> 'manual',getAutoPolicies:()=>({}),isPlanning:()=>false}) as unknown as PermissionPolicy;
  expect(await createCliToolAuthorization(policy('default','ask'),undefined,{bash:{}}).evaluate(context)).toBe('ask');
  const tools={bash:{verifyBashScopedRead:async()=>true}};
  expect(await createCliToolAuthorization(policy('default','ask'),undefined,tools).evaluate(context)).toBe('allow');
  expect(await createCliToolAuthorization(policy('rule','ask'),undefined,tools).evaluate(context)).toBe('ask');
  expect(await createCliToolAuthorization(policy('deny-rule','deny'),undefined,tools).evaluate(context)).toBe('deny');
  for(const unsafe of ['cd src && git status','cd src && touch x','cd src && cd sub && ls','cd src | ls','cd src; ls'])
    expect(scopedBashRead({command:unsafe}),unsafe).toBeUndefined();
});

it('requires independent AST agreement and Host evidence for literal safe redirections', async () => {
  const policy = {evaluate:()=> 'ask', evaluateDecision:(_:string,input:{command:string}) =>
    input.command === 'cat protected.txt' ? {action:'deny',source:'rule'} : {action:'ask',source:'default'},
    getSelectedMode:()=> 'manual',getAutoPolicies:()=>({}),isPlanning:()=>false} as unknown as PermissionPolicy;
  const auth = createCliToolAuthorization(policy,undefined,{bash:{verifyBashScopedRead:async()=>true}});
  const evaluate=(command:string)=>auth.evaluate({runId:'r',invocationId:'c',toolName:'bash',input:{command}});
  for (const command of ['cat AGENTS.md 2>/dev/null | head -100','cat AGENTS.md 2>&1','ls >/dev/null','cat < /dev/null']) {
    expect(scopedBashRead({command}),command).toBeDefined();
    expect(await evaluate(command),command).toBe('allow');
    expect(hardenedBashCommand({command}),command).toBe(command);
  }
  expect(await evaluate('cat protected.txt 2>/dev/null')).toBe('deny');
  for (const command of ['cat AGENTS.md > output.txt','cat AGENTS.md 2>/dev/nullo','cat AGENTS.md 2>/dev/nullsuffix',
    'cat AGENTS.md 2>&3','cat AGENTS.md 2> /dev/null > output.txt','cat AGENTS.md 2>/dev/null extra',
    'cat AGENTS.md 2>$(pwd)','cd src && cat AGENTS.md 2>/dev/null','git status 2>/dev/null',
    'cat AGENTS.md 2>/dev/null; touch output.txt','cat AGENTS.md 2>/dev/null | python script.py']) {
    expect(scopedBashRead({command}),command).toBeUndefined();
    expect(await evaluate(command),command).not.toBe('allow');
  }
  expect(scopedBashRead({command:"echo '2>/dev/null'"})).toBeUndefined();
});

it('separates search predicates and traversal roots across all native search commands',()=>{
  const classify=(command:string)=>{const parts=splitLiteralBash(command);return parts?.length===1?literalBashReadOnly(parts[0],true):undefined;};
  expect(classify("find . -maxdepth 2 -type d -not -path '*/node_modules*'")).toEqual({paths:['.'],filesOnly:true});
  expect(classify('grep -r --include=*.ts needle src')).toBeUndefined(); // unquoted expansion
  expect(classify("grep -r --include='*.ts' needle src")).toEqual({paths:['src'],filesOnly:true});
  expect(classify('rg needle src')).toEqual({paths:['src'],filesOnly:true});
  expect(classify('fd -t d -d 2 .')).toEqual({paths:['.'],requiresTraversal:true});
  expect(classify('tree -L 2 -d .')).toEqual({paths:['.'],requiresTraversal:true});
  for(const unsafe of ['find . -not','find . -delete','fd -x echo .','fd --follow .','tree -o out.txt .','tree -l .','rg --pre helper needle src','grep -R needle src'])
    expect(classify(unsafe),unsafe).toBeUndefined();
});

it('classifies escaped find expression groups separately from shell compound syntax',()=>{
  const command=String.raw`find /workspace/ocean -path '*/node_modules' -prune -o -type d \( -name 'commands' -o -name 'cli' \) -print 2>/dev/null | grep -v node_modules | head -30`;
  const parts=splitLiteralBash(command,true);
  expect(parts).toHaveLength(3);
  expect(parts?.[0].words).toContain('(');
  expect(parts?.[0].words).toContain(')');
  expect(parts?.[0].text).toContain('\\(');
  expect(literalBashReadOnly(parts![0],true)).toEqual({paths:['/workspace/ocean'],filesOnly:true});
  expect(literalBashReadOnly(parts![1],true,true)).toEqual({paths:[],filesOnly:true});
  expect(literalBashReadOnly(parts![1],true)).toBeUndefined();
  expect(hardenedBashCommand({command})).toBe(command);
  for(const bad of [
    String.raw`find . \( -name x -o -delete \)`,
    String.raw`find . \( -name x -o \)`,
    String.raw`find . \( -name x`,
    'find . -name x -o',
    'find . -prune -o -exec echo x',
  ]){
    const p=splitLiteralBash(bad,true);
    expect(p && literalBashReadOnly(p[0],true),bad).toBeUndefined();
  }
  for(const bad of [String.raw`echo \( x \)`,'find . ( -name x )',String.raw`find . -name \x`])
    expect(splitLiteralBash(bad,true),bad).toBeUndefined();
});

it('does not grant recursive find solely because expression and pipe syntax is understood',async()=>{
  const command=String.raw`find . -path '*/node_modules' -prune -o -type d \( -name 'commands' -o -name 'cli' \) -print 2>/dev/null | grep -v node_modules | head -30`;
  const policy={evaluate:()=> 'ask',evaluateDecision:()=>({action:'ask',source:'default'})} as unknown as PermissionPolicy;
  const auth=createCliToolAuthorization(policy,undefined,{bash:{requiresApproval:true}});
  expect(await auth.evaluate({runId:'r',invocationId:'c',toolName:'bash',input:{command}})).toBe('ask');
});

it('preserves UTF-8 source spans, quoted operators and redirects in shared parsed command evidence',()=>{
  const command="echo '中文 | text' && cat AGENTS.md 2>/dev/null | head -30";
  const parsed=parseBashCommandStructure(command);
  expect(parsed?.segments.map(s=>[s.text,s.operator])).toEqual([
    ["echo '中文 | text'",'&&'],['cat AGENTS.md 2>/dev/null','|'],['head -30',undefined],
  ]);
  expect(parsed?.pipeSegments).toEqual(["echo '中文 | text' && cat AGENTS.md 2>/dev/null",'head -30']);
  expect(parsed?.outputRedirections).toEqual([{target:'/dev/null',operator:'>'}]);
  const literal=splitLiteralBash(command,true)!;
  expect(agreesWithBashStructure(command,literal)).toBe(true);
  expect(agreesWithBashStructure(command,[{...literal[0],operator:'||'},...literal.slice(1)])).toBe(false);
  expect(agreesWithBashStructure(command,[literal[0],{...literal[1],redirects:[]},literal[2]])).toBe(false);
});
it('does not treat shell groups, background execution or substitutions as simple operator evidence',()=>{
  for(const command of ['(ls | head -5)','{ ls; }','ls & pwd','echo $(pwd)','ls |','ls &&','ls |& head -5'])
    expect(parseBashCommandStructure(command),command).toBeUndefined();
});

it('classifies sed print and stdout substitution without granting file edits or script execution',()=>{
  expect(analyzeSed(['sed','-n','1,5p','AGENTS.md'])).toEqual({kind:'print',paths:['AGENTS.md'],scripts:['1,5p']});
  expect(analyzeSed(['sed','-n','1p;3p','AGENTS.md'])?.kind).toBe('print');
  expect(analyzeSed(['sed','s/old/new/g'])?.kind).toBe('substitution');
  expect(analyzeSed(['sed','-i','s/old/new/g','a.txt'])?.kind).toBe('edit');
  for(const argv of [['sed','-f','script.sed'],['sed','-n','1w output'],['sed','s/a/b/e'],['sed','s/a/b/w out'],['sed','s/a/b/g;w out'],['sed','-n','1p','a','-e','w out'],['sed','-n','1p','-']])
    expect(analyzeSed(argv),argv.join(' ')).toBeUndefined();
  const p=splitLiteralBash("sed -n '1,5p' AGENTS.md",true)!;
  expect(literalBashReadOnly(p[0])).toBeUndefined();
  expect(literalBashReadOnly(p[0],true)).toEqual({paths:['AGENTS.md'],filesOnly:true});
  const edit=splitLiteralBash("sed -i 's/a/b/g' a.txt",true)!;
  expect(literalBashReadOnly(edit[0],true)).toBeUndefined();
});

it('shares deterministic security analysis between command structure and reference path evidence',()=>{
  expect(analyzeBashSecurity('ls | head -5')).toMatchObject({kind:'simple'});
  expect(analyzeBashSecurity(undefined)).toMatchObject({kind:'review',stage:'input'});
  const multiline='ls\nwhoami';
  expect(analyzeBashSecurity(multiline)).toMatchObject({kind:'simple',commands:[{argv:['ls']},{argv:['whoami']}]});
  expect(analyzeReferenceBash(multiline).kind).toBe('simple');
  expect(parseBashCommandStructure(multiline)).toBeUndefined();
  expect(splitLiteralBash(multiline,true)).toBeUndefined();
  for(const command of ['eval ls','trap ls EXIT']){
    const security=analyzeBashSecurity(command);
    expect(security.kind,command).toBe('review');
    expect(analyzeReferenceBash(command).kind,command).toBe('review');
    expect(parseBashCommandStructure(command),command).toBeUndefined();
  }
});

it('reduces the full Bash restriction set without converting a normalized allow into authority',()=>{
  const decision=(action:'allow'|'ask'|'deny',source:import('@ocean/core/permission-policy').PermissionDecision['source'],managedRulesOnly=false)=>({action,source,managedRulesOnly,reason:'fixture',policyVersion:'fixture'});
  expect(reduceBashCommandRestrictions([decision('allow','rule'),decision('ask','rule'),decision('deny','deny-rule')],false)).toBe('deny');
  expect(reduceBashCommandRestrictions([decision('allow','rule'),decision('ask','rule')],false)).toBe('ask');
  expect(reduceBashCommandRestrictions([decision('deny','plan')],true)).toBeUndefined();
  expect(reduceBashCommandRestrictions([decision('deny','plan',true)],true)).toBe('deny');
  expect(reduceBashCommandRestrictions([decision('ask','default'),decision('allow','rule')],false)).toBeUndefined();
});

it('preserves original command spacing while hardening path-verified ripgrep candidates',()=>{
  expect(hardenedBashCommand({command:'  pwd  &&  ls  |  head -3  '})).toBe('  pwd  &&  ls  |  head -3  ');
  expect(hardenedBashCommand({command:"rg needle '/workspace/a.txt'  |  head -3"})).toBe("rg --no-config needle '/workspace/a.txt'  |  head -3");
  expect(hardenedBashCommand({command:'rg --pre helper needle src'})).toBe('rg --pre helper needle src');
});

it('shares search operand evidence and retains explicit pattern files during review',()=>{
  const access=(command:string)=>{
    const result=analyzeReferenceBash(command);
    expect(result.kind,command).toBe('simple');
    return result.kind==='simple'?result.commands[0].paths:[];
  };
  expect(access("grep -f patterns.txt README.md")).toEqual([{path:'patterns.txt',operation:'read'},{path:'README.md',operation:'read'}]);
  expect(access("rg -f patterns.txt")).toEqual([{path:'patterns.txt',operation:'read'},{path:'.',operation:'read'}]);
  expect(access("grep -R -f patterns.txt src")).toContainEqual({path:'patterns.txt',operation:'read'});
  expect(access("find . -maxdepth 2 -type d -not -path '*/node_modules*'")).toEqual([{path:'.',operation:'read'}]);
});

it('distinguishes copy source reads from move and destination writes',()=>{
  const cp=analyzeReferenceBash('cp source.txt dest');
  expect(cp.kind==='simple'&&cp.commands[0].paths).toEqual([{path:'source.txt',operation:'read'},{path:'dest',operation:'write'}]);
  const mv=analyzeReferenceBash('mv source.txt dest');
  expect(mv.kind==='simple'&&mv.commands[0].paths).toEqual([{path:'source.txt',operation:'write'},{path:'dest',operation:'write'}]);
  expect(referenceBashCreatePaths({mode:'auto',autoPolicies:{acceptEdits:true}},['cp','source.txt','dest'])).toBeUndefined();
});

it('exercises migrated reference ParsedCommand, shell quoting and command splitting',async()=>{
  const source="echo '中文 | data' | cat > output.txt";
  const parsed=await ParsedCommand.parse(source);
  expect(parsed?.toString()).toBe(source);
  expect(parsed?.getPipeSegments()).toEqual(["echo '中文 | data'",'cat > output.txt']);
  expect(parsed?.getOutputRedirections()).toEqual([{target:'output.txt',operator:'>'}]);
  expect(parsed?.getTreeSitterAnalysis()?.quoteContext.fullyUnquoted).toBe('echo  | cat > output.txt');
  expect(splitCommandWithOperators('pwd && ls')).toEqual(['pwd','&&','ls']);
  expect(extractOutputRedirections('echo ok > output.txt').redirections).toEqual([{target:'output.txt',operator:'>'}]);
  expect(tryQuoteShellArgs(['echo','a b']).success).toBe(true);
  expect(tryQuoteShellArgs([{}]).success).toBe(false);
  expect(containsHeredoc("cat <<'EOF'\nhello\nEOF")).toBe(true);
});


it('exercises migrated synchronous and asynchronous Bash security validators',async()=>{
  expect(bashCommandIsSafe_DEPRECATED('pwd').behavior).toBe('passthrough');
  expect((await bashCommandIsSafeAsync_DEPRECATED('pwd')).behavior).toBe('passthrough');
  const invalid='echo safe\u0000';
  expect(bashCommandIsSafe_DEPRECATED(invalid)).toMatchObject({behavior:'ask',isBashSecurityCheckForMisparsing:true});
  expect(await bashCommandIsSafeAsync_DEPRECATED(invalid)).toMatchObject({behavior:'ask',isBashSecurityCheckForMisparsing:true});
});
it('exercises migrated sed mode constraints and non-authoritative edit preview',()=>{
  expect(sedCommandIsAllowedByAllowlist("sed -n '1,5p' README.md")).toBe(true);
  expect(checkSedConstraints({command:"sed -n '1,5p' README.md"},{mode:'manual'}).behavior).toBe('passthrough');
  expect(checkSedConstraints({command:"sed -i 's/a/b/g' README.md"},{mode:'manual'}).behavior).toBe('ask');
  expect(checkSedConstraints({command:"sed -i 's/a/b/g' README.md"},{mode:'auto',autoPolicies:{acceptEdits:true}}).behavior).toBe('passthrough');
  expect(checkSedConstraints({command:"sed 's/a/b/e' README.md"},{mode:'auto',autoPolicies:{acceptEdits:true}}).behavior).toBe('ask');
  const info=parseSedEditCommand("sed -i 's/a/b/g' README.md");
  expect(info).toMatchObject({filePath:'README.md',pattern:'a',replacement:'b',flags:'g'});
  expect(applySedSubstitution('a a',info!)).toBe('b b');
});

it('exercises migrated BP03 validators with explicit host evidence',async()=>{
  expect(getBashAutoAllowedCommands({mode:'auto',autoPolicies:{acceptEdits:true}})).toEqual(['mkdir','touch','rm','rmdir','mv','cp','sed']);
  expect(checkBashPermissionMode({command:'mkdir output'},{mode:'auto',autoPolicies:{acceptEdits:true}}).behavior).toBe('allow');
  expect(checkBashPermissionMode({command:'mkdir output'},{mode:'manual'}).behavior).toBe('passthrough');
  expect(checkBashReadOnlyConstraints({command:'pwd'},false,{cwd:'/workspace',originalCwd:'/workspace',bareGitRepository:false,sandboxEnabled:false}).behavior).toBe('allow');
  const result=await checkBashPathConstraints({command:'cat protected.txt'},'/workspace',{
    workspace:'/workspace',mode:'manual' as const,
    validatePath:async()=>({allowed:false,resolvedPath:'/workspace/protected.txt',decisionReason:{type:'rule'}}),
  });
  expect(result.behavior).toBe('deny');
});

it('exercises full reference permission engine with explicit host-owned rule and path evidence',async()=>{
  const rules=new Map([['git push:*',{source:'projectSettings',ruleBehavior:'deny' as const,ruleValue:{toolName:'Bash',ruleContent:'git push:*'}}]]);
  const context={
    workspace:'/workspace',mode:'manual' as const,
    readOnlyHost:{cwd:'/workspace',originalCwd:'/workspace',bareGitRepository:false,sandboxEnabled:false},
    validatePath:async(value:string)=>({allowed:true,resolvedPath:value}),
    getRules:(behavior:'allow'|'ask'|'deny')=>behavior==='deny'?rules:new Map(),
    shouldUseSandbox:()=>false,
  };
  expect(bashToolCheckExactMatchPermission({command:'git push'},context).behavior).toBe('deny');
  const toolContext={getAppState:()=>({toolPermissionContext:context}),abortController:new AbortController(),options:{isNonInteractiveSession:false}};
  expect((await bashToolHasPermission({command:'pwd && git push'},toolContext)).behavior).toBe('deny');
});

it('uses complete engine suggestions without widening native permission scope or dropping compound operations',()=>{
 const native=[{type:'addRules' as const,behavior:'allow' as const,destination:'localSettings' as const,rules:[{toolName:'Bash' as const,ruleContent:'npm run fixture:*'}]}];
 const reference=(...patterns:string[])=>[{type:'addRules',behavior:'allow',destination:'localSettings',rules:patterns.map(ruleContent=>({toolName:'Bash',ruleContent}))}];
 expect(intersectReferenceBashSuggestions(native,reference('npm run:*'))).toEqual(native);
 expect(intersectReferenceBashSuggestions(native,reference('npm run other:*'))).toEqual([]);
 expect(intersectReferenceBashSuggestions(native,reference('npm run fixture -- first'))).toEqual([]);
 expect(intersectReferenceBashSuggestions(native,undefined)).toEqual([]);
 const compound=[{...native[0],rules:[...native[0].rules,{toolName:'Bash' as const,ruleContent:'pnpm test:*'}]}];
 expect(intersectReferenceBashSuggestions(compound,reference('npm run:*'))).toEqual([]);
 expect(intersectReferenceBashSuggestions(compound,reference('npm run:*','pnpm test:*'))).toEqual(compound);
});


it('distinguishes proven find predicates from actual file access operands in the migrated path checker',async()=>{
 const visited:string[]=[];
 const context={workspace:'/workspace',mode:'manual' as const,validatePath:async(value:string)=>{
   visited.push(value);
   return {allowed:!value.includes('protected'),resolvedPath:value,decisionReason:value.includes('protected')?{type:'rule' as const}:undefined};
 }};
 const command="find . -maxdepth 2 -type d -not -path '*/node_modules*'";
 expect((await checkBashPathConstraints({command},'/workspace',context)).behavior).toBe('passthrough');
 expect(visited).toEqual(['.']);
 visited.length=0;
 expect((await checkBashPathConstraints({command:'find . -newer protected.txt'},'/workspace',context)).behavior).toBe('deny');
 expect(visited).toContain('protected.txt');
});

it('resolves reference decisions against host restrictions and execution certification without a parallel policy verdict',()=>{
 const evidence={mode:'manual' as const,executionCertified:true};
 expect(resolveHostedBashPermission({behavior:'allow'},evidence)).toBe('allow');
 expect(resolveHostedBashPermission({behavior:'deny'},evidence)).toBe('deny');
 expect(resolveHostedBashPermission({behavior:'ask'},evidence)).toBe('ask');
 expect(resolveHostedBashPermission({behavior:'allow'},{...evidence,restriction:'deny'})).toBe('deny');
 expect(resolveHostedBashPermission({behavior:'allow'},{...evidence,restriction:'ask'})).toBe('ask');
 expect(resolveHostedBashPermission({behavior:'allow'},{...evidence,executionCertified:false})).toBe('ask');
 expect(resolveHostedBashPermission({behavior:'passthrough'},{...evidence,executionCertified:false})).toBe('ask');
 expect(resolveHostedBashPermission({behavior:'passthrough'},evidence)).toBe('allow');
 expect(resolveHostedBashPermission({behavior:'ask'},{...evidence,mode:'auto' as const,autoPolicies:{dontAsk:true}})).toBe('deny');
});

it('requires an explicit reference Allow for new Host-certified edit-mode operations',()=>{
 const evidence={mode:'auto' as const,autoPolicies:{acceptEdits:true},executionCertified:true,referenceAllowRequired:true};
 expect(resolveHostedBashPermission({behavior:'allow'},evidence)).toBe('allow');
 expect(resolveHostedBashPermission({behavior:'passthrough'},evidence)).toBe('ask');
 expect(resolveHostedBashPermission({behavior:'ask'},evidence)).toBe('ask');
 expect(resolveHostedBashPermission({behavior:'deny'},evidence)).toBe('deny');
});

it('provides finite reference-read operand evidence without authorizing indirect file accesses',()=>{
 expect(referenceFiniteReadOperands(['sha256sum','--binary','data.txt'])).toEqual({paths:['data.txt'],filesOnly:true});
 expect(referenceFiniteReadOperands(['base64','data.txt'])).toEqual({paths:['data.txt'],filesOnly:true});
 expect(referenceFiniteReadOperands(['rev','data.txt'])).toEqual({paths:['data.txt'],filesOnly:true});
 for(const argv of [['sha256sum','--check','list.txt'],['sha256sum','-c','list.txt'],['base64','-o','out','data.txt'],['uniq','data.txt','out'],['od','-j','2','data.txt'],['rev','../private']])
   expect(referenceFiniteReadOperands(argv),argv.join(' ')).toBeUndefined();
 expect(analyzeReferenceBash('rev protected.txt')).toMatchObject({kind:'simple',commands:[{paths:[{path:'protected.txt',operation:'read'}]}]});
});


it('deterministic read-only compounds allow without classifier or card; write forms do not', () => {
  const policy = {
    evaluateDecision: () => ({ action: 'ask', source: 'default' }),
    getMode: () => 'auto', getSelectedMode: () => 'auto',
    getAutoPolicies: () => ({}), isPlanning: () => false,
  } as never;
  const evidence = (command: string, verifiedScopedRead: boolean) =>
    collectBashHostAuthorizationEvidence(
      { command }, inspectBashCommand({ command }).parsed, policy, {
        verifiedDefaultCwd: true,
        verifiedScopedRead,
        isScopedRead: () => !!scopedBashRead({ command }),
        isPlanRead: () => false,
        restrictionCandidates: [],
        additionalRestrictions: () => [],
      });
  // Host-verified scoped reads (cd/sed-print/stat/pipeline) and plain
  // literal read-only compounds are deterministic: a reference-engine
  // ask must not pop a card or reach the classifier.
  for (const command of [
    "cd src && sed -n '1,40p' index.ts && ls -la",
    "sed -n '1,40p' README.md | head -20",
    'ls -la && grep -n needle README.md | wc -l',
    'cat README.md && stat README.md',
    'head -5 README.md && tail -5 README.md',
  ]) {
    const result = evidence(command, true);
    expect(result.deterministicReadOnly, command).toBe(true);
    expect(resolveHostedBashPermission({ behavior: 'ask' }, result), command)
      .toBe('allow');
    expect(resolveHostedBashPermission({ behavior: 'deny' }, result), command)
      .toBe('deny');
  }
  // Unverified scoped candidates and every write form stay interactive.
  expect(evidence("cd src && sed -n '1,5p' index.ts", false)
    .deterministicReadOnly).toBeUndefined();
  for (const command of [
    "sed -i 's/a/b/' README.md",
    'ls > out.txt',
    'cat README.md | tee out.txt',
    'ls && rm README.md',
    'grep needle README.md > out.txt',
  ]) {
    const result = evidence(command, true);
    expect(result.deterministicReadOnly, command).toBeUndefined();
    expect(resolveHostedBashPermission({ behavior: 'ask' }, result), command)
      .toBe('ask');
  }
});
