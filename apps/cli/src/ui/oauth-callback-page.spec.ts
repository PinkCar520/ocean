import { describe, expect, it } from 'vitest';
import { renderOAuthCallback } from './oauth-callback-page.js';
describe('OAuth callback presentation', () => {
  it('reports code receipt, not completed credential exchange', () => {
    const html=renderOAuthCallback(true);
    expect(html).toContain('Authorization received');
    expect(html).toContain('finish signing in');
    expect(html).not.toContain('Authorization Successful');
    expect(html).toContain('prefers-color-scheme:dark');
    expect(html).not.toContain('<script>');
  });
  it('localizes missing-code and received states', () => {
    expect(renderOAuthCallback(false,'zh-CN')).toContain('授权未完成');
    expect(renderOAuthCallback(true,'zh-CN')).toContain('已收到授权');
    expect(renderOAuthCallback(false)).toContain('Authorization incomplete');
  });
});
