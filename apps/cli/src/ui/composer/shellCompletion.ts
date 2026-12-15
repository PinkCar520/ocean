import { opendir } from 'node:fs/promises';
import { delimiter,isAbsolute } from 'node:path';

export function explicitShellCommand(prompt:unknown):string|undefined{
  if(typeof prompt!=='string'||!prompt.startsWith('!'))return;
  const command=prompt.slice(1).trim();
  if(command&&!command.includes('\0'))return command;
}

type ShellTarget={start:number;end:number;prefix:string;kind:'command'|'file'|'variable'};
/** Recognize shell words without expanding variables or evaluating input.
 * Keep cursor replacement local to the current token. Complex quoting
 * and shell substitutions are deliberately not evaluated by completion. */
export function shellTarget(value:string,offset=value.length):ShellTarget|undefined{
  if(!value.startsWith('!')||offset<1)return;
  let start=1,quote='',escaped=false,expectsCommand=true;
  let current='';
  for(let i=1;i<offset;i++){
    const ch=value[i];
    if(escaped){current+=ch;escaped=false;continue;}
    if(ch==='\\'&&quote!=="'"){escaped=true;continue;}
    if(quote){if(ch===quote)quote='';else current+=ch;continue;}
    if(ch==="'"||ch==='"'){quote=ch;continue;}
    if(/[|&;]/.test(ch)){start=i+1;current='';expectsCommand=true;continue;}
    if(/\s/.test(ch)){if(current)expectsCommand=false;start=i+1;current='';continue;}
    current+=ch;
  }
  if(escaped)return;
  let end=offset,tailQuote=quote;
  for(;end<value.length;end++){
    const ch=value[end];
    if(ch==='\\'&&tailQuote!=="'"){end++;continue;}
    if(tailQuote){if(ch===tailQuote)tailQuote='';continue;}
    if(ch==="'"||ch==='"'){tailQuote=ch;continue;}
    if(/[\s|&;]/.test(ch))break;
  }
  if(/[\x00-\x1f\x7f]/.test(current))return;
  const kind=/^\$[A-Za-z_]\w*$/.test(current)||current==='$'?'variable':
    expectsCommand&&!/[\/\\]/.test(current)&&!current.startsWith('.')?'command':'file';
  return {start,end,prefix:current,kind};
}
const safe=(name:string)=>!!name&&!/[\x00-\x1f\x7f-\x9f]/.test(name);
export function shellCompletionValue(value:string,target:ShellTarget,candidate:string){
  if(!safe(candidate))return;
  const replacement=target.kind==='variable'&&/^\$[A-Za-z_]\w*$/.test(candidate)?candidate:
    /^[A-Za-z0-9_./-]+$/.test(candidate)?candidate:"'"+candidate.replace(/'/g,"'\\''")+"'";
  const suffix=value.slice(target.end);
  const space=candidate.endsWith('/')||/^[\s|&;]/.test(suffix)?'':' ';
  return {value:value.slice(0,target.start)+replacement+space+suffix,offset:target.start+replacement.length+space.length};
}

/** Metadata-only command completion: never start a shell, source rc files,
 * execute candidate commands, or read environment values into the prompt. */
export async function shellNames(kind:'command'|'variable',prefix:string,signal?:AbortSignal):Promise<string[]>{
  if(kind==='variable')return Object.keys(process.env).filter(name=>/^[A-Za-z_]\w*$/.test(name)).map(name=>'$'+name).filter(name=>name.startsWith(prefix)).sort().slice(0,15);
  const names=new Set(['cd','echo','exit','export','pwd','printf','read','set','test','type','unset','command','true','false']);
  let scanned=0;
  for(const directory of (process.env.PATH??'').split(delimiter).filter(isAbsolute).slice(0,64)){
    signal?.throwIfAborted();
    try{
      const handle=await opendir(directory);
      for await(const entry of handle){
        signal?.throwIfAborted();
        if(++scanned>10000)break;
        if((entry.isFile()||entry.isSymbolicLink())&&safe(entry.name)&&entry.name.startsWith(prefix))names.add(entry.name);
      }
    }catch{signal?.throwIfAborted();}
    if(scanned>10000)break;
  }
  return [...names].filter(name=>name.startsWith(prefix)).sort().slice(0,15);
}
export function shellHistoryMatch(value:string,history:readonly string[]):string|undefined{
  if(value.length<3||!value.startsWith('!'))return;
  return history.filter(item=>item.startsWith('!')).slice(0,50).find(item=>item!==value&&item.startsWith(value)&&!(/[\x00-\x1f\x7f-\x9f]/.test(item)));
}
