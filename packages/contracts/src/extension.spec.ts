import { describe, expect, it } from 'vitest';
import {
  deriveExtensionUserState, extensionEntitySchema, extensionFormsOf, toolsForAccessTier,
} from './extension.js';

const base = {
  key: 'example.docs',
  name: { 'zh-CN': '文档', en: 'Docs' },
  summary: { 'zh-CN': '查文档', en: 'Search docs' },
  publisher: 'Example',
  purpose: { 'zh-CN': '理解文档', en: 'Understand documents' },
  version: '1.0.0',
  updatedAt: '2027-01-02T00:00:00.000Z',
};

describe('unified extension entity', () => {
  it('one entity carries multiple forms without splitting', () => {
    const entity = extensionEntitySchema.parse({
      ...base,
      forms: {
        instruction: { content: 'Use the docs tools.' },
        protocol: {
          transport: 'streamable-http',
          endpoint: 'https://example.com/mcp',
          tools: [
            { name: 'search', access: 'read' },
            { name: 'edit', access: 'write' },
            { name: 'send', access: 'action' },
            { name: 'wipe', access: 'action' },
          ],
          approval: { deniedTools: ['wipe'] },
        },
        connection: {
          accountLabel: { 'zh-CN': '示例账号', en: 'Example account' },
          authMethods: ['oauth-discovery'],
          accessTiers: ['read', 'write'],
        },
      },
    });
    expect(extensionFormsOf(entity)).toEqual(['instruction', 'protocol', 'connection']);
    expect(toolsForAccessTier(entity, 'read')).toEqual(['search']);
    expect(toolsForAccessTier(entity, 'write')).toEqual(['search', 'edit']);
    expect(toolsForAccessTier(entity, 'action')).toEqual(['search', 'edit', 'send']);
  });

  it('rejects an entity with no form and remote protocol without endpoint', () => {
    expect(() => extensionEntitySchema.parse({ ...base, forms: {} })).toThrow();
    expect(() => extensionEntitySchema.parse({
      ...base, forms: { protocol: { transport: 'sse' } },
    })).toThrow();
  });

  it('derives one user state for every surface', () => {
    const connected = extensionEntitySchema.parse({
      ...base,
      forms: {
        connection: {
          accountLabel: { 'zh-CN': '账号', en: 'Account' },
          authMethods: ['token'],
          accessTiers: ['read'],
        },
      },
    });
    expect(deriveExtensionUserState({ entity: connected }).state)
      .toBe('pending_authorization');
    const grant = {
      extensionKey: connected.key, userId: 'u1', accessTier: 'read' as const,
      scopes: [], status: 'active' as const, grantedAt: '2027-01-02T00:00:00.000Z',
      expiresAt: '2027-01-03T00:00:00.000Z',
    };
    expect(deriveExtensionUserState({
      entity: connected, grant, now: new Date('2027-01-02T12:00:00.000Z'),
    }).state).toBe('authorized');
    expect(deriveExtensionUserState({
      entity: connected, grant, now: new Date('2027-01-04T00:00:00.000Z'),
    })).toEqual({ state: 'needs_attention', reason: 'authorization_expired' });
    expect(deriveExtensionUserState({
      entity: connected,
      grant: { ...grant, status: 'failed', failureReason: 'token_rejected' },
    })).toEqual({ state: 'needs_attention', reason: 'token_rejected' });

    const instructionOnly = extensionEntitySchema.parse({
      ...base, forms: { instruction: { content: 'Do it.' } },
    });
    expect(deriveExtensionUserState({ entity: instructionOnly }).state).toBe('unlockable');
  });
});
