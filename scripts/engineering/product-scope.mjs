import {execFileSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const webPrefixes=['apps/web/','packages/ui/','packages/contracts/'];
const webFiles=new Set(['pnpm-lock.yaml','pnpm-workspace.yaml','package.json','.npmrc','tsconfig.json','turbo.json','.github/workflows/website.yml']);
// Opt out only for audited terminal UI files; new/unknown paths fail closed.
const cliUiOnly = new Set(['App.tsx','permissions/ApprovalPrompt.tsx','auth/AuthUI.tsx','composer/MessageInput.tsx','conversation/MessageList.tsx','panels/McpPanel.tsx','panels/SkillsPanel.tsx','layout/StatusBar.tsx','conversation/ToolCallDisplay.tsx','design/tokens.ts','design/theme.ts','design/symbols.ts','design/tokens.spec.ts','design/symbols.spec.ts','tests/terminalRender.spec.tsx','markdown/Ansi.tsx','markdown/format.ts'].map(p=>'apps/cli/src/ui/'+p));
cliUiOnly.add('apps/cli/docs/design-system.md');
export function affectedProducts(paths){
 return {
  browser: paths.length === 0 || !paths.every(p=>cliUiOnly.has(p)),
  website:paths.some(p=>webFiles.has(p)||webPrefixes.some(prefix=>p.startsWith(prefix))),
  ios:paths.some(p=>p.startsWith('products/olo/')||p==='.github/workflows/olo-ios.yml')
 };
}

export function determineScope(event,sha,base,git=execFileSync){
 if(event!=='pull_request')return {website:false,ios:false,browser:true};
 if(!/^[a-f0-9]{40}$/.test(sha??'')||!/^[a-f0-9]{40}$/.test(base??''))throw Error('Missing PR commit identity');
 const call=args=>git('git',args,{encoding:'utf8',maxBuffer:64*1024*1024});
 if(call(['rev-parse','HEAD']).trim()!==sha||call(['rev-parse','HEAD^1']).trim()!==base)throw Error('PR checkout does not match event merge commit and base');
 const paths=call(['diff','--name-only','--no-renames','-z',base,sha,'--']).split('\0').filter(Boolean);
 return affectedProducts(paths);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const scope=determineScope(process.env.GITHUB_EVENT_NAME,process.env.GITHUB_SHA,process.env.PR_BASE_SHA);
 appendFileSync(process.env.GITHUB_OUTPUT,Object.entries(scope).map(([key,value])=>key+'='+value+'\n').join(''));
 console.log(JSON.stringify(scope));
}
