import { describe, expect, it, vi } from 'vitest';
import * as projectContext from '@ocean/local-tools/utils/project-context.js';
import { mkdtemp, writeFile, realpath, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileReadTool, registerFileReadListener } from '@ocean/local-tools/tools/FileReadTool/FileReadTool.js';
import { createReadFileStateScope } from '@ocean/local-tools/utils/fileStateScope.js';

describe('dedicated FileReadTool execution', () => {
  it('calls reference-style listeners with selected content and records the actual range', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(),'ocean-read-main-')));
    const events: [string,string][] = [];
    const scope = createReadFileStateScope();
    const context = { cwd: dir, userId: 'user', sessionId: 'session' };
    const unsubscribe = registerFileReadListener((file, content) => events.push([file,content]));
    try {
      const file = join(dir,'sample.txt');
      await writeFile(file,'one\ntwo\nthree');
      const tool = createFileReadTool(undefined,false,scope);
      expect(await tool.execute({path:file,offset:1,limit:1},context)).toMatchObject({data:{content:'two',linesRead:1,totalLines:3,offset:1,truncated:true}});
      expect(events).toEqual([[file,'two']]);
      expect(scope(context).get(file)).toMatchObject({content:'two',offset:1,limit:1,isPartialView:true});
    } finally { unsubscribe(); await rm(dir,{recursive:true,force:true}); }
  });
  it('adds the reference freshness warning only to the Host-identified project memory', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(),'ocean-read-memory-')));
    const file = join(dir,'notes.json');
    const identity = vi.spyOn(projectContext, 'projectMemoryFilePath').mockReturnValue(file);
    try {
      await writeFile(file,'[]');
      const old = new Date(Date.now() - 4 * 86_400_000);
      await utimes(file,old,old);
      const context = {cwd:dir,userId:'user',sessionId:'session'};
      const tool = createFileReadTool();
      const result = await tool.execute({path:file},context);
      expect(result.data).toMatchObject({content:'[]',memoryFreshness:expect.stringContaining('4 days old')});
      expect(JSON.stringify(tool.toModelOutput({output:result}))).toContain('Verify against current code');
      identity.mockReturnValue(join(dir,'different','notes.json'));
      const ordinary = await tool.execute({path:file},context);
      expect(ordinary.data).not.toHaveProperty('memoryFreshness');
    } finally { identity.mockRestore(); await rm(dir,{recursive:true,force:true}); }
  });
  it('blocks special device paths without opening them',async()=>{
    const result = await createFileReadTool().execute({path:'/dev/zero'},{cwd:process.cwd(),userId:'user',sessionId:'session'});
    expect(result.error).toContain('Device file');
  });
});
