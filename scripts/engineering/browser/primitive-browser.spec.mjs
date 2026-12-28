import {test,expect,_electron} from '@playwright/test';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const desktopRequire=createRequire(path.join(root,'apps/desktop/package.json'));
async function verifyHostThemeAndToast(page){
 // Electron firstWindow can resolve before the renderer entry and injected Vite CSS are ready.
 // Require the actual mounted fixture and a computed theme before reading either palette.
 await expect(page.getByRole('heading',{name:'Ocean primitive regression fixture'})).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--background').trim()),{message:'Shared theme stylesheet must be applied in the renderer'}).not.toBe('');
 // Loading a named face must return a real, loaded font, not a fallback.
 const fonts=await page.evaluate(async()=>{
  const faces=await Promise.all([
   document.fonts.load('500 16px Inter','Ocean'),
   document.fonts.load('700 16px Manrope','Ocean')
  ]);
  return faces.map(group=>group.length>0&&group.every(face=>face.status==='loaded'));
 });
 expect(fonts).toEqual([true,true]);
 const theme=await page.evaluate(()=>{
  const root=document.documentElement;
  const previous=root.classList.contains('dark');
  const read=()=>{const style=getComputedStyle(root);return Object.fromEntries(['background','foreground','card','primary','muted','border','radius','sidebar'].map(name=>[name,style.getPropertyValue('--'+name).trim()]));};
  try{
   root.classList.remove('dark');const light=read();
   root.classList.add('dark');const dark=read();
   return {light,dark};
  }finally{root.classList.toggle('dark',previous);}
 });
 expect(theme.light).toEqual({background:'20 40% 98%',foreground:'0 2% 11%',card:'0 0% 100%',primary:'20 86% 50%',muted:'22 17% 96%',border:'20 13% 90%',radius:'0.5rem',sidebar:'22 17% 96%'});
 expect(theme.dark).toEqual({background:'60 2% 12%',foreground:'0 0% 98%',card:'60 2% 16%',primary:'20 86% 50%',muted:'60 2% 22%',border:'60 2% 28%',radius:'0.5rem',sidebar:'60 2% 9%'});
 // The semantic palette and Tailwind dark: variants must follow the same root
 // class, including when the explicit preference is opposite to the OS.
 const originalDark=await page.evaluate(()=>document.documentElement.classList.contains('dark'));
 try{
  const status=page.getByTestId('theme-status');
  const observed=[];
  for(const [colorScheme,dark,tone] of [['light',true,'emerald-400'],['dark',false,'emerald-700']]){
   await page.emulateMedia({colorScheme});
   const expected=await page.evaluate(({dark,tone})=>{
    document.documentElement.classList.toggle('dark',dark);
    const probe=document.createElement('span');
    probe.style.color='var(--color-'+tone+')';
    document.body.appendChild(probe);
    const color=getComputedStyle(probe).color;
    probe.remove();
    return color;
   },{dark,tone});
   await expect(status).toHaveCSS('color',expected);
   observed.push(expected);
  }
  expect(observed[0]).not.toBe(observed[1]);
 }finally{
  await page.evaluate(dark=>document.documentElement.classList.toggle('dark',dark),originalDark);
  await page.emulateMedia({colorScheme:null});
 }
 await page.getByRole('button',{name:'Emit global notification'}).click();
 const toast=page.getByRole('alert').filter({hasText:'Fixture global notification'});
 await expect(toast).toBeVisible();
 await expect(toast).toHaveCSS('pointer-events','auto');
 await toast.getByRole('button',{name:'Dismiss notification'}).click();
 await expect(toast).toBeHidden();
}
async function verify(page,testInfo){
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await expect(page.getByRole('heading',{name:'Ocean primitive regression fixture'})).toBeVisible();
 const header=page.getByRole('button',{name:'Header control'});
 await expect(page.getByRole('navigation',{name:'Fixture navigation'})).toHaveCSS('z-index','200');
 await expect(header).toHaveCSS('width','32px');
 await expect(header).toHaveCSS('height','28px');
 await expect(header.locator('svg')).toHaveCSS('width','16px');
 await header.hover();
 await expect(page.getByRole('tooltip')).toBeVisible();
 // Without an aria-label Radix puts role=tooltip and data-state on the
 // visible content element itself, inside the popper wrapper.
 const tooltipContent=page.locator('[data-radix-popper-content-wrapper] [data-state][role="tooltip"]');
 await expect(tooltipContent).toBeVisible();
 await expect(tooltipContent).toHaveCSS('z-index','500');
 await expect(page.locator('[data-radix-popper-content-wrapper]').filter({has:page.getByRole('tooltip')})).toHaveCSS('z-index','500');
 const increment=page.getByRole('button',{name:'Increment'});
 await increment.hover();
 await increment.click();
 await expect(page.getByLabel('Clicks')).toHaveText('1');
 await expect(page.getByRole('button',{name:'Disabled',exact:true})).toBeDisabled();
 await expect(page.getByRole('link',{name:'Link'})).toHaveAttribute('href','#anchor');
 const email=page.getByRole('textbox',{name:'Email'});
 await email.fill('ocean@example.com');
 await expect(email).toHaveValue('ocean@example.com');
 await expect(email).toHaveCSS('height','36px');
 for(const profile of ['canonical']){
  const trigger=page.getByRole('button',{name:'Open '+profile+' dialog'});
  await trigger.click();
  const dialog=page.getByRole('dialog',{name:profile+' dialog'});
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS('z-index','400');
  await expect(dialog).toHaveCSS('position','fixed');
  await expect(dialog).toHaveCSS('border-radius','16px');
  await expect(dialog.getByRole('heading')).toHaveCSS('font-weight','500');
  await expect(dialog.getByRole('textbox')).toBeFocused();
  await dialog.getByRole('textbox').fill('edited');
  await expect(dialog.getByRole('textbox')).toHaveValue('edited');
  const modelSelect = dialog.getByRole('combobox',{name:'Fixture model'});
  await expect(modelSelect).toHaveCSS('height','40px');
  await expect(modelSelect).toHaveText('Flash');
  await modelSelect.click();
  const options = page.getByRole('listbox');
  await expect(options).toBeVisible();
  await expect(options).toHaveCSS('z-index','450');
  await expect(options).toHaveCSS('border-radius','16px');
  await expect(options.getByRole('option',{name:'Flash'})).toHaveAttribute('data-state','checked');
  await expect(options.getByRole('option',{name:'Unavailable'})).toHaveAttribute('data-disabled','');
  await options.getByRole('option',{name:'Pro',exact:true}).click();
  await expect(options).toBeHidden();
  await expect(modelSelect).toHaveText('Pro');
  await expect(dialog).toBeVisible();
  await expect(modelSelect).toBeFocused();
  await modelSelect.press('Enter');
  await expect(options).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(options).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox').fill('edited after select');
  await expect(dialog.getByRole('textbox')).toHaveValue('edited after select');
  await dialog.getByRole('button',{name:'Nested menu'}).click();
  const nestedMenu = page.getByRole('menu');
  await expect(nestedMenu).toBeVisible();
  await expect(nestedMenu).toHaveCSS('z-index','450');
  await nestedMenu.getByRole('menuitem',{name:'Nested choice'}).click();
  await expect(nestedMenu).toBeHidden();
  await expect(dialog).toBeVisible();
  await page.screenshot({path:testInfo.outputPath(profile+'-dialog.png'),animations:'disabled'});
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  const menuTrigger=page.getByRole('button',{name:'Open '+profile+' menu'});
  await menuTrigger.focus();
  await page.keyboard.press('Enter');
  const menu=page.getByRole('menu');
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCSS('z-index','300');
  await expect(menu).toHaveCSS('border-radius','16px');
  const item=menu.getByRole('menuitem',{name:'Select item'});
  await expect(item).toBeFocused();
  await expect(item.locator('svg')).toHaveCSS('width','16px');
  await expect(menu.getByRole('menuitem',{name:'Disabled item'})).toHaveAttribute('data-disabled','');
  await page.screenshot({path:testInfo.outputPath(profile+'-menu.png'),animations:'disabled'});
  await page.keyboard.press('Enter');
  await expect(page.getByLabel(profile+' selection')).toHaveText('selected');
  await expect(menu).toBeHidden();
  await expect(menuTrigger).toBeFocused();
 }
 // Exercise the same canonical visual tokens in both host themes.
 const originalDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
 try {
  for (const dark of [false, true]) {
   await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark);
   const cardColor = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'hsl(var(--card))';
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
   });
   for (const id of ['canonical-card','canonical-popover']) {
    const surface = page.getByTestId(id);
    await expect(surface).toHaveCSS('background-color',cardColor);
    await expect(surface).toHaveCSS('border-radius','16px');
   }
   await page.getByRole('button',{name:'Detail tooltip',exact:true}).hover();
   await expect(page.getByTestId('detail-tooltip')).toHaveCSS('background-color',cardColor);
   await expect(page.getByTestId('detail-tooltip')).toHaveCSS('border-radius','16px');
   await page.getByRole('button',{name:'Open confirmation'}).click();
   const confirm=page.getByRole('dialog',{name:'Delete fixture'});
   await expect(confirm).toBeVisible();
   await expect(confirm).toHaveCSS('background-color',cardColor);
   await expect(confirm).toHaveCSS('border-radius','16px');
   await expect(confirm.getByRole('heading')).toHaveCSS('font-weight','500');
   await expect(confirm.getByRole('button',{name:'Cancel',exact:true})).toHaveCSS('height','36px');
   await expect(confirm.getByRole('button',{name:'Delete',exact:true})).toHaveCSS('height','36px');
   await page.screenshot({path:testInfo.outputPath((dark?'dark':'light')+'-confirmation.png'),animations:'disabled'});
   await confirm.getByRole('button',{name:'Cancel',exact:true}).click();
   await expect(confirm).toBeHidden();
  }
 } finally {
  await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark),originalDark);
 }
 await expect(page.getByLabel('Confirmed deletions')).toHaveText('0');
 await page.getByRole('button',{name:'Open confirmation'}).click();
 await page.getByRole('dialog',{name:'Delete fixture'}).getByRole('button',{name:'Delete',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Delete fixture'})).toBeHidden();
 await expect(page.getByLabel('Confirmed deletions')).toHaveText('1');
 // Regression: menu → modal, modal cancel/confirm, unmount during selection,
 // and account popover dismissal must never leave document interaction locked.
 const body = page.locator('body');
 const outsideButton = page.getByRole('button',{name:'Increment',exact:true});
 const assertPageInteractive = async () => {
  await expect(body).not.toHaveCSS('pointer-events','none');
  const before = Number(await page.getByLabel('Clicks').innerText());
  await outsideButton.click();
  await expect(page.getByLabel('Clicks')).toHaveText(String(before + 1));
  await page.getByRole('textbox',{name:'Email'}).fill('restored@example.com');
  await expect(page.getByRole('textbox',{name:'Email'})).toHaveValue('restored@example.com');
 };
 for(const action of ['Cancel','Delete','Escape']){
  await page.getByRole('button',{name:'Open canonical menu'}).click();
  await expect(body).not.toHaveCSS('pointer-events','none');
  await page.getByRole('menuitem',{name:'Open deletion from menu'}).click();
  const confirmation=page.getByRole('dialog',{name:'Delete fixture'});
  await expect(confirmation).toBeVisible();
  await expect(body).toHaveCSS('pointer-events','none');
  if(action==='Escape') await page.keyboard.press('Escape');
  else await confirmation.getByRole('button',{name:action,exact:true}).click();
  await expect(confirmation).toBeHidden();
  await assertPageInteractive();
 }
 await page.getByRole('button',{name:'Transient menu'}).click();
 await page.getByRole('menuitem',{name:'Unmount menu'}).click();
 await expect(page.getByRole('button',{name:'Transient menu'})).toHaveCount(0);
 await assertPageInteractive();
 await page.getByRole('button',{name:'Open account fixture'}).click();
 await expect(page.getByText('Fixture Account',{exact:true})).toBeVisible();
 const helpTrigger=page.getByRole('button',{name:/^(Help|帮助)$/});
 await helpTrigger.hover();
 const helpLink=page.locator('a[href="https://github.com/PinkCar520/ocean#readme"]');
 const releasesLink=page.locator('a[href="https://github.com/PinkCar520/ocean/releases"]');
 const issueLink=page.locator('a[href="https://github.com/PinkCar520/ocean/issues/new"]');
 for(const link of [helpLink,releasesLink,issueLink]){
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('target','_blank');
 }
 const account=page.locator('[data-account-menu]');
 const submenu=page.locator('[data-account-submenu]:visible');
 await expect(account).toHaveCSS('border-radius','16px');
 await expect(submenu).toHaveCSS('border-radius','16px');
 await expect.poll(async()=>{
  const a=await account.boundingBox(), b=await submenu.boundingBox();
  return a&&b?Math.round(b.x-a.x-a.width):null;
 }).toBe(4);
 await expect(submenu).toHaveCSS('box-shadow',await account.evaluate(e=>getComputedStyle(e).boxShadow));
 await helpLink.hover();
 await expect(helpLink).toBeVisible();
 await assertPageInteractive();
 await expect(page.getByText('Fixture Account',{exact:true})).toBeHidden();
 await assertPageInteractive();
 expect(errors).toEqual([]);
}
async function verifyRunInteractions(page,testInfo){
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.getByRole('button',{name:'Test run interactions'}).click();
 const approval=page.getByRole('region',{name:'chat.run_approval.title'});
 const approve=approval.getByRole('button',{name:'chat.run_approval.approve',exact:true});
 await expect(approval.getByText('fixture-tool',{exact:true})).toBeVisible();
 await expect(approval.getByRole('button',{name:'chat.run_approval.approve_persistent',exact:true})).toBeVisible();
 await approve.click();
 await expect(approval.getByRole('alert')).toBeVisible();
 await approve.click();
 await expect.poll(async()=>JSON.parse(await page.getByLabel('Interaction requests').innerText())).toEqual([
  {path:'/api/runs/approval-run/approvals/approve-id/decide',body:{decision:'approved',scope:'once'}},
  {path:'/api/runs/approval-run/approvals/approve-id/decide',body:{decision:'approved',scope:'once'}}
 ]);
 await expect(page.getByLabel('Recovered sessions')).toHaveText('approval');
 await expect(approval).toBeHidden();
 await page.getByRole('button',{name:'Switch to inquiry session'}).click();
 const inquiry=page.getByRole('region',{name:'chat.run_inquiry.title'});
 await expect(inquiry).toBeVisible();
 await inquiry.getByRole('button',{name:'Blue',exact:true}).click();
 await expect(inquiry.getByText('Overview & Confirm')).toBeVisible();
 await page.screenshot({path:testInfo.outputPath('run-inquiry.png'),animations:'disabled'});
 await inquiry.getByRole('button',{name:'Submit answers'}).click();
 await expect.poll(async()=>JSON.parse(await page.getByLabel('Interaction requests').innerText()).at(-1)).toEqual(
  {path:'/api/runs/inquiry-run/inquiries/question-id/answer',body:{status:'answered',answers:{choice:'Blue'}}}
 );
 await expect(page.getByLabel('Recovered sessions')).toHaveText('approval,inquiry');
 await expect(inquiry).toBeHidden();
 expect(errors).toEqual([]);
}
async function verifyResourceIsolation(page){
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.getByRole('button',{name:'Test resource isolation'}).click();
 const region=page.getByRole('region',{name:'Resource identity isolation'});
 await expect(region.getByLabel('Pending old responses')).toHaveText('3');
 await expect(region.getByLabel('Project loading')).toHaveText('true');
 await expect(region.getByLabel('Bootstrap snapshot')).toHaveText('alpha-seed');
 await region.getByRole('button',{name:'Request expiry'}).click();
 await expect(region.getByLabel('Pending old responses')).toHaveText('4');
 await region.getByRole('button',{name:'Switch resource identity'}).click();
 await expect(region.getByLabel('Resource identity')).toHaveText('beta');
 await expect(region.getByLabel('Bootstrap snapshot')).toHaveText('beta:/api/knowledge-projects');
 await expect(region.getByLabel('Project snapshot', { exact: true })).toHaveText('beta:/api/knowledge-projects');
 await expect(region.getByLabel('Second project snapshot')).toHaveText('beta:/api/knowledge-projects');
 await expect(region.getByLabel('Skill snapshot')).toHaveText('beta:/api/skills?installed=true');
 await expect(region.getByLabel('Catalog snapshot')).toHaveText('beta:/api/skills/catalog');
 await region.getByRole('button',{name:'Release old responses'}).click();
 await expect(region.getByLabel('Pending old responses')).toHaveText('0');
 await expect(region.getByLabel('Expiry result')).toHaveText('401');
 await expect(region.getByLabel('Unauthorized count')).toHaveText('0');
 await region.getByRole('button',{name:'Request expiry'}).click();
 await expect(region.getByLabel('Expiry result')).toHaveText('401');
 await expect(region.getByLabel('Unauthorized count')).toHaveText('1');
 await region.getByRole('button',{name:'Refresh projects'}).click();
 await expect(region.getByLabel('Project loading')).toHaveText('false');
 await expect(region.getByLabel('Project snapshot', { exact: true })).toHaveText('beta:/api/knowledge-projects');
 await expect(region.getByLabel('Second project snapshot')).toHaveText('beta:/api/knowledge-projects');
 await expect(region.getByLabel('Skill snapshot')).toHaveText('beta:/api/skills?installed=true');
 await expect(region.getByLabel('Catalog snapshot')).toHaveText('beta:/api/skills/catalog');
 expect(errors).toEqual([]);
}
async function verifyManagement(page,testInfo){
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 let publicId=null, publicRequests=0, revokedRequests=0;
 await page.route('**/api/sessions/ui-fixture-share/shares',route=>route.fulfill({json:{data:[],publicShareId:publicId}}));
 await page.route('**/api/sessions/ui-fixture-share/public-share',async route=>{
  if(route.request().method()==='POST'){
   publicRequests++;
   expect(route.request().postDataJSON()).toEqual({leafId:'fixture-leaf'});
   publicId='fixture-public';
   await route.fulfill({json:{data:{id:publicId}}});
  }else if(route.request().method()==='DELETE'){
   revokedRequests++;publicId=null;await route.fulfill({json:{success:true}});
  }else await route.abort();
 });
 let mcp={id:'ui-fixture-mcp',name:'Fixture MCP',description:'Fixture connection',category:'pm',transport:'stdio',command:'node',args:[],env:{},status:'online',lastCheck:null,enabled:true};
 let deletionRequests=0,releaseFirstDelete;
 await page.route('**/api/mcp-servers',route=>route.fulfill({json:{data:mcp?[mcp]:[]}}));
 await page.route('**/api/mcp-servers/ui-fixture-mcp',async route=>{
  if(route.request().method()==='PUT'){
   mcp={...mcp,...route.request().postDataJSON()};
   await route.fulfill({json:{success:true,data:mcp}});
  }else if(route.request().method()==='DELETE'){
   deletionRequests++;
   if(deletionRequests===1){
    await new Promise(resolve=>{releaseFirstDelete=resolve});
    await route.fulfill({status:500,json:{message:'Fixture failure'}});
   }else{
    mcp=null;await route.fulfill({json:{success:true}});
   }
  }else await route.abort();
 });
 let folderCreates=0,projectCreates=0;
 await page.route('**/api/user/node/create-local-project',route=>{
  folderCreates++;
  return route.fulfill({json:{success:true,path:'/fixture/duplicate-name'}});
 });
 await page.route('**/api/knowledge-projects',route=>{
  if(route.request().method()!=='POST')return route.fallback();
  projectCreates++;
  return route.fulfill({json:{success:true,data:{id:'created-exact-id',name:'duplicate-name'}}});
 });
 await page.getByRole('button',{name:'Test management controls'}).click();
 const region=page.getByRole('region',{name:'Management fixture'});
 const desc=region.getByRole('textbox',{name:'Fixture description'});
 await desc.fill('line one\nline two');
 await expect(desc).toHaveValue('line one\nline two');
 const segments=region.getByRole('radiogroup',{name:'Fixture appearance'});
 const system=segments.getByRole('radio',{name:'System',exact:true});
 await expect(system).toHaveAttribute('aria-checked','true');
 await system.focus();
 await page.keyboard.press('ArrowRight');
 await expect(segments.getByRole('radio',{name:'Dark',exact:true})).toHaveAttribute('aria-checked','true');
 await expect(segments.getByRole('radio',{name:'Dark',exact:true})).toBeFocused();
 await page.keyboard.press('ArrowLeft');
 await expect(system).toHaveAttribute('aria-checked','true');
 await expect(region.getByText('Fixture saved',{exact:true})).toBeVisible();
 await region.getByRole('button',{name:'Dismiss notification'}).click();
 await expect(region.getByText('Fixture saved',{exact:true})).toBeHidden();
 const popTrigger=region.getByRole('button',{name:'Open management popover'});
 await popTrigger.click();
 const pop=page.getByRole('dialog',{name:'Management popover',exact:true});
 await expect(pop).toHaveCSS('z-index','300');
 await pop.getByRole('textbox',{name:'Popover description'}).fill('editable');
 await page.keyboard.press('Escape');
 await expect(pop).toBeHidden();
 await expect(popTrigger).toBeFocused();
 // Real sharing component: selecting a public scope must NOT publish until confirmed.
 const share=region.getByRole('button',{name:/^(Share chat|分享聊天)$/});
 await share.click();
 const sharePanel=page.getByRole('dialog',{name:/^(Share chat|分享聊天)$/});
 const scope=sharePanel.getByRole('combobox',{name:/^(General access|常规访问权限)$/});
 await expect(scope).toBeEnabled();
 await scope.click();
 const choices=page.getByRole('listbox');
 await expect(choices).toBeVisible();
 await choices.getByRole('option',{name:/^(Anyone with the link|所有人可访问（凭链接）)$/}).click();
 const publish=sharePanel.getByRole('button',{name:/^(Enable public link|启用公开链接)$/});
 await expect(publish).toBeVisible();
 expect(publicRequests).toBe(0);
 await sharePanel.getByRole('button',{name:/^(Cancel|取消)$/}).click();
 await expect(publish).toBeHidden();
 expect(publicRequests).toBe(0);
 await scope.click();
 await choices.getByRole('option',{name:/^(Anyone with the link|所有人可访问（凭链接）)$/}).click();
 await publish.click();
 await expect.poll(()=>publicRequests).toBe(1);
 await expect(publish).toBeHidden();
 // Nested Select escape must close only the list, not the form.
 await scope.click();
 await expect(choices).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(choices).toBeHidden();
 await expect(sharePanel).toBeVisible();
 await scope.click();
 await choices.getByRole('option',{name:/^(Only invited people can access|仅受邀用户可访问)$/}).click();
 await expect.poll(()=>revokedRequests).toBe(1);
 await expect(scope).toHaveText(/Only invited people can access|仅受邀用户可访问/);
 await sharePanel.getByRole('button',{name:/^(Close sharing panel|关闭分享浮层)$/}).click();
 await expect(sharePanel).toBeHidden();
 // The popover restores trigger focus asynchronously after closing. Wait for
 // that behavior before sending keyboard input to a different control.
 await expect(share).toBeFocused();
 // Real MCP server controls: preserve server state on cancel and failed deletion.
 const enabled=region.getByRole('switch',{name:'Fixture MCP: Enabled'});
 await expect(enabled).toHaveAttribute('aria-checked','true');
 const [toggle]=await Promise.all([
  page.waitForResponse(response=>new URL(response.url()).pathname==='/api/mcp-servers/ui-fixture-mcp' && response.request().method()==='PUT'),
  enabled.press('Space'),
 ]);
 expect(toggle.ok()).toBe(true);
 expect(toggle.request().postDataJSON()).toEqual({enabled:false});
 await expect(enabled).toHaveAttribute('aria-checked','false');
 await expect(sharePanel).toBeHidden();
 const deleteButton=region.getByRole('button',{name:'Delete Fixture MCP',exact:true});
 const confirm=page.getByRole('dialog',{name:/^(Delete MCP server|删除 MCP 服务器)$/});
 await deleteButton.click();
 await confirm.getByRole('button',{name:/^(Cancel|取消)$/}).click();
 await expect(confirm).toBeHidden();
 expect(deletionRequests).toBe(0);
 await deleteButton.click();
 const confirmButton=confirm.getByRole('button',{name:/^(Delete|删除)$/});
 try{
  await confirmButton.click();
  await expect.poll(()=>typeof releaseFirstDelete).toBe('function');
  await expect(confirmButton).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(confirm).toBeVisible();
  expect(deletionRequests).toBe(1);
 }finally{releaseFirstDelete?.()}
 await expect(confirm.getByRole('alert')).toBeVisible();
 await expect(confirmButton).toBeEnabled();
 await page.screenshot({path:testInfo.outputPath('management-confirmation-error.png'),animations:'disabled'});
 await confirmButton.click();
 await expect(confirm).toBeHidden();
 await expect(deleteButton).toBeHidden();
 expect(deletionRequests).toBe(2);
 await region.getByRole('button',{name:'Create fixture project'}).click();
 const projectDialog=page.getByRole('dialog',{name:'Create New Project'});
 await projectDialog.getByRole('textbox',{name:'Project name'}).fill('duplicate-name');
 await projectDialog.getByRole('button',{name:'Create',exact:true}).click();
 await expect(projectDialog).toBeHidden();
 await expect(region.getByLabel('Created project ID')).toHaveText('created-exact-id');
 expect(folderCreates).toBe(1);
 expect(projectCreates).toBe(1);
 await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
 expect(errors).toEqual([]);
}

async function verifyDesignContracts(page,testInfo){
 await page.getByRole('button',{name:'Test design contracts'}).click();
 const region=page.getByRole('region',{name:'Design contract fixture'});
 const picker=region.getByRole('group',{name:'Permission mode fixture'});
 const tiers=picker.locator('button[aria-pressed]');
 // Manual / Auto / Bypass: bypass is its own tier since #249.
 await expect(tiers).toHaveCount(3);
 const originalDark=await page.evaluate(()=>document.documentElement.classList.contains('dark'));
 try{
  for(const dark of [false,true]){
   const expected=await page.evaluate(dark=>{
    document.documentElement.classList.toggle('dark',dark);
    // Each probe starts with its final color before insertion. The global
    // reduced-motion duration override must not produce an intermediate color.
    const color=token=>{
     const probe=document.createElement('span');
     probe.style.setProperty('transition-property','none','important');
     probe.style.color=token;
     document.body.appendChild(probe);
     const value=getComputedStyle(probe).color;
     probe.remove();
     return value;
    };
    return {neutral:color('hsl(var(--foreground))'),warning:color('oklch(70.5% 0.213 47.604)'),danger:color('var(--status-danger)')};
   },dark);
   expect(expected.neutral).not.toBe(expected.warning);
   expect(expected.danger).not.toBe(expected.neutral);
   for(let index=0;index<3;index++){
    const tier=tiers.nth(index);
    await tier.click();
    await expect(picker.locator('button[aria-pressed="true"]')).toHaveCount(1);
    await expect(tier).toHaveAttribute('aria-pressed','true');
    const check=tier.locator(':scope > span:last-child svg');
    // The bypass tier (index 2) carries the warning check color.
    await expect(check).toHaveCSS('color',index===2?expected.warning:expected.neutral);
    await expect(check).toHaveCSS('width','16px');
    // All three permission tiers must retain readable labels on card and hover backgrounds.
    await tier.hover();
    const contrast = await tier.evaluate(button => {
    const labels = button.querySelectorAll(':scope > span.min-w-0 > span');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    const rgb = color => {
     ctx.clearRect(0,0,1,1);
     ctx.fillStyle = color;
     ctx.fillRect(0,0,1,1);
     return Array.from(ctx.getImageData(0,0,1,1).data);
    };
    const lum = color => color.slice(0,3).map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[0.2126,0.7152,0.0722][i],0);
    const root = getComputedStyle(document.documentElement);
    const backgrounds = ['--card','--muted'].map(name=>rgb('hsl('+root.getPropertyValue(name)+')'));
    return [...labels].flatMap(label=>{
     const fg=rgb(getComputedStyle(label).color);
     return backgrounds.map(bg=>{
      const alpha=fg[3]/255;
      const blended=fg.slice(0,3).map((v,i)=>v*alpha+bg[i]*(1-alpha));
      const a=lum(blended), b=lum(bg);
      return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
     });
    });
   });
   expect(contrast).toHaveLength(4);
    for(const ratio of contrast) expect(ratio).toBeGreaterThanOrEqual(4.5);
   }
   await expect(region.getByTestId('design-danger')).toHaveCSS('color',expected.danger);
   await page.screenshot({path:testInfo.outputPath((dark?'dark':'light')+'-design-contracts.png'),animations:'disabled'});
  }
 }finally{await page.evaluate(dark=>document.documentElement.classList.toggle('dark',dark),originalDark);}
 const history=region.getByRole('group',{name:'History fixture'});
 await expect(history.getByRole('heading',{level:1})).toHaveCSS('font-weight','500');
 await expect(history.getByRole('heading',{name:'Fixture conversation'})).toHaveCSS('font-weight','500');
 const search=history.getByRole('textbox');
 await expect(search).toHaveCSS('height','36px');
 const selectAll=history.getByRole('button').first();
 await expect(selectAll).toHaveCSS('height','36px');
 await expect(selectAll.locator('svg')).toHaveCSS('width','16px');
 await selectAll.click();
 for(const action of await history.getByRole('button').all()){
  await expect(action).toHaveCSS('height','36px');
  await expect(action.locator('svg')).toHaveCSS('width','16px');
 }
 await region.getByRole('button',{name:'Open submenu fixture'}).click();
 const trigger=page.getByRole('menuitem',{name:'Fixture submenu',exact:true});
 await trigger.hover();
 const content=page.getByTestId('fixture-submenu');
 await expect(content).toBeVisible();
 await expect.poll(async()=>{
  const a=await trigger.boundingBox(),b=await content.boundingBox();
  const side=await content.getAttribute('data-side');
  return a&&b?Math.round(side==='left'?a.x-b.x-b.width:b.x-a.x-a.width):null;
 }).toBe(4);
 await content.getByRole('menuitem',{name:'Select fixture submenu'}).click();
 await expect(region.getByLabel('Submenu selection')).toHaveText('selected');
 // Branch picker: hovering the Branch row expands the branch
 // submenu beside "Where to work" (main menu stays up), like the
 // "+" and model submenus; it must not swap the main panel away.
 const branchFixture=region.getByRole('group',{name:'Branch selector fixture'});
 await branchFixture.locator('[data-branch-pill]').click();
 const where=page.locator('[data-where-to-work]');
 await expect(where).toBeVisible();
 const branchRow=where.locator('[data-branch-row]');
 const branchPicker=page.locator('[data-branch-picker]');
 await expect(branchPicker).toBeHidden();
 await branchRow.hover();
 await expect(branchPicker).toBeVisible();
 await expect(where).toBeVisible();
 // Submenu attaches to the Branch row: SUBMENU_GAP (4) plus the
 // submenu surface's 1px border, since the picker div sits inside it.
 await expect.poll(async()=>{
  const a=await branchRow.boundingBox(),b=await branchPicker.boundingBox();
  return a&&b?Math.round(b.x-a.x-a.width):null;
 }).toBe(5);
 // Search inside the submenu filters without the menu typeahead
 // stealing focus, and ArrowLeft moves the caret, not the submenu.
 const branchSearch=branchPicker.locator('[data-branch-search]');
 await branchSearch.fill('easy');
 await expect(branchSearch).toHaveValue('easy');
 await expect(branchPicker.locator('[data-branch-option="fix/easy-batch"]')).toBeVisible();
 await expect(branchPicker.locator('[data-branch-option="feat/hover-submenu"]')).toBeHidden();
 await branchSearch.press('ArrowLeft');
 await expect(branchPicker).toBeVisible();
 await branchSearch.fill('');
 // Moving to another row collapses the submenu, main stays up.
 await where.locator('[data-new-worktree-row]').hover();
 await expect(branchPicker).toBeHidden();
 await expect(where).toBeVisible();
 // Hover again and pick: selection takes effect, submenu
 // collapses, "Where to work" stays up.
 await branchRow.hover();
 await expect(branchPicker).toBeVisible();
 await branchPicker.locator('[data-branch-option="feat/hover-submenu"]').click();
 await expect(branchFixture.getByLabel('Branch selection')).toHaveText('feat/hover-submenu');
 await expect(branchFixture.locator('[data-branch-pill]')).toContainText('feat/hover-submenu');
 await expect(branchPicker).toBeHidden();
 await expect(where).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(where).toBeHidden();
}

async function verifyArtifactTransport(page){
 const region=page.getByRole('region',{name:'Artifact transport fixture'});
 const link=region.locator('a[download="fixture.json"]');
 await expect(region.locator('pre')).toContainText('alpha');
 await expect(link).toHaveAttribute('href', /^blob:/);
 const oldUrl=await link.getAttribute('href');
 expect(await link.evaluate(async a=>JSON.parse(await (await fetch(a.href)).text()))).toEqual({identity:'alpha'});
 await region.getByRole('button',{name:'Switch artifact identity'}).click();
 await expect(region.locator('pre')).toContainText('beta');
 await expect(link).not.toHaveAttribute('href',oldUrl);
 expect(await link.evaluate(async a=>JSON.parse(await (await fetch(a.href)).text()))).toEqual({identity:'beta'});
 expect(await page.evaluate(async url=>{try{await fetch(url);return false}catch{return true}},oldUrl)).toBe(true);
}

async function verifyProjectNavigation(page){
 await page.getByRole('button',{name:'Test project navigation'}).click();
 const region=page.getByRole('region',{name:'Project navigation fixture'});
 await expect(region.getByLabel('Active project ID')).toHaveText('fixture-first');
 await page.getByRole('button',{name:'Slow project',exact:true}).click();
 await expect(region.getByLabel('Project destination')).toHaveText('fixture-slow');
 await expect(region.getByLabel('Pending project request')).toHaveText('true');
 await expect(region.getByLabel('Active project ID')).toHaveText('none');
 await page.keyboard.press('Control+k');
 const search=page.getByRole('dialog',{name:'Command Center'});
 await expect(search).toBeVisible();
 await search.getByRole('textbox').fill('Fast project');
 await search.getByRole('textbox').press('Enter');
 await expect(search).toBeHidden();
 await expect(region.getByLabel('Project destination')).toHaveText('fixture-fast');
 await expect(region.getByLabel('Active project ID')).toHaveText('fixture-fast');
 await region.getByRole('button',{name:'Release slow project'}).click();
 await expect(region.getByLabel('Pending project request')).toHaveText('false');
 await expect(region.getByLabel('Active project ID')).toHaveText('fixture-fast');
}

test('Next.js browser: native primitive interactions and style contracts',async({page},testInfo)=>{
 await page.goto('http://127.0.0.1:5191/engineering-ui-fixture');
 await verifyHostThemeAndToast(page);
 await verify(page,testInfo);
 await verifyRunInteractions(page,testInfo);
 await verifyResourceIsolation(page);
 await verifyManagement(page,testInfo);
 await verifyDesignContracts(page,testInfo);
 await verifyProjectNavigation(page);
 await verifyArtifactTransport(page);
});
test('Electron renderer: native primitive interactions and style contracts',async({},testInfo)=>{
 const electron=await _electron.launch({executablePath:desktopRequire('electron'),args:[path.join(root,'scripts/engineering/browser/electron-main.cjs'),'--no-sandbox'],env:{...process.env}});
 try{
  const page=await electron.firstWindow();
  await verifyHostThemeAndToast(page);
 await verify(page,testInfo);
 await verifyRunInteractions(page,testInfo);
 await verifyResourceIsolation(page);
 await verifyManagement(page,testInfo);
 await verifyDesignContracts(page,testInfo);
 await verifyProjectNavigation(page);
 await verifyArtifactTransport(page);
 }finally{await electron.close()}
});
