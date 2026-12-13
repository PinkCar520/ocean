import { mkdtempSync,mkdirSync,rmSync,readdirSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect,it,vi } from 'vitest';

it('restores a selected mode and planning restriction from private storage without restoring grants',async()=>{
  const root=mkdtempSync(join(tmpdir(),'ocean-selection-')),workspace=join(root,'work'),store=join(root,'sessions');
  try {
    mkdirSync(workspace);mkdirSync(store,{mode:0o700});
    let context=await import('./sessionContext.js');
    context.bindSessionPermissionState(store,workspace,'s');
    context.updateSessionPermissionContext(workspace,'s',[{type:'setMode',mode:'auto',destination:'session'}]);
    context.transitionSessionPlanMode(workspace,'s','enter');
    context.updateSessionPermissionContext(workspace,'s',[{type:'addDirectories',directories:[root],destination:'session'}]);
    vi.resetModules();context=await import('./sessionContext.js');
    context.bindSessionPermissionState(store,workspace,'s');
    const recovered=context.readSessionPermissionContext(workspace,'s');
    expect(recovered.settings.mode).toBe('auto');
    expect(recovered.planning).toBe(true);
    expect(recovered.additionalWorkingDirectories.size).toBe(0);
    expect(context.readDurablePlanning(store,workspace,'s')).toBe(true);
    context.updateSessionPermissionContext(workspace,'s',[{type:'setMode',mode:'default',destination:'session'}]);
    expect(context.readDurablePlanning(store,workspace,'s')).toBe(true);
    context.transitionSessionPlanMode(workspace,'s','exit');
    expect(context.readDurablePlanning(store,workspace,'s')).toBe(false);
    const stateDir=join(store,'permission-state');
    const file=readdirSync(stateDir).find(name=>name.endsWith('.json'))!;
    writeFileSync(join(stateDir,file),'corrupt');
    expect(()=>context.readDurablePlanning(store,workspace,'s')).toThrow();
  } finally {rmSync(root,{recursive:true,force:true});}
});
