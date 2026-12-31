import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DevServerManager } from './dev-server.js';
import { createPreviewTool } from './preview.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace(scripts: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'ocean-preview-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts }));
  return root;
}

const ctx = (cwd: string) => ({ cwd, userId: 'u', sessionId: 's' }) as never;

describe('preview tool (docs/specs/preview-tool-and-prompts.md)', () => {
  it('status detects servers without starting anything', async () => {
    const root = workspace({ dev: 'vite --port 5199' });
    const tool = createPreviewTool(new DevServerManager());
    const result = await tool.execute({ action: 'status' }, ctx(root));
    expect(result.error).toBeUndefined();
    expect(result.data.script).toBe('dev');
    expect(result.data.running).toBeNull();
    expect(result.data.url).toBeNull();
    expect(result.data.detected.map((item: { script: string }) => item.script))
      .toContain('dev');
  });

  it('start owns the process, returns its URL, stop ends it', async () => {
    const root = workspace({ dev: 'node server.cjs' });
    writeFileSync(join(root, 'server.cjs'),
      "require('http').createServer((q,s)=>s.end('ok'))"
      + ".listen(0,'127.0.0.1',function(){"
      + "console.log('http://localhost:'+this.address().port)});");
    const manager = new DevServerManager();
    const tool = createPreviewTool(manager);
    const started = await tool.execute({ action: 'start' }, ctx(root));
    expect(started.error).toBeUndefined();
    expect(started.data.url).toMatch(/^http:\/\/localhost:\d+$/);
    expect(started.data.running.pid).toBeGreaterThan(0);
    // Same manager state the server menu reads.
    const info = await manager.info(root);
    expect(info.running?.pid).toBe(started.data.running.pid);
    const stopped = await tool.execute({ action: 'stop' }, ctx(root));
    expect(stopped.data.running).toBeNull();
  });

  it('start failure returns the reason instead of pretending', async () => {
    const root = workspace({});
    const tool = createPreviewTool(new DevServerManager());
    const result = await tool.execute({ action: 'start' }, ctx(root));
    expect(result.error).toMatch(/No dev\/start\/preview script/);
  });
});
