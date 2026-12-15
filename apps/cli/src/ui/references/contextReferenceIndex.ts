import ignore from 'ignore';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

const exec = promisify(execFile);
const normalize = (name: string) => name.split(sep).join('/');

const REFRESH_THROTTLE_MS=5_000;
type GitSnapshot={cwd:string;root:string;indexPath:string;fingerprint:string;refreshedAt:number;tracked:ReadonlySet<string>;all:ReadonlySet<string>};
async function indexFingerprint(path:string):Promise<string|undefined>{
  try {const info=await stat(path);return info.isFile()?[info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs].join(':'):undefined;}
  catch{return undefined;}
}

/** Per-host cache of discovery metadata only. Never cache permitted file
 * paths or bypass the caller's fresh guarded glob/permission evaluation. */
export class ReferenceGitIndexCache {
  private snapshot?:GitSnapshot;
  private generation=0;
  clear(){this.generation++;this.snapshot=undefined;}
  begin(){return ++this.generation;}
  async read(cwd:string,signal?:AbortSignal){
    const snapshot=this.snapshot;
    if(!snapshot||snapshot.cwd!==cwd||Date.now()-snapshot.refreshedAt>=REFRESH_THROTTLE_MS)return;
    const fingerprint=await indexFingerprint(snapshot.indexPath);
    signal?.throwIfAborted();
    if(snapshot===this.snapshot&&fingerprint&&fingerprint===snapshot.fingerprint)return snapshot;
  }
  commit(generation:number,snapshot:GitSnapshot){
    if(generation===this.generation)this.snapshot=snapshot;
  }
}

type ReadIgnoreFile=(path:string)=>Promise<string|undefined>;
/** Port the reference root/CWD .ignore and .rgignore order. The reader is
 * provided by the host and must authorize each file. Ignore rules only
 * remove candidates; negations cannot add paths outside the guarded list. */
async function filterRipgrepIgnored(root:string,cwd:string,files:readonly string[],read?:ReadIgnoreFile,signal?:AbortSignal):Promise<string[]>{
  if(!read)return [...files];
  const matcher=ignore();
  for(const directory of new Set([root,cwd])){
    for(const name of ['.ignore','.rgignore']){
      signal?.throwIfAborted();
      const text=await read(resolve(directory,name));
      if(typeof text==='string'&&text.length<=128*1024)matcher.add(text);
    }
  }
  signal?.throwIfAborted();
  return files.filter(file=>{
    const name=normalize(file).replace(/^\.\//,'');
    if(!name||isAbsolute(name)||name.split('/').some(part=>part==='..'||part==='.'||!part))return false;
    return !matcher.ignores(name);
  });
}

/**
 * Use tracked and nonignored untracked files, as in the reference git
 * discovery path. Git is a filter, never an authority for Read permissions.
 * Do not publish raw index entries: only intersect with live safe glob output.
 */
export async function filterReferenceFiles(workspace: string, permittedFiles: readonly string[], signal?: AbortSignal, onProgress?: (files: string[]) => void, cache?:ReferenceGitIndexCache, readIgnore?:ReadIgnoreFile): Promise<string[]> {
  signal?.throwIfAborted();
  const cwd = await realpath(workspace);
  const cached=await cache?.read(cwd,signal);
  if(cached){
    const visible=await filterRipgrepIgnored(cached.root,cwd,permittedFiles,readIgnore,signal);
    onProgress?.(visible.filter(file=>cached.tracked.has(normalize(file))));
    return visible.filter(file=>cached.all.has(normalize(file)));
  }
  const generation=cache?.begin();
  const options = { cwd, signal, timeout: 5000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' as const };
  let root: string;
  try {
    const result = await exec('git', ['-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'], options);
    root = await realpath(result.stdout.trim());
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    const failure = error as { code?: string | number; stderr?: string };
    // No Git repository (or no Git installed): retain the guarded glob list.
    // Other Git failures must not silently expose ignored paths.
    if (failure.code === 'ENOENT' || /not a git repository/i.test(failure.stderr ?? '')) return filterRipgrepIgnored(cwd,cwd,permittedFiles,readIgnore,signal);
    throw error;
  }
  const scope = relative(root, cwd);
  if (isAbsolute(scope) || scope === '..' || scope.startsWith('..' + sep)) throw Error('Invalid Git workspace.');
  const visible=await filterRipgrepIgnored(root,cwd,permittedFiles,readIgnore,signal);
  // Resolve Git's index path (also works for linked worktrees). Observe
  // its state before discovery so a mid-refresh change invalidates reuse.
  let indexPath:string|undefined,fingerprint:string|undefined;
  if(cache){
    const index=await exec('git',['-c','core.fsmonitor=false','rev-parse','--git-path','index'],options);
    indexPath=resolve(cwd,index.stdout.trim());
    fingerprint=await indexFingerprint(indexPath);
  }
  // Reference fileSuggestions.ts exposes tracked paths first, then merges
  // nonignored untracked paths. Both stages intersect the live guarded glob.
  const tracked = await exec('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--', '.'], options);
  const indexed = new Set(tracked.stdout.split('\0').filter(Boolean).map(normalize));
  signal?.throwIfAborted();
  onProgress?.(visible.filter(file => indexed.has(normalize(file))));
  const trackedNames=new Set(indexed);
  const untracked = await exec('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--others', '--exclude-standard', '--', '.'], options);
  for (const file of untracked.stdout.split('\0').filter(Boolean)) indexed.add(normalize(file));
  signal?.throwIfAborted();
  if(cache&&generation!==undefined&&indexPath&&fingerprint&&await indexFingerprint(indexPath)===fingerprint){
    signal?.throwIfAborted();
    cache.commit(generation,{cwd,root,indexPath,fingerprint,refreshedAt:Date.now(),tracked:trackedNames,all:indexed});
  }
  return visible.filter(file => indexed.has(normalize(file)));
}
