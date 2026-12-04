import { renderOAuthLogin } from './oauth-login-page';
describe('OAuth login presentation', () => {
  it('renders accessible localized fields and uses the browser color scheme', () => {
    const html=renderOAuthLogin({language:'zh-CN'});
    expect(html).toContain('lang="zh-CN"');
    expect(html).toContain('登录并授权');
    expect(html).toContain('for="email"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain('prefers-color-scheme:dark');
    expect(html).toContain('role="alert"');
    expect(renderOAuthLogin({})).toContain('Sign in & authorize');
  });
  it('serializes OAuth request data without opening script tags', () => {
    const value="</script><script>alert(1)</script>";
    const html=renderOAuthLogin({redirectUri:value,state:"a'b",port:'1234'});
    expect(html).not.toContain(value);
    const config=html.match(/const config = (.*?);const form/)![1];
    expect(JSON.parse(config)).toMatchObject({redirectUri:value,state:"a'b",port:'1234'});
  });
});
