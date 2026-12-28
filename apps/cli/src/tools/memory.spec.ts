import { describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryTool } from './memory.js';

function fixture(sensitiveTopicsEnabled: boolean) {
  const workspace = mkdtempSync(join(tmpdir(), 'ocean-memory-ws-'));
  const home = mkdtempSync(join(tmpdir(), 'ocean-memory-home-'));
  const tool = createMemoryTool({
    sensitiveTopicsEnabled: () => sensitiveTopicsEnabled,
    home,
  });
  const context = { cwd: workspace } as never;
  return {
    tool,
    context,
    cleanup: () => {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    },
  };
}

describe('project_memory sensitive-topic switch', () => {
  test('ordinary topic facts save unmarked; marked save refused while off', async () => {
    const { tool, context, cleanup } = fixture(false);
    try {
      for (const [key, text] of [
        ['founder', '用户是家族企业创始人'],
        ['party', '用户支持党建模块的开发'],
        ['meeting', 'I have a meeting tomorrow'],
      ] as const) {
        await expect(tool.execute(
          { action: 'save', key, text }, context,
        )).resolves.toMatchObject({ saved: true });
      }
      const refused: any = await tool.execute(
        { action: 'save', key: 'health', text: '用户患有糖尿病', sensitiveTopic: true },
        context,
      );
      expect(refused.saved).toBe(false);
      expect(refused.error).toContain('sensitive-topic memory is off');
      const listed: any = await tool.execute({ action: 'list' }, context);
      expect(listed.notes.map((note: any) => note.key)).not.toContain('health');
    } finally {
      cleanup();
    }
  });

  test('marked save stores with a visible notice while on; hard block still refuses', async () => {
    const { tool, context, cleanup } = fixture(true);
    try {
      const saved: any = await tool.execute(
        { action: 'save', key: 'health', text: '用户患有糖尿病', sensitiveTopic: true },
        context,
      );
      expect(saved).toMatchObject({ saved: true, sensitiveTopic: true });
      expect(saved.notice).toContain('sensitive-topic memory');
      for (const text of [
        '身份证 110101199001011234',
        'password: hunter2',
        'authorization: bearer abcdefghijklmnop1234',
      ]) {
        const refused: any = await tool.execute(
          { action: 'save', key: 'secret', text, sensitiveTopic: true },
          context,
        );
        expect(refused.saved).toBe(false);
        expect(refused.error).toContain('never saved to memory');
      }
    } finally {
      cleanup();
    }
  });
});
