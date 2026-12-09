import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PromptHistory } from './history.js';
import { searchPrompts } from './hooks/useHistorySearch.js';
import { verticalOffset } from './ui/composer/MessageInput.js';

describe('prompt history', () => {
  it('persists independent user/project histories and prioritizes the current session', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-history-'));
    try {
      const a = new PromptHistory('alice', home, home);
      a.append('first\n中文', 's1');
      a.append('/model', 's1');
      a.append('other session', 's2');
      new PromptHistory('alice', path.join(home, 'elsewhere'), home).append('foreign project', 's1');
      new PromptHistory('bob', home, home).append('foreign owner', 's1');
      const restored = new PromptHistory('alice', home, home);
      expect(restored.forSession('s1')).toEqual(['/model', 'first\n中文', 'other session']);
      expect(restored.recent().map(e => e.display)).toEqual(['other session', '/model', 'first\n中文']);
      expect(searchPrompts(restored.forSession('s1'), 'MODEL')).toEqual(['/model']);
      expect(searchPrompts(['model settings', 'mse', 'other'], 'mse')).toEqual(['mse', 'model settings']);
      expect(restored.forSession('s1', ['legacy', '/model'])).toEqual(['/model', 'first\n中文', 'legacy', 'other session']);
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });
  it('limits results, tolerates malformed records and reads across chunks', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-history-'));
    try {
      const h = new PromptHistory('u', home, home);
      for (let i = 0; i < 115; i++) h.append(String(i) + '中文'.repeat(400), 's');
      fs.appendFileSync(h.file, '{malformed}\n');
      const entries = h.recent();
      expect(entries).toHaveLength(100);
      expect(entries[0].display).toContain('114中文');
      expect(entries[99].display).toContain('15中文');
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });
  it('moves within explicit lines before falling through to history', () => {
    expect(verticalOffset('abc\ndef', 6, 80, -1)).toBe(2);
    expect(verticalOffset('abc\ndef', 2, 80, 1)).toBe(6);
    expect(verticalOffset('abc\ndef', 2, 80, -1)).toBeUndefined();
    expect(verticalOffset('abc\ndef', 5, 80, 1)).toBeUndefined();
    expect(verticalOffset('my draft', 4, 80, -1)).toBeUndefined();
    expect(verticalOffset('/mcp', 0, 80, 1)).toBeUndefined();
    expect(verticalOffset('中文\nabc', 2, 80, 1)).toBe(6);
    expect(verticalOffset('ab cd ef', 7, 5, -1)).toBeDefined();
  });
});
