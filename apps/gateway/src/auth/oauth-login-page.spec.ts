import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderOAuthLogin } from './oauth-login-page';
describe('OAuth login presentation', () => {
  it('embeds the same favicon as the Web app in the document head', () => {
    const [head] = renderOAuthLogin({ transaction: 'fixture' }).split('</head>');
    const icon = head.match(/<link rel="icon" type="image\/svg\+xml" sizes="any" href="data:image\/svg\+xml,([^"]+)">/);
    expect(icon).not.toBeNull();
    const webFavicon = readFileSync(resolve(__dirname, '../../../web/public/favicon.svg'), 'utf8');
    expect(decodeURIComponent(icon![1])).toBe(webFavicon.trim());
  });
  it('renders accessible localized fields and uses the browser color scheme', () => {
    const html=renderOAuthLogin({ transaction: 'fixture', language: 'zh-CN' });
    expect(html).toContain('lang="zh-CN"');
    expect(html).toContain('登录 Ocean');
    expect(html).toContain('for="email"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain('prefers-color-scheme:dark');
    expect(html).toContain('role="alert"');
    expect(html).toContain('电子邮箱');
    expect(html).toContain('忘记密码？');
    expect(html).toContain('SSO 门户');
    expect(html).toContain('生物识别');
    expect((html.match(/aria-disabled="true"/g)||[]).length).toBe(3);
    expect(renderOAuthLogin({ transaction: 'fixture' })).toContain('Sign In to Ocean');
  });
  it('escapes the displayed account and serializes its authorization transaction', () => {
    const value = '</script><script>alert(1)</script>';
    const html = renderOAuthLogin({ transaction: value, account: { name: value, email: 'a@example.test' } });
    expect(html).not.toContain(value);
    expect(html).toContain('Continue with this account');
    expect(html).toContain('Use another account');
    expect(html).toContain('a@example.test');
    expect(html).toContain('data-auth-form hidden');
    const config = html.match(/const config = (.*?);const form/)![1];
    expect(JSON.parse(config)).toMatchObject({ transaction: value });
  });
});
