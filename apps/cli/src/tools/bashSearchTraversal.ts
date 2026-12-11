import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { LiteralBashSegment } from '@ocean/core';
import { SecurityEngine } from '../utils/security.js';
import { getBashTimeouts } from '../utils/timeouts.js';

/** A host-managed directory discovery subset. No external recursive process,
 * no symlink following, no file-content reads, no user-supplied executable.
 * Other search grammars remain native and interactive until their execution
 * can enforce per-candidate permissions without changing command semantics. */
export interface ManagedDirectorySearch {
  root: string;
  depth: number;
  filters: { pattern: string; negated: boolean; insensitive: boolean }[];
  head?: number;
}

export function managedDirectorySearch(segments: readonly LiteralBashSegment[]): ManagedDirectorySearch | undefined {
  if (!segments.length || segments.length > 2 || segments.some(s => s.redirects?.length)) return;
  const [first, second] = segments;
  if (first.words[0] !== 'find' || (second ? first.operator !== '|' || second.operator : first.operator)) return;
  const [_, root, ...args] = first.words;
  if (!root || root.startsWith('-') || root.split('/').includes('..')) return;
  let head: number | undefined;
  if (second) {
    if (second.words[0] !== 'head') return;
    const flags = second.words.slice(1);
    const n = flags.length === 1 && /^-\d{1,4}$/.test(flags[0]) ? flags[0].slice(1)
      : flags.length === 2 && flags[0] === '-n' && /^\d{1,4}$/.test(flags[1]) ? flags[1] : undefined;
    if (!n) return;
    head = Number(n);
  }
  let depth: number | undefined, directories = false, negated = false;
  const filters: ManagedDirectorySearch['filters'] = [];
  for (let i=0;i<args.length;i++) {
    const flag=args[i];
    if (flag === '-not' && !negated) { negated=true; continue; }
    if (flag === '-maxdepth' && !negated && depth === undefined && /^[0-8]$/.test(args[i+1] ?? '')) { depth=Number(args[++i]); continue; }
    if (flag === '-type' && !negated && !directories && args[i+1] === 'd') { directories=true; i++; continue; }
    if (flag === '-print' && !negated && i === args.length-1) continue;
    if (flag === '-path' || flag === '-ipath') {
      const pattern=args[++i];
      // This is the simple whole-path fnmatch subset; don't reinterpret
      // character classes, escaping, extglobs or unsupported expressions.
      if (!pattern || pattern.length>256 || /[^a-zA-Z0-9_./ *?-]/.test(pattern) ||
          (pattern.match(/[*?]/g)?.length ?? 0)>8 || filters.length>=16) return;
      filters.push({pattern,negated,insensitive:flag==='-ipath'});
      negated=false; continue;
    }
    return;
  }
  if (negated || depth===undefined || !directories) return;
  return {root,depth,filters,head};
}

/** Match simple glob without backtracking; '*' includes slash as in find
 * -path. Bounds on pattern and path length keep work predictable. */
function matchesPattern(value: string, pattern: string, insensitive: boolean): boolean {
  if (insensitive) { value=value.toLowerCase(); pattern=pattern.toLowerCase(); }
  let i=0,j=0,star=-1,retry=0;
  while(i<value.length) {
    if(j<pattern.length && (pattern[j]==='?' || pattern[j]===value[i])) {i++;j++;continue;}
    if(pattern[j]==='*') {star=j++;retry=i;continue;}
    if(star>=0) {j=star+1;i=++retry;continue;}
    return false;
  }
  while(pattern[j]==='*') j++;
  return j===pattern.length;
}

export async function executeManagedDirectorySearch(plan: ManagedDirectorySearch, options: {
  cwd: string; workspace: string; roots: readonly string[]; signal?: AbortSignal; timeoutMs?: number;
  verifyPolicy: () => void; canRead: (target: string) => boolean;
}): Promise<{stdout:string;stderr:string;exitCode:number;managedSearch:true}> {
  const security=new SecurityEngine(options.workspace,options.roots);
  const {defaultMs,maxMs}=getBashTimeouts();
  const timeout=options.timeoutMs ?? defaultMs;
  if (!Number.isSafeInteger(timeout) || timeout<1 || timeout>maxMs) throw new Error('Invalid managed search timeout.');
  const deadline=Date.now()+timeout;
  const lines:string[]=[];
  let visited=0;
  const check=()=> {
    options.verifyPolicy();
    if(options.signal?.aborted) throw new Error('Search cancelled.');
    if(Date.now()>deadline) throw new Error('Managed search timed out.');
  };
  const inspect=async (target:string) => {
    check();
    try {
      const info=await fs.lstat(target);
      if(!info.isDirectory() || info.isSymbolicLink()) return;
      const resolved=await security.resolveReadablePath(target);
      security.assertReadablePath(target);
      if(resolved!==target || !options.canRead(target) || !options.canRead(resolved)) return;
      return info;
    } catch { return; }
  };
  const visit=async(target:string,display:string,depth:number,root=false):Promise<void> => {
    check();
    if(++visited>10000) throw new Error('Managed search exceeded traversal budget; narrow search depth or root.');
    const info=await inspect(target);
    if(!info) {
      if(root) throw new Error('Search root is not an authorized canonical directory.');
      return;
    }
    if(plan.filters.every(f=>matchesPattern(display,f.pattern,f.insensitive)!==f.negated)) {
      // Don't emit ambiguous multiline names or terminal control sequences.
      if(!/[\x00-\x1f\x7f]/.test(display)) lines.push(display);
    }
    if(lines.length>=(plan.head ?? 10001) || depth>=plan.depth) return;
    const dir=await fs.opendir(target);
    try {
      const confirmed=await inspect(target);
      if(!confirmed || confirmed.dev!==info.dev || confirmed.ino!==info.ino) throw new Error('Search directory changed during traversal.');
      while(lines.length<(plan.head ?? 10001)) {
        check();
        const entry=await dir.read();
        if(!entry) break;
        if(++visited>10000) throw new Error('Managed search exceeded traversal budget; narrow search depth or root.');
        if(!entry.isDirectory() || entry.isSymbolicLink()) continue;
        await visit(path.join(target,entry.name),display.replace(/\/$/,'')+'/'+entry.name,depth+1);
      }
      const after=await inspect(target);
      if(!after || after.dev!==info.dev || after.ino!==info.ino) throw new Error('Search directory changed during traversal.');
    } finally { await dir.close(); }
  };
  check();
  const root=path.resolve(options.cwd,plan.root);
  if(plan.head!==0) await visit(root,plan.root,0,true);
  check();
  return {stdout:lines.length?lines.join('\n')+'\n':'',stderr:'',exitCode:0,managedSearch:true};
}
