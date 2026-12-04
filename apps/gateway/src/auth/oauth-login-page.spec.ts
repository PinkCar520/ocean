import { renderOAuthLogin } from './oauth-login-page';
describe('OAuth login presentation', () => {
  it('renders accessible localized fields and uses the browser color scheme', () => {
    const html=renderOAuthLogin({language:'zh-CN'});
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
    expect(renderOAuthLogin({})).toContain('Sign In to Ocean');
  });
  it('serializes OAuth request data without opening script tags', () => {
    const value="</script><script>alert(1)</script>";
    const html=renderOAuthLogin({redirectUri:value,state:"a'b",port:'1234'});
    expect(html).not.toContain(value);
    const config=html.match(/const config = (.*?);const form/)![1];
    expect(JSON.parse(config)).toMatchObject({redirectUri:value,state:"a'b",port:'1234'});
  });
});
