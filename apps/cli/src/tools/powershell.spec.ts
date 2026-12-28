import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPowerShellTool, resolvePowerShellExecutable, checkPowerShellCommandGrant, checkPowerShellSubcommandPolicy } from '@ocean/local-tools/tools/powershell.js';
import { decodePowerShellAst, checkPathSafetyForAutoEdit, hasSuspiciousWindowsPathPattern, allWorkingDirectories, pathInAllowedWorkingPath, checkPowerShellPathEvidence, collectPowerShellGuardDecisions, collectPowerShellRuleDecisions, referencePowerShellPermissionCandidate, powershellToolCheckExactMatchPermission, powershellToolCheckPermission, collectPowerShellFallbackDecisions, reducePowerShellDecisions, referencePowerShellGitSafety, isGitInternalPathPS, isDotGitPathPS, isCurrentDirectoryBareGitRepo, getPowerShellCommandPrefixStatic, getPowerShellCompoundCommandPrefixesStatic, referencePowerShellMode, isSymlinkCreatingCommand, referencePowerShellSecurity, referencePowerShellReadOnly, nativePowerShellReadOnlyPaths, nativePowerShellReadOnlySegments, powerShellDenyFragments, analyzePowerShellPaths, classifyPowerShellPath, parseNativePowerShell, type PowerShellAstEvidence } from '@ocean/core';
import { execFileSync } from 'node:child_process';
import { SecurityEngine } from '@ocean/local-tools/utils/security.js';
import { toAgentToolSet } from './index.js';

describe('CLI PowerShell tool', () => {
  let tempRoot = '';

  afterEach(async () => {
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
  });

  it('accepts only structured, positive AST proof of a literal read-only command', () => {
    const evidence: PowerShellAstEvidence = {
      schema: 1, source: "Get-Content -LiteralPath 'notes.txt'", valid: true, simple: true, errors: [],
      nodes: ['ScriptBlockAst', 'NamedBlockAst', 'PipelineAst', 'CommandAst', 'StringConstantExpressionAst', 'CommandParameterAst'],
      tokens: ['Generic', 'Parameter', 'StringLiteral', 'EndOfInput'],
      commands: [{ name: 'Get-Content', invocationOperator: 'Unknown', redirections: [], elements: [
        { kind: 'StringConstantExpressionAst', text: 'Get-Content', value: 'Get-Content', parameter: null, hasArgument: false },
        { kind: 'CommandParameterAst', text: '-LiteralPath', value: null, parameter: 'LiteralPath', hasArgument: false },
        { kind: 'StringConstantExpressionAst', text: "'notes.txt'", value: 'notes.txt', parameter: null, hasArgument: false },
      ] }],
    };
    expect(nativePowerShellReadOnlyPaths(decodePowerShellAst(JSON.stringify(evidence)))).toEqual(['notes.txt']);
    expect(decodePowerShellAst('invalid')).toBeUndefined();
    expect(decodePowerShellAst(JSON.stringify({ ...evidence, commands: [{ name: 'Get-Content' }] }))).toBeUndefined();
    for (const changed of [
      { ...evidence, valid: false },
      { ...evidence, simple: false },
      { ...evidence, nodes: [...evidence.nodes, 'SubExpressionAst'] },
      { ...evidence, tokens: [...evidence.tokens, 'Pipe'] },
      { ...evidence, commands: [{ ...evidence.commands[0], invocationOperator: 'Ampersand' }] },
      { ...evidence, commands: [{ ...evidence.commands[0], redirections: ['FileRedirectionAst'] }] },
    ]) expect(nativePowerShellReadOnlyPaths(changed)).toBeUndefined();
    for (const target of ['../outside', '..\\outside', '/outside', 'C:\\Windows', 'env:PATH', 'file*', 'NUL', 'secret.']) {
      const changed = structuredClone(evidence);
      changed.commands[0].elements[2].value = target;
      changed.commands[0].elements[2].text = "'" + target + "'";
      expect(nativePowerShellReadOnlyPaths(changed), target).toBeUndefined();
    }
  });

  it('ports reference filesystem auto-edit checks for lexical and resolved paths', () => {
    const cwd = process.cwd();
    const context = { workspace: cwd, settingsPaths: [path.join(cwd, 'managed.json')] };
    const ordinary = path.join(cwd, 'notes.txt');
    expect(checkPathSafetyForAutoEdit(ordinary, [ordinary], context)).toEqual({ safe: true });
    for (const relative of ['.GIT/config', '.claude/settings.local.json', '.ocean/config.json', '.bashrc', 'managed.json']) {
      expect(checkPathSafetyForAutoEdit(ordinary, [path.join(cwd, relative)], context).safe, relative).toBe(false);
    }
    expect(hasSuspiciousWindowsPathPattern('GIT~1/config')).toBe(true);
    expect(hasSuspiciousWindowsPathPattern('notes.txt.')).toBe(true);
    expect(hasSuspiciousWindowsPathPattern('notes.txt')).toBe(false);
    expect(allWorkingDirectories(context)).toEqual(new Set([cwd]));
    expect(pathInAllowedWorkingPath([ordinary], [cwd])).toBe(true);
    expect(pathInAllowedWorkingPath([ordinary, path.resolve(cwd, '../outside.txt')], [cwd])).toBe(false);
  });

  it('uses reference statement path constraints with the existing native Host boundary', async () => {
    const literal = (text: string) => ({ kind: 'StringConstantExpressionAst', text, value: text, parameter: null, hasArgument: false });
    const source = 'Get-Content first.txt; Get-Content second.txt';
    const commands = ['first.txt', 'second.txt'].map(target => ({ name: 'Get-Content', text: 'Get-Content ' + target, invocationOperator: 'Unknown', redirections: [], elements: [literal('Get-Content'), literal(target)] }));
    const evidence: PowerShellAstEvidence = { schema: 1, source, valid: true, simple: false, flat: true, errors: [], nodes: [], tokens: [], commands,
      reference: { valid: true, errors: [], originalCommand: source, hasStopParsing: false, variables: [],
        statements: commands.map(c => ({ type: 'PipelineAst', text: c.text, elements: [{ type: 'CommandAst', text: c.text, commandElements: c.elements.map(e => ({ type: e.kind, text: e.text, value: e.value })) }] })) } };
    const cwd = process.cwd();
    const resolvePath = async (_op: 'read' | 'write', target: string) => target;
    const result = await checkPowerShellPathEvidence(evidence, { cwd, workspace: cwd, resolvePath,
      evaluatePath: (_op, target) => ({ action: target.endsWith('second.txt') ? 'deny' : 'ask', source: 'rule' }) });
    expect(result.behavior).toBe('deny');
    expect(await checkPowerShellPathEvidence(evidence, { cwd, workspace: cwd, resolvePath })).toMatchObject({ behavior: 'passthrough' });
    const guesses: string[] = [];
    const uncertain = { ...evidence, commands: [], reference: { ...evidence.reference!, statements: evidence.reference!.statements.slice(0, 1) } };
    expect(await checkPowerShellPathEvidence(uncertain, { cwd, workspace: cwd, resolvePath: async (_op, target) => { guesses.push(target); return target; } })).toMatchObject({ behavior: 'ask' });
    expect(guesses).toEqual([]);
  });

  it('ports exact and prefix rule decisions and Step 5 candidate without granting unverified scripts', () => {
    const allow = { pattern: 'PowerShell(Get-Location)', action: 'allow' as const };
    const deny = { pattern: 'PowerShell(Remove-Item:*)', action: 'deny' as const };
    const context = { rules: { allow: new Map([['Get-Location', allow]]), deny: new Map([['Remove-Item:*', deny]]), ask: new Map() } };
    expect(powershellToolCheckExactMatchPermission({ command: 'Get-Location' }, context).behavior).toBe('allow');
    expect(powershellToolCheckExactMatchPermission({ command: 'Remove-Item file.txt' }, context).behavior).toBe('passthrough');
    expect(powershellToolCheckPermission({ command: 'rm file.txt' }, context).behavior).toBe('deny');
    const evidence = (parts: string[][]): PowerShellAstEvidence => {
      let offset = 0;
      const literal = (text: string) => ({ kind: 'StringConstantExpressionAst', text, value: text, parameter: null, hasArgument: false });
      return { schema: 1, source: parts.map(p => p.join(' ')).join('; '), valid: true, simple: parts.length === 1, flat: true, errors: [], nodes: ['ScriptBlockAst', 'NamedBlockAst', 'PipelineAst', 'CommandAst', 'StringConstantExpressionAst'], tokens: [],
        commands: parts.map(words => {
          const text = words.join(' '), start = offset; offset += text.length + 2;
          return { name: words[0], text, start, end: start + text.length, invocationOperator: 'Unknown', redirections: [], elements: words.map(literal) };
        }) };
    };
    const evaluate = () => ({ action: 'ask' as const, source: 'default' });
    const safe = evidence([['Get-Location'], ['Get-Location']]);
    expect(referencePowerShellPermissionCandidate({ command: safe.source }, safe, process.cwd(), evaluate).behavior).toBe('allow');
    const unsafe = evidence([['Get-Location'], ['Stop-Process']]);
    expect(referencePowerShellPermissionCandidate({ command: unsafe.source }, unsafe, process.cwd(), evaluate).behavior).toBe('passthrough');
    expect(referencePowerShellPermissionCandidate({ command: safe.source }, { ...safe, flat: false }, process.cwd(), evaluate).behavior).toBe('ask');
  });

  it('keeps parser-failure restrictions and canonical subcommand deny ahead of earlier ask', () => {
    const evaluate = (args: Record<string, unknown>) => ({
      action: String(args.command).startsWith('Remove-Item') ? 'deny' as const : 'ask' as const,
      source: String(args.command).startsWith('Remove-Item') ? 'deny-rule' : 'default',
    });
    expect(reducePowerShellDecisions(collectPowerShellFallbackDecisions({ command: 'Get-Location; $x %= Remove-Item notes.txt' }, evaluate))?.behavior).toBe('deny');
    const defaultAsk = () => ({ action: 'ask' as const, source: 'default' });
    expect(reducePowerShellDecisions(collectPowerShellFallbackDecisions({ command: 'Remove-Item /' }, defaultAsk))?.behavior).toBe('deny');
    expect(reducePowerShellDecisions(collectPowerShellFallbackDecisions({ command: 'Get-Location' }, defaultAsk))?.behavior).toBe('ask');
    const literal = (text: string) => ({ kind: 'StringConstantExpressionAst', text, value: text, parameter: null, hasArgument: false });
    const evidence: PowerShellAstEvidence = { schema: 1, source: 'fixture', valid: true, simple: false, errors: [], nodes: [], tokens: [],
      commands: [{ name: 'Remove-Item', text: " & 'Remove-Item' notes.txt", invocationOperator: 'Ampersand', redirections: [], elements: [literal('Remove-Item'), literal('notes.txt')] }] };
    expect(reducePowerShellDecisions(collectPowerShellRuleDecisions({ command: 'fixture' }, evidence, evaluate))?.behavior).toBe('deny');
  });

  it('keeps explicit path deny when native parsing fails instead of downgrading to ask', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-ps-fallback-'));
    const allow = () => ({ action: 'allow' as const, source: 'rule' });
    const denyNotes = (_operation: 'read' | 'write', target: string) => ({
      action: target.endsWith('notes.txt') ? 'deny' as const : 'allow' as const, source: 'rule',
    });
    // Unit level: literal candidates carry the path deny without an AST.
    for (const command of ["'notes.txt' | Get-Content", "Get-Content -LiteralPath 'notes.txt'", 'Get-Content notes.txt', "Get-Content -LiteralPath 'FileSystem::notes.txt'"]) {
      expect(reducePowerShellDecisions(collectPowerShellFallbackDecisions(
        { command }, allow, { cwd: tempRoot, evaluatePath: denyNotes },
      ))?.behavior, command).toBe('deny');
    }
    expect(reducePowerShellDecisions(collectPowerShellFallbackDecisions(
      { command: "Get-Content 'other.txt'" }, allow, { cwd: tempRoot, evaluatePath: denyNotes },
    ))?.behavior).toBe('ask');
    // End to end with parse failure injected via a missing executable.
    const previous = process.env.OCEAN_POWERSHELL_BIN;
    process.env.OCEAN_POWERSHELL_BIN = path.join(tempRoot, 'missing-pwsh');
    try {
      expect(await checkPowerShellSubcommandPolicy({ command: "'notes.txt' | Get-Content" }, tempRoot, allow, undefined, denyNotes)).toBe('deny');
      expect(await checkPowerShellSubcommandPolicy({ command: "Get-Content 'other.txt'" }, tempRoot, allow, undefined, denyNotes)).toBe('ask');
    } finally {
      if (previous === undefined) delete process.env.OCEAN_POWERSHELL_BIN;
      else process.env.OCEAN_POWERSHELL_BIN = previous;
    }
  });

  it('collects reference provider and script requirement asks while Deny wins over Ask and Allow', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-ps-permissions-'));
    const literal = (text: string) => ({ kind: 'StringConstantExpressionAst', text, value: text, parameter: null, hasArgument: false });
    const evidence: PowerShellAstEvidence = {
      schema: 1, source: 'Get-Item Env:PATH', valid: true, simple: true, flat: true, errors: [], nodes: [], tokens: [],
      commands: [{ name: 'Get-Item', invocationOperator: 'Unknown', redirections: [],
        elements: [literal('Get-Item'), literal('Env:PATH')] }],
    };
    const decisions = await collectPowerShellGuardDecisions(evidence, tempRoot);
    expect(decisions.some(d => d.behavior === 'ask' && d.message?.includes('provider'))).toBe(true);
    const deny = { behavior: 'deny' as const, message: 'explicit deny' };
    expect(reducePowerShellDecisions([...decisions, { behavior: 'allow' }, deny])).toEqual(deny);
    expect(reducePowerShellDecisions([{ behavior: 'allow' }, ...decisions])).toEqual(decisions[0]);
    expect(reducePowerShellDecisions([{ behavior: 'passthrough' }])).toBeUndefined();
    for (const flag of ['hasUsingStatements', 'hasScriptRequirements'] as const) {
      const flagged = { ...evidence, source: 'Get-Location', commands: [{ ...evidence.commands[0], name: 'Get-Location', elements: [literal('Get-Location')] }], [flag]: true };
      expect(reducePowerShellDecisions(await collectPowerShellGuardDecisions(flagged, tempRoot))?.behavior).toBe('ask');
      expect(decodePowerShellAst(JSON.stringify({ ...flagged, [flag]: 'true' }))).toBeUndefined();
    }
  });

  it('checks Git paths and repository indicators using the actual execution cwd', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-ps-git-'));
    expect(isGitInternalPathPS('HEAD', tempRoot)).toBe(true);
    expect(isDotGitPathPS('GIT~1/config', tempRoot)).toBe(true);
    expect(isDotGitPathPS('hooks/project', tempRoot)).toBe(false);
    expect(isDotGitPathPS(path.join(tempRoot, '.git', 'config'), tempRoot)).toBe(true);
    expect(await isCurrentDirectoryBareGitRepo(tempRoot)).toBe(false);
    await writeFile(path.join(tempRoot, 'HEAD'), 'fixture');
    expect(await isCurrentDirectoryBareGitRepo(tempRoot)).toBe(true);
    await mkdir(path.join(tempRoot, '.git'));
    await writeFile(path.join(tempRoot, '.git', 'HEAD'), 'ref: refs/heads/main');
    expect(await isCurrentDirectoryBareGitRepo(tempRoot)).toBe(false);
    const literal = (text: string) => ({ kind: 'StringConstantExpressionAst', text, value: text, parameter: null, hasArgument: false });
    const evidence: PowerShellAstEvidence = {
      schema: 1, source: 'fixture', valid: true, simple: false, errors: [], nodes: [], tokens: [],
      commands: [{ name: 'Set-Content', invocationOperator: 'Unknown', redirections: [],
        elements: [literal('Set-Content'), literal('.git/config'), literal('fixture')] }],
    };
    expect(await referencePowerShellGitSafety(evidence, tempRoot)).toBe(true);
  });

  it('extracts reference static prefixes without broadening missing-spec native commands', async () => {
    const evidence = (parts: string[][]): PowerShellAstEvidence => {
      let offset = 0;
      const literal = (text: string) => ({ kind: 'StringConstantExpressionAst', text, value: text, parameter: null, hasArgument: false });
      return { schema: 1, source: parts.map(p => p.join(' ')).join('; '), valid: true, simple: parts.length === 1, flat: true, errors: [], nodes: [], tokens: [],
        commands: parts.map(words => {
          const text = words.join(' '), start = offset;
          offset += text.length + 2;
          return { name: words[0], text, start, end: start + text.length, invocationOperator: 'Unknown', redirections: [], elements: words.map(literal) };
        }) };
    };
    expect(await getPowerShellCommandPrefixStatic(evidence([['Get-Process']]))).toEqual({ commandPrefix: 'Get-Process' });
    expect(await getPowerShellCommandPrefixStatic(evidence([['Write-Output', 'hello']]))).toEqual({ commandPrefix: null });
    expect(await getPowerShellCommandPrefixStatic(evidence([['git', 'status']]))).toEqual({ commandPrefix: null });
    const loader = async (name: string) => name === 'git' ? { name: 'git', subcommands: [{ name: 'status' }, { name: 'log' }] } : null;
    expect(await getPowerShellCommandPrefixStatic(evidence([['git', 'status']]), loader)).toEqual({ commandPrefix: 'git status' });
    expect(await getPowerShellCompoundCommandPrefixesStatic(evidence([['git', 'status'], ['Git', 'log']]), undefined, loader)).toEqual([]);
    expect(await getPowerShellCommandPrefixStatic(undefined)).toBeNull();
  });

  it('ports reference acceptEdits candidate semantics without overriding the Host grant boundary', () => {
    const name = 'Set-Content';
    const literal = (text: string) => ({ kind: 'StringConstantExpressionAst', text, value: text, parameter: null, hasArgument: false });
    const source = name + ' notes.txt hello';
    const evidence: PowerShellAstEvidence = {
      schema: 1, source, valid: true, simple: true, flat: true, errors: [], nodes: ['CommandAst', 'StringConstantExpressionAst'], tokens: [],
      commands: [{ name, text: source, start: 0, end: source.length, invocationOperator: 'Unknown', redirections: [],
        elements: [literal(name), literal('notes.txt'), literal('hello')] }],
    };
    expect(referencePowerShellMode(evidence, {mode:'auto',autoPolicies:{acceptEdits:true}}).behavior).toBe('allow');
    for (const policy of [{mode:'manual'}, {mode:'auto'}, {mode:'manual',autoPolicies:{acceptEdits:true}},
      {mode:'auto',autoPolicies:{dontAsk:true}}, {mode:'bypass'}] as const) {
      expect(referencePowerShellMode(evidence, policy).behavior).toBe('passthrough');
    }
    expect(referencePowerShellMode({ ...evidence, flat: false }, {mode:'auto',autoPolicies:{acceptEdits:true}}).behavior).toBe('passthrough');
    expect(referencePowerShellMode({ ...evidence, nodes: [...evidence.nodes, 'ScriptBlockExpressionAst'] }, {mode:'auto',autoPolicies:{acceptEdits:true}}).behavior).toBe('passthrough');
    expect(nativePowerShellReadOnlySegments(evidence)).toBeUndefined();
    expect(isSymlinkCreatingCommand({ name: 'ni', args: ['-it:Junction'] })).toBe(true);
    expect(isSymlinkCreatingCommand({ name: 'New-Item', args: ['-ItemType', 'File'] })).toBe(false);
    const link = { name: 'New-Item', invocationOperator: 'Unknown', redirections: [],
      elements: [literal('New-Item'), { ...literal('-it:Junction'), kind: 'CommandParameterAst', parameter: 'it', hasArgument: true,
        argument: { kind: 'StringConstantExpressionAst', text: 'Junction', value: 'Junction' } }] };
    expect(analyzePowerShellPaths({ ...evidence, commands: [link, ...evidence.commands] }).ambiguous).toBe(true);
  });

  it('uses the copied security validators on native AST evidence, without treating passthrough as allow', () => {
    const literal = (text: string) => ({ kind: 'StringConstantExpressionAst', text, value: text, parameter: null, hasArgument: false });
    const fixture = (name: string, args: string[] = []): PowerShellAstEvidence => ({
      schema: 1, source: [name, ...args].join(' '), valid: true, simple: true, flat: true, errors: [], nodes: [], tokens: [],
      commands: [{ name, invocationOperator: 'Unknown', redirections: [], elements: [literal(name), ...args.map(literal)] }],
    });
    expect(referencePowerShellSecurity(fixture('Get-Location')).behavior).toBe('passthrough');
    expect(referencePowerShellSecurity(fixture('Add-Type')).behavior).toBe('ask');
    expect(referencePowerShellSecurity(fixture('Import-Module')).behavior).toBe('ask');
    expect(referencePowerShellSecurity(fixture('Set-Alias')).behavior).toBe('ask');
    expect(referencePowerShellSecurity({ ...fixture('Get-Location'), typeLiterals: ['System.IO.File'] }).behavior).toBe('ask');
    expect(referencePowerShellSecurity({ ...fixture('Get-Location'), variables: [{ path: 'args', isSplatted: true }] }).behavior).toBe('ask');
    expect(referencePowerShellSecurity(undefined).behavior).toBe('ask');
    const dynamic = fixture('Get-Location');
    dynamic.commands[0].name = null;
    dynamic.commands[0].elements[0] = { ...literal('$name'), kind: 'VariableExpressionAst' };
    expect(referencePowerShellSecurity(dynamic).behavior).toBe('ask');
  });

  it('applies the transferred reference read-only command and external flag validators', () => {
    const build = (name: string, args: { text: string; kind?: string; argument?: { kind: string; text: string; value: string | null } }[] = []): PowerShellAstEvidence => {
      const source = [name, ...args.map(a => a.text)].join(' ');
      return { schema: 1, source, valid: true, simple: true, flat: true, errors: [], nodes: [], tokens: [],
        commands: [{ name, text: source, start: 0, end: source.length, invocationOperator: 'Unknown', redirections: [],
          elements: [{ kind: 'StringConstantExpressionAst', text: name, value: name, parameter: null, hasArgument: false },
            ...args.map(a => ({ kind: a.kind ?? 'StringConstantExpressionAst', text: a.text,
              value: a.kind === 'CommandParameterAst' ? null : a.text, parameter: a.kind === 'CommandParameterAst' ? a.text.slice(1).split(':')[0] : null,
              hasArgument: !!a.argument, argument: a.argument }))] }] };
    };
    expect(referencePowerShellReadOnly(build('Get-Process'))).toBe(true);
    expect(referencePowerShellReadOnly(build('Get-Process', [{ text: '-ComputerName', kind: 'CommandParameterAst' }, { text: 'server' }]))).toBe(false);
    expect(referencePowerShellReadOnly(build('git', [{ text: 'status' }]))).toBe(true);
    expect(referencePowerShellReadOnly(build('git', [{ text: 'push' }]))).toBe(false);
    expect(referencePowerShellReadOnly(build('dotnet', [{ text: '--version' }]))).toBe(true);
    expect(referencePowerShellReadOnly(build('Write-Output', [{ text: '-InputObject:$env:SECRET', kind: 'CommandParameterAst',
      argument: { kind: 'VariableExpressionAst', text: '$env:SECRET', value: null } }]))).toBe(false);
    expect(referencePowerShellReadOnly(build('scripts/Get-Process'))).toBe(false);
    // Importing the classifier does not broaden Ocean's current grant proof.
    expect(nativePowerShellReadOnlySegments(build('Get-Process'))).toBeUndefined();
  });

  it('requires complete AST coverage and safe pipeline consumers', () => {
    const first = 'Get-ChildItem';
    const second = 'Out-Null';
    const build = (right: string, separator: string) => {
      const source = first + separator + right;
      const cmd = (text: string, start: number) => ({
        name: text, text, start, end: start + text.length, invocationOperator: 'Unknown', redirections: [],
        elements: [{ kind: 'StringConstantExpressionAst', text, value: text, parameter: null, hasArgument: false }],
      });
      const result: PowerShellAstEvidence = {
        schema: 1, source, valid: true, simple: false, flat: true, errors: [],
        nodes: ['ScriptBlockAst', 'NamedBlockAst', 'PipelineAst', 'CommandAst', 'StringConstantExpressionAst'],
        tokens: ['Generic', separator.includes('|') ? 'Pipe' : 'Semi', 'Generic', 'EndOfInput'],
        commands: [cmd(first, 0), cmd(right, first.length + separator.length)],
      };
      return result;
    };
    expect(nativePowerShellReadOnlySegments(build(second, ' | '))?.map(x => x.outputOnly)).toEqual([false, true]);
    expect(nativePowerShellReadOnlySegments(build('Get-Location', '; '))?.map(x => x.text)).toEqual([first, 'Get-Location']);
    expect(nativePowerShellReadOnlySegments(build('Get-Location', ' | '))).toBeUndefined();
    expect(nativePowerShellReadOnlySegments(build('Set-Location', '; '))).toBeUndefined();
    const truncated = build(second, ' | ');
    truncated.commands.pop();
    expect(nativePowerShellReadOnlySegments(truncated)).toBeUndefined();
    const forged = build(second, ' | ');
    forged.commands[1].start = 0;
    expect(decodePowerShellAst(JSON.stringify(forged))).toBeUndefined();
  });

  it('extracts explicit, colon-bound and redirection paths independently of command grants', () => {
    const literal = (value: string) => ({ kind: 'StringConstantExpressionAst', text: value, value });
    const arg = (value: string) => ({ ...literal(value), parameter: null, hasArgument: false });
    const evidence: PowerShellAstEvidence = {
      schema: 1, source: 'fixture', valid: true, simple: false, errors: [],
      nodes: ['FileRedirectionAst'], tokens: [],
      fileRedirections: [literal('out.txt')],
      commands: [
        { name: 'gc', invocationOperator: 'Unknown', redirections: [], elements: [
          arg('gc'), { kind: 'CommandParameterAst', text: '-LP:private.txt', value: null, parameter: 'LP', hasArgument: true, argument: literal('private.txt') },
        ] },
        { name: 'Set-Content', invocationOperator: 'Unknown', redirections: [], elements: [
          arg('Set-Content'), arg('notes.txt'), arg('fixture'),
        ] },
      ],
    };
    expect(analyzePowerShellPaths(decodePowerShellAst(JSON.stringify(evidence))!)).toEqual({
      accesses: [
        { operation: 'read', target: 'private.txt' },
        { operation: 'write', target: 'notes.txt' },
        { operation: 'write', target: 'out.txt' },
      ], ambiguous: false,
    });
    evidence.fileRedirections = [{ kind: 'VariableExpressionAst', text: '$target', value: null }];
    expect(analyzePowerShellPaths(evidence).ambiguous).toBe(true);
  });

  it('extracts array targets, abbreviated parameters and both copy paths', () => {
    const scalar = (value: string) => ({ kind: 'StringConstantExpressionAst', text: value, value });
    const arg = (value: string) => ({ ...scalar(value), parameter: null, hasArgument: false });
    const evidence: PowerShellAstEvidence = {
      schema: 1, source: 'fixture', valid: true, simple: false, errors: [], nodes: [], tokens: [],
      commands: [
        { name: 'Get-Content', invocationOperator: 'Unknown', redirections: [], elements: [
          arg('Get-Content'), { kind: 'CommandParameterAst', text: '-Lit', parameter: 'Lit', value: null, hasArgument: false },
          { kind: 'ArrayLiteralAst', text: "'notes.txt','private.txt'", value: null, parameter: null, hasArgument: false,
            items: [scalar('notes.txt'), scalar('private.txt')] },
        ] },
        { name: 'Copy-Item', invocationOperator: 'Unknown', redirections: [], elements: [
          arg('Copy-Item'), arg('source.txt'), arg('destination.txt'),
        ] },
      ],
    };
    const analysis = analyzePowerShellPaths(decodePowerShellAst(JSON.stringify(evidence))!);
    expect(analysis.ambiguous).toBe(true);
    expect(analysis.accesses).toEqual([
      { operation: 'read', target: 'notes.txt' },
      { operation: 'read', target: 'private.txt' },
      { operation: 'write', target: 'source.txt' },
      { operation: 'read', target: 'source.txt' },
      { operation: 'write', target: 'destination.txt' },
    ]);
    evidence.commands[0].elements[2].items!.push({ kind: 'VariableExpressionAst', text: '$file', value: null });
    expect(analyzePowerShellPaths(evidence).accesses).toEqual(analysis.accesses);
    expect(analyzePowerShellPaths(evidence).ambiguous).toBe(true);
  });

  it('uses reference per-cmdlet paths, aliases, switch/value parameters and optional writes', () => {
    const scalar = (value: string) => ({ kind: 'StringConstantExpressionAst', text: value, value, parameter: null, hasArgument: false });
    const param = (name: string) => ({ kind: 'CommandParameterAst', text: '-' + name, value: null, parameter: name, hasArgument: false });
    const cmd = (name: string, ...args: PowerShellAstEvidence['commands'][number]['elements']) => ({
      name, invocationOperator: 'Unknown', redirections: [], elements: [scalar(name), ...args],
    });
    const evidence: PowerShellAstEvidence = {
      schema: 1, source: 'fixture', valid: true, simple: false, errors: [], nodes: [], tokens: [],
      commands: [
        cmd('Get-Content', param('Raw'), param('Head'), scalar('2'), scalar('notes.txt')),
        cmd('epcsv', param('NoTypeInformation'), param('Encoding'), scalar('utf8'), scalar('export.csv')),
        cmd('Compress-Archive', scalar('source'), param('DestinationPath'), scalar('archive.zip')),
        cmd('iwr', scalar('https://example.com'), param('OutFile'), scalar('download.txt')),
        cmd('irm', scalar('https://example.com')),
        cmd('Get-Acl', scalar('acl.txt')),
        cmd('Clear-Item', param('LiteralPath'), scalar('private.txt')),
      ],
    };
    const result = analyzePowerShellPaths(evidence);
    expect(result.accesses).toEqual([
      { operation: 'read', target: 'notes.txt' },
      { operation: 'write', target: 'export.csv' },
      { operation: 'write', target: 'source' },
      { operation: 'read', target: 'source' },
      { operation: 'write', target: 'archive.zip' },
      { operation: 'write', target: 'download.txt' },
      { operation: 'read', target: 'acl.txt' },
      { operation: 'write', target: 'private.txt' },
    ]);
    expect(result.ambiguous).toBe(false);
    const dynamic = { ...evidence, commands: [cmd('Set-Content', param('Value'), scalar('placeholder'), scalar('notes.txt'))] };
    dynamic.commands[0].elements[2] = { ...scalar('$variable'), kind: 'VariableExpressionAst' };
    expect(analyzePowerShellPaths(dynamic).ambiguous).toBe(true);
  });

  it('preserves reference pipeline-source and wildcard deny evidence without granting execution', () => {
    const literal = (value: string) => ({ kind: 'StringConstantExpressionAst', text: value, value });
    const evidence: PowerShellAstEvidence = {
      schema: 1, source: 'fixture', valid: true, simple: false, errors: [], nodes: [], tokens: [],
      commands: [{ name: 'Get-Content', invocationOperator: 'Unknown', redirections: [],
        expressionPipelineSources: [literal('private.txt')],
        elements: [{ ...literal('Get-Content'), parameter: null, hasArgument: false }] }],
    };
    expect(analyzePowerShellPaths(decodePowerShellAst(JSON.stringify(evidence))!)).toEqual({
      accesses: [{ operation: 'read', target: 'private.txt', denyOnly: true }], ambiguous: true,
    });
    expect(classifyPowerShellPath('private/*.txt', 'linux')).toEqual({ kind: 'review', candidate: 'private/' });
    expect(classifyPowerShellPath('private/*.txt', 'linux', 'write')).toEqual({ kind: 'review' });
    expect(classifyPowerShellPath('file%TEMP%')).toEqual({ kind: 'review' });
    expect(classifyPowerShellPath('pri`vate.txt')).toEqual({ kind: 'review', candidate: 'private.txt' });
  });

  it('does not confuse provider or network paths with filesystem paths', () => {
    expect(classifyPowerShellPath('C:\\notes.txt', 'win32')).toEqual({ kind: 'filesystem', candidate: 'C:/notes.txt' });
    expect(classifyPowerShellPath('C:\\notes.txt', 'linux')).toEqual({ kind: 'review' });
    expect(classifyPowerShellPath('C:notes.txt', 'win32')).toEqual({ kind: 'review' });
    expect(classifyPowerShellPath('env:HOME')).toEqual({ kind: 'review' });
    expect(classifyPowerShellPath('FileSystem::/private/file')).toEqual({ kind: 'review', candidate: '/private/file' });
    expect(classifyPowerShellPath('Microsoft.PowerShell.Core\\FileSystem::/private/file')).toEqual({ kind: 'review', candidate: '/private/file' });
    expect(classifyPowerShellPath('\\\\server\\share\\file')).toEqual({ kind: 'network' });
    expect(classifyPowerShellPath('FileSystem::\\\\server\\share\\file')).toEqual({ kind: 'review' });
  });

  it('enforces archive source Read and destination Write restrictions independently', async () => {
    const literal = (text: string) => ({ kind: 'StringConstantExpressionAst', text, value: text, parameter: null, hasArgument: false });
    const cwd = process.cwd();
    const resolvePath = async (_op: 'read' | 'write', target: string) => target;
    for (const [name, source, destination] of [
      ['Compress-Archive', 'source.txt', 'archive.zip'],
      ['Expand-Archive', 'archive.zip', 'extracted'],
    ]) {
      const command = name + ' ' + source + ' ' + destination;
      const evidence: PowerShellAstEvidence = {
        schema: 1, source: command, valid: true, simple: false, flat: true, errors: [], nodes: [], tokens: [],
        commands: [{ name, text: command, invocationOperator: 'Unknown', redirections: [], elements: [literal(name), literal(source), literal(destination)] }],
      };
      expect(analyzePowerShellPaths(evidence).accesses).toEqual(expect.arrayContaining([
        { operation: 'read', target: source }, { operation: 'write', target: destination },
      ]));
      for (const [op, denied] of [['read', source], ['write', destination]]) {
        const result = await checkPowerShellPathEvidence(evidence, { cwd, workspace: cwd, resolvePath,
          evaluatePath: (operation, target) => ({ action: operation === op && target.endsWith(denied) ? 'deny' : 'allow', source: 'rule' }),
        });
        expect(result.behavior).toBe('deny');
      }
    }
  });

  it('preserves configured deny candidates when native parsing fails', () => {
    expect(powerShellDenyFragments("Get-Location; $x = & 'Get-Content' private.txt")).toContain('Get-Content private.txt');
    expect(powerShellDenyFragments('Get-Location; Get-`Content private.txt')).toContain('Get-Content private.txt');
  });

  it('uses native PowerShell AST when installed and validates real workspace paths', async () => {
    const executable = resolvePowerShellExecutable();
    // Native execution coverage is explicitly skipped only when the platform
    // lacks PowerShell; structured evidence tests above always run.
    try { execFileSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'], { timeout: 20000 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-ps-native-'));
    await writeFile(path.join(tempRoot, 'notes.txt'), 'fixture');
    await writeFile(path.join(tempRoot, '.env'), 'fixture');
    const command = "Get-Content -LiteralPath 'notes.txt'";
    const parsed = await parseNativePowerShell(command, executable, tempRoot);
    expect(parsed?.reference?.originalCommand).toBe(command);
    expect(parsed?.reference?.statements.length).toBeGreaterThan(0);
    const nested = await parseNativePowerShell('if ($true) { Get-Location }; Get-Location', executable, tempRoot);
    expect(nested?.reference?.statements[0]?.type).toBe('IfStatementAst');
    expect(nested?.reference?.statements[0]?.nestedCommands?.[0]?.commandElements?.[0]?.text).toBe('Get-Location');
    expect(nested?.reference?.statements[1]?.type).toBe('PipelineAst');
    expect(parsed?.valid).toBe(true);
    expect(nativePowerShellReadOnlyPaths(parsed)).toEqual(['notes.txt']);
    expect(await checkPowerShellCommandGrant({ command }, tempRoot)).toBe(true);
    for (const raw of [
      "Get-Content -LiteralPath '.env'",
      "Get-Content -LiteralPath '../outside'",
      "Get-Content -LiteralPath 'missing.txt'",
      "Get-Content -LiteralPath 'notes.txt' | Get-ChildItem",
      "Get-Content -LiteralPath $(Write-Output 'notes.txt')",
      "Get-Content -LiteralPath 'notes.txt' > copied.txt",
    ]) expect(await checkPowerShellCommandGrant({ command: raw }, tempRoot), raw).toBe(false);
    await expect(readFile(path.join(tempRoot, 'copied.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    const pipeline = command + ' | Out-Null';
    expect(await checkPowerShellCommandGrant({ command: pipeline }, tempRoot)).toBe(true);
    const tools = await toAgentToolSet({ cwd: tempRoot, userId: 'tester', sessionId: 'native-ps' });
    const compound = { command: 'Get-ChildItem; Get-Location' };
    expect(await tools.powershell.commandRulesMatch?.(compound, [['PowerShell(Get-ChildItem:*)']])).toBe(false);
    expect(await tools.powershell.commandRulesMatch?.(compound, [['PowerShell(Get-ChildItem:*)', 'PowerShell(Get-Location:*)']])).toBe(true);
    const policy = (input: Record<string, unknown>) => ({
      action: input.command === 'Get-Location' ? 'deny' as const : 'allow' as const,
      source: 'rule',
    });
    expect(await checkPowerShellSubcommandPolicy(compound, tempRoot, policy)).toBe('deny');
    expect(await checkPowerShellSubcommandPolicy(compound, tempRoot, input => ({
      action: input.command === 'Get-Location' ? 'ask' : 'allow', source: 'rule',
    }))).toBe('ask');
    const allow = () => ({ action: 'allow' as const, source: 'rule' });
    const denyNotes = (_operation: 'read' | 'write', target: string) => ({
      action: target.endsWith('notes.txt') ? 'deny' as const : 'allow' as const, source: 'rule',
    });
    expect(await checkPowerShellSubcommandPolicy({ command }, tempRoot, allow, undefined, denyNotes)).toBe('deny');
    const denyArchiveSourceRead = (operation: 'read' | 'write', target: string) => ({
      action: operation === 'read' && target.endsWith('notes.txt') ? 'deny' as const : 'allow' as const, source: 'rule',
    });
    const denyArchiveDestinationWrite = (operation: 'read' | 'write', target: string) => ({
      action: operation === 'write' && target.endsWith('archive.zip') ? 'deny' as const : 'allow' as const, source: 'rule',
    });
    expect(await checkPowerShellSubcommandPolicy({ command: "Compress-Archive -LiteralPath 'notes.txt' -DestinationPath 'archive.zip'" }, tempRoot, allow, undefined, denyArchiveSourceRead)).toBe('deny');
    expect(await checkPowerShellSubcommandPolicy({ command: "Compress-Archive -LiteralPath 'notes.txt' -DestinationPath 'archive.zip'" }, tempRoot, allow, undefined, denyArchiveDestinationWrite)).toBe('deny');
    await writeFile(path.join(tempRoot, 'fixture.zip'), 'fixture');
    expect(await checkPowerShellSubcommandPolicy({ command: "Expand-Archive -LiteralPath 'fixture.zip' -DestinationPath 'extracted'" }, tempRoot, allow, undefined, (operation, target) => ({
      action: operation === 'read' && target.endsWith('fixture.zip') ? 'deny' : 'allow', source: 'rule',
    }))).toBe('deny');
    const redirect = await parseNativePowerShell("Get-Location > notes.txt", executable, tempRoot);
    expect(redirect?.reference?.statements[0]?.redirections).toEqual(expect.any(Array));
    expect(redirect?.fileRedirections).toEqual(expect.arrayContaining([expect.objectContaining({ value: 'notes.txt' })]));
    expect(await checkPowerShellSubcommandPolicy({ command: "Get-Location > notes.txt" }, tempRoot, allow, undefined, denyNotes)).toBe('deny');
    expect(await checkPowerShellSubcommandPolicy({ command: "Get-Content -Lit 'other.txt','notes.txt'" }, tempRoot, allow, undefined, denyNotes)).toBe('deny');
    expect(await checkPowerShellSubcommandPolicy({ command: "Get-Content -LiteralPath 'FileSystem::notes.txt'" }, tempRoot, allow, undefined, denyNotes)).toBe('deny');
    expect(await checkPowerShellSubcommandPolicy({ command: "'notes.txt' | Get-Content" }, tempRoot, allow, undefined, denyNotes)).toBe('deny');
    expect(await checkPowerShellSubcommandPolicy({ command: 'Remove-Item /' }, tempRoot, allow)).toBe('deny');
  }, 120000);

  it('chooses the native executable for each platform', () => {
    expect(resolvePowerShellExecutable('win32')).toBe('powershell.exe');
    expect(resolvePowerShellExecutable('darwin')).toBe('pwsh');
  });

  it('uses execFile argv, pins cwd to the workspace, and preserves command status output', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-powershell-'));
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace);
    const executable = path.join(tempRoot, 'fake-pwsh');
    await writeFile(executable, '#!/bin/sh\nprintf "cwd=%s\\n" "$PWD"\nprintf "<%s>\\n" "$@"\n');
    await chmod(executable, 0o700);
    const command = "Write-Output 'hello'; Write-Output 'second statement'";
    const tool = createPowerShellTool({ executable });
    const result = await tool.execute(
      { command },
      { cwd: workspace, userId: 'tester', sessionId: 's1' },
    );

    expect(tool.requiresApproval).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.data.stdout).toContain(`cwd=${await realpath(workspace)}`);
    expect(result.data.stdout).toContain('<-Command>');
    expect(result.data.stdout).toContain(`<${command}>`);
    expect(result.data.stdout).not.toContain('second statement\n');
  });

  it('blocks encoded, dynamically evaluated, credential, escalation, and root-delete commands', () => {
    const security = new SecurityEngine(process.cwd());
    for (const command of [
      'pwsh -EncodedCommand SQBFAFgA',
      'Invoke-Expression $payload',
      'Get-Content .env',
      'Start-Process powershell -Verb RunAs',
      'Remove-Item -Path C:\\ -Recurse -Force',
      'Clear-Disk -Number 0 -RemoveData',
    ]) {
      expect(security.auditPowerShellCommand(command).allowed, command).toBe(false);
    }
    expect(security.auditPowerShellCommand('Get-Content .env.example').allowed).toBe(true);
    expect(security.auditPowerShellCommand('Get-ChildItem -Recurse').riskLevel).toBe('HIGH');
  });

  it('rejects workspace escapes and checks cancellation before spawning', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-powershell-'));
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace);
    const executable = path.join(tempRoot, 'fake-pwsh');
    await writeFile(executable, '#!/bin/sh\necho ran\n');
    await chmod(executable, 0o700);
    const tool = createPowerShellTool({ executable });
    const escaped = await tool.execute(
      { command: 'Get-Location', cwd: '../outside' },
      { cwd: workspace, userId: 'tester', sessionId: 's1' },
    );
    expect(escaped.error).toContain('outside workspace');

    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(tool.execute(
      { command: 'Get-Location' },
      { cwd: workspace, userId: 'tester', sessionId: 's1', signal: controller.signal },
    )).rejects.toThrow('cancelled');
    expect(await readFile(executable, 'utf-8')).toContain('echo ran');
  });
});
