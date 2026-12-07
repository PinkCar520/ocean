import { homedir } from 'node:os';
import * as yaml from 'js-yaml';
import { z } from 'zod';
import { resolveSkills, parseSkillCommandRules, parseBooleanFrontmatter, parseArgumentNames, parseSkillPaths, type SkillDescriptor } from '@ocean/core';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pluginContributions, pluginContributionEntries, substitutePluginUserConfig } from '../plugins/registry.js';
import type { SkillManifest, LoadedSkill } from '../types.js';
import { discoverBundledSkills } from './bundled/index.js';
import { parsePluginShellSpans } from './pluginPromptShell.js';

const skillSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().trim().min(1),
  'allowed-tools': z.union([z.array(z.string()), z.string()]).optional(),
  'requires-approval': z.union([z.array(z.string()), z.string()]).optional(),
  'disable-model-invocation': z.unknown().optional(),
  'user-invocable': z.unknown().optional(),
  'argument-hint': z.string().optional(),
  arguments: z.union([z.string(), z.array(z.string())]).optional(),
  paths: z.union([z.string(), z.array(z.string())]).optional(),
  compatibility: z.string().optional(),
  context: z.enum(['inline', 'fork']).optional(),
  agent: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
  shell: z.unknown().optional(),
  locales: z.record(z.string(), z.object({
    displayName: z.string(),
    description: z.string(),
  })).optional(),
}).passthrough();

function normalizeTools(value: string | string[] | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const list = typeof value === 'string'
    ? value.replace(/^\[|\]$/g, '').split(/[,\s]+/)
    : value;
  return [...new Set(list.map(item => item.trim()).filter(Boolean))];
}

/** Standard YAML parser with typed frontmatter validation. */
function parseFrontmatter(content: string, commandName?: string, pluginRoot?: string): { manifest: SkillManifest | null; body: string } {
  content = content.replace(/\r\n/g, '\n');
  const match = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match && (!commandName || content.startsWith('---'))) return { manifest: null, body: content };
  const source = match?.[1] ?? '{}';
  const body = match?.[2] ?? content;
  try {
    const raw = yaml.load(source, { schema: yaml.JSON_SCHEMA });
    if (commandName && (!raw || typeof raw !== 'object' || Array.isArray(raw))) return { manifest: null, body };
    // Resolve only a host-verified package root in declared command policy.
    // Never expand environment variables or user-supplied argument text.
    if(pluginRoot&&raw&&typeof raw==='object'&&!Array.isArray(raw)){
      const record=raw as Record<string,unknown>;
      const substitute=(value:string)=>value.replace(/\$\{(?:CLAUDE|OCEAN)_PLUGIN_ROOT\}/g,()=>pluginRoot.split(path.sep).join('/'));
      const allowed=record['allowed-tools'];
      if(typeof allowed==='string')record['allowed-tools']=substitute(allowed);
      else if(Array.isArray(allowed))record['allowed-tools']=allowed.map(value=>typeof value==='string'?substitute(value):value);
    }
    const parsed = skillSchema.safeParse(commandName ? {
      ...(raw as Record<string, unknown>), name: commandName,
      description: (raw as Record<string, unknown>).description ?? body.split('\n').map(line=>line.trim()).find(Boolean)?.slice(0,160) ?? 'Plugin command',
    } : raw);
    if (!parsed.success) return { manifest: null, body };
    return {
      manifest: {
        name: parsed.data.name,
        description: parsed.data.description,
        'allowed-tools': parseSkillCommandRules(parsed.data['allowed-tools']),
        'requires-approval': normalizeTools(parsed.data['requires-approval']),
        ...(parsed.data['disable-model-invocation'] !== undefined && { 'disable-model-invocation': parseBooleanFrontmatter(parsed.data['disable-model-invocation']) }),
        ...(parsed.data['user-invocable'] !== undefined && { 'user-invocable': parseBooleanFrontmatter(parsed.data['user-invocable']) }),
        ...(parsed.data['argument-hint'] !== undefined && { 'argument-hint': parsed.data['argument-hint'] }),
        ...(parsed.data.arguments !== undefined && { arguments: parseArgumentNames(parsed.data.arguments) }),
        ...(parsed.data.paths !== undefined && { paths: parseSkillPaths(parsed.data.paths) }),
        compatibility: parsed.data.compatibility,
        ...(parsed.data.context && { context: parsed.data.context }),
        ...(parsed.data.agent && { agent: parsed.data.agent }),
        ...(commandName && typeof parsed.data.shell==='string' && ['bash','powershell'].includes(parsed.data.shell.trim().toLowerCase())
          ? {shell:parsed.data.shell.trim().toLowerCase() as 'bash'|'powershell'}:{}),
        locales: parsed.data.locales,
      },
      body: body.trim(),
    };
  } catch {
    return { manifest: null, body };
  }
}

/**
 * Load a skill from its SKILL.md file
 */
function loadSkill(skillPath: string): LoadedSkill | null {
  const skillMd = path.join(skillPath, 'SKILL.md');
  
  if (!fs.existsSync(skillMd)) {
    return null;
  }

  const fileInfo = fs.lstatSync(skillMd);
  if (!fileInfo.isFile() || fileInfo.isSymbolicLink() || fileInfo.size > 256 * 1024) {
    console.warn(`[SkillLoader] Skipping unsafe or oversized skill file: ${skillMd}`);
    return null;
  }

  const canonicalPath = fs.realpathSync(skillPath);
  const content = fs.readFileSync(skillMd, 'utf-8');
  const { manifest, body } = parseFrontmatter(content);

  if (!manifest || typeof manifest.name !== 'string' || !manifest.name.trim()
    || typeof manifest.description !== 'string' || !manifest.description.trim()) {
    console.warn(`[SkillLoader] Skill frontmatter must define name and description: ${skillMd}`);
    return null;
  }

  return {
    manifest,
    get content() {
      const info = fs.lstatSync(skillMd);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 256 * 1024 || fs.realpathSync(skillPath) !== canonicalPath) throw new Error('Unsafe skill path');
      const loaded = parseFrontmatter(fs.readFileSync(skillMd, 'utf8'));
      // Body-only edits remain lazy. A changed policy cannot be paired with
      // stale discovery metadata: rediscover before activating that version.
      if (!loaded.manifest || JSON.stringify(loaded.manifest) !== JSON.stringify(manifest))
        throw new Error('Skill metadata changed; reload catalog');
      return loaded.body;
    },
    sourcePath: skillPath,
  };
}

/**
 * Discover and load all skills from a directory
 */
export function loadSkillsFromDir(skillsDir: string): LoadedSkill[] {
  const skills: LoadedSkill[] = [];

  if (!fs.existsSync(skillsDir)) {
    return skills;
  }
  const directoryInfo = fs.lstatSync(skillsDir);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) return skills;

  const entries = fs.readdirSync(skillsDir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isDirectory()) {
      const skillPath = path.join(skillsDir, entry.name);
      const skill = loadSkill(skillPath);
      if (skill) {
        skills.push(skill);
      }
    }
  }

  return skills;
}

/**
 * Build skill catalog XML for system prompt (AgentSkills Tier 1)
 */
function escapeCatalogXml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  })[character]!);
}

export function buildCatalogXml(skills: readonly LoadedSkill[], conditionalNames: ReadonlySet<string> = new Set()): string {
  skills = skills.filter(skill => !skill.manifest['disable-model-invocation'] && (!skill.manifest.paths?.length || conditionalNames.has(skill.manifest.name)));
  if (skills.length === 0) {
    return '<available_skills />\n';
  }

  let xml = '<available_skills>\n';
  for (const skill of skills) {
    xml += `  <skill>\n`;
    xml += `    <name>${escapeCatalogXml(skill.manifest.name)}</name>\n`;
    xml += `    <description>${escapeCatalogXml(skill.manifest.description)}</description>\n`;
    if (skill.manifest['argument-hint']) xml += `    <argument-hint>${escapeCatalogXml(skill.manifest['argument-hint'])}</argument-hint>\n`;
    if (skill.manifest['allowed-tools']) {
      xml += `    <allowed-tools>${escapeCatalogXml(skill.manifest['allowed-tools'].join(', '))}</allowed-tools>\n`;
    }
    xml += `  </skill>\n`;
  }
  xml += '</available_skills>\n';

  return xml;
}

/**
 * Get skill by name
 */
export function getSkillByName(skills: LoadedSkill[], name: string): LoadedSkill | null {
  return skills.find(s => s.manifest.name === name) || null;
}

/** Reference loadPluginCommands.ts: recursive namespaced Markdown prompt
 * commands, stopping at SKILL.md directories. Reuse versioned activation;
 * embedded shell snippets are not executed during discovery. */
export function loadPluginCommands(directory: string, pluginId: string, pluginRoot = directory, home = homedir()): LoadedSkill[] {
  const result: LoadedSkill[] = [];
  const root = fs.realpathSync(directory);
  const packageRoot=fs.realpathSync(pluginRoot);
  if(!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(pluginId))return [];
  const dataDirectory=path.join(fs.realpathSync(home),'.ocean','plugin-data',pluginId);
  const contributionScope=path.relative(packageRoot,root);
  if(path.isAbsolute(contributionScope)||contributionScope==='..'||contributionScope.startsWith('..'+path.sep))return [];
  let scanned=0;
  const visit = (dir: string, parts: string[]) => {
    if (parts.length > 16 || result.length >= 512 || scanned>=10000) return;
    let entries:fs.Dirent[];
    try{
      const info=fs.lstatSync(dir);
      if(!info.isDirectory()||info.isSymbolicLink()||fs.realpathSync(dir)!==dir)return;
      entries=fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name));
    }catch{return;}
    const skillFile = parts.length ? entries.find(entry=>entry.isFile() && /^skill\.md$/i.test(entry.name)) : undefined;
    const load = (file: string, nameParts: string[]) => {
      if (result.length >= 512 || nameParts.some(part=>!/^[a-zA-Z0-9_.-]{1,80}$/.test(part))) return;
      const name = [pluginId,...nameParts].join(':');
      const read = () => {
        const info = fs.lstatSync(file);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 256*1024 || fs.realpathSync(file) !== file)
          throw Error('Unsafe plugin command path');
        const scope = path.relative(root,file);
        if (path.isAbsolute(scope) || scope === '..' || scope.startsWith('..'+path.sep)) throw Error('Plugin command outside contribution');
        if(fs.realpathSync(packageRoot)!==packageRoot)throw Error('Plugin root changed');
        const parsed=parseFrontmatter(fs.readFileSync(file,'utf8'),name,packageRoot);
        const templateSpans=parsePluginShellSpans(parsed.body);
        // Bind the expanded prompt to the same revision used on activation
        // and recovery. Expansion precedes argument substitution so inputs
        // containing placeholder syntax remain literal user data.
        parsed.body=parsed.body.replace(/\$\{(?:CLAUDE|OCEAN)_PLUGIN_ROOT\}/g,()=>packageRoot.split(path.sep).join('/'));
        const needsData=/\$\{(?:CLAUDE|OCEAN)_PLUGIN_DATA\}/.test(parsed.body);
        parsed.body=parsed.body.replace(/\$\{(?:CLAUDE|OCEAN)_PLUGIN_DATA\}/g,()=>dataDirectory.split(path.sep).join('/'));
        if(skillFile)parsed.body=parsed.body.replace(/\$\{(?:CLAUDE|OCEAN)_SKILL_DIR\}/g,()=>path.dirname(file).split(path.sep).join('/'));
        parsed.body=substitutePluginUserConfig(parsed.body,packageRoot,pluginId,home);
        if(parsePluginShellSpans(parsed.body).length!==templateSpans.length)throw Error('Plugin variable expansion changed shell directive structure.');
        return {...parsed,needsData};
      };
      try {
        const {manifest,needsData} = read();
        if (!manifest) return;
        result.push({source:'plugin',manifest,sourcePath:file,pluginCommand:needsData?{dataDirectory}:{},get content() {
          const current = read();
          if (!current.manifest || current.needsData!==needsData || JSON.stringify(current.manifest)!==JSON.stringify(manifest))
            throw Error('Plugin command metadata changed; reload catalog');
          return current.body;
        }});
      } catch { /* Unsafe or malformed contributions are not commands. */ }
    };
    if (skillFile) { load(path.join(dir,skillFile.name),parts); return; }
    for (const entry of entries) {
      if(++scanned>10000||result.length>=512)break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(path.join(dir,entry.name),[...parts,entry.name]);
      else if (entry.isFile() && /\.md$/i.test(entry.name))
        load(path.join(dir,entry.name),[...parts,entry.name.replace(/\.md$/i,'')]);
    }
  };
  visit(root,[]);
  return result;
}

/** Native directories outrank shared directories; user outranks project within each tier.
 * Foreign product configuration is never discovered implicitly.
 * Ambiguous definitions within the winning tier are quarantined, not overridden.
 */
export function discoverSkills(workspace: string, home = homedir(), additionalDirectories: readonly string[] = []): LoadedSkill[] {
  const entries: Array<{ descriptor: SkillDescriptor; skill: LoadedSkill; rank: number }> = [];
  for (const skill of discoverBundledSkills()) entries.push({ descriptor: { id: skill.sourcePath, name: skill.manifest.name, source: 'plugin' }, skill, rank: -1 });
  const addDirectory = (directory: string, source: SkillDescriptor['source'], rank: number) => {
    for (const skill of loadSkillsFromDir(directory)) {
      const id = fs.realpathSync(skill.sourcePath);
      entries.push({ descriptor: { id, name: skill.manifest.name, source }, skill, rank });
    }
  };
  for (const directory of pluginContributions('skills', home)) addDirectory(directory, 'plugin', 0);
  for (const {id,directory,root} of pluginContributionEntries('commands',home)) {
    for (const skill of loadPluginCommands(directory,id,root,home))
      entries.push({descriptor:{id:skill.sourcePath,name:skill.manifest.name,source:'plugin'},skill,rank:0});
  }
  // Reference loadSkillsDir: explicitly added directories contribute project skills.
  // Keep Ocean's native/shared precedence and quarantine ambiguous same-rank names.
  const roots = [[workspace, 'project', 0], [home, 'user', 1],
    ...additionalDirectories.map(directory => [directory, 'project', 0] as const)] as const;
  for (const [base, source, offset] of roots) {
    addDirectory(path.join(fs.realpathSync(base), '.agents/skills'), source, 1 + offset);
    addDirectory(path.join(fs.realpathSync(base), '.ocean/skills'), source, 3 + offset);
  }
  const groups = new Map<string, typeof entries>();
  for (const entry of entries) {
    const name = entry.descriptor.name;
    const group = groups.get(name) ?? [];
    group.push(entry);
    groups.set(name, group);
  }
  const winners: typeof entries = [];
  for (const [name, group] of groups) {
    const highest = Math.max(...group.map(entry => entry.rank));
    const unique = new Map(group.filter(entry => entry.rank === highest).map(entry => [entry.descriptor.id, entry]));
    if (unique.size !== 1) {
      console.warn(`[SkillLoader] Conflicting skill definitions for "${name}"; skipped: ${[...unique.keys()].join(', ')}`);
      continue;
    }
    winners.push([...unique.values()][0]);
  }
  return resolveSkills(winners.map(entry => entry.descriptor)).map(descriptor => {
    const skill = winners.find(entry => entry.descriptor.id === descriptor.id)!.skill;
    skill.source = descriptor.source;
    return skill;
  });
}
