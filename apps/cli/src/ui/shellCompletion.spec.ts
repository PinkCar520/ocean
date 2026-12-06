import { expect,it } from 'vitest';
import { explicitShellCommand,shellTarget,shellCompletionValue,shellHistoryMatch } from './shellCompletion.js';
it('completes shell token at cursor and quotes paths without evaluating them',()=>{
  expect(explicitShellCommand('!echo @file')).toBe('echo @file');
  expect(explicitShellCommand('ordinary !echo')).toBeUndefined();
  const input='!cat src/sp and';
  const target=shellTarget(input,'!cat src/sp'.length)!;
  expect(target.kind).toBe('file');
  expect(shellCompletionValue(input,target,'src/space file.ts')).toEqual({value:"!cat 'src/space file.ts' and",offset:"!cat 'src/space file.ts'".length});
  expect(shellTarget('!git status | gr')?.kind).toBe('command');
  expect(shellTarget('!echo $PA')?.kind).toBe('variable');
  expect(shellHistoryMatch('!git ',['hello','!git status','!git diff'])).toBe('!git status');
});
