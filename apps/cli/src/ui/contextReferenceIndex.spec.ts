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
