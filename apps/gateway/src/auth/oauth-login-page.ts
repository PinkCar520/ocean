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

const formCss = `
/* AuthPage form parity: 26px panel, 48px fields, 44px alternative actions. */
main{max-width:380px}
.panel{padding:24px}
.field{margin-bottom:16px}
.field label,.password-row label{font-size:12px;line-height:16px;margin-bottom:6px;font-weight:500}
.password-row{display:flex;align-items:center;justify-content:space-between;margin-left:4px;margin-bottom:6px}
.password-row label{margin:0}
.input-wrap{position:relative}
.input-wrap svg{position:absolute;left:16px;top:50%;transform:translateY(-50%);width:16px;height:16px;color:var(--muted);pointer-events:none}
.input-wrap:focus-within svg{color:var(--brand)}
.input-wrap input{padding-left:44px;padding-right:16px;font-size:14px;font-weight:400}
.input-wrap input::placeholder{color:#99938e}
.input-wrap input:focus{background:var(--surface);border-color:#e9784b}
button#submitBtn{height:48px;min-height:48px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:14px;font-weight:500}
button#submitBtn svg{width:20px;height:20px;transition:transform .2s}
button#submitBtn:hover:not(:disabled) svg{transform:translateX(4px)}
button.forgot{width:auto;min-height:0;height:auto;background:transparent;color:#a74d2e;padding:0;font-size:12px;line-height:16px;font-weight:500;border-radius:0}
button[aria-disabled=true]{cursor:not-allowed}
button.forgot[aria-disabled=true]:hover{background:transparent}
.alternatives{margin-top:16px}
.separator{display:flex;align-items:center;padding:12px 0;gap:16px;color:#89837f;font-size:12px;line-height:16px;white-space:nowrap}
.separator:before,.separator:after{content:"";height:1px;background:var(--border);flex:1}
.alt-list{display:flex;flex-direction:column;gap:12px}
button.alt{height:44px;min-height:44px;display:flex;align-items:center;justify-content:center;gap:8px;padding:0 16px;border:1px solid #e5e3e1;background:#f5f5f5;color:#26211e;font-size:14px;font-weight:500}
button.alt[aria-disabled=true]:hover{background:#f5f5f5}
button.alt svg{width:16px;height:16px;color:var(--brand);flex-shrink:0}
.error{padding:12px;border-radius:12px;border:1px solid #fee2e2;background:#fef2f2;color:#b91c1c;text-align:left;font-size:14px;font-weight:700}
@media(max-width:639px){main{max-width:320px}.panel{padding:20px}}
@media(prefers-color-scheme:dark){.input-wrap input::placeholder{color:var(--muted)}button.forgot{color:#ffb17d}.separator{color:var(--muted)}button.alt,button.alt[aria-disabled=true]:hover{background:var(--field);border-color:var(--border);color:var(--text)}.error{background:#3e2020;border-color:#754040;color:var(--error)}}
`;

const glyphs = {
  mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 6-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 6"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  arrow: '<path d="M5 12h14m-7-7 7 7-7 7"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20"/>',
  fingerprint: '<path d="M2 12a10 10 0 0 1 18-6M2 16v-2m4 6c.7-2.3 1-4.9 1-8a5 5 0 0 1 10 0c0 3.1-.3 5.7-1 8M11 22c.7-2.8 1-6 1-10m9 4c.2-1.2.3-2.6.3-4a9 9 0 0 0-.3-2"/>'
};
function icon(name: keyof typeof glyphs): string {
  return '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'+glyphs[name]+'</svg>';
}

const webAuthLabels = {
  "en": {
    "email_label": "Email address",
    "email_placeholder": "alex@ocean.ai",
    "password_label": "Password",
    "password_placeholder": "••••••••",
    "forgot_password": "Forgot?",
    "sign_in_button": "Sign In to Ocean",
    "continue_with": "Or continue with",
    "sso_portal": "SSO Portal",
    "bio_logic": "Bio-Logic"
  },
  "zh": {
    "email_label": "电子邮箱",
    "email_placeholder": "alex@ocean.ai",
    "password_label": "密码",
    "password_placeholder": "••••••••",
    "forgot_password": "忘记密码？",
    "sign_in_button": "登录 Ocean",
    "continue_with": "或通过以下方式继续",
    "sso_portal": "SSO 门户",
    "bio_logic": "生物识别"
  }
};

export function renderOAuthLogin(input: { redirectUri?: string; state?: string; port?: string; language?: string | string[]; organizationsEnabled?: boolean }): string {
  const lang = isChinese(input.language) ? 'zh' : 'en';
  const labels = webAuthLabels[lang];
  const t = lang === 'zh' ? {
    title: '登录 Ocean', subtitle: '登录以授权 Ocean Code 访问你的账户。', email: labels.email_label, password: labels.password_label,
    submit: labels.sign_in_button, loading: '正在登录…', failure: '登录失败，请检查凭据后重试。', network: '网络错误，请重试。'
  } : {
    title: 'Sign in to Ocean', subtitle: 'Sign in to authorize Ocean Code to access your account.', email: labels.email_label, password: labels.password_label,
    submit: labels.sign_in_button, loading: 'Signing in…', failure: 'Sign-in failed. Check your credentials and try again.', network: 'Network error. Please try again.'
  };
  // Encode request values as JSON, never interpolate raw input into executable JS.
  const data = JSON.stringify({ redirectUri: input.redirectUri || '', state: input.state || '', port: input.port || '', organizationsEnabled: input.organizationsEnabled, t }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const unavailable = lang === 'zh' ? '暂未接入' : 'Not yet available';
  const body = '<header class="intro"><h1>' + t.title + '</h1><p>' + t.subtitle + '</p></header>' +
    '<section class="panel" data-auth-form><form id="loginForm">' +
    '<div class="field"><label for="email">' + labels.email_label + '</label><div class="input-wrap">' + icon('mail') + '<input type="email" id="email" name="email" required autocomplete="username" placeholder="' + labels.email_placeholder + '"></div></div>' +
    '<div class="field"><div class="password-row"><label for="password">' + labels.password_label + '</label><button class="forgot" type="button" aria-disabled="true" title="' + unavailable + '">' + labels.forgot_password + '</button></div><div class="input-wrap">' + icon('lock') + '<input type="password" id="password" name="password" required autocomplete="current-password" placeholder="' + labels.password_placeholder + '"></div></div>' +
    '<p id="error" class="error" role="alert" hidden></p><button type="submit" id="submitBtn"><span>' + t.submit + '</span>' + icon('arrow') + '</button></form>' +
    '<div class="alternatives"><div class="separator">' + labels.continue_with + '</div><div class="alt-list">' +
    '<button type="button" class="alt" aria-disabled="true" title="' + unavailable + '">' + icon('globe') + '<span>' + labels.sso_portal + '</span></button>' +
    '<button type="button" class="alt" aria-disabled="true" title="' + unavailable + '">' + icon('fingerprint') + '<span>' + labels.bio_logic + '</span></button></div></div></section>';
  const script = '<script>const config = ' + data + ';' + 
    'const form=document.getElementById("loginForm"),btn=document.getElementById("submitBtn"),err=document.getElementById("error");' +
    'form.addEventListener("submit",async(e)=>{e.preventDefault();btn.disabled=true;btn.querySelector("span").textContent=config.t.loading;err.hidden=true;let navigating=false;' +
    'try{const res=await fetch("/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:document.getElementById("email").value,password:document.getElementById("password").value})});const data=await res.json();' +
    'if(!data.access_token){err.textContent=config.t.failure;err.hidden=false;return;}' +
    'if(config.organizationsEnabled){const response=await fetch("/api/auth/organizations");if(!response.ok)throw new Error();const {memberships}=await response.json();if(!memberships.length)throw new Error();' +
    'const select=document.createElement("select");select.setAttribute("aria-label",document.documentElement.lang==="zh-CN"?"组织":"Organization");for(const {organization} of memberships)select.add(new Option(organization.name,organization.id));' +
    'const authorize=document.createElement("button");authorize.type="submit";authorize.textContent=document.documentElement.lang==="zh-CN"?"授权 CLI":"Authorize CLI";const picker=document.createElement("form");picker.append(select,err,authorize);form.replaceWith(picker);navigating=true;' +
    'picker.addEventListener("submit",async(event)=>{event.preventDefault();authorize.disabled=true;err.hidden=true;try{const active=await fetch("/api/auth/organizations");if(!active.ok)throw new Error();if((await active.json()).organizationId!==select.value){const switched=await fetch("/api/auth/organizations/"+encodeURIComponent(select.value)+"/switch",{method:"POST"});if(!switched.ok)throw new Error();}' +
    'const issued=await fetch("/api/auth/oauth/code",{method:"POST"});if(!issued.ok)throw new Error();const {code}=await issued.json();const target=new URL(config.redirectUri);target.searchParams.set("state",config.state);target.searchParams.set("code",code);window.location.replace(target.href);}catch{err.textContent=config.t.network;err.hidden=false;authorize.disabled=false;}});return;}' +
    'const url="/api/auth/oauth/callback?token="+encodeURIComponent(data.access_token)+(config.redirectUri?"&redirect_uri="+encodeURIComponent(config.redirectUri):"")+(config.state?"&state="+encodeURIComponent(config.state):"")+(config.port?"&port="+encodeURIComponent(config.port):"");window.location.href=url;navigating=true;' +
    '}catch{err.textContent=config.t.network;err.hidden=false;}finally{if(!navigating){btn.disabled=false;btn.querySelector("span").textContent=config.t.submit;}}});</script>';
  return shell(lang, t.title, body, script).replace('</head>', '<style>'+formCss+'</style></head>');
}
