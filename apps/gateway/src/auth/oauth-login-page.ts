// Lightweight authentication surface, aligned to packages/ui/src/components/AuthPage.tsx.
// Keep this shell in sync with the other OAuth host; browser regression checks both.
// Mirror apps/web/public/favicon.svg so the standalone Gateway page can serve its own icon.
const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50" viewBox="0 0 50 50">
  <g fill="#EC5B14" transform="translate(1 12.225806452) scale(0.774193548)">
    <path d="M0 20C6 7 16 0 27 0C36 0 43 4 48 12H29C22 12 17 15 14 20H0Z" />
    <path d="M62 13C56 26 46 33 35 33C26 33 19 29 14 21H33C40 21 45 18 48 13H62Z" />
  </g>
</svg>`;
const faviconHref = 'data:image/svg+xml,' + encodeURIComponent(faviconSvg);

const css = `
:root{color-scheme:light;--bg:#faf9f8;--surface:#fff;--text:#1b1b1a;--muted:#68635f;--border:#e9e7e5;--field:#f7f7f7;--field-border:#d9d7d5;--button:#1b1b1a;--button-text:#fff;--button-hover:#35302d;--brand:#e9561b;--focus:#a33800;--error:#b91c1c;--success:#047857}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#1f1f1e;--surface:#292928;--text:#fafafa;--muted:#b3b3af;--border:#484847;--field:#343433;--field-border:#777773;--button:#fafafa;--button-text:#1b1b1a;--button-hover:#dededb;--focus:#ffb17d;--error:#fca5a5;--success:#6ee7b7}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px 16px;font-family:Inter,system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);font-size:14px;line-height:1.5}
main{width:100%;max-width:380px}
.brand{display:flex;align-items:center;justify-content:center;gap:10px;margin:0 0 32px;font-size:24px;font-weight:650;letter-spacing:-.05em}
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
  return `<!doctype html><html lang="${lang === 'zh' ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${title} · Ocean Code</title><link rel="icon" type="image/svg+xml" sizes="any" href="${faviconHref}"><style>${css}</style></head><body><main><div class="brand" aria-label="Ocean"><span>Ocean<span class="dot">.</span></span></div>${body}<p class="footer">Ocean Code</p></main>${script}</body></html>`;
}

const formCss = `
[hidden]{display:none!important}
.account-name{display:block;overflow-wrap:anywhere}
.account-detail{margin:4px 0 16px;text-align:left;overflow-wrap:anywhere}
.account-switch{margin-top:12px;background:var(--field);color:var(--text);border:1px solid var(--field-border)}
.account-switch:hover:not(:disabled){background:var(--surface)}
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

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function renderOAuthLogin(input: {
  transaction: string;
  account?: { name: string; email: string | null };
  language?: string | string[];
}): string {
  const lang = isChinese(input.language) ? 'zh' : 'en';
  const labels = webAuthLabels[lang];
  const t = lang === 'zh' ? {
    title: '登录 Ocean', subtitle: '登录以授权 Ocean Code 访问你的账户。', email: labels.email_label, password: labels.password_label,
    submit: labels.sign_in_button, failure: '登录失败，请检查凭据后重试。', network: '网络错误，请重试。'
  } : {
    title: 'Sign in to Ocean', subtitle: 'Sign in to authorize Ocean Code to access your account.', email: labels.email_label, password: labels.password_label,
    submit: labels.sign_in_button, failure: 'Sign-in failed. Check your credentials and try again.', network: 'Network error. Please try again.'
  };
  const accountText = lang === 'zh'
    ? { title: '选择 Ocean 账号', continue: '使用此账号授权', switch: '使用其他账号', back: '返回账号选择' }
    : { title: 'Choose an Ocean account', continue: 'Continue with this account', switch: 'Use another account', back: 'Back to account selection' };
  // Encode request values as JSON, never interpolate raw input into executable JS.
  const data = JSON.stringify({ transaction: input.transaction, t, accountText }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const unavailable = lang === 'zh' ? '暂未接入' : 'Not yet available';
  const account = input.account;
  const choice = account
    ? '<section class="panel" id="accountChoice">' +
      '<strong class="account-name">' + escapeHtml(account.name) + '</strong>' +
      (account.email ? '<p class="account-detail">' + escapeHtml(account.email) + '</p>' : '') +
      '<p id="accountError" class="error" role="alert" hidden></p>' +
      '<button type="button" id="continueAccount">' + accountText.continue + '</button>' +
      '<button type="button" class="account-switch" id="switchAccount">' + accountText.switch + '</button></section>'
    : '';
  const title = account ? accountText.title : t.title;
  const body = '<header class="intro"><h1 id="heading">' + title + '</h1><p>' + t.subtitle + '</p></header>' + choice +
    '<section class="panel" data-auth-form' + (account ? ' hidden' : '') + '><form id="loginForm">' +
    '<div class="field"><label for="email">' + labels.email_label + '</label><div class="input-wrap">' + icon('mail') + '<input type="email" id="email" name="email" required autocomplete="username" placeholder="' + labels.email_placeholder + '"></div></div>' +
    '<div class="field"><div class="password-row"><label for="password">' + labels.password_label + '</label><button class="forgot" type="button" aria-disabled="true" title="' + unavailable + '">' + labels.forgot_password + '</button></div><div class="input-wrap">' + icon('lock') + '<input type="password" id="password" name="password" required autocomplete="current-password" placeholder="' + labels.password_placeholder + '"></div></div>' +
    '<p id="error" class="error" role="alert" hidden></p><button type="submit" id="submitBtn"><span>' + t.submit + '</span>' + icon('arrow') + '</button></form>' +
    '<div class="alternatives"><div class="separator">' + labels.continue_with + '</div><div class="alt-list">' +
    '<button type="button" class="alt" aria-disabled="true" title="' + unavailable + '">' + icon('globe') + '<span>' + labels.sso_portal + '</span></button>' +
    '<button type="button" class="alt" aria-disabled="true" title="' + unavailable + '">' + icon('fingerprint') + '<span>' + labels.bio_logic + '</span></button></div></div>' +
    (account ? '<button type="button" class="account-switch" id="backToAccount">' + accountText.back + '</button>' : '') +
    '</section>';
  const script = `<script>const config = ${data};const form = document.getElementById('loginForm');
const passwordPanel = form.closest('section');
const submit = document.getElementById('submitBtn');
const choice = document.getElementById('accountChoice');
const current = document.getElementById('continueAccount');
let submitting = false;
async function authorize(options, error) {
  if (submitting) return;
  submitting = true;
  error.hidden = true;
  submit.disabled = true;
  if (current) current.disabled = true;
  let navigating = false;
  try {
    const response = await fetch('/api/auth/oauth/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction: config.transaction, ...options }),
    });
    const result = await response.json();
    if (!response.ok || !result.callbackUrl) {
      error.textContent = options.mode === 'current' || response.status === 409 ? result.message || config.t.failure : config.t.failure;
      error.hidden = false;
      return;
    }
    window.location.href = result.callbackUrl;
    navigating = true;
  } catch {
    error.textContent = config.t.network;
    error.hidden = false;
  } finally {
    if (!navigating) {
      submitting = false;
      submit.disabled = false;
      if (current) current.disabled = false;
    }
  }
}
form.addEventListener('submit', event => {
  event.preventDefault();
  authorize({
    mode: 'password',
    email: form.elements.email.value,
    password: form.elements.password.value,
  }, document.getElementById('error'));
});
if (choice) {
  const heading = document.getElementById('heading');
  const switchAccount = document.getElementById('switchAccount');
  current.addEventListener('click', () => authorize({ mode: 'current' }, document.getElementById('accountError')));
  switchAccount.addEventListener('click', () => {
    if (submitting) return;
    choice.hidden = true;
    passwordPanel.hidden = false;
    heading.textContent = config.t.title;
    form.elements.email.focus();
  });
  document.getElementById('backToAccount').addEventListener('click', () => {
    if (submitting) return;
    form.reset();
    passwordPanel.hidden = true;
    choice.hidden = false;
    heading.textContent = config.accountText.title;
    switchAccount.focus();
  });
}
</script>`;
  return shell(lang, title, body, script).replace('</head>', '<style>' + formCss + '</style></head>');
}
