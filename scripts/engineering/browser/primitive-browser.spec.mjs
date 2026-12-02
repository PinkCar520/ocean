import {test,expect,_electron} from '@playwright/test';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const desktopRequire=createRequire(path.join(root,'apps/desktop/package.json'));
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
 // Radix exposes a visually hidden role=tooltip span inside the visible content.
 const tooltipContent=page.locator('[data-radix-popper-content-wrapper] [data-state]').filter({has:page.getByRole('tooltip')});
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
 const approve=approval.getByRole('button',{name:'chat.run_approval.approve'});
 await expect(approval.getByText('fixture-tool',{exact:true})).toBeVisible();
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
test('Next.js browser: native primitive interactions and style contracts',async({page},testInfo)=>{
 await page.goto('http://127.0.0.1:5191/engineering-ui-fixture');
 await verify(page,testInfo);
 await verifyRunInteractions(page,testInfo);
 await verifyResourceIsolation(page);
});
test('Electron renderer: native primitive interactions and style contracts',async({},testInfo)=>{
 const electron=await _electron.launch({executablePath:desktopRequire('electron'),args:[path.join(root,'scripts/engineering/browser/electron-main.cjs'),'--no-sandbox'],env:{...process.env}});
 try{
  const page=await electron.firstWindow();
  await verify(page,testInfo);
 await verifyRunInteractions(page,testInfo);
 await verifyResourceIsolation(page);
 }finally{await electron.close()}
});
