// Lightweight authentication surface, aligned to packages/ui/src/components/AuthPage.tsx.
// Keep this shell in sync with the other OAuth host; browser regression checks both.
const css = `
:root{color-scheme:light;--bg:#faf9f8;--surface:#fff;--text:#1b1b1a;--muted:#68635f;--border:#e9e7e5;--field:#f7f7f7;--field-border:#d9d7d5;--button:#1b1b1a;--button-text:#fff;--button-hover:#35302d;--brand:#e9561b;--focus:#a33800;--error:#b91c1c;--success:#047857}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#1f1f1e;--surface:#292928;--text:#fafafa;--muted:#b3b3af;--border:#484847;--field:#343433;--field-border:#777773;--button:#fafafa;--button-text:#1b1b1a;--button-hover:#dededb;--focus:#ffb17d;--error:#fca5a5;--success:#6ee7b7}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px 16px;font-family:Inter,system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);font-size:14px;line-height:1.5}
main{width:100%;max-width:380px}
.brand{display:flex;align-items:center;justify-content:center;gap:10px;margin:0 0 32px;font-size:24px;font-weight:650;letter-spacing:-.05em}
.mark{display:grid;place-items:center;width:40px;height:40px;border-radius:50%;background:var(--brand);color:#1b1b1a;font-size:20px;font-weight:750;letter-spacing:-.08em}
.dot{color:var(--brand)}
h1{font-size:28px;line-height:1.2;letter-spacing:-.035em;font-weight:650;margin:0 0 10px;text-align:center}
p{margin:0;color:var(--muted);text-align:center}
.intro{margin-bottom:24px}
.panel{border:1px solid var(--border);background:var(--surface);border-radius:26px;padding:24px;box-shadow:0 12px 38px rgba(28,24,22,.035)}
label{display:block;font-size:13px;font-weight:500;margin-bottom:6px;color:var(--muted)}
input,button{font:inherit}
input{height:48px;width:100%;padding:0 14px;background:var(--field);border:1px solid var(--field-border);border-radius:12px;color:var(--text)}
input::placeholder{color:var(--muted)}
input:focus-visible,button:focus-visible{outline:2px solid var(--focus);outline-offset:3px}
.field{margin-bottom:16px}
button{width:100%;min-height:48px;border:0;border-radius:12px;padding:12px;background:var(--button);color:var(--button-text);font-weight:550;cursor:pointer}
button:hover:not(:disabled){background:var(--button-hover)}
button:disabled{opacity:.65;cursor:wait}
.error{color:var(--error);margin:0 0 16px;overflow-wrap:anywhere}
.footer{margin-top:24px;font-size:12px}
.status{display:grid;place-items:center;width:56px;height:56px;border:1px solid var(--border);border-radius:50%;margin:0 auto 22px;color:var(--success)}
.status.error-status{color:var(--error)}
.status svg{width:26px;height:26px}
@media(max-width:380px){.panel{padding:20px}h1{font-size:25px}}
`;
function isChinese(language: string | string[] | undefined): boolean {
  return /^zh(?:[-_;,]|$)/i.test(String(language || '').trim());
}
function shell(lang: 'en'|'zh', title: string, body: string, script = ''): string {
  return `<!doctype html><html lang="${lang === 'zh' ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${title} · Ocean Code</title><style>${css}</style></head><body><main><div class="brand" aria-label="Ocean"><span class="mark" aria-hidden="true">O.</span><span>Ocean<span class="dot">.</span></span></div>${body}<p class="footer">Ocean Code</p></main>${script}</body></html>`;
}

export function renderOAuthLogin(input: { redirectUri?: string; state?: string; port?: string; language?: string | string[] }): string {
  const lang = isChinese(input.language) ? 'zh' : 'en';
  const t = lang === 'zh' ? {
    title: '登录 Ocean', subtitle: '登录以授权 Ocean Code 访问你的账户。', email: '邮箱', password: '密码',
    submit: '登录并授权', loading: '正在登录…', failure: '登录失败，请检查凭据后重试。', network: '网络错误，请重试。'
  } : {
    title: 'Sign in to Ocean', subtitle: 'Sign in to authorize Ocean Code to access your account.', email: 'Email', password: 'Password',
    submit: 'Sign in & authorize', loading: 'Signing in…', failure: 'Sign-in failed. Check your credentials and try again.', network: 'Network error. Please try again.'
  };
  // Encode request values as JSON, never interpolate raw input into executable JS.
  const data = JSON.stringify({ redirectUri: input.redirectUri || '', state: input.state || '', port: input.port || '', t }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const body = '<header class="intro"><h1>' + t.title + '</h1><p>' + t.subtitle + '</p></header>' +
    '<section class="panel"><form id="loginForm"><div class="field"><label for="email">' + t.email + '</label><input type="email" id="email" name="email" required autocomplete="username" placeholder="you@example.com"></div>' +
    '<div class="field"><label for="password">' + t.password + '</label><input type="password" id="password" name="password" required autocomplete="current-password"></div>' +
    '<p id="error" class="error" role="alert" hidden></p><button type="submit" id="submitBtn">' + t.submit + '</button></form></section>';
  const script = '<script>const config = ' + data + ';' + 
    'const form=document.getElementById("loginForm"),btn=document.getElementById("submitBtn"),err=document.getElementById("error");' +
    'form.addEventListener("submit",async(e)=>{e.preventDefault();btn.disabled=true;btn.textContent=config.t.loading;err.hidden=true;let navigating=false;' +
    'try{const res=await fetch("/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:document.getElementById("email").value,password:document.getElementById("password").value})});const data=await res.json();' +
    'if(!data.access_token){err.textContent=config.t.failure;err.hidden=false;return;}' +
    'const url="/api/auth/oauth/callback?token="+encodeURIComponent(data.access_token)+(config.redirectUri?"&redirect_uri="+encodeURIComponent(config.redirectUri):"")+(config.state?"&state="+encodeURIComponent(config.state):"")+(config.port?"&port="+encodeURIComponent(config.port):"");window.location.href=url;navigating=true;' +
    '}catch{err.textContent=config.t.network;err.hidden=false;}finally{if(!navigating){btn.disabled=false;btn.textContent=config.t.submit;}}});</script>';
  return shell(lang, t.title, body, script);
}
