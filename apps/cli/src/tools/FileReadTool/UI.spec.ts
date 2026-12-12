import { describe, it, expect } from 'vitest';
import { readPresentationOutput, getToolUseSummary, expandedReadPreview } from './UI.js';

describe('reference Read receipt presentation', () => {
  it('projects PDF pages without showing image payloads', () => {
    expect(readPresentationOutput({data:{kind:'pdf_pages',firstPage:3,lastPage:5,parts:[{base64:'SECRET'}]}})).toEqual({type:'parts',file:{count:3}});
    expect(readPresentationOutput({data:{kind:'pdf_pages',firstPage:5,lastPage:3}})).toBeUndefined();
  });
  it('uses actual line, cell and original image counts', () => {
    expect(readPresentationOutput({data:{linesRead:1,truncated:true}})).toEqual({type:'text',file:{numLines:1,truncated:true}});
    expect(readPresentationOutput({data:{kind:'notebook',cellCount:0}})).toEqual({type:'notebook',file:{cellCount:0}});
    expect(readPresentationOutput({data:{kind:'image',originalSize:1024,size:200}})).toEqual({type:'image',file:{originalSize:1024}});
    expect(readPresentationOutput({error:'denied',data:{linesRead:1}})).toBeUndefined();
    expect(readPresentationOutput({data:{arbitrary:'value'}})).toBeUndefined();
  });
  it('escapes terminal controls in paths', () => {
    expect(getToolUseSummary({path:'file\x1b[31m.txt'})).toBe('file\\x1b[31m.txt');
  });
});

it('shows confirmed text only in expanded mode, with terminal escaping and a bounded preview', () => {
  const receipt = {data:{linesRead:1,content:'FIRST_BODY\x1b[31m'}};
  expect(expandedReadPreview(receipt,false)).toBeUndefined();
  expect(expandedReadPreview(receipt,true)).toBe('FIRST_BODY\\x1b[31m');
  expect(expandedReadPreview({data:{linesRead:1,content:'x'.repeat(3000)}},true)).toBe('x'.repeat(2000)+'…');
  expect(expandedReadPreview({error:'denied',data:{linesRead:1,content:'PRIVATE'}},true)).toBeUndefined();
  expect(expandedReadPreview({data:{kind:'image',size:10,content:'BASE64'}},true)).toBeUndefined();
});
