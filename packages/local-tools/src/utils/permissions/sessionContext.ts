import { realpathSync, statSync, lstatSync, mkdirSync, openSync, closeSync, fstatSync, readSync, writeFileSync, fsyncSync, renameSync, unlinkSync, constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { storageRoot, privateDirectory, privateFile, internalDigest } from '@ocean/core';
import * as path from 'node:path';
import { transitionPlanningRestriction, applyPermissionUpdates, parseSessionPermissionUpdate, hasSuspiciousWindowsPathPattern, type SessionPermissionContext } from '@ocean/core';

/** Temporary rule/directory grants remain in memory, isolated by workspace and session.
 * Only trusted Host/user command paths may call update. Tool inputs cannot
 * establish working directories or permission modes.
 */
/** Resolve an explicitly granted existing directory without accepting a drive root. */
export function resolveWorkingDirectory(value: string, workspace: string, home: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || hasSuspiciousWindowsPathPattern(value)) throw new Error('Invalid working directory.');
  const expanded = value === '~' ? home : /^~[/\\]/.test(value) ? path.join(home, value.slice(2)) : value;
  const canonical = realpathSync(path.resolve(workspace, expanded));
  if (!statSync(canonical).isDirectory() || canonical === path.parse(canonical).root ||
      hasSuspiciousWindowsPathPattern(canonical)) throw new Error('Unsafe additional working directory.');
  return canonical;
}

const contexts = new Map<string, SessionPermissionContext>();
const key = (workspace: string, sessionId: string) => JSON.stringify([realpathSync(workspace), sessionId]);
const empty = (): SessionPermissionContext => ({ settings: {}, additionalWorkingDirectories: new Map() });

type DurableSelection = { version: 2; mode?: 'manual' | 'auto' | 'bypass'; planning: boolean };
type Binding = { root:string; file:string; identity:string };
const bindings = new Map<string,Binding>();
const MAX_STATE_BYTES = 1024;

/** No model input or approval receipt is persisted here. The host binds the
 * existing private SessionStore identity; only selection and restriction
 * survive restart, never temporary rules, directory grants or tool approval. */
function selectionBinding(rootDir:string,workspace:string,sessionId:string,generation?:string):Binding {
  const parent = storageRoot(rootDir);
  const root = path.join(parent,'permission-state');
  try {mkdirSync(root,{mode:0o700});} catch(error) {if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  if(!privateDirectory(root))throw new Error('Unsafe session permission storage.');
  const identity = internalDigest(JSON.stringify([realpathSync(workspace),sessionId,generation ?? null]));
  return {root,file:path.join(root,identity+'.json'),identity};
}
function readSelection(binding:Binding):DurableSelection|undefined {
  if (!privateDirectory(binding.root)) throw new Error('Unsafe session permission storage.');
  try { lstatSync(binding.file); } catch(error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (!privateFile(binding.file,MAX_STATE_BYTES)) throw new Error('Unsafe session permission state.');
  const fd = openSync(binding.file,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat=fstatSync(fd),entry=lstatSync(binding.file);
    if (!stat.isFile() || stat.nlink!==1 || stat.size>MAX_STATE_BYTES || stat.ino!==entry.ino || stat.dev!==entry.dev ||
        (process.platform!=='win32' && ((stat.mode&0o077)!==0 || (process.getuid && stat.uid!==process.getuid()))))
      throw new Error('Unsafe session permission state identity.');
    const bytes=Buffer.alloc(MAX_STATE_BYTES+1);
    let count=0;
    while(count<bytes.length){const n=readSync(fd,bytes,count,bytes.length-count,null);if(!n)break;count+=n;}
    const after=fstatSync(fd),current=lstatSync(binding.file);
    if(count>MAX_STATE_BYTES||count!==stat.size||after.mtimeMs!==stat.mtimeMs||after.size!==stat.size||
        current.ino!==stat.ino||current.dev!==stat.dev||!privateFile(binding.file,MAX_STATE_BYTES))
      throw new Error('Session permission state changed.');
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,count)));
    if (!value || value.version!==2 || value.identity!==binding.identity || typeof value.planning!=='boolean' ||
        (value.mode!==undefined && value.mode!=='manual' && value.mode!=='auto' && value.mode!=='bypass'))
      throw new Error('Invalid session permission state.');
    return {version:2,mode:value.mode,planning:value.planning};
  } finally {closeSync(fd);}
}
export function readDurablePlanning(rootDir:string,workspace:string,sessionId:string,generation?:string):boolean {
  return readSelection(selectionBinding(rootDir,workspace,sessionId,generation))?.planning===true;
}
export function bindSessionPermissionState(rootDir:string,workspace:string,sessionId:string,generation?:string):void {
  const id=key(workspace,sessionId), binding=selectionBinding(rootDir,workspace,sessionId,generation);
  if (bindings.get(id)?.file===binding.file) return;
  const saved=readSelection(binding);
  // Restore only the Manual/Auto/Bypass selection, never a past approval.
  contexts.set(id,{...empty(),settings:saved?.mode?{mode:saved.mode}:{},planning:saved?.planning===true});
  bindings.set(id,binding);
}
function persistSelection(binding:Binding,state:SessionPermissionContext,expected:DurableSelection|undefined):void {
  if (!privateDirectory(binding.root)) throw new Error('Unsafe session permission storage.');
  const lock=binding.file+'.lock';
  const owner=openSync(lock,'wx',0o600);
  const temp=binding.file+'.'+randomUUID()+'.tmp';
  try {
    if (JSON.stringify(readSelection(binding))!==JSON.stringify(expected)) throw new Error('Session permission state changed; reopen the session.');
    const selected=state.settings.mode;
    const mode=selected==='manual'||selected==='auto'||selected==='bypass'?selected:undefined;
    const fd=openSync(temp,'wx',0o600);
    try {writeFileSync(fd,JSON.stringify({version:2,identity:binding.identity,mode,planning:state.planning===true}));fsyncSync(fd);}
    finally {closeSync(fd);}
    if (!privateDirectory(binding.root)) throw new Error('Unsafe session permission storage.');
    renameSync(temp,binding.file);
    try { const dir=openSync(binding.root,'r');try{fsyncSync(dir);}finally{closeSync(dir);} } catch { /* directory sync unavailable */ }
  } finally {
    try {unlinkSync(temp);} catch { /* already renamed */ }
    closeSync(owner);unlinkSync(lock);
  }
}
function mergeSelection(current:SessionPermissionContext,saved:DurableSelection|undefined):SessionPermissionContext {
  const {mode: _previous,...settings}=current.settings;
  return {...current,settings:{...settings,...(saved?.mode&&{mode:saved.mode})},planning:saved?.planning===true};
}
function changeContext(workspace:string,sessionId:string,change:(current:SessionPermissionContext)=>SessionPermissionContext):SessionPermissionContext {
  const id=key(workspace,sessionId),binding=bindings.get(id);
  const saved=binding && readSelection(binding);
  const current=contexts.get(id)??empty();
  const before=binding ? mergeSelection(current,saved):current;
  const next=change(before);
  if (binding) persistSelection(binding,next,saved);
  contexts.set(id,next);
  return next;
}
export function readSessionPermissionContext(workspace: string, sessionId: string | undefined): SessionPermissionContext {
  if (!sessionId) return empty();
  const id=key(workspace,sessionId),current=contexts.get(id)??empty(),binding=bindings.get(id);
  if (!binding) return current;
  const saved=readSelection(binding);
  return mergeSelection(current,saved);
}

export function updateSessionPermissionContext(workspace: string, sessionId: string, values: readonly unknown[]): SessionPermissionContext {
  if (!sessionId || values.length > 128) throw new Error('Invalid session permission update batch.');
  const updates = values.map(parseSessionPermissionUpdate).map(update => {
    if (update.type !== 'addDirectories') return update;
    const directories = update.directories.map(directory => {
      return resolveWorkingDirectory(directory, workspace, workspace);
    });
    return { ...update, directories };
  });
  return changeContext(workspace,sessionId,current=>{
    const next=applyPermissionUpdates(current,updates);
    if (next.additionalWorkingDirectories.size>128) throw new Error('Too many additional working directories.');
    return next;
  });
}

// Keep selection independent of the temporary read-only restriction.
export function transitionSessionPlanMode(workspace: string, sessionId: string, direction: 'enter' | 'exit'): void {
  changeContext(workspace,sessionId,state=>transitionPlanningRestriction(state,direction));
}

export function clearSessionPermissionContext(workspace: string, sessionId: string): void {
  const id = key(workspace, sessionId);
  if (bindings.has(id)) {
    // Logout/clear temporary grants cannot clear a pending plan or selected mode.
    changeContext(workspace,sessionId,state=>({...empty(),settings:state.settings.mode?{mode:state.settings.mode}:{},planning:state.planning}));
  } else if (contexts.get(id)?.planning) contexts.set(id, { ...empty(), planning: true });
  else contexts.delete(id);
}
