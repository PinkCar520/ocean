import {execFileSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const webPrefixes=['apps/web/','packages/ui/','packages/contracts/'];
const webFiles=new Set(['pnpm-lock.yaml','pnpm-workspace.yaml','package.json','.npmrc','tsconfig.json','turbo.json','.github/workflows/website.yml']);
export function affectedProducts(paths){
 return {
  website:paths.some(p=>webFiles.has(p)||webPrefixes.some(prefix=>p.startsWith(prefix))),
  ios:paths.some(p=>p.startsWith('products/olo/')||p==='.github/workflows/olo-ios.yml')
 };
}

export function determineScope(event,sha,head,git=execFileSync){
 if(event!=='pull_request')return {website:false,ios:false};
 const commitId=/^[a-f0-9]{40}$/;
 if(!commitId.test(sha??'')||!commitId.test(head??''))throw Error('Missing PR commit identity');
 const call=args=>git('git',args,{encoding:'utf8',maxBuffer:64*1024*1024});
 if(call(['rev-parse','HEAD']).trim()!==sha)throw Error('PR checkout does not match event merge commit');
 const parents=call(['show','-s','--format=%P',sha]).trim().split(/\s+/);
 if(parents.length!==2||!commitId.test(parents[0])||parents[1]!==head)
  throw Error('PR checkout does not match event head and two-parent merge');
 // The event's base metadata can lag main when GitHub synthesizes this
 // merge. Compare the verified merge against the base it actually used.
 const paths=call(['diff','--name-only','--no-renames','-z',parents[0],sha,'--']).split('\0').filter(Boolean);
 return affectedProducts(paths);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const scope=determineScope(process.env.GITHUB_EVENT_NAME,process.env.GITHUB_SHA,process.env.PR_HEAD_SHA);
 appendFileSync(process.env.GITHUB_OUTPUT,Object.entries(scope).map(([key,value])=>key+'='+value+'\n').join(''));
 console.log(JSON.stringify(scope));
}
