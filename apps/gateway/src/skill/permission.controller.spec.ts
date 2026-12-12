import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionController } from './permission.controller';
import { PermissionService } from './permission.service';

it('returns the effective selection and refuses to overwrite a read-only workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-mode-'));
  try {
    const controller = new PermissionController(new PermissionService());
    expect(controller.saveSettings({ mode: 'acceptEdits' }, root).effectiveMode).toBe('acceptEdits');
    expect(controller.saveSettings({ mode: 'default' }, root).effectiveMode).toBe('default');
    controller.saveSettings({ mode: 'plan' }, root);
    expect(() => controller.saveSettings({ mode: 'acceptEdits' }, root)).toThrow(/read-only/);
    expect(controller.getMode(root).mode).toBe('plan');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
