import { it, expect } from 'vitest';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileEditTool } from '@ocean/local-tools/tools/local/file-edit.js';
import { Checkpoints } from '@ocean/local-tools/utils/checkpoints.js';
import { createFileEditTool, createFilePatchTool } from '@ocean/local-tools/tools/core-tools.js';
import { specializedToolResult, detailedToolText } from '../../ui/conversation/ToolCallDisplay.js';

it('tracks legacy and Agent edits together and protects subsequent edits during rollback', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ocean-legacy-checkpoint-'));
  const ctx = { cwd, userId: 'u', sessionId: 's', toolCallId: 'rpc-call' };
  try {
    await writeFile(join(cwd, 'a.txt'), 'before');
    expect((await new FileEditTool(cwd).execute({ path: 'a.txt', oldString: 'before', newString: 'rpc' }, ctx)).success).toBe(true);
    const checkpoints = new Checkpoints(ctx);
    const records = await checkpoints.list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ toolCallId: 'rpc-call', files: [{ beforeHash: expect.stringMatching(/^[a-f0-9]{64}$/) }] });
    const edited = await createFileEditTool().execute({ path: 'a.txt', old_string: 'rpc', new_string: 'agent' }, ctx);
    await expect(checkpoints.rollback(records[0].id)).rejects.toThrow('conflict');
    await checkpoints.rollback(edited.data.checkpointId);
    await checkpoints.rollback(records[0].id);
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('before');
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

it('records the actual edit and patch diff after the checkpoint succeeds, including literal dollar replacements', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ocean-structured-checkpoint-'));
  const ctx = { cwd, userId: 'u', sessionId: 's', toolCallId: 'edit-call' };
  try {
    const before = 'header\nold\nfooter\n';
    await writeFile(join(cwd,'a.txt'),before);
    const args = {path:'a.txt',old_string:'old',new_string:'$&'};
    const edit = await createFileEditTool().execute(args,ctx);
    expect(edit.error).toBeUndefined();
    expect(await readFile(join(cwd,'a.txt'),'utf8')).toBe('header\n$&\nfooter\n');
    expect(edit.ui?.props.structuredDiff).toMatchObject({status:'ready',added:1,removed:1,rows:expect.arrayContaining([{kind:'deletion',oldLine:2,text:'old'},{kind:'addition',newLine:2,text:'$&'}])});
    const call = {id:'edit-call',name:'file_edit',args};
    expect(specializedToolResult(call,edit)?.some(row=>row.text.includes('+ $&'))).toBe(true);
    expect(detailedToolText(call,{id:call.id,name:call.name,result:edit})).toContain('+ $&');
    const patch = await createFilePatchTool().execute({path:'a.txt',edits:[{old_string:'header',new_string:'top'},{old_string:'footer',new_string:'bottom'}]}, {...ctx,toolCallId:'patch-call'});
    expect(patch.error).toBeUndefined();
    expect(patch.ui?.props.structuredDiff).toMatchObject({status:'ready',added:2,removed:2});
    expect(await readFile(join(cwd,'a.txt'),'utf8')).toBe('top\n$&\nbottom\n');
    await new Checkpoints(ctx).rollback(patch.data.checkpointId);
    await new Checkpoints(ctx).rollback(edit.data.checkpointId);
    expect(await readFile(join(cwd,'a.txt'),'utf8')).toBe(before);
  } finally { await rm(cwd,{recursive:true,force:true}); }
});
