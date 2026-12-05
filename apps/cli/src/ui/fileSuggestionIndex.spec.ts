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
