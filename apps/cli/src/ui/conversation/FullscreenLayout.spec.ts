import { describe, expect, it } from 'vitest';
import { countUnseenAssistantTurns, computeUnseenDivider } from './FullscreenLayout.js';
import type { RenderableMessage } from './VirtualMessageList.js';

const row = (uuid:string, type:'assistant'|'user', text?:string):RenderableMessage => ({
  uuid, type, searchText:text ?? '', key:Number(uuid), blocks:text === undefined ? [] : [{kind:'text',text}],
});
describe('fullscreen unseen divider', () => {
  it('counts visible assistant turns, not tool-only rows', () => {
    const messages=[row('0','user'),row('1','assistant'),row('2','assistant','first'),row('3','assistant','continued'),row('4','user'),row('5','assistant','second')];
    expect(countUnseenAssistantTurns(messages,1)).toBe(2);
    expect(computeUnseenDivider(messages,1)).toEqual({firstUnseenUuid:'1',count:2});
  });
  it('floors pending tool-only output at one, and clears an absent anchor', () => {
    const messages=[row('0','assistant')];
    expect(computeUnseenDivider(messages,0)).toEqual({firstUnseenUuid:'0',count:1});
    expect(computeUnseenDivider(messages,1)).toBeUndefined();
    expect(computeUnseenDivider(messages,null)).toBeUndefined();
  });
});
