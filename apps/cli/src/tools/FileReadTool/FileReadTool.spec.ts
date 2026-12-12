import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileReadTool, registerFileReadListener } from './FileReadTool.js';
import { createReadFileStateScope } from '../../utils/fileStateScope.js';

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
  it('blocks special device paths without opening them',async()=>{
    const result = await createFileReadTool().execute({path:'/dev/zero'},{cwd:process.cwd(),userId:'user',sessionId:'session'});
    expect(result.error).toContain('Device file');
  });
});
