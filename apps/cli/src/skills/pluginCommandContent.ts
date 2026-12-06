import { mkdir, lstat } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { substituteArguments } from '@ocean/core';
import type { LoadedSkill } from '../types.js';
import { privateDirectory } from '../utils/permissions/internalStorage.js';

/** Resolve the actual host session before inserting untrusted invocation
 * arguments. Recovery uses the same deterministic renderer. */
export function renderSkillInstructions(skill:LoadedSkill,body:string,args?:string,sessionId?:string,appendIfNoPlaceholder=true):string {
  if(skill.pluginCommand&&/\$\{(?:CLAUDE|OCEAN)_SESSION_ID\}/.test(body)){
    if(!sessionId||/[\x00-\x1f\x7f-\x9f]/.test(sessionId))throw Error('Missing trusted plugin session identity');
    body=body.replace(/\$\{(?:CLAUDE|OCEAN)_SESSION_ID\}/g,()=>sessionId);
  }
  return substituteArguments(body,args,appendIfNoPlaceholder,skill.manifest.arguments);
}

/** Create persistent plugin storage only on activation, never on discovery
 * or transcript restore. No model read/write permission is granted. */
export async function ensurePluginDataDirectory(skill:LoadedSkill):Promise<void>{
  const directory=skill.pluginCommand?.dataDirectory;
  if(!directory)return;
  const parent=dirname(directory),ocean=dirname(parent);
  for(const target of [ocean,parent,directory]){
    try{await mkdir(target,{mode:0o700});}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    const info=await lstat(target);
    if(!info.isDirectory()||info.isSymbolicLink()||realpathSync(target)!==target||
       (process.platform!=='win32'&&((info.mode&0o022)!==0||(process.getuid!==undefined&&info.uid!==process.getuid())))||
       (target!==ocean&&!privateDirectory(target)))throw Error('Unsafe plugin data directory');
  }
}
