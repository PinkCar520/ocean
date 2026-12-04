import {test,expect} from '@playwright/test';
import {renderOAuthLogin} from '../../../apps/gateway/src/auth/oauth-login-page.ts';
import {renderOAuthCallback} from '../../../apps/cli/src/ui/oauth-callback-page.ts';

test('standalone OAuth hosts share the same visual shell',()=>{
 const login=renderOAuthLogin({}),callback=renderOAuthCallback(true);
 expect(login.match(/<style>([\s\S]*?)<\/style>/)[1]).toBe(callback.match(/<style>([\s\S]*?)<\/style>/)[1]);
 expect(login.match(/<div class="brand"[\s\S]*?<\/div>/)[0]).toBe(callback.match(/<div class="brand"[\s\S]*?<\/div>/)[0]);
});
for(const lang of ['en','zh'])for(const theme of ['light','dark']){
 test('OAuth browser surfaces '+lang+' '+theme,async({browser},info)=>{
  const zh=lang==='zh',language=zh?'zh-CN':'en-US';
  const context=await browser.newContext({locale:language,colorScheme:theme,viewport:{width:390,height:844}});
  const page=await context.newPage();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const input={redirectUri:'http://127.0.0.1:58080/callback',state:'fixture-state',port:'58080',language};
  let loginAttempts=0;
  const login=renderOAuthLogin(input);
  await page.route('http://oauth.test/**',async route=>{
   const url=new URL(route.request().url());
   if(url.pathname==='/authorize')return route.fulfill({contentType:'text/html',body:login});
   if(url.pathname==='/api/auth/login'){
    expect(route.request().postDataJSON()).toEqual({email:'tester@example.com',password:'fixture-password'});
    loginAttempts++;
    return route.fulfill({json:loginAttempts===1?{message:'fixture failure'}:{access_token:'fixture-token'}});
   }
   if(url.pathname==='/api/auth/oauth/callback'){
    expect(url.searchParams.get('token')).toBe('fixture-token');
    expect(url.searchParams.get('redirect_uri')).toBe(input.redirectUri);
    expect(url.searchParams.get('state')).toBe(input.state);
    expect(url.searchParams.get('port')).toBe(input.port);
    return route.fulfill({contentType:'text/html',body:renderOAuthCallback(true,language)});
   }
   if(url.pathname==='/missing')return route.fulfill({contentType:'text/html',body:renderOAuthCallback(false,language)});
   return route.fulfill({status:404,body:''});
  });
  async function capture(name){
   expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
   const scheme=await page.locator('html').evaluate(el=>getComputedStyle(el).colorScheme);
   expect(scheme).toBe(theme);
   await page.screenshot({path:info.outputPath(name+'.png'),fullPage:true,animations:'disabled'});
  }
  try{
   await page.goto('http://oauth.test/authorize');
   const email=page.getByLabel(zh?'邮箱':'Email',{exact:true});
   const password=page.getByLabel(zh?'密码':'Password',{exact:true});
   const submit=page.getByRole('button',{name:zh?'登录并授权':'Sign in & authorize'});
   await expect(submit).toBeVisible();
   await capture('login');
   await email.fill('tester@example.com');
   await password.fill('fixture-password');
   await submit.click();
   await expect(page.getByRole('alert')).toBeVisible();
   await expect(submit).toBeEnabled();
   await capture('login-error');
   await submit.click();
   await expect(page.getByRole('heading',{name:zh?'已收到授权':'Authorization received'})).toBeVisible();
   await capture('callback-received');
   await page.goto('http://oauth.test/missing');
   await expect(page.getByRole('heading',{name:zh?'授权未完成':'Authorization incomplete'})).toBeVisible();
   await capture('callback-missing');
   expect(loginAttempts).toBe(2);
   expect(errors).toEqual([]);
  }finally{await context.close();}
 });
}
