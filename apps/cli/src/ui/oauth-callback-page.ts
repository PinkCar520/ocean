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

/** The browser receives a code before the CLI exchanges it for credentials. */
export function renderOAuthCallback(received: boolean, language?: string | string[]): string {
  const lang = isChinese(language) ? 'zh' : 'en';
  const title = received ? (lang === 'zh' ? '已收到授权' : 'Authorization received') : (lang === 'zh' ? '授权未完成' : 'Authorization incomplete');
  const detail = received ? (lang === 'zh' ? '你可以关闭此窗口，返回 Ocean Code 终端完成登录。' : 'You can close this window and return to Ocean Code in your terminal to finish signing in.') : (lang === 'zh' ? '未收到授权码。请返回终端重新发起登录。' : 'No authorization code was received. Return to your terminal and try signing in again.');
  const icon = received ? '<path d="m5 12 4 4L19 6"/>' : '<path d="M12 7v6m0 4h.01"/>';
  return shell(lang, title, '<section class="panel"><div class="status'+(received?'':' error-status')+'" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'+icon+'</svg></div><h1>'+title+'</h1><p>'+detail+'</p></section>');
}
