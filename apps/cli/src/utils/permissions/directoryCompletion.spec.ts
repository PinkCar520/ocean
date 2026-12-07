import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, it } from 'vitest';
import { getDirectoryCompletions, validateNewWorkspaceDirectory, clearDirectoryCache } from './directoryCompletion.js';
it('completes directories only, handles spaces and rejects redundant workspace grants', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-dir-'));
  try {
    const workspace = path.join(root, 'work');
    await mkdir(workspace);
    await mkdir(path.join(root, 'external dir'));
    await mkdir(path.join(workspace, 'child'));
    await mkdir(path.join(root, '.hidden'));
    await writeFile(path.join(root, 'external-file'), '');
    const matches = await getDirectoryCompletions('../ext', workspace);
    expect(matches.map(m => m.name)).toEqual(['external dir' + path.sep]);
    expect(await getDirectoryCompletions('../.h', workspace)).toEqual([]);
    expect(validateNewWorkspaceDirectory('../external dir', workspace, [])).toContain('external dir');
    expect(() => validateNewWorkspaceDirectory('child', workspace, [])).toThrow('already accessible');
    expect(() => validateNewWorkspaceDirectory('../external-file', workspace, [])).toThrow();
  } finally { clearDirectoryCache(); await rm(root, { recursive: true, force: true }); }
});


it('does not publish cancelled directory traversals',async()=>{
  const controller=new AbortController();
  controller.abort();
  await expect(getDirectoryCompletions('',process.cwd(),os.homedir(),controller.signal)).rejects.toThrow();
});
