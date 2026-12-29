import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {auditUi,discoverPairs} from './ui-primitive-audit.mjs';
import { countDesignColors, auditDesignColors } from './ui-design-color-audit.mjs';
test('compares emitted AST and types, normalizes resolved imports, preserves real style changes',t=>{
 const root=realpathSync(mkdtempSync(path.join(os.tmpdir(),'ocean-ui-audit-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const files={
  'packages/ui/tsconfig.json':'{"compilerOptions":{"module":"esnext","moduleResolution":"bundler","strict":true},"include":["src"]}',
  'packages/ui/src/lib/utils.ts':'export const value = 1;',
  'packages/ui/src/components/match.ts':'import {value} from "../lib/utils"; export const primitive=(x:number)=>value+x;',
  'packages/ui/src/components/ui/match.ts':"import { value } from '../../lib/utils';\nexport const primitive = (x: number) => value + x;",
  'packages/ui/src/components/different.ts':'export const primitive=(x:string)=>"z-50"+x;',
  'packages/ui/src/components/ui/different.ts':'export const primitive=(x:string)=>"z-[10000]"+x;',
  'packages/ui/src/components/other.ts':'export const primitive=0;'
 };
 for(const [name,content] of Object.entries(files)){const absolute=path.join(root,name);mkdirSync(path.dirname(absolute),{recursive:true});writeFileSync(absolute,content)}
 const tracked=Object.keys(files),report={revision:null,files:tracked.map(p=>({path:p,sha256:createHash('sha256').update(files[p]).digest('hex')})),edges:[],unknownDynamicReferences:[],entryPoints:[],symbolUsages:[]};
 assert.equal(discoverPairs(tracked).length,2);
 const result=auditUi(root,tracked,report);
 assert.equal(result.summary.structuralMatchCandidates,1);
 const matched=result.records.find(r=>r.left.endsWith('/match.ts'));
 assert.equal(matched.runtimeAstMatch,true);assert.equal(matched.apiMatch,true);
 const changed=result.records.find(r=>r.left.endsWith('/different.ts'));
 assert.equal(changed.runtimeAstMatch,false);assert.deepEqual(changed.literalDifferences,{leftOnly:['z-50'],rightOnly:['z-[10000]']});
 report.files[0].sha256='stale';
 const original=report.files.find(x=>x.path===matched.left);original.sha256='stale';
 assert.throws(()=>auditUi(root,tracked,report),/missing or stale/);
});

test('does not count pure symbol-identical reexports as duplicate implementations',t=>{
 const root=realpathSync(mkdtempSync(path.join(os.tmpdir(),'ocean-ui-alias-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const files={
  'packages/ui/tsconfig.json':'{"compilerOptions":{"module":"esnext","moduleResolution":"bundler","strict":true},"include":["src"]}',
  'packages/ui/src/components/button.ts':'export { Button } from "./ui/button"; export type { Props } from "./ui/button";',
  'packages/ui/src/components/ui/button.ts':'export const Button = (p: Props) => p.label; export interface Props {label:string;}',
  'packages/ui/src/components/input.ts':'export { Input } from "./ui/input"; console.log("side effect");',
  'packages/ui/src/components/ui/input.ts':'export const Input = () => "input";'
 };
 for(const [name,content] of Object.entries(files)){const absolute=path.join(root,name);mkdirSync(path.dirname(absolute),{recursive:true});writeFileSync(absolute,content)}
 const tracked=Object.keys(files),report={revision:null,files:tracked.map(p=>({path:p,sha256:createHash('sha256').update(files[p]).digest('hex')})),edges:[],unknownDynamicReferences:[],entryPoints:[],symbolUsages:[]};
 const result=auditUi(root,tracked,report);
 assert.equal(result.summary.compatibilityReexports,1);
 assert.equal(result.records.find(r=>r.left.endsWith('/button.ts')).classification,'compatibility-reexport');
 assert.equal(result.records.find(r=>r.left.endsWith('/input.ts')).classification,'differences-or-unproven');
});

test('hosts import the canonical shared theme without redeclaring product tokens',()=>{
 const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
 const shared=read('packages/ui/src/styles/index.css');
 const tokens=read('packages/ui/src/styles/tokens.css');
 const web=read('apps/web/src/index.css');
 const desktop=read('apps/desktop/src/renderer/src/index.css');
 assert.match(web,/@import "@ocean\/ui\/styles";/);
 assert.match(desktop,/@import "@ocean\/ui\/styles\/index\.css";/);
 assert.match(shared,/@import "\.\/tokens\.css";/);
 const declarations=css=>new Set(Array.from(css.replace(/\/\*[\s\S]*?\*\//g,'').matchAll(/(--[\w-]+)\s*:/g),match=>match[1]));
 // Token values live in tokens.css; index.css only bridges them into
 // Tailwind. Hosts must redeclare neither side.
 const sharedTokens=new Set([...declarations(shared),...declarations(tokens)]);
 assert.ok(sharedTokens.size>=30,'canonical shared stylesheet must contain the theme tokens');
 for(const [host,css] of [['Web',web],['Desktop',desktop]]){
  assert.doesNotMatch(css,/@theme\s*\{/);
  assert.doesNotMatch(css,/@custom-variant\s+dark\b/);
  assert.doesNotMatch(css,/@plugin\s+["'](?:tailwindcss-animate|@tailwindcss\/typography)/);
  for(const token of declarations(css)) assert.ok(!sharedTokens.has(token),`${host} redeclares shared token ${token}`);
 }
 assert.ok(sharedTokens.has('--color-on-primary'));
 assert.ok(sharedTokens.has('--font-display'));
 assert.ok(declarations(tokens).has('--background'));
 assert.ok(declarations(tokens).has('--ocean-shadow-overlay'));
 assert.ok(!declarations(shared).has('--ocean-shadow-overlay'));
 assert.ok(sharedTokens.has('--animate-cursor-blink'));
 assert.match(shared,/@theme\s*\{/);
 assert.match(shared,/@custom-variant\s+dark\s*\(&:where\(\.dark,\s*\.dark\s*\*\)\);/);
 assert.match(shared,/@import "\.\/conversation-find\.css";/);
 assert.doesNotMatch(read('apps/web/src/app/layout.tsx'),/::highlight\(ocean-conversation-match/);
 assert.match(web,/\.glass-panel\s*\{/);
 assert.match(desktop,/\.titlebar-drag\s*\{/);
});

test('Web and Desktop mount the same global notification receiver',()=>{
 const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
 for(const p of ['apps/web/src/App.tsx','apps/web/src/components/AuthClient.tsx','apps/desktop/src/renderer/src/App.tsx']){
  const source=read(p);
  assert.match(source,/import \{ Toaster \} from ['"]@ocean\/ui\/components\/GlobalToast['"]/);
  assert.match(source,/<Toaster\s*\/>/);
 }
});


test('both application hosts bind composer navigation and use the created project identity',()=>{
 const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
 const web=read('apps/web/src/App.tsx').match(/<ChatSession\b[\s\S]*?\/>/)?.[0]??'';
 const desktop=read('apps/desktop/src/renderer/src/App.tsx').match(/<ChatSession\b[\s\S]*?\/>/)?.[0]??'';
 assert.match(web,/onMainTabChange=\{handleMainTabChange\}/);
 assert.match(web,/onOpenProject=\{openProject\}/);
 assert.match(desktop,/onMainTabChange=/);
 assert.match(desktop,/onOpenProject=/);
 const session=read('packages/ui/src/components/ChatSession.tsx');
 assert.match(session,/onOpenProject=\{onOpenProject\}/);
 const composer=read('packages/ui/src/components/chat/ChatInput.tsx');
 assert.match(composer,/setActiveProjectId\(project.id\)/);
 assert.match(composer,/onOpenProject\?\.\(project.id\)/);
 assert.doesNotMatch(composer,/newProj\s*=.*\.find\(/);
});


test('both hosts synchronize appearance preferences through the tested shared implementation',()=>{
  const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
  for(const p of ['apps/web/src/App.tsx','apps/desktop/src/renderer/src/App.tsx']){
    const source=read(p);
    assert.match(source,/import \{ syncAppearancePreferences \} from ['"]@ocean\/ui\/lib\/appearance-preferences['"]/);
    assert.match(source,/return syncAppearancePreferences\(user\?\.preferences, i18n\)/);
    assert.doesNotMatch(source,/matchMedia\('\(prefers-color-scheme: dark\)'\)/);
  }
  assert.match(read('packages/ui/src/components/Settings/SettingsContext.tsx'),/applyPreferredTheme\(updates.theme\)/);
});


test('project entry points share the host destination and keep the selected project identity',()=>{
  const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
  for(const p of ['apps/web/src/App.tsx','apps/desktop/src/renderer/src/App.tsx']){
    const source=read(p);
    assert.match(source,/<Sidebar\b[\s\S]*?onOpenProject=\{openProject\}/);
    assert.match(source,/<ChatSession\b[\s\S]*?onOpenProject=\{openProject\}/);
    assert.match(source,/<Projects\b[\s\S]*?onOpenProject=\{\(project\) => openProject\(project.id\)\}/);
  }
  const sidebar=read('packages/ui/src/components/Sidebar.tsx');
  assert.match(sidebar,/onSelectProject=\{selectProject\}/);
  assert.match(sidebar,/onClick=\{\(\) => selectProject\(proj.id\)\}/);
  assert.match(sidebar,/selectProject\(project.id\)/);
});


test('both hosts use vendored fonts and the shared semantic design tokens',()=>{
 const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
 const css=read('packages/ui/src/styles/index.css');
 const tokens=read('packages/ui/src/styles/tokens.css');
 const fonts=[['Inter','047c92f6e2212473dc436020afed689527076d44'],['Manrope','75274da58537d6123b14f2cd0c355ad4681fc2b3']];
 for(const [name,sha] of fonts){
  const data=readFileSync(new URL('../../packages/ui/src/styles/fonts/'+name+'.ttf',import.meta.url));
  const blob=createHash('sha1').update('blob '+data.length+String.fromCharCode(0)).update(data).digest('hex');
  assert.equal(blob,sha);
  assert.ok(css.includes('url("./fonts/'+name+'.ttf")'));
  assert.match(read('packages/ui/src/styles/fonts/'+name+'-OFL.txt'),/SIL OPEN FONT LICENSE/);
 }
 assert.ok(!read('apps/desktop/src/renderer/index.html').includes('fonts.googleapis.com/css2'));
 for(const token of ['status-success','status-warning','status-info','status-danger']){
  assert.ok(css.includes('--color-'+token+':'));
  // Light + dark definitions in tokens.css, incognito restore in index.css.
  assert.equal([...(tokens+css).matchAll(new RegExp('--'+token+':','g'))].length,3);
 }
 assert.match(read('packages/ui/src/components/ui/overlay-styles.ts'),/shadow-ocean-overlay/);
});


test('approved chat design contracts are wired into production components',()=>{
 const read=p=>readFileSync(new URL('../../packages/ui/src/components/'+p,import.meta.url),'utf8');
 assert.match(read('ui/overlay-styles.ts'),/SUBMENU_GAP = 4/);
 assert.match(read('ui/dropdown-menu.tsx'),/sideOffset = SUBMENU_GAP/);
 assert.equal([...read('chat/ChatInput.tsx').matchAll(/<DropdownMenuSubContent\s+sideOffset=\{8\}/g)].length, 2);
 assert.match(read('chat/ChatInput.tsx'),/from-background via-background/);
 assert.doesNotMatch(read('ChatSession.tsx'),/bg-\[#(?:eeece9|fcfcfc)\]/i);
 assert.match(read('ApprovalCenter.tsx'),/m\.warn \? 'text-orange-500' : 'text-foreground'/);
 assert.match(read('AllChatsManager.tsx'),/<h1 className="text-2xl font-sans font-medium/);
 assert.match(read('AllChatsManager.tsx'),/<h3 className="text-sm font-medium/);
 assert.match(read('SettingsModal.tsx'),/CHAT_OVERLAY_SURFACE/);
 assert.doesNotMatch(read('Sidebar.tsx'),/DropdownMenuContent[^\n]*shadow-/);
});


test('migrated business state styles cannot reintroduce hardcoded status colors or host thinking overrides',()=>{
 const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
 for(const name of ['ApprovalCard']){
  const source=read('packages/ui/src/components/'+name+'.tsx');
  assert.doesNotMatch(source,/(?:text|bg|border)-\[#(?:F59E0B|D97706|10B981|059669|F43F5E|DC2626|3B82F6|6B7280|4B5563|716B67)\]/i);
  assert.match(source,/text-status-(?:success|warning|danger|info)/);
 }
 assert.doesNotMatch(read('apps/web/src/index.css'),/\.thinking-pill--active\s*\{/);
 assert.match(read('packages/ui/src/styles/index.css'),/\.thinking-pill--active\s*\{\s*@apply bg-primary\/10 text-thinking-active;/);
 assert.doesNotMatch(read('packages/ui/src/components/chat/ChatMessage.tsx'),/bg-\[#4A443F\]/i);
});


test('design color budgets reject new values, growth and stale allowances',t=>{
 const root=realpathSync(mkdtempSync(path.join(os.tmpdir(),'ocean-design-colors-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(path.join(root,'ui'));
 const file=path.join(root,'ui','Example.tsx');
 const policy={roots:['ui'],records:{'ui/Example.tsx':{disposition:'legacy-debt',reason:'fixture',literals:{'#abcdef':1,'text-red-500':1}}}};
 writeFileSync(file,'<div className="bg-[#ABCDEF] text-red-500" />');
 assert.deepEqual(countDesignColors(readFileSync(file,'utf8')),{'#abcdef':1,'text-red-500':1});
 assert.deepEqual(auditDesignColors(root,policy).violations,[]);
 writeFileSync(file,'<div className="bg-[#abcdef] text-red-500 hover:text-red-500 text-blue-500" />');
 const added=auditDesignColors(root,policy).violations;
 assert.ok(added.some(x=>x.literal==='text-blue-500'&&x.kind==='growth'));
 assert.ok(added.some(x=>x.literal==='text-red-500'&&x.kind==='growth'));
 writeFileSync(file,'<div className="bg-card" />');
 assert.ok(auditDesignColors(root,policy).violations.every(x=>x.kind==='stale-budget'));
 writeFileSync(path.join(root,'ui','New.tsx'),'<span className="text-green-500" />');
 assert.ok(auditDesignColors(root,policy).violations.some(x=>x.path==='ui/New.tsx'&&x.kind==='growth'));
});

test('all production UI files respect the reviewed design color baseline',()=>{
 const root=fileURLToPath(new URL('../../',import.meta.url));
 const policy=JSON.parse(readFileSync(new URL('./ui-design-color-baseline.json',import.meta.url),'utf8'));
 const result=auditDesignColors(root,policy);
 assert.ok(result.scanned>0);
 assert.deepEqual(result.violations,[],JSON.stringify(result.violations,null,2));
});
