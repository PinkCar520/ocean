import { expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { filterReferenceFiles } from './contextReferenceIndex.js';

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
