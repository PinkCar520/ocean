import { describe, expect, it } from 'vitest';
import { derivePermissionMode, parsePermissionMode } from './permission-mode';

describe('derivePermissionMode (#2)', () => {
  it('selection wins over the stamped session mode and the default', () => {
    expect(derivePermissionMode({
      selection: 'manual', conversationMode: 'auto', initialMode: 'auto',
    })).toBe('manual');
  });

  it('stamped session mode wins over the settings default', () => {
    expect(derivePermissionMode({
      conversationMode: 'manual', initialMode: 'auto',
    })).toBe('manual');
    expect(derivePermissionMode({
      selection: null, conversationMode: 'auto', initialMode: 'manual',
    })).toBe('auto');
  });

  it('unstamped session falls back to the settings default', () => {
    expect(derivePermissionMode({
      conversationMode: null, initialMode: 'manual',
    })).toBe('manual');
  });

  it('junk values are ignored tier by tier, final fallback is auto', () => {
    expect(derivePermissionMode({
      selection: 'plan', conversationMode: 'yolo', initialMode: 'manual',
    })).toBe('manual');
    expect(derivePermissionMode({})).toBe('auto');
    expect(parsePermissionMode('bypass')).toBe('bypass');
    expect(derivePermissionMode({ selection: 'bypass', conversationMode: 'manual' })).toBe('bypass');
  });
});
