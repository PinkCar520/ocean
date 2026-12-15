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
    expect(() => controller.saveSettings({ planning: 'yes' } as never, root)).toThrow(/planning/);
    expect(controller.getMode(root).mode).toBe('manual');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
