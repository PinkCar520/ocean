import { constants,lstatSync,mkdirSync,openSync,closeSync,fstatSync,readSync,realpathSync,unlinkSync } from 'node:fs';
import * as path from 'node:path';
import { privateDirectory,privateFile,storageRoot,internalDigest } from './internalStorage.js';
import { acquireProcessLock, atomicWriteFile } from '../filesystem/file-system.js';

const MAX_PLAN_BYTES=16000;
export type PlanReview={path:string;content:string;digest:string};

/** Reference plans.ts: stable session-owned plan identity, distinct from
 * task tracking. Bind it to private SessionStore storage, not model paths. */
export class PlanFile {
  readonly path:string;
  private readonly directory:string;
  private readonly directoryIdentity:{dev:number;ino:number};
  constructor(rootDir:string,id:string,workspace:string,generation?:string){
    const root=storageRoot(rootDir);
    const directory=path.join(root,'plans');
    try{mkdirSync(directory,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    if(!privateDirectory(directory))throw new Error('Unsafe private plan directory.');
    const info=lstatSync(directory);
    this.directory=directory;this.directoryIdentity={dev:info.dev,ino:info.ino};
    const identity = generation === undefined ? [realpathSync(workspace),id] : [realpathSync(workspace),id,generation];
    this.path=path.join(directory,internalDigest(JSON.stringify(identity))+'.md');
  }
  verify():void{
    if(!privateDirectory(this.directory))throw new Error('Plan directory is no longer private.');
    const info=lstatSync(this.directory);
    if(info.dev!==this.directoryIdentity.dev||info.ino!==this.directoryIdentity.ino)throw new Error('Plan directory identity changed.');
    try{lstatSync(this.path);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
    if(!privateFile(this.path,MAX_PLAN_BYTES))throw new Error('Unsafe or oversized plan file.');
  }
  read():PlanReview|undefined{
    this.verify();
    let fd:number;
    try{fd=openSync(this.path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}
    try{
      const stat=fstatSync(fd),entry=lstatSync(this.path);
      if(!stat.isFile()||stat.nlink!==1||stat.size>MAX_PLAN_BYTES||stat.dev!==entry.dev||stat.ino!==entry.ino||
        (process.platform!=='win32'&&((stat.mode&0o077)!==0||(process.getuid&&stat.uid!==process.getuid()))))throw new Error('Unsafe plan file identity.');
      const bytes=Buffer.alloc(MAX_PLAN_BYTES+1);
      let count=0;
      while(count<bytes.length){const n=readSync(fd,bytes,count,bytes.length-count,null);if(!n)break;count+=n;}
      const after=fstatSync(fd);
      if(count>MAX_PLAN_BYTES||count!==stat.size||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw new Error('Plan changed during read.');
      this.verify();
      const current=lstatSync(this.path);
      if(current.dev!==stat.dev||current.ino!==stat.ino||current.mtimeMs!==stat.mtimeMs)throw new Error('Plan identity changed during read.');
      const content=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,count));
      if(content.includes('\0'))throw new Error('Plan must be UTF-8 text.');
      return {path:this.path,content,digest:internalDigest(content)};
    }finally{closeSync(fd);}
  }
  /** SessionStore rollback only: discard an exact, unpublished fork copy.
   * Never exposed through model tools or used to clear a published plan. */
  async discardUnpublished(expectedDigest:string):Promise<void>{
    this.verify();
    const release=await acquireProcessLock(this.path+'.lock');
    try{
      if(this.read()?.digest!==expectedDigest)throw new Error('Unpublished plan changed before rollback.');
      unlinkSync(this.path);
    }finally{await release();}
  }
  async write(content:string,expectedDigest:string|undefined,authorize:()=>void):Promise<PlanReview>{
    if(typeof content!=='string'||content.includes('\0')||Buffer.byteLength(content)>MAX_PLAN_BYTES)throw new Error('Plan must be UTF-8 text of at most 16000 bytes.');
    const verify=()=>{authorize();if(this.read()?.digest!==expectedDigest)throw new Error('Plan changed before write.');};
    // Atomic replacement alone cannot serialize two existing-file writers.
    // Reuse the native private-storage ownership lock; hold it through readback.
    verify();
    const release=await acquireProcessLock(this.path+'.lock');
    try{
      verify();
      await atomicWriteFile(this.path,content,{defaultMode:0o600,beforeCommit:async()=>verify()});
      const result=this.read();
      if(!result||result.digest!==internalDigest(content))throw new Error('Plan write could not be verified.');
      return result;
    }finally{await release();}
  }
}
