import { execFileSync } from 'node:child_process';
import {
  lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile,
} from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyzeReferenceBash } from '@ocean/core';
import type { SecurityPathFs } from '@ocean/local-tools/utils/security.js';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { toAgentToolSet } from './index.js';
import { createCliToolAuthorization } from './core-tool-authorization.js';
import { classifyPathAlias } from './permission-path-evidence.js';

/**
 * Regression suite for the case-alias permission fixes
 * (docs/specs/permissions-and-approval.md, 路径别名与路径检查询问分类).
 *
 * The disk directory is `docs`; a host filesystem view maps the segment
 * `DOCS` onto it, standing in for a case-insensitive volume so the
 * final decision is exercised on any test filesystem.
 */

function caseInsensitiveDocsFs(): SecurityPathFs {
  const map = (target: string) => target.split(path.sep)
    .map(segment => (segment === 'DOCS' ? 'docs' : segment))
    .join(path.sep);
  return {
    realpath: target => realpath(map(target)),
    lstat: target => lstat(map(target)),
  };
}

describe('classifyPathAlias', () => {
  const stat = (ino: number, link = false) => ({
    dev: 7, ino, nlink: 1,
    isDirectory: () => !link, isFile: () => false,
    isSymbolicLink: () => link,
  });
  const fsOf = (entries: Record<string, ReturnType<typeof stat>>)
    : SecurityPathFs => ({
    realpath: async target => target,
    lstat: async target => {
      const entry = entries[target];
      if (!entry) {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      }
      return entry;
    },
  });

  it('proves a case-only spelling of the same directory', async () => {
    const fs = fsOf({ '/w/DOCS': stat(10), '/w/docs': stat(10) });
    await expect(classifyPathAlias('/w/DOCS', '/w/docs', fs))
      .resolves.toBe('case-only');
    await expect(classifyPathAlias('/w/docs', '/w/docs', fs))
      .resolves.toBe('identical');
  });

  it('refuses proof when a level is a symbolic link', async () => {
    const fs = fsOf({ '/w/DOCS': stat(10, true), '/w/docs': stat(10) });
    await expect(classifyPathAlias('/w/DOCS', '/w/docs', fs))
      .resolves.toBe('symlink');
  });

  it('refuses proof for a different file behind the spelling', async () => {
    const fs = fsOf({ '/w/DOCS': stat(11), '/w/docs': stat(10) });
    await expect(classifyPathAlias('/w/DOCS', '/w/docs', fs))
      .resolves.toBe('other');
  });

  it('inherits proof only for an identical nonexistent tail', async () => {
    const fs = fsOf({ '/w/DOCS': stat(10), '/w/docs': stat(10) });
    await expect(classifyPathAlias(
      '/w/DOCS/new.txt', '/w/docs/new.txt', fs)).resolves.toBe('case-only');
    await expect(classifyPathAlias(
      '/w/DOCS/NEW.txt', '/w/docs/new.txt', fs)).resolves.toBe('unproven');
  });

  it('reports unproven on an evidence error instead of guessing', async () => {
    const fs: SecurityPathFs = {
      realpath: async target => target,
      lstat: async () => {
        throw Object.assign(new Error('io'), { code: 'EIO' });
      },
    };
    await expect(classifyPathAlias('/w/DOCS', '/w/docs', fs))
      .resolves.toBe('unproven');
  });
});

describe('awk path extraction', () => {
  const pathsOf = (command: string) => {
    const analysis = analyzeReferenceBash(command);
    return analysis.kind === 'simple'
      ? analysis.commands.flatMap(command => command.paths.map(p => p.path))
      : [];
  };

  it('never treats the awk program text as a path operand', () => {
    expect(pathsOf("awk -F/ '{print $2}'")).toEqual([]);
    expect(pathsOf("awk -F / '{print $2}' data.txt")).toEqual(['data.txt']);
    expect(pathsOf("awk 'BEGIN{print}' OFS=, data.txt")).toEqual(['data.txt']);
  });

  it('still checks awk file operands and program files', () => {
    expect(pathsOf("awk '{print}' .env")).toEqual(['.env']);
    expect(pathsOf('awk -f prog.awk data.txt'))
      .toEqual(['prog.awk', 'data.txt']);
  });
});

describe('case-alias final decisions', () => {
  let root = '';
  let outside = '';
  let classifierCalls = 0;
  const gates = new Map<string, ReturnType<typeof createCliToolAuthorization>>();
  const askNotices = new Map<string, string | undefined>();
  const toolsets = new Map<string, Awaited<ReturnType<typeof toAgentToolSet>>>();

  const build = async (mode: 'manual' | 'auto', cwd = root) => {
    const key = `${mode}:${cwd}`;
    if (!gates.has(key)) {
      const sources = new Set(['project', 'local'] as const);
      const tools = await toAgentToolSet({
        cwd, userId: 'tester', sessionId: `case-alias-${key}`,
        permissionMode: mode, permissionSources: sources,
        permissionPathEvidence: caseInsensitiveDocsFs(),
      });
      const policy = new PermissionPolicy(cwd, undefined, {
        mode, sessionId: `case-alias-${key}`, sources,
      });
      toolsets.set(key, tools);
      gates.set(key, createCliToolAuthorization(policy, async context => {
        askNotices.set(key, context.permissionNotice);
        return false;
      }, tools, undefined, {
        classify: async () => {
          classifierCalls += 1;
          return 'ALLOW';
        },
      }));
    }
    return gates.get(key)!;
  };

  let sequence = 0;
  const decideTool = async (
    mode: 'manual' | 'auto', toolName: string, input: unknown,
    cwd = root,
  ) => {
    const gate = await build(mode, cwd);
    classifierCalls = 0;
    const context = {
      runId: 'run', invocationId: `call-${sequence += 1}`,
      toolName, input,
    };
    const decision = await gate.evaluate(context);
    let notice: string | undefined;
    if (decision === 'ask') {
      await gate.approve?.(context);
      notice = askNotices.get(`${mode}:${cwd}`);
    } else if (decision === 'deny') {
      notice = await gate.denialNotice?.(context);
    }
    return { decision, classifierCalls, notice };
  };
  const decide = (mode: 'manual' | 'auto', command: string, cwd = root) =>
    decideTool(mode, 'bash', { command }, cwd);

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ocean-case-alias-'));
    outside = await mkdtemp(path.join(os.tmpdir(), 'ocean-case-outside-'));
    await mkdir(path.join(root, 'docs'));
    await mkdir(path.join(root, '.ocean'));
    await writeFile(path.join(root, 'docs', 'a.md'), 'hello');
    await writeFile(path.join(root, 'docs', 'secret.md'), 'secret');
    await writeFile(path.join(root, '.env'), 'TOKEN=x');
    await writeFile(path.join(root, '.ocean', 'settings.json'), '{}');
    await writeFile(path.join(outside, 'out.txt'), 'outside');
    await symlink(outside, path.join(root, 'escape'));
    await symlink(path.join(root, 'docs'), path.join(root, 'linkdocs'));
    await symlink(
      path.join(root, 'docs', 'a.md'), path.join(root, 'linkfile.md'));
    await symlink(path.join(root, '.env'), path.join(root, 'linkenv'));
    await symlink(path.join(root, '.ocean', 'settings.json'),
      path.join(root, 'linksettings.json'));
    await symlink(path.join(root, 'docs', 'missing.md'),
      path.join(root, 'linkdangling.md'));
    execFileSync('git', ['init', '-q'], { cwd: root });
  }, 60_000);

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    if (outside) await rm(outside, { recursive: true, force: true });
  });

  it('allows the correctly-cased and case-only spellings alike', async () => {
    for (const mode of ['manual', 'auto'] as const) {
      await expect(decide(mode, `cd ${root}/docs && ls -la`))
        .resolves.toMatchObject({ decision: 'allow', classifierCalls: 0 });
      await expect(decide(mode, `cd ${root}/DOCS && ls -la`))
        .resolves.toMatchObject({ decision: 'allow', classifierCalls: 0 });
    }
    const tools = toolsets.get(`manual:${root}`)!;
    const executed = await tools.bash.execute(
      { command: `cd ${root}/DOCS && ls -la` }, {});
    expect(executed.error).toBeUndefined();
    expect(executed.data?.stdout).toContain('a.md');
  }, 60_000);

  it('cards unproven read-only forms in manual and classifies in auto', async () => {
    const commands = [
      `cd ${root}/DOCS && ls -laR | head -200`,
      `cd ${root}/DOCS && find . -maxdepth 1 -mindepth 1 | sort`,
      `ls -d ${root}/DOCS 2>/dev/null || find ${root} -maxdepth 3 -type d -iname "docs"`,
      "git ls-files -- DOCS | wc -l && git ls-files -- DOCS | awk -F/ '{print $2}' | sort | uniq -c | sort -rn",
    ];
    for (const command of commands) {
      await expect(decide('manual', command), command)
        .resolves.toMatchObject({ decision: 'ask', classifierCalls: 0 });
      await expect(decide('auto', command), command)
        .resolves.toMatchObject({ decision: 'allow', classifierCalls: 1 });
    }
  }, 60_000);

  it('denies a symlink escape and cards an in-workspace symlink alias', async () => {
    for (const mode of ['manual', 'auto'] as const) {
      await expect(decide(mode, `cd ${root}/escape && ls`))
        .resolves.toMatchObject({
          decision: 'deny', classifierCalls: 0,
          notice: 'outside-workspace-denied',
        });
    }
    await expect(decide('manual', `cd ${root}/linkdocs && ls -la`))
      .resolves.toMatchObject({
        decision: 'ask', classifierCalls: 0, notice: 'symlink-alias',
      });
    await expect(decide('auto', `cd ${root}/linkdocs && ls -la`))
      .resolves.toMatchObject({ decision: 'allow', classifierCalls: 1 });
  }, 60_000);

  it('keeps credential, protected and outside reads denied in auto', async () => {
    await expect(decide('auto', 'cat .env')).resolves.toMatchObject({
      decision: 'deny', classifierCalls: 0, notice: 'credential-denied',
    });
    await expect(decide('auto', 'echo x > .ocean/settings.json'))
      .resolves.toMatchObject({
        decision: 'deny', classifierCalls: 0, notice: 'protected-denied',
      });
    await expect(decide('auto', `ls ${outside}`)).resolves.toMatchObject({
      decision: 'deny', classifierCalls: 0,
      notice: 'outside-workspace-denied',
    });
  }, 60_000);

  it('keeps write redirects on the existing tier behavior', async () => {
    await expect(decide('manual', 'echo x > out.txt'))
      .resolves.toMatchObject({ decision: 'ask', classifierCalls: 0 });
    await expect(decide('auto', 'echo x > out.txt'))
      .resolves.toMatchObject({ decision: 'allow', classifierCalls: 1 });
  }, 60_000);

  it('reads a case-only file path through the file tool', async () => {
    const gate = await build('manual');
    classifierCalls = 0;
    const decision = await gate.evaluate({
      runId: 'run', invocationId: `call-${sequence += 1}`,
      toolName: 'file_read', input: { path: 'DOCS/a.md' },
    });
    expect(decision).toBe('allow');
    expect(classifierCalls).toBe(0);
  }, 60_000);

  it('downgrades in-workspace symlink file tools to an unproven ask', async () => {
    const calls: [string, unknown][] = [
      ['file_read', { path: 'linkdocs/a.md' }],
      ['file_read', { path: 'linkfile.md' }],
      ['file_write', { path: 'linkdocs/new.md', content: 'new' }],
      ['file_edit', {
        path: 'linkdocs/a.md', old_string: 'hello', new_string: 'hi',
      }],
      ['grep', { pattern: 'hello', path: 'linkdocs' }],
      ['glob', { pattern: '**/*.md', path: 'linkdocs' }],
    ];
    for (const [toolName, input] of calls) {
      await expect(decideTool('manual', toolName, input), toolName)
        .resolves.toMatchObject({
          decision: 'ask', classifierCalls: 0, notice: 'symlink-alias',
        });
      // An unproven ask goes to the Auto classifier, like Bash.
      await expect(decideTool('auto', toolName, input), toolName)
        .resolves.toMatchObject({ decision: 'allow', classifierCalls: 1 });
    }
    // Ordinary in-workspace paths keep their existing tiers.
    await expect(decideTool('manual', 'file_read', { path: 'docs/a.md' }))
      .resolves.toMatchObject({ decision: 'allow', classifierCalls: 0 });
    await expect(decideTool('manual', 'file_write',
      { path: 'docs/plain.md', content: 'x' }))
      .resolves.toMatchObject({ decision: 'ask', classifierCalls: 0 });
    await expect(decideTool('auto', 'file_write',
      { path: 'docs/plain.md', content: 'x' }))
      .resolves.toMatchObject({ decision: 'allow', classifierCalls: 0 });
  }, 60_000);

  it('hard-denies symlink targets outside, credential and protected', async () => {
    const cases: [string, unknown, string][] = [
      ['file_read', { path: 'escape/out.txt' },
        'outside-workspace-denied'],
      ['file_write', { path: 'escape/new.txt', content: 'x' },
        'outside-workspace-denied'],
      ['grep', { pattern: 'outside', path: 'escape' },
        'outside-workspace-denied'],
      ['file_read', { path: 'linkenv' }, 'credential-denied'],
      ['file_write', { path: 'linkenv', content: 'x' },
        'credential-denied'],
      ['file_write', { path: 'linksettings.json', content: '{}' },
        'protected-denied'],
      ['file_read', { path: 'linkdangling.md' }, 'restriction-denied'],
    ];
    for (const mode of ['manual', 'auto'] as const) {
      for (const [toolName, input, notice] of cases) {
        await expect(decideTool(mode, toolName, input),
          `${mode} ${toolName} ${notice}`)
          .resolves.toMatchObject({
            decision: 'deny', classifierCalls: 0, notice,
          });
      }
    }
  }, 60_000);

  it('execution recheck does not overturn an approved alias ask', async () => {
    await build('manual');
    const tools = toolsets.get(`manual:${root}`)!;
    await expect(tools.file_write.beforeApproval(
      { path: 'linkdocs/approved.md', content: 'approved' }))
      .resolves.toBeUndefined();
    const written = await tools.file_write.execute(
      { path: 'linkdocs/approved.md', content: 'approved' }, {});
    expect(written.error).toBeUndefined();
    const searched = await tools.grep.execute(
      { pattern: 'hello', path: 'linkdocs' }, {});
    expect(searched.error).toBeUndefined();
    expect(JSON.stringify(searched)).toContain('a.md');
    const read = await tools.file_read.execute({ path: 'linkfile.md' }, {});
    expect(read.error).toBeUndefined();
    expect(JSON.stringify(read)).toContain('hello');
  }, 60_000);
});

describe('explicit rules and planning stay above the classifier', () => {
  let root = '';
  let classifierCalls = 0;

  const build = async (mode: 'manual' | 'auto', plan = false) => {
    const sources = new Set(['project', 'local'] as const);
    const tools = await toAgentToolSet({
      cwd: root, userId: 'tester', sessionId: `case-rules-${mode}-${plan}`,
      permissionMode: mode, permissionSources: sources,
      permissionPathEvidence: caseInsensitiveDocsFs(),
    });
    const policy = new PermissionPolicy(root, undefined, {
      mode, sessionId: `case-rules-${mode}-${plan}`, sources,
    });
    if (plan) {
      policy.applyPlanModeTransition('enter', {
        sessionId: `case-rules-${mode}-${plan}`,
        policyVersion: policy.getPolicyVersion(),
      });
    }
    return createCliToolAuthorization(policy, async context => {
      lastAskNotice = context.permissionNotice;
      return false;
    }, tools, undefined, {
      classify: async () => {
        classifierCalls += 1;
        return 'ALLOW';
      },
    });
  };
  let lastAskNotice: string | undefined;

  let sequence = 0;
  const decideTool = async (
    gate: ReturnType<typeof createCliToolAuthorization>,
    toolName: string, input: unknown,
  ) => {
    classifierCalls = 0;
    const context = {
      runId: 'run', invocationId: `rule-${sequence += 1}`,
      toolName, input,
    };
    const decision = await gate.evaluate(context);
    let notice: string | undefined;
    if (decision === 'ask') {
      await gate.approve?.(context);
      notice = lastAskNotice;
    } else if (decision === 'deny') {
      notice = await gate.denialNotice?.(context);
    }
    return { decision, classifierCalls, notice };
  };
  const decide = (
    gate: ReturnType<typeof createCliToolAuthorization>, command: string,
  ) => decideTool(gate, 'bash', { command });

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ocean-case-rules-'));
    await mkdir(path.join(root, 'docs'));
    await mkdir(path.join(root, '.ocean'));
    await writeFile(path.join(root, 'docs', 'a.md'), 'hello');
    await writeFile(path.join(root, 'docs', 'secret.md'), 'secret');
    await writeFile(path.join(root, 'docs', 'review.md'), 'review');
    await symlink(path.join(root, 'docs'), path.join(root, 'linkdocs'));
    await writeFile(path.join(root, '.ocean', 'settings.json'), JSON.stringify({
      deny: ['Read(./docs/a.md)', 'Read(./DOCS/secret.md)'],
      ask: ['Bash(ls:*)', 'Read(./docs/review.md)'],
    }));
  }, 60_000);

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('never lets the classifier overturn an explicit deny or ask', async () => {
    const auto = await build('auto');
    await expect(decide(auto, 'cat docs/a.md')).resolves.toMatchObject({
      decision: 'deny', classifierCalls: 0, notice: 'rule-denied',
    });
    // A restriction written against the case-only spelling is not
    // laundered away by canonicalization.
    await expect(decide(auto, 'cat DOCS/secret.md')).resolves.toMatchObject({
      decision: 'deny', classifierCalls: 0, notice: 'rule-denied',
    });
    await expect(decide(auto, 'ls docs')).resolves.toMatchObject({
      decision: 'ask', classifierCalls: 0, notice: 'rule-ask',
    });
    const manual = await build('manual');
    await expect(decide(manual, 'ls docs')).resolves.toMatchObject({
      decision: 'ask', classifierCalls: 0, notice: 'rule-ask',
    });
    // Explicit rules on the real target outrank the symlink-alias
    // downgrade for file tools too: no classifier, real notice.
    await expect(decideTool(auto, 'file_read', { path: 'linkdocs/a.md' }))
      .resolves.toMatchObject({
        decision: 'deny', classifierCalls: 0, notice: 'rule-denied',
      });
    await expect(decideTool(auto, 'file_read',
      { path: 'linkdocs/review.md' }))
      .resolves.toMatchObject({
        decision: 'ask', classifierCalls: 0, notice: 'rule-ask',
      });
    await expect(decideTool(manual, 'file_read',
      { path: 'linkdocs/review.md' }))
      .resolves.toMatchObject({
        decision: 'ask', classifierCalls: 0, notice: 'rule-ask',
      });
  }, 60_000);

  it('keeps planning restrictions above the classifier', async () => {
    const gate = await build('auto', true);
    await expect(decide(gate, 'echo x > out.txt')).resolves.toMatchObject({
      decision: 'deny', classifierCalls: 0, notice: 'planning-denied',
    });
    const unproven = await decide(gate, 'ls -laR | head -5');
    expect(unproven.classifierCalls).toBe(0);
    expect(unproven.decision).not.toBe('allow');
  }, 60_000);
});
