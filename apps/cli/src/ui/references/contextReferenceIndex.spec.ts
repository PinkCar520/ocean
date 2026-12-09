import { expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { filterReferenceFiles, ReferenceGitIndexCache } from './contextReferenceIndex.js';

it('filters actual Git tracked and untracked entries without widening read permissions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-reference-index-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    git('init','-q');
    await writeFile(join(root,'.gitignore'),'ignored.txt\n');
    await mkdir(join(root,'src'));
    for (const name of ['tracked.txt','ignored.txt','public.txt','private.txt','src/nested.txt']) await writeFile(join(root,name),'fixture');
    git('add','tracked.txt');
    const stages: string[][] = [];
    expect((await filterReferenceFiles(root,['tracked.txt','public.txt','ignored.txt','src/nested.txt'],undefined,files=>stages.push(files))).sort()).toEqual(['public.txt','src/nested.txt','tracked.txt']);
    expect(stages).toEqual([['tracked.txt']]);
    expect(await filterReferenceFiles(join(root,'src'),['nested.txt'])).toEqual(['nested.txt']);
    await writeFile(join(root,'new.txt'),'fresh');
    expect(await filterReferenceFiles(root,['new.txt'])).toEqual(['new.txt']);
    await rm(join(root,'new.txt'));
    expect(await filterReferenceFiles(root,['new.txt'])).toEqual([]);
  } finally { await rm(root,{recursive:true,force:true}); }
});


it('reuses Git metadata within the refresh window but never reuses granted paths',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ocean-reference-cache-'));
  try{
    const git=(...args:string[])=>execFileSync('git',args,{cwd:root,stdio:'pipe'});
    git('init','-q');
    await writeFile(join(root,'tracked.txt'),'a');
    await writeFile(join(root,'secret.txt'),'b');
    git('add','tracked.txt');
    const cache=new ReferenceGitIndexCache();
    expect(await filterReferenceFiles(root,['tracked.txt','secret.txt'],undefined,undefined,cache)).toEqual(['tracked.txt','secret.txt']);
    expect(await filterReferenceFiles(root,['tracked.txt'],undefined,undefined,cache)).toEqual(['tracked.txt']);
    await writeFile(join(root,'new.txt'),'c');
    expect(await filterReferenceFiles(root,['new.txt'],undefined,undefined,cache)).toEqual([]);
    git('add','new.txt');
    expect(await filterReferenceFiles(root,['new.txt'],undefined,undefined,cache)).toEqual(['new.txt']);
    cache.clear();
    expect(await filterReferenceFiles(root,['secret.txt'],undefined,undefined,cache)).toEqual(['secret.txt']);
  }finally{await rm(root,{recursive:true,force:true});}
});


it('applies ripgrep ignore rules to tracked and untracked candidates even on cache hits',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ocean-reference-ignore-'));
  try{
    const git=(...args:string[])=>execFileSync('git',args,{cwd:root,stdio:'pipe'});
    git('init','-q');
    for(const name of ['tracked.log','untracked.log','keep.log','private.txt','public.txt'])await writeFile(join(root,name),'fixture');
    git('add','tracked.log');
    const cache=new ReferenceGitIndexCache();
    const files=['tracked.log','untracked.log','keep.log','public.txt'];
    let rules='*.log\n!keep.log';
    const read=async(file:string)=>file===join(await import('node:fs/promises').then(fs=>fs.realpath(root)),'.ignore')?rules:undefined;
    const stages:string[][]=[];
    expect(await filterReferenceFiles(root,files,undefined,items=>stages.push(items),cache,read)).toEqual(['keep.log','public.txt']);
    expect(stages).toEqual([[]]);
    rules='public.txt';
    expect(await filterReferenceFiles(root,files,undefined,undefined,cache,read)).toEqual(['tracked.log','untracked.log','keep.log']);
    expect(await filterReferenceFiles(root,['keep.log'],undefined,undefined,cache,read)).toEqual(['keep.log']);
  }finally{await rm(root,{recursive:true,force:true});}
});
