import { expect, it } from 'vitest';
import { extractReferenceToken, findMidInputSlashCommand, replaceCompletionToken } from './typeaheadTokens.js';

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
