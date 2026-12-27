import { describe, expect, it } from 'vitest';
import { sensitiveMemoryReason } from './sensitive-memory.js';

describe('sensitiveMemoryReason (A5 敏感类不存)', () => {
  it('allows ordinary preferences and facts', () => {
    expect(sensitiveMemoryReason('用户偏好中文回答，住在南京')).toBeUndefined();
    expect(sensitiveMemoryReason('Ocean uses pnpm and Turborepo')).toBeUndefined();
    expect(sensitiveMemoryReason('会议改到 2026-12-25 14:00')).toBeUndefined();
    // Long non-card number (fails Luhn) is not refused.
    expect(sensitiveMemoryReason('订单号 1234567890123456')).toBeUndefined();
  });

  it('refuses credential assignments in English and Chinese', () => {
    expect(sensitiveMemoryReason('password: hunter2')).toBe('credential assignment');
    expect(sensitiveMemoryReason('api_key = abcdef123456')).toBe('credential assignment');
    expect(sensitiveMemoryReason('数据库密码：s3cret-value')).toBe('credential assignment');
  });

  it('refuses keys, tokens and private key material', () => {
    expect(sensitiveMemoryReason('key is sk-1234567890abcdefghijklmnopqrstuv')).toBe('provider API key');
    expect(sensitiveMemoryReason('Authorization: Bearer abcdefghijklmnop1234')).toBe('bearer token');
    expect(sensitiveMemoryReason('authorization: bearer abcdefghijklmnop1234')).toBe('bearer token');
    expect(sensitiveMemoryReason('-----BEGIN RSA PRIVATE KEY-----')).toBe('private key material');
    expect(sensitiveMemoryReason('-----begin rsa private key-----')).toBe('private key material');
  });

  it('refuses sensitive personal topics attributed to the user', () => {
    expect(sensitiveMemoryReason('用户患有糖尿病')).toBe('sensitive personal topic');
    expect(sensitiveMemoryReason('用户信仰佛教')).toBe('sensitive personal topic');
    expect(sensitiveMemoryReason('用户投票给某党候选人')).toBe('sensitive personal topic');
    expect(sensitiveMemoryReason('the user was diagnosed with depression')).toBe('sensitive personal topic');
    expect(sensitiveMemoryReason('I have depression')).toBe('sensitive personal topic');
    // Ordinary English with has/have is not a sensitive topic.
    expect(sensitiveMemoryReason('I have a meeting tomorrow')).toBeUndefined();
    expect(sensitiveMemoryReason('The user has a project deadline')).toBeUndefined();
    // Project/topic facts about the same domains still save.
    expect(sensitiveMemoryReason('Ocean 是健康管理应用，用户研究宗教史')).toBeUndefined();
    expect(sensitiveMemoryReason('用户得了最佳新人奖')).toBeUndefined();
  });

  it('refuses identity numbers, card numbers and verification codes', () => {
    expect(sensitiveMemoryReason('身份证 110101199001011234')).toBe('identity document number');
    expect(sensitiveMemoryReason('card 4242 4242 4242 4242')).toBe('payment card number');
    expect(sensitiveMemoryReason('验证码 123456')).toBe('verification code');
  });
});
