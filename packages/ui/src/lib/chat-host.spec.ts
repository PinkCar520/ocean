import { describe, expect, it, vi } from 'vitest';
import { createBrowserChatHost } from './chat-host';
import { sessionUsagePath } from './useSessionUsage';
describe('chat host boundary',()=>{
  it('has no browser requirement on the server and fails clipboard explicitly',async()=>{
    const host=createBrowserChatHost(()=>undefined);
    expect(host.readMode('search')).toBe(false);
    expect(()=>host.writeMode('search',true)).not.toThrow();
    expect(host.consumeHomepagePrompt()).toBeNull();
    await expect(host.copyText('hello')).rejects.toThrow('Clipboard unavailable');
  });
  it('preserves storage keys, query state, prompt limit and clipboard dispatch',async()=>{
    const values=new Map<string,string>();
    const replaceState=vi.fn();
    const writeText=vi.fn(async (_text:string)=>{});
    const fake={sessionStorage:{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)},location:{pathname:'/app',search:'?prompt='+ 'a'.repeat(8100)+'&other=1',hash:'#x'},history:{state:{key:'keep'},replaceState},navigator:{clipboard:{writeText}}} as unknown as Window;
    const host=createBrowserChatHost(()=>fake);
    host.writeMode('search',true);host.writeMode('knowledge',false);
    expect(values.get('ocean_search_mode')).toBe('1');
    expect(host.readMode('search')).toBe(true);
    expect(host.readMode('knowledge')).toBe(false);
    expect(host.consumeHomepagePrompt()).toBe('a'.repeat(8000));
    expect(replaceState).toHaveBeenCalledWith({key:'keep'},'','/app?other=1#x');
    await host.copyText('hello');expect(writeText).toHaveBeenCalledWith('hello');
  });
  it('encodes usage identity and does not request a new session',()=>{
    expect(sessionUsagePath(null,'model',null)).toBeNull();
    expect(sessionUsagePath('a/b','m+1','leaf?')).toBe('/api/chat/sessions/a%2Fb/usage?modelId=m%2B1&leafId=leaf%3F');
    expect(sessionUsagePath('s','auto','leaf')).toBe('/api/chat/sessions/s/usage?leafId=leaf');
    expect(sessionUsagePath('s','auto',null)).toBe('/api/chat/sessions/s/usage?');
  });
});
