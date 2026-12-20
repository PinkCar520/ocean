import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionController } from './permission.controller';
import { PermissionService } from './permission.service';

it('returns the effective selection, persists autoPolicies, and rejects legacy mode values', () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-mode-'));
  try {
    const controller = new PermissionController(new PermissionService());
    const saved = controller.saveSettings({ mode: 'auto', autoPolicies: { acceptEdits: true } }, root);
    expect(saved.effectiveMode).toBe('auto');
    expect(saved.settings.autoPolicies).toEqual({ acceptEdits: true });
    expect(controller.getMode(root)).toEqual({ mode: 'auto', autoPolicies: { acceptEdits: true } });
    expect(controller.saveSettings({ mode: 'manual' }, root).effectiveMode).toBe('manual');
    for (const mode of ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions', 'unknown-value']) {
      expect(() => controller.saveSettings({ mode } as never, root)).toThrow(/Invalid permission mode/);
    }
    expect(() => controller.saveSettings({ autoPolicies: { acceptEdits: 'yes' } } as never, root))
      .toThrow(/autoPolicies/);
    expect(() => controller.saveSettings({ autoPolicies: { bypass: true } } as never, root))
      .toThrow(/autoPolicies/);
    expect(() => controller.saveSettings({ planning: 'yes' } as never, root)).toThrow(/planning/);
    expect(controller.getMode(root).mode).toBe('manual');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('without workspacePath saves to the user layer ~/.ocean and round-trips via getMode (#2)', () => {
  const { readFileSync } = require('node:fs');
  const home = mkdtempSync(join(tmpdir(), 'ocean-user-home-'));
  try {
    const controller = new PermissionController(new PermissionService(home));
    const saved = controller.saveSettings({ mode: 'manual' });
    const expectedPath = join(home, '.ocean', 'settings.json');
    expect(saved.path).toBe(expectedPath);
    expect(readFileSync(expectedPath, 'utf8')).toContain('"manual"');
    expect(controller.getMode()).toEqual({ mode: 'manual', autoPolicies: undefined });
    controller.saveSettings({ mode: 'auto' });
    expect(controller.getMode().mode).toBe('auto');
    expect(controller.getSettings().mode).toBe('auto');
    controller.saveSettings({ mode: 'bypass' });
    expect(controller.getMode().mode).toBe('bypass');
    expect(controller.getSettings().mode).toBe('bypass');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
