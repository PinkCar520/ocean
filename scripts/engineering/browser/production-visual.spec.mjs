import {test,expect,_electron} from '@playwright/test';
import {createRequire} from 'node:module';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const desktopRequire=createRequire(path.join(root,'apps/desktop/package.json'));
const locales=Object.fromEntries(['en','zh'].map(lang=>[lang,JSON.parse(readFileSync(path.join(root,'packages/ui/src/locales',lang+'.json'),'utf8'))]));
const profiles=[['en','light'],['en','dark'],['zh','light'],['zh','dark']];
const tokenFor=(lang,theme)=>'visual-'+lang+'-'+theme;
function diagnostics(page){
 const errors=new Set();
 page.on('pageerror',e=>errors.add('pageerror: '+e.message));
 page.on('response',r=>{
  const p=new URL(r.url()).pathname;
  if(p.startsWith('/api/')&&r.status()>=400)errors.add('HTTP '+r.status()+' '+p);
 });
 return errors;
}
async function capture(page,info,name,anchor,records){
 await expect(anchor).toBeVisible({timeout:20000});
 // Playwright considers opacity:0 visible, and screenshot animation controls
 // do not finish Framer Motion's JS-driven entrance animation.
 await expect.poll(()=>anchor.evaluate(element=>{
  for(let node=element;node;node=node.parentElement){
   if(Number(getComputedStyle(node).opacity)<1)return false;
  }
  return true;
 }),{timeout:20000,message:name+' content must finish fading in'}).toBe(true);
 await page.evaluate(async()=>{await document.fonts.ready;});
 // Wait for actual page layout and animation frames, rather than a placeholder screenshot.
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 const viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth}));
 expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.width+1);
 const file=name+'.png';
 await page.screenshot({path:info.outputPath(file),animations:'disabled',fullPage:true});
 records.push({name,file,url:new URL(page.url()).pathname+new URL(page.url()).hash,viewport,evidence:'production entrypoint with read-only visual data'});
}
async function verifyOpaqueTextContrast(locator){
 await expect(locator).toBeVisible();
 // Normalize resolved CSS colors to 8-bit sRGB before measuring contrast.
 const ratio=await locator.evaluate(element=>{
  const style=getComputedStyle(element);
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1;
  const ctx=canvas.getContext('2d');
  const luminance=color=>{
   ctx.clearRect(0,0,1,1);
   ctx.fillStyle=color;
   ctx.fillRect(0,0,1,1);
   const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;
   if(a!==255)throw new Error('Expected opaque project upload text and surface');
   return [r,g,b].map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4)
    .reduce((sum,v,i)=>sum+v*[0.2126,0.7152,0.0722][i],0);
  };
  const colors=[luminance(style.color),luminance(style.backgroundColor)];
  return (Math.max(...colors)+0.05)/(Math.min(...colors)+0.05);
 });
 expect(ratio,'Project upload text contrast').toBeGreaterThanOrEqual(4.5);
}
async function shell(page,host,lang,theme,info,records){
 const tr=locales[lang],prefix=host+'-'+lang+'-'+theme;
 // Autocomplete is a stateless model request, not a visual fixture mutation.
 // Install the exact endpoint handler before the first editor interaction and
 // keep it for the page lifetime (including delayed/debounced requests).
 await page.route(url=>url.pathname==='/api/chat/autocomplete',async route=>{
  if(route.request().method()!=='POST')return route.fallback();
  let body;
  try{body=route.request().postDataJSON();}catch{}
  if(typeof body?.prefix!=='string')return route.fulfill({status:400,json:{message:'Invalid autocomplete request'}});
  return route.fulfill({status:200,json:{completion:''}});
 });
 const sidebar=page.getByRole('button',{name:tr.sidebar.new_chat,exact:true});
 await expect(sidebar).toBeVisible({timeout:30000});
 await expect.poll(()=>page.evaluate(()=>document.documentElement.classList.contains('dark'))).toBe(theme==='dark');
 const composer=page.locator('[data-chat-composer]');
 await capture(page,info,prefix+'-chat',composer,records);
 const composerSurface=composer.locator('[data-composer-layout]');
 const editor=composer.locator('.tiptap[contenteditable="true"]');
 await expect(composerSurface).toHaveAttribute('data-composer-layout','compact');
 const compactHeight=await composerSurface.evaluate(el=>el.getBoundingClientRect().height);
 const welcome=page.locator('[data-chat-welcome]');
 const pane=page.locator('[data-chat-pane]');
 await expect(welcome).toBeVisible();
 await expect(pane).toBeVisible();
 // The work/life space switcher was removed with the unified session list;
 // the pane top is the stable layout anchor while the composer expands.
 const getPaneTop=()=>pane.evaluate(el=>el.getBoundingClientRect().top);
 const paneTop=await getPaneTop();
 // Since #245 the workspace-binding chip lives in the composer context
 // bar (Web: folder on the left, model at the right, environment in
 // the new-session "+" menu; Desktop adds it at the head of the bar;
 // permission sits in the composer bottom row, right of "+"),
 // inside the
 // composer element itself; welcome and composer must stay flush,
 // no stray gap between them.
 const bindChip=page.getByRole('button',{name:tr.chat.binding.bind,exact:true});
 await expect(bindChip).toBeVisible();
 // The branch pill ("Where to work", Branch row hover submenu) is
 // Desktop-bridge + local-git only, fed over IPC (no HTTP API to
 // map in the data server). This harness renderer has no bridge on
 // either host, so the facet contract here is absence; the hover
 // submenu expansion is covered by the primitive browser fixture.
 await expect(page.locator('[data-branch-pill]')).toHaveCount(0);
 await expect(page.locator('[data-where-to-work]')).toHaveCount(0);
 await expect(page.locator('[data-branch-picker]')).toHaveCount(0);
 const welcomeGap=await page.evaluate(()=>{
  const welcome=document.querySelector('[data-chat-welcome]').getBoundingClientRect();
  const composer=document.querySelector('[data-chat-composer]').getBoundingClientRect();
  return composer.top-welcome.bottom;
 });
 expect(welcomeGap).toBeGreaterThanOrEqual(-1);
 expect(welcomeGap).toBeLessThanOrEqual(2);
 const shortText=lang==='zh'?'请继续':'Continue';
 // A successful fill alone did not prove the document survived (trace
 // 48012428001, zh light). Assert actual content and keep the original DOM
 // identity across asynchronous autocomplete/Skill catalog updates.
 await editor.evaluate(el=>{window.__oceanVisualEditor=el;});
 const sameEditor=()=>editor.evaluate(el=>el===window.__oceanVisualEditor);
 const [completion]=await Promise.all([
  page.waitForResponse(response=>new URL(response.url()).pathname==='/api/chat/autocomplete'&&response.request().method()==='POST'&&response.request().postDataJSON()?.prefix===shortText,{timeout:20000}),
  (async()=>{await editor.fill(shortText);await expect(editor).toHaveText(shortText);})(),
 ]);
 expect(completion.status()).toBe(200);
 expect(await completion.json()).toEqual({completion:''});
 await expect(editor).toHaveText(shortText);
 expect(await sameEditor()).toBe(true);
 await expect(composerSurface).toHaveAttribute('data-composer-layout','compact');
 // Long input exceeds the available compact editor width in either language.
 const longText=lang==='zh'?'请检查当前项目的代码质量并给出可执行的改进建议。'.repeat(12):'Review the current project and explain the remaining quality issues. '.repeat(12);
 await editor.fill(longText);
 await expect(composerSurface).toHaveAttribute('data-composer-layout','expanded');
 await expect.poll(()=>composerSurface.evaluate(el=>el.getBoundingClientRect().height)).toBeGreaterThan(compactHeight);
 await expect(editor).toContainText(longText.trim());
 expect(await sameEditor()).toBe(true);
 await expect.poll(getPaneTop).toBe(paneTop);
 await capture(page,info,prefix+'-composer-expanded',editor,records);
 // Exercise real editor selection/deletion and verify the draft is actually empty.
 // Trace 47795086955 showed fill('') returned while the old draft remained.
 await editor.press('ControlOrMeta+a');
 await editor.press('Backspace');
 await expect(editor).toHaveText('');
 await expect(composerSurface).toHaveAttribute('data-composer-layout','compact');
 await expect(editor).toBeFocused();
 expect(await sameEditor()).toBe(true);
 await expect.poll(getPaneTop).toBe(paneTop);
 // Use a synthetic audio stream only for deterministic UI evidence. The real
 // browser recorder is exercised; the transcription endpoint is intercepted.
 if(host==='web'){
  await page.evaluate(()=>{
   Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{
    const audio=new AudioContext();
    await audio.resume();
    const source=audio.createOscillator(),dest=audio.createMediaStreamDestination();
    source.connect(dest);source.start();
    const track=dest.stream.getAudioTracks()[0],stop=track.stop.bind(track);
    track.stop=()=>{stop();source.stop();void audio.close();};
    return dest.stream;
   }});
  });
  // Explicitly fixture the deployment's default recorded-mode negotiation.
  await page.route('**/api/chat/audio/realtime-session',route=>route.fulfill({json:{mode:'recorded'}}));
  const microphone=composer.getByRole('button',{name:tr.chat.voice_dictation,exact:true});
  await microphone.click();
  await expect(composerSurface).toHaveAttribute('data-composer-voice','recording');
  await expect(composerSurface).toHaveAttribute('data-composer-layout','compact');
  await expect(editor).toBeHidden();
  await expect.poll(()=>composerSurface.evaluate((el,baseline)=>Math.abs(el.getBoundingClientRect().height-baseline),compactHeight)).toBeLessThanOrEqual(1);
  await capture(page,info,prefix+'-composer-dictation',composer.locator('[data-voice-waveform]'),records);
  await composer.getByRole('button',{name:tr.chat.voice_cancel,exact:true}).click();
  await expect(composerSurface).toHaveAttribute('data-composer-voice','idle');
  await expect(editor).toBeVisible();

  // Completing dictation must populate the existing editor, not send a message.
  const draft=lang==='zh'?'草稿':'Draft';
  const transcript=lang==='zh'?'继续':'continue';
  await page.route('**/api/chat/audio/transcribe',route=>route.fulfill({json:{success:true,text:transcript}}));
  await editor.fill(draft);
  await microphone.click();
  await expect(composerSurface).toHaveAttribute('data-composer-voice','recording');
  await expect(composerSurface).toHaveAttribute('data-composer-layout','compact');
  await expect(editor).toBeHidden();
  // A visual capture also gives the real MediaRecorder time to collect samples.
  await capture(page,info,prefix+'-composer-dictation-draft',composer.locator('[data-voice-waveform]'),records);
  await composer.getByRole('button',{name:tr.chat.voice_finish,exact:true}).click();
  await expect(composerSurface).toHaveAttribute('data-composer-voice','idle');
  await expect(editor).toHaveText(draft+' '+transcript);
  await editor.press('ControlOrMeta+a');
  await editor.press('Backspace');
  await expect(editor).toHaveText('');
  await expect(composerSurface).toHaveAttribute('data-composer-layout','compact');
  await page.unroute('**/api/chat/audio/transcribe');
  await page.unroute('**/api/chat/audio/realtime-session');
 }


 await composer.locator('[data-composer-left]').getByTitle(tr.chat.approval_center,{exact:true}).click();
 const picker=page.getByRole('heading',{name:tr.approval_center.mode_title,exact:true});
 await capture(page,info,prefix+'-permission-picker',picker,records);
 await page.keyboard.press('Escape');
 await expect(picker).toBeHidden();
 // Use real navigation, not a re-rendered fixture component.
 const history=page.getByRole('button',{name:tr.sidebar.all_chats,exact:true});
 await history.click();
 await capture(page,info,prefix+'-history',page.getByRole('heading',{name:tr.all_chats.title,exact:true}),records);
 await page.getByRole('button',{name:tr.sidebar.projects,exact:true}).click();
 const projectTile=page.getByRole('img',{name:'Visual review project',exact:true});
 await capture(page,info,prefix+'-projects',projectTile,records);
 await projectTile.click();
 await page.mouse.move(0,0);
 await capture(page,info,prefix+'-project-detail',page.getByRole('heading',{name:'Visual review project',level:2,exact:true}),records);
 await verifyOpaqueTextContrast(page.getByRole('button',{name:tr.knowledge_base.ingest.button,exact:true}));
 await page.getByRole('button',{name:tr.sidebar.explore,exact:true}).click();
 // Explore is one catalog surface: search, facet tabs, add menu,
 // sections; custom servers live in the same catalog, no MCP tab.
 await capture(page,info,prefix+'-explore',page.getByRole('heading',{name:tr.explore.title,exact:true}),records);
 await page.getByRole('button',{name:tr.explore.add,exact:true}).click();
 await capture(page,info,prefix+'-explore-add-menu',page.getByRole('menuitem',{name:tr.explore.add_custom_server,exact:true}),records);
 await page.keyboard.press('Escape');
 await page.getByRole('button',{name:tr.sidebar.workflows,exact:true}).click();
 // Require localized, loaded content, not just the route or shell heading.
 await capture(page,info,prefix+'-workflows',page.getByText(tr.workflows.empty,{exact:true}),records);
 await page.getByRole('button',{name:tr.workflows.code,exact:true}).click();
 await capture(page,info,prefix+'-workflows-code',page.getByText(tr.workflows.code_view.empty,{exact:true}),records);
 await page.getByRole('button',{name:tr.workflows.tasks,exact:true}).click();
 await sidebar.click();
 await expect(page.locator('[data-chat-composer]')).toBeVisible();
 await page.getByRole('button',{name:/Search Chats|搜索聊天/}).click();
 const search=page.getByRole('dialog',{name:'Command Center'});
 await capture(page,info,prefix+'-search',search,records);
 await page.keyboard.press('Escape');
 await expect(search).toBeHidden();
 const account=page.getByTitle('Visual Reviewer',{exact:true});
 await account.hover();
 const menu=page.locator('[data-account-menu]');
 await expect(menu).toBeVisible();
 await capture(page,info,prefix+'-account-menu',menu,records);
 await menu.getByRole('button',{name:tr.settings.settings,exact:true}).click();
 const dialog=page.getByRole('dialog',{name:tr.settings.settings});
 await expect(dialog).toBeVisible();
 const tabHeadings={
  general:tr.user_center.general.title,
  account:tr.user_center.tabs.account,
  instructions:tr.user_center.tabs.instructions,
  permissions:tr.permissions.title,
  providers:tr.user_center.providers.title,
  connectors:tr.user_center.connectors.title,
  memory:tr.user_center.memory.title,
  billing:tr.user_center.tabs.billing,
 };
 for(const [tab,heading] of Object.entries(tabHeadings)){
  const nav=dialog.getByRole('button',{name:tr.user_center.tabs[tab],exact:true});
  await nav.click();
  await expect(nav).toHaveAttribute('aria-current','page');
  // Active navigation changes before AnimatePresence mounts the incoming panel.
  const content=tab==='account'
   ? dialog.getByRole('table',{name:tr.user_center.account.devices,exact:true})
   : dialog.getByRole('heading',{name:heading,exact:true});
  await capture(page,info,prefix+'-settings-'+tab,content,records);
 }
 await page.keyboard.press('Escape');
 await expect(dialog).toBeHidden();
}
for(const [lang,theme] of profiles){
 test('Web production entrypoint '+lang+' '+theme,async({browser},info)=>{
  const context=await browser.newContext({viewport:{width:1280,height:800},locale:lang==='zh'?'zh-CN':'en-US',reducedMotion:'reduce'});
  const records=[];const page=await context.newPage();const errors=diagnostics(page);
  try{
   await context.addCookies([{name:'ocean_session',value:tokenFor(lang,theme),url:'http://127.0.0.1:5191',httpOnly:true}]);
   await page.goto('http://127.0.0.1:5191/app');
   await shell(page,'web',lang,theme,info,records);
   expect([...errors]).toEqual([]);
  }finally{writeFileSync(info.outputPath('evidence.json'),JSON.stringify({records,errors:[...errors],status:'candidate-not-approved'},null,2));await context.close();}
 });
 test('Electron production renderer '+lang+' '+theme,async({},info)=>{
  const electron=await _electron.launch({executablePath:desktopRequire('electron'),args:[path.join(root,'scripts/engineering/browser/electron-main.cjs'),'--no-sandbox'],env:{...process.env}});
  const records=[];let errors=new Set();
  try{
   const page=await electron.firstWindow();
   // The HTTP renderer uses the legacy same-origin cookie transport, while
   // the identity-scoped chat transport also requires its local token.
   // Seed both before mounting the actual renderer; do not race a reload.
   await page.waitForLoadState('load');
   await electron.context().addCookies([{name:'ocean_session',value:tokenFor(lang,theme),url:'http://127.0.0.1:5192',httpOnly:true}]);
   await page.evaluate(token=>{localStorage.setItem('ocean_auth_token',token);localStorage.setItem('ocean_active_tab','chat');localStorage.removeItem('ocean_active_project');localStorage.setItem('ocean_sidebar_collapsed','false');},tokenFor(lang,theme));
   errors=diagnostics(page);
   await page.goto('http://127.0.0.1:5192/');
   await shell(page,'desktop',lang,theme,info,records);
   expect([...errors]).toEqual([]);
  }finally{writeFileSync(info.outputPath('evidence.json'),JSON.stringify({records,errors:[...errors],status:'candidate-not-approved'},null,2));await electron.close();}
 });
}
async function captureLogin(page,info,prefix,records){
 const language=page.locator('#auth-language');
 await expect(language).toBeVisible();
 await expect(language).toBeEnabled();
 for(const [lang,tr] of Object.entries(locales)){
  await language.selectOption(lang);
  await expect(language).toHaveValue(lang);
  const title=page.getByRole('heading',{name:tr.auth.login_title,exact:true});
  await expect(page.locator('input[type=password]')).toBeVisible();
  await capture(page,info,prefix+'-'+lang,title,records);
 }
}
test('signed-out production entrypoints',async({page},info)=>{
 const records=[];
 await page.goto('http://127.0.0.1:5191/auth');
 await captureLogin(page,info,'web-login',records);
 await page.setViewportSize({width:390,height:844});
 await captureLogin(page,info,'web-mobile-login',records);
 const electron=await _electron.launch({executablePath:desktopRequire('electron'),args:[path.join(root,'scripts/engineering/browser/electron-main.cjs'),'--no-sandbox'],env:{...process.env}});
 try{
  const desktop=await electron.firstWindow();
  await desktop.waitForLoadState('load');
  await electron.context().clearCookies();
  await desktop.evaluate(()=>localStorage.removeItem('ocean_auth_token'));
  await desktop.goto('http://127.0.0.1:5192/');
  await captureLogin(desktop,info,'desktop-login',records);
 }finally{writeFileSync(info.outputPath('evidence.json'),JSON.stringify({records,status:'candidate-not-approved'},null,2));await electron.close();}
});

test('Gateway unavailable production entrypoint',async({browser},info)=>{
 const context=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN',reducedMotion:'reduce'});
 const records=[];
 try{
  await context.addCookies([{name:'ocean_session',value:'visual-unavailable',url:'http://127.0.0.1:5191',httpOnly:true}]);
  const page=await context.newPage();
  await page.goto('http://127.0.0.1:5191/auth');
  const title=page.getByText(locales.zh.app_status.unavailable,{exact:true});
  const retry=page.getByRole('button',{name:locales.zh.app_status.retry,exact:true});
  await expect(title).toHaveCSS('font-weight','500');
  await expect(retry).toHaveCSS('height','36px');
  await capture(page,info,'web-gateway-unavailable',title,records);
 }finally{
  writeFileSync(info.outputPath('evidence.json'),JSON.stringify({records,status:'candidate-not-approved'},null,2));
  await context.close();
 }
});
