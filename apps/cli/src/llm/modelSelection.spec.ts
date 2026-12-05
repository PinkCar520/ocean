import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createModelRouter } from './model-router.js';
import { preferencePath } from './modelSelection.js';

describe('interactive model preferences', () => {
  it('persists selection, honors explicit startup override and resets to configured default', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-model-'));
    try {
      const file = preferencePath('user', home);
      const config = { defaultAiProvider: 'local' as const, localModel: 'alpha,beta', deepseekModel: 'deepseek-chat' };
      const router = createModelRouter(config, { preferenceFile: file });
      router.selectModel('beta');
      expect(router.getSelection().model).toBe('beta');
      expect(() => router.selectModel('missing')).toThrow('Model not found');
      expect(router.getSelection().model).toBe('beta');
      const restored = createModelRouter(config, { preferenceFile: file });
      expect(restored.getSelection().model).toBe('beta');
      expect(createModelRouter(config, { preferenceFile: file, initialModel: 'alpha' }).getSelection().model).toBe('alpha');
      restored.selectModel('deepseek-chat', 'high');
      expect(createModelRouter(config, { preferenceFile: file }).getEffort('deepseek-chat')).toBe('high');
      expect(restored.getEffort('alpha')).toBeUndefined();
      restored.selectModel(null);
      expect(createModelRouter(config, { preferenceFile: file }).getSelection().model).toBeNull();
      expect(createModelRouter(config, { preferenceFile: preferencePath('other', home) }).getSelection().model).toBeNull();
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });
});
