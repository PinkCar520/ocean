import { expect, it } from 'vitest';
import { FileSuggestionIndex } from './fileSuggestionIndex.js';

it('indexes parent paths once and searches a stable permitted snapshot', () => {
  const files = ['src/ui/app.ts','src/core/run.ts','README.md','bad\u001b.txt'];
  const index = new FileSuggestionIndex(files);
  expect(index.search('src/ui')).toEqual(['src/ui/','src/ui/app.ts']);
  expect(index.search('app')).toContain('src/ui/app.ts');
  expect(index.search('bad')).toEqual([]);
  files.push('fresh.txt');
  expect(index.search('fresh')).toEqual([]);
  expect(new FileSuggestionIndex(files).search('fresh')).toEqual(['fresh.txt']);
});


it('directly uses the reference Nucleo-style index and preserves directory markers',async()=>{
  const files=['src/ui/app.ts','src/core/run.ts','README.md','src/utils/FileIndex.ts','src/test/FileIndex.spec.ts'];
  const sync=new FileSuggestionIndex(files);
  expect(sync.search('')).toContain('src/');
  expect(sync.search('./')).toEqual(sync.search(''));
  expect(sync.search('FI')).toContain('src/utils/FileIndex.ts');
  const {index,queryable,done}=FileSuggestionIndex.progressive(files);
  await queryable;
  await done;
  expect(index.searchWithScores('fileindex')).toEqual(sync.searchWithScores('fileindex'));
  expect(index.search('fileindex')).toContain('src/utils/FileIndex.ts');
});
