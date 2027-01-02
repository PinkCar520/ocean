import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { atomicWriteFile, withProcessFileLock } from '../utils/file-system.js';

const pluginId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const pluginOptionValue=z.union([z.string().max(16000),z.number().finite(),z.boolean(),z.array(z.string().max(16000)).max(128)]);
const pluginOptionSchema=z.object({
  type:z.enum(['string','number','boolean','directory','file']),
  title:z.string().max(512),
  description:z.string().max(4000),
  required:z.boolean().optional(),
  default:pluginOptionValue.optional(),
  multiple:z.boolean().optional(),
  sensitive:z.boolean().optional(),
  min:z.number().optional(),
  max:z.number().optional(),
}).strict();
const manifestSchema = z.object({
  id: pluginId,
  version: z.string().min(1).max(80),
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(1000).optional(),
  publisher: z.string().min(1).max(200).optional(),
  homepage: z.string().max(2000).optional(),
  license: z.string().max(120).optional(),
  keywords: z.array(z.string().min(1).max(80)).max(64).optional(),
  skills: z.string().min(1).max(512).optional(),
  // Protocol form contribution: bundled MCP server declarations,
  // same entry shape as local MCP configuration.
  mcpServers: z.array(z.object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    name: z.string().min(1).max(200).optional(),
    type: z.enum(['stdio', 'http', 'sse']).optional(),
    command: z.string().min(1).max(500).optional(),
    args: z.array(z.string().max(500)).max(64).optional(),
    url: z.string().min(1).max(2000).optional(),
  }).strict()).max(32).optional(),
  commands: z.union([z.string().min(1).max(512),z.array(z.string().min(1).max(512)).max(32)]).optional(),
  agents: z.string().min(1).max(512).optional(),
  hooks: z.union([z.string().min(1).max(512),z.array(z.string().min(1).max(512)).max(32)]).optional(),
  userConfig: z.record(z.string().regex(/^[A-Za-z_]\w*$/),pluginOptionSchema).optional(),
}).strict();
const entrySchema = z.object({
  id: pluginId,
  version: z.string().min(1).max(80),
  source: z.string().refine(isAbsolute),
  enabled: z.boolean(),
}).strict();
const registrySchema = z.array(entrySchema).max(128);

type InstalledPlugin = z.infer<typeof entrySchema>;

function readJsonFile(file: string): unknown {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 128 * 1024 || (stat.mode & 0o022)) throw new Error('Unsafe plugin configuration file.');
  return JSON.parse(readFileSync(file, 'utf8'));
}

function pluginManifest(source: string) {
  return manifestSchema.parse(readJsonFile(join(source, 'ocean-plugin.json')));
}

/** The reference content-safe substitution never reads secure storage.
 * Use only explicitly configured, declared, non-sensitive user options.
 * Re-read the manifest so a change in sensitivity cannot reuse stale schema.
 * Unknown or unset options retain their literal placeholder. */
export function substitutePluginUserConfig(content:string,source:string,id:string,home=homedir()):string{
  if(!/\$\{user_config\.[^}]+\}/.test(content))return content;
  const manifest=pluginManifest(source);
  if(manifest.id!==id)throw Error('Plugin identity changed.');
  const schema=manifest.userConfig??{};
  const canonicalHome=realpathSync(home);
  const settingsFile=join(canonicalHome,'.ocean','settings.json');
  let options:Record<string,unknown>={};
  try{
    const info=lstatSync(settingsFile);
    if(realpathSync(settingsFile)!==settingsFile||info.nlink!==1||
       (process.platform!=='win32'&&((info.mode&0o077)!==0||(process.getuid!==undefined&&info.uid!==process.getuid()))))
      throw Error('Plugin option settings must be a private user file.');
    const settings=z.object({pluginConfigs:z.record(z.string(),z.object({options:z.record(z.string(),z.unknown()).optional()})).optional()}).parse(readJsonFile(settingsFile));
    const configs=settings.pluginConfigs;
    if(configs&&Object.prototype.hasOwnProperty.call(configs,id))options=configs[id].options??{};
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  return content.replace(/\$\{user_config\.([^}]+)\}/g,(match,key:string)=>{
    if(!Object.prototype.hasOwnProperty.call(schema,key))return match;
    const field=schema[key];
    if(field.sensitive===true)return "[sensitive option '"+key+"' not available in skill content]";
    if(!Object.prototype.hasOwnProperty.call(options,key))return match;
    const parsed=pluginOptionValue.safeParse(options[key]);
    if(!parsed.success)throw Error('Invalid plugin option: '+key);
    const value=parsed.data;
    const valid=field.type==='number'?typeof value==='number'&&(field.min===undefined||value>=field.min)&&(field.max===undefined||value<=field.max)
      :field.type==='boolean'?typeof value==='boolean'
      :field.type==='string'&&field.multiple===true?typeof value==='string'||Array.isArray(value)
      :typeof value==='string';
    if(!valid)throw Error('Invalid plugin option type: '+key);
    return String(value);
  });
}

export function listPlugins(home = homedir()): InstalledPlugin[] {
  try {
    return registrySchema.parse(readJsonFile(join(home, '.ocean', 'plugins.json')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export function pluginContributionEntries(kind: 'skills' | 'commands' | 'agents' | 'hooks', home = homedir()): {id: string; directory: string; root: string}[] {
  const directories: {id: string; directory: string; root: string}[] = [];
  for (const entry of listPlugins(home)) {
    if (!entry.enabled) continue;
    try {
      if (realpathSync(entry.source) !== entry.source) throw new Error('Plugin source changed.');
      const manifest = pluginManifest(entry.source);
      if (manifest.id !== entry.id || manifest.version !== entry.version) throw new Error('Plugin metadata changed. Run ocean plugins update.');
      const configured = manifest[kind];
      // The reference loads conventional commands/ as well as explicitly
      // configured paths. Other contribution kinds retain Ocean's contract.
      const candidates=kind==='commands'
        ? ['commands',...(Array.isArray(configured)?configured:configured?[configured]:[])]
        : kind==='hooks'
          ? ['hooks/hooks.json',...(Array.isArray(configured)?configured:configured?[configured]:[])]
          : configured?[configured as string]:[];
      const seen=new Set<string>();
      for(const candidate of candidates){
        try{
          if(isAbsolute(candidate))throw Error('Plugin contribution path must be relative.');
          const lexical=resolve(entry.source,candidate);
          const scope=relative(entry.source,lexical);
          if(scope==='..'||scope.startsWith('..'+sep)||isAbsolute(scope))throw Error('Plugin contribution path is outside the package.');
          let contribution=realpathSync(lexical);
          if(contribution!==lexical)throw Error('Symlinked plugin contribution path.');
          if(kind==='hooks'){
            // Conventional hooks/hooks.json and explicit relative JSON files.
            // Preserve compatibility with a previously declared hooks directory.
            if(lstatSync(contribution).isDirectory()){
              const file=join(contribution,'hooks.json');
              contribution=realpathSync(file);
              if(contribution!==file)throw Error('Symlinked plugin hooks file.');
            }
            const info=lstatSync(contribution);
            if(!info.isFile()||info.size>128*1024||(info.mode&0o022))throw Error('Unsafe plugin hooks file.');
          }else if(!lstatSync(contribution).isDirectory())throw Error('Plugin contribution must be a directory.');
          if(!seen.has(contribution)){seen.add(contribution);directories.push({id:entry.id,directory:contribution,root:entry.source});}
        }catch(error){
          if(((kind==='commands'&&candidate==='commands')||(kind==='hooks'&&candidate==='hooks/hooks.json'))&&(error as NodeJS.ErrnoException).code==='ENOENT')continue;
          console.warn('[Plugin '+entry.id+'] '+(error as Error).message);
        }
      }
    } catch (error) {
      console.warn(`[Plugin ${entry.id}] ${(error as Error).message}`);
    }
  }
  return directories;
}

export function pluginContributions(kind: 'skills' | 'commands' | 'agents' | 'hooks', home = homedir()): string[] {
  return pluginContributionEntries(kind, home).map(entry=>entry.directory);
}

export async function updatePluginRegistry(
  update: (plugins: InstalledPlugin[]) => void,
  home = homedir(),
): Promise<InstalledPlugin[]> {
  const dir = join(home, '.ocean');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (lstatSync(dir).isSymbolicLink()) throw new Error('Unsafe Ocean configuration directory.');
  // Retain plugins.lock; ownerless legacy locks fail closed in the shared protocol.
  return withProcessFileLock(join(dir, 'plugins'), async () => {
    const entries = listPlugins(home);
    update(entries);
    registrySchema.parse(entries);
    await atomicWriteFile(join(dir, 'plugins.json'), `${JSON.stringify(entries, null, 2)}\n`, { defaultMode: 0o600 });
    return entries;
  }, { timeoutMs: 500 });
}

export function readPluginSource(directory: string) {
  const source = realpathSync(directory);
  const manifest = pluginManifest(source);
  return { id: manifest.id, version: manifest.version, source };
}

/** Full manifest of an installed plugin, for unified projection. */
export function installedPluginManifest(id: string, home = homedir()) {
  const entry = listPlugins(home).find((plugin) => plugin.id === id);
  if (!entry) throw new Error(`Unknown plugin: ${id}`);
  return { entry, manifest: pluginManifest(entry.source) };
}
