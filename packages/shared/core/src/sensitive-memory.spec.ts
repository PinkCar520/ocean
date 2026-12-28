import { describe, expect, it } from 'vitest';
import {
  hardBlockedMemoryReason,
  memorySensitiveTopicGuidance,
} from './sensitive-memory.js';

describe('hardBlockedMemoryReason (敏感主题开关：硬拦底线)', () => {
  it('allows ordinary preferences and facts', () => {
    expect(hardBlockedMemoryReason('用户偏好中文回答，住在南京')).toBeUndefined();
    expect(hardBlockedMemoryReason('Ocean uses pnpm and Turborepo')).toBeUndefined();
    expect(hardBlockedMemoryReason('会议改到 2026-12-25 14:00')).toBeUndefined();
    // Long non-card number (fails Luhn) is not refused.
    expect(hardBlockedMemoryReason('订单号 1234567890123456')).toBeUndefined();
  });

  it('no topic wordlist: sensitive-topic judgment is the model’s, not regex', () => {
    // The three dogfooding false positives / ordinary-topic facts save;
    // the switch gate applies only to model-marked saves at the tool layer.
    expect(hardBlockedMemoryReason('用户是家族企业创始人')).toBeUndefined();
    expect(hardBlockedMemoryReason('用户支持党建模块的开发')).toBeUndefined();
    expect(hardBlockedMemoryReason('I have a meeting tomorrow')).toBeUndefined();
    expect(hardBlockedMemoryReason('用户患有糖尿病')).toBeUndefined();
    expect(hardBlockedMemoryReason('用户信仰佛教')).toBeUndefined();
    expect(hardBlockedMemoryReason('the user was diagnosed with depression')).toBeUndefined();
    expect(hardBlockedMemoryReason('Ocean 是健康管理应用，用户研究宗教史')).toBeUndefined();
    expect(hardBlockedMemoryReason('护照在抽屉里')).toBeUndefined();
  });

  it('refuses credential assignments in English and Chinese', () => {
    expect(hardBlockedMemoryReason('password: hunter2')).toBe('credential assignment');
    expect(hardBlockedMemoryReason('api_key = abcdef123456')).toBe('credential assignment');
    expect(hardBlockedMemoryReason('数据库密码：s3cret-value')).toBe('credential assignment');
  });

  it('refuses keys, tokens and private key material, case-insensitively', () => {
    expect(hardBlockedMemoryReason('key is sk-1234567890abcdefghijklmnopqrstuv')).toBe('provider API key');
    expect(hardBlockedMemoryReason('Authorization: Bearer abcdefghijklmnop1234')).toBe('bearer token');
    expect(hardBlockedMemoryReason('authorization: bearer abcdefghijklmnop1234')).toBe('bearer token');
    expect(hardBlockedMemoryReason('-----BEGIN RSA PRIVATE KEY-----')).toBe('private key material');
    expect(hardBlockedMemoryReason('-----begin rsa private key-----')).toBe('private key material');
  });

  it('refuses government ID numbers, card numbers and verification codes', () => {
    expect(hardBlockedMemoryReason('身份证 110101199001011234')).toBe('identity document number');
    expect(hardBlockedMemoryReason('护照号 E12345678')).toBe('identity document number');
    expect(hardBlockedMemoryReason('passport number XUK123456')).toBe('identity document number');
    expect(hardBlockedMemoryReason('ssn 123-45-6789')).toBe('identity document number');
    expect(hardBlockedMemoryReason('card 4242 4242 4242 4242')).toBe('payment card number');
    expect(hardBlockedMemoryReason('验证码 123456')).toBe('verification code');
  });

  it('guidance states the switch state and the marking duty', () => {
    expect(memorySensitiveTopicGuidance(false)).toContain('sensitiveTopic: true');
    expect(memorySensitiveTopicGuidance(false)).toContain('OFF');
    expect(memorySensitiveTopicGuidance(false)).toContain('do not save');
    expect(memorySensitiveTopicGuidance(true)).toContain('sensitiveTopic: true');
    expect(memorySensitiveTopicGuidance(true)).toContain('ON');
    expect(memorySensitiveTopicGuidance(true)).toContain('notice');
  });
});
