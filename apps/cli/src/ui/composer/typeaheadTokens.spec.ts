import { expect, it } from 'vitest';
import { extractReferenceToken, findMidInputSlashCommand, replaceCompletionToken, extendReferencePrefix, commandArgumentTarget } from './typeaheadTokens.js';

it('recognizes Unicode paths and keeps suffixes outside the selected token', () => {
  const input = 'read @目录/旧.txt then continue';
  const token = extractReferenceToken(input, 'read @目录/'.length)!;
  expect(token).toMatchObject({token:'@目录/旧.txt', query:'目录/', startPos:5});
  expect(replaceCompletionToken(input, token, '@目录/新.txt')).toEqual({
    value:'read @目录/新.txt then continue', cursorOffset:'read @目录/新.txt '.length,
  });
});

it('completes a mid-input slash token as text rather than a standalone command', () => {
  const input = 'try /modex tomorrow';
  const token = findMidInputSlashCommand(input, 'try /mod'.length)!;
  expect(token).toEqual({token:'/modex', startPos:4, partialCommand:'mod'});
  expect(replaceCompletionToken(input, token, '/model')).toEqual({
    value:'try /model tomorrow', cursorOffset:'try /model '.length,
  });
  expect(findMidInputSlashCommand('/model', 4)).toBeUndefined();
});


it('extends a shared path prefix while preserving suffix and quotes',()=>{
  expect(extendReferencePrefix('read @sr then','read @sr'.length,['src/a.ts','src/b.ts'])).toEqual({
    value:'read @src/ then',cursorOffset:'read @src/'.length
  });
  expect(extendReferencePrefix('read @"space d" then','read @"space d'.length,['space dir/a','space dir/b'])).toEqual({
    value:'read @"space dir/" then',cursorOffset:'read @"space dir/'.length
  });
  expect(extendReferencePrefix('@ra',3,['src/a','src/b'])).toBeUndefined();
});
it('recognizes argument completion only in standalone commands',()=>{
  expect(commandArgumentTarget('/resume fix')).toEqual({command:'/resume',query:'fix'});
  expect(commandArgumentTarget('/add-dir src/')).toEqual({command:'/add-dir',query:'src/'});
  expect(commandArgumentTarget('/add-dir src/ ')).toBeUndefined();
  expect(commandArgumentTarget('explain /resume fix')).toBeUndefined();
  expect(commandArgumentTarget('/resume fix',8)).toBeUndefined();
});
