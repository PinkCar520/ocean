import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCatalogXml, discoverSkills, loadSkillsFromDir, loadPluginCommands } from './loader.js';
import { createSkillActivationTool } from '../tools/skill-tool.js';
import { substituteArguments } from '@ocean/core';

describe('CLI skill loader', () => {
  it('escapes untrusted skill metadata before inserting it into XML', () => {
    const skills = [{
      manifest: {
        name: 'review<&',
        description: 'Review <system> & \"instructions\"',
        'allowed-tools': ['read', 'tool<unsafe>'],
      },
      content: 'unused',
      sourcePath: '/tmp/review',
    }];
    const xml = buildCatalogXml(skills);
    expect(xml).toContain('<name>review&lt;&amp;</name>');
    expect(xml).toContain('<description>Review &lt;system&gt; &amp; &quot;instructions&quot;</description>');
    expect(xml).toContain('<allowed-tools>read, tool&lt;unsafe&gt;</allowed-tools>');
    expect(xml).not.toContain('<system>');
  });

  let root: string;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('merges user and project skills with user precedence and loads bodies on demand', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ocean-skills-'));
    const home = path.join(root, 'home');
    const workspace = path.join(root, 'workspace');
    for (const [base, body] of [[home, 'user'], [workspace, 'project']]) {
      const dir = path.join(base, '.ocean/skills/review');
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'SKILL.md'), `---
name: review
description: Review code
---
${body}`);
    }
    const skills = discoverSkills(workspace, home);
    expect(skills).toHaveLength(1);
    await writeFile(path.join(home, '.ocean/skills/review/SKILL.md'), `---
name: review
description: Review code
---
updated`);
    expect(skills[0].content).toBe('updated');
  });

  it('loads valid skills and skips symlinked or oversized instruction files', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ocean-skills-'));
    const skillsDir = path.join(root, 'skills');
    const outside = path.join(root, 'outside');
    await mkdir(path.join(skillsDir, 'review'), { recursive: true });
    await mkdir(path.join(skillsDir, 'linked'), { recursive: true });
    await mkdir(path.join(skillsDir, 'large'), { recursive: true });
    await mkdir(outside);
    await writeFile(path.join(skillsDir, 'review', 'SKILL.md'), '---\nname: review\ndescription: Review code\n---\nCheck the diff.');
    await writeFile(path.join(outside, 'SKILL.md'), '---\nname: secret\ndescription: Outside file\n---\nDo not load.');
    await symlink(path.join(outside, 'SKILL.md'), path.join(skillsDir, 'linked', 'SKILL.md'));
    await writeFile(path.join(skillsDir, 'large', 'SKILL.md'), `---\nname: large\ndescription: Large\n---\n${'x'.repeat(257 * 1024)}`);

    const skills = loadSkillsFromDir(skillsDir);
    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({ manifest: { name: 'review' }, content: 'Check the diff.' });
  });
  it('ignores foreign platform directories by default', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ocean-skills-'));
    const home = path.join(root, 'home');
    const workspace = path.join(root, 'workspace');
    await mkdir(home, { recursive: true });
    for (const directory of ['.claude/skills/review', '.ocean/skills/review']) {
      const target = path.join(workspace, directory);
      await mkdir(target, { recursive: true });
      await writeFile(path.join(target, 'SKILL.md'), '---\nname: review\ndescription: Review\n---\nInstructions');
    }
    expect(discoverSkills(workspace, home)).toHaveLength(1);
    expect(discoverSkills(workspace, home)[0].sourcePath).toContain('.ocean/skills');
  });

  it('discovers explicit additional directory Skills without changing user precedence or duplicating canonical paths', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ocean-add-dir-skills-'));
    const home = path.join(root, 'home');
    const workspace = path.join(root, 'workspace');
    const extra = path.join(root, 'extra');
    await mkdir(workspace, { recursive: true });
    for (const [base, name, body] of [[extra, 'extra', 'Additional'], [extra, 'review', 'Additional review'], [home, 'review', 'User review']]) {
      const dir = path.join(base, '.ocean/skills', name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Test\n---\n${body}`);
    }
    expect(discoverSkills(workspace, home).map(s => s.manifest.name)).toEqual(['review']);
    const skills = discoverSkills(workspace, home, [extra, extra]);
    expect(skills.map(s => s.manifest.name).sort()).toEqual(['extra', 'review']);
    expect(skills.find(s => s.manifest.name === 'extra')?.source).toBe('project');
    expect(skills.find(s => s.manifest.name === 'review')?.content).toBe('User review');
  });

  it('prefers native over shared and isolates ambiguous definitions', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ocean-skills-'));
    const home = path.join(root, 'home');
    const workspace = path.join(root, 'workspace');
    for (const [base, folder, name, body] of [
      [home, '.agents/skills/review', 'review', 'shared'],
      [workspace, '.ocean/skills/review', 'review', 'native'],
      [workspace, '.ocean/skills/a', 'duplicate', 'a'],
      [workspace, '.ocean/skills/b', 'duplicate', 'b'],
      [home, '.claude/skills/foreign', 'foreign', 'foreign'],
    ]) {
      const dir = path.join(base, folder);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Test\n---\n${body}`);
    }
    const skills = discoverSkills(workspace, home);
    expect(skills.map(s => s.manifest.name)).toEqual(['review']);
    expect(skills[0].content).toBe('native');
  });

  it('parses quoted and multiline YAML and rejects invalid typed manifests', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ocean-skills-'));
    const skillsDir = path.join(root, 'skills');
    const valid = path.join(skillsDir, 'valid');
    const invalid = path.join(skillsDir, 'invalid');
    await mkdir(valid, { recursive: true });
    await mkdir(invalid, { recursive: true });
    await writeFile(path.join(valid, 'SKILL.md'), [
      '---', 'name: "review"', 'description: >', '  Review code', '  carefully',
      'allowed-tools:', '  - "file_read"', '  - "grep"', '---', 'Do the review.',
    ].join('\n'));
    await writeFile(path.join(invalid, 'SKILL.md'), [
      '---', 'name: invalid', 'description: 42', 'allowed-tools: [file_read]', '---', 'Do not load.',
    ].join('\n'));
    const skills = loadSkillsFromDir(skillsDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].manifest).toMatchObject({
      name: 'review', description: 'Review code carefully', 'allowed-tools': ['file_read', 'grep'],
    });
  });

  it('does not load executable YAML tags or malformed duplicate metadata', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ocean-skills-'));
    const skillsDir = path.join(root, 'skills');
    for (const [name, frontmatter] of [
      ['tag', 'name: bad\ndescription: !!js/function "function () {}"'],
      ['duplicate', 'name: bad\nname: second\ndescription: Duplicate'],
    ]) {
      const dir = path.join(skillsDir, name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'SKILL.md'), `---\n${frontmatter}\n---\nBody`);
    }
    expect(loadSkillsFromDir(skillsDir)).toHaveLength(0);
  });

  it('enforces reference invocation control in discovery and actual activation', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ocean-skill-invocation-'));
    for (const [name, flag] of [['manual', 'disable-model-invocation: "true"'], ['hidden', 'user-invocable: false'], ['normal', 'disable-model-invocation: false']]) {
      const dir = path.join(root, name);
      await mkdir(dir);
      await writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Test\n${flag}\n---\nBody`);
    }
    const skills = loadSkillsFromDir(root);
    expect(skills).toHaveLength(3);
    const xml = buildCatalogXml(skills);
    expect(xml).not.toContain('<name>manual</name>');
    expect(xml).toContain('<name>hidden</name>');
    const tool = createSkillActivationTool(skills);
    await expect(tool.execute({ skill_name: 'manual' })).resolves.toMatchObject({ error: expect.stringContaining('disable-model-invocation') });
    await expect(tool.execute({ skill_name: 'hidden' })).resolves.toMatchObject({ instructions: 'Body' });
    await expect(tool.execute({ skill_name: 'normal' })).resolves.toMatchObject({ instructions: 'Body' });
  });

  it('rejects a changed tool policy before loading a body with stale discovery metadata', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'ocean-skill-policy-revision-'));
    const dir = path.join(root, 'review');
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, 'SKILL.md');
    await writeFile(file, '---\nname: review\ndescription: Review\nallowed-tools: []\n---\nOriginal');
    const [loaded] = loadSkillsFromDir(root);
    await writeFile(file, '---\nname: review\ndescription: Review\nallowed-tools: [file_read]\n---\nChanged');
    expect(() => loaded.content).toThrow('Skill metadata changed');
    expect(loadSkillsFromDir(root)[0].manifest['allowed-tools']).toEqual(['file_read']);
  });
});

it('loads standalone plugin Markdown commands through the versioned skill activation path', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),'ocean-plugin-commands-'));
  try {
    const commands = path.join(root,'commands');
    await mkdir(path.join(commands,'review'),{recursive:true});
    await mkdir(path.join(commands,'nested','check'),{recursive:true});
    await writeFile(path.join(commands,'review','diff.md'),'---\ndescription: Review a diff\ndisable-model-invocation: true\n---\nReview $ARGUMENTS');
    await writeFile(path.join(commands,'nested','check','SKILL.md'),'---\ndescription: Check\n---\nCheck content');
    await writeFile(path.join(commands,'nested','check','helper.md'),'Not a command');
    await writeFile(path.join(root,'outside.md'),'Private data');
    await symlink(path.join(root,'outside.md'),path.join(commands,'escape.md'));
    const skills = loadPluginCommands(commands,'demo');
    expect(skills.map(skill=>skill.manifest.name)).toEqual(['demo:nested:check','demo:review:diff']);
    const target = skills.find(skill=>skill.manifest.name==='demo:review:diff')!;
    expect(target.manifest['disable-model-invocation']).toBe(true);
    const tool = createSkillActivationTool(skills);
    expect(await tool.execute({skill_name:target.manifest.name})).toMatchObject({error:expect.any(String)});
    expect(await tool.execute({skill_name:target.manifest.name,args:'HEAD'},{skillInvocation:'user'})).toMatchObject({instructions:'Review HEAD',invocation:'user',skillRevision:expect.any(String)});
    await writeFile(path.join(commands,'review','diff.md'),'---\ndescription: Changed\n---\nNew content');
    expect(()=>target.content).toThrow('metadata changed');
  } finally { await rm(root,{recursive:true,force:true}); }
});

it('preserves raw arguments with and without named captures', () => {
  expect(substituteArguments('Review $ARGUMENTS','HEAD')).toBe('Review HEAD');
  expect(substituteArguments('$ARGUMENTS / $0 / $target','"a b" tail',true,['target'])).toBe('"a b" tail / a b / a b');
  expect(substituteArguments('$ARGUMENTS[1] $ARGUMENTS','a b')).toBe('b a b');
});


it('expands verified plugin root and skill directory in templates but leaves arguments literal',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'ocean-plugin-vars-'));
  try{
    const canonical=await import('node:fs/promises').then(fs=>fs.realpath(root));
    const dir=path.join(canonical,'commands','review');
    await mkdir(dir,{recursive:true});
    await writeFile(path.join(dir,'SKILL.md'),'---\ndescription: Review\n---\nRoot: ${CLAUDE_PLUGIN_ROOT}\nSkill: ${CLAUDE_SKILL_DIR}\nArgs: $ARGUMENTS');
    const [skill]=loadPluginCommands(path.join(canonical,'commands'),'demo',canonical);
    expect(skill.content).toContain(canonical.split(path.sep).join('/'));
    expect(skill.content).toContain(dir.split(path.sep).join('/'));
    const result=await createSkillActivationTool([skill]).execute({skill_name:skill.manifest.name,args:'${CLAUDE_PLUGIN_ROOT}'},{skillInvocation:'user'});
    expect(result).toMatchObject({instructions:expect.stringContaining('Args: ${CLAUDE_PLUGIN_ROOT}')});
  }finally{await rm(root,{recursive:true,force:true});}
});


it('substitutes only declared non-sensitive plugin options and lazily creates persistent data',async()=>{
  const fs=await import('node:fs/promises');
  const root=await fs.realpath(await mkdtemp(path.join(os.tmpdir(),'ocean-plugin-options-')));
  try{
    const home=path.join(root,'home'),bundle=path.join(root,'bundle'),commands=path.join(bundle,'commands');
    await mkdir(path.join(home,'.ocean'),{recursive:true,mode:0o700});
    await mkdir(commands,{recursive:true});
    const field={type:'string',title:'Option',description:'Fixture'};
    await writeFile(path.join(bundle,'ocean-plugin.json'),JSON.stringify({id:'demo',version:'1',userConfig:{region:field,token:{...field,sensitive:true}}}),{mode:0o600});
    await writeFile(path.join(home,'.ocean','settings.json'),JSON.stringify({pluginConfigs:{demo:{options:{region:'test-region',token:'DO_NOT_FORWARD_SECRET',unknown:'DO_NOT_FORWARD_UNKNOWN'}}}}),{mode:0o600});
    await writeFile(path.join(commands,'check.md'),'Region: ${user_config.region}\nToken: ${user_config.token}\nUnknown: ${user_config.unknown}\nData: ${CLAUDE_PLUGIN_DATA}\n$ARGUMENTS');
    const [loaded]=loadPluginCommands(commands,'demo',bundle,home);
    const directory=path.join(home,'.ocean','plugin-data','demo');
    await expect(fs.stat(directory)).rejects.toMatchObject({code:'ENOENT'});
    expect(loaded.content).toContain('Region: test-region');
    expect(loaded.content).toContain("[sensitive option 'token' not available in skill content]");
    expect(loaded.content).toContain('${user_config.unknown}');
    expect(loaded.content).not.toContain('DO_NOT_FORWARD');
    const output=await createSkillActivationTool([loaded]).execute({skill_name:loaded.manifest.name,args:'${user_config.region}'});
    expect(output).toMatchObject({instructions:expect.stringContaining('${user_config.region}')});
    expect((await fs.stat(directory)).isDirectory()).toBe(true);
    expect(loaded.pluginCommand?.dataDirectory).toBe(directory);
    await writeFile(path.join(directory,'state'),'persistent');
    const [again]=loadPluginCommands(commands,'demo',bundle,home);
    await createSkillActivationTool([again]).execute({skill_name:again.manifest.name});
    expect(await fs.readFile(path.join(directory,'state'),'utf8')).toBe('persistent');
  }finally{await rm(root,{recursive:true,force:true});}
});
