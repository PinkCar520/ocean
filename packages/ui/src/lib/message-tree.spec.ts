import { describe, expect, it } from 'vitest';
import { getActivePath, getBranchMetadata, getLatestDescendant, getSiblings } from './message-tree';
const nodes = [
  {id:'root',parentId:null,createdAt:1},
  {id:'a',parentId:'root',createdAt:2},
  {id:'b',parentId:'root',createdAt:3},
  {id:'a1',parentId:'a',createdAt:4},
  {id:'b1',parentId:'b',createdAt:5},
];
describe('chat message tree',()=>{
  it('preserves chronological sibling order and branch positions',()=>{
    expect(getSiblings(nodes,'root').map(n=>n.id)).toEqual(['a','b']);
    expect(getBranchMetadata([nodes[2]],nodes)).toEqual({totalBranches:{b:2},branchIndex:{b:1}});
    expect(nodes.map(n=>n.id)).toEqual(['root','a','b','a1','b1']);
  });
  it('selects explicit and latest paths and follows newest child',()=>{
    expect(getActivePath(nodes,'a1').map(n=>n.id)).toEqual(['root','a','a1']);
    expect(getActivePath(nodes,null).map(n=>n.id)).toEqual(['root','b','b1']);
    expect(getActivePath(nodes,'missing')).toEqual([]);
    expect(getLatestDescendant(nodes,'root')).toBe('b1');
  });
  it('does not hang on corrupt cyclic histories',()=>{
    const cycle=[{id:'a',parentId:'b'},{id:'b',parentId:'a'}];
    expect(getActivePath(cycle,'a')).toEqual([]);
    expect(getLatestDescendant(cycle,'a')).toBeNull();
  });
});
