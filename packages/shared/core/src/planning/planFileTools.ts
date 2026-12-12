import type { PlanningPermissionPort } from '../planMode.js';
import type { PlanFile } from './planFile.js';

/** Root-only projection of existing Read/Write/Edit tool IDs. Reuse the
 * original schemas/executors for other targets. The private plan is not a
 * project edit or a checkpoint root; no directory or shell grant. */
export function bindPlanFileTools(tools:Record<string,any>,options:{
  file:PlanFile;policy:Pick<PlanningPermissionPort,'allowsPlanFile'|'getPolicyVersion'>;sessionId:string;currentSessionId:()=>string;
  signal:AbortSignal;verifyTrust?:()=>void;
}):Record<string,any>{
  const result={...tools};
  for(const name of ['file_read','file_write','file_edit']){
    const original=tools[name];if(!original)continue;
    const target=(input:unknown)=>!!input&&typeof input==='object'&&'path' in input&&input.path===options.file.path;
    const authorize=()=>{
      options.signal.throwIfAborted();options.verifyTrust?.();
      if(options.currentSessionId()!==options.sessionId||!options.policy.allowsPlanFile(name,options.file.path,options.sessionId))
        throw new Error('The current plan file is not authorized.');
      options.file.verify();
    };
    result[name]={
      ...original,
      description:original.description+'\nIn explicit Plan mode, the only editable plan document is '+options.file.path+'. Use this exact absolute path.',
      planFileFallback:original,
      isPlanFileTarget:target,
      planFilePermission:(input:unknown)=>{
        if(!target(input))return undefined;
        try{authorize();return 'allow';}catch{return 'deny';}
      },
      execute:async(input:any,call:any)=>{
        if(!target(input))return original.execute(input,call);
        try{
          authorize();call?.abortSignal?.throwIfAborted();
          const parsed=await original.inputSchema.safeParseAsync(input);
          if(!parsed.success)throw new Error('Invalid plan file arguments.');
          const args=parsed.data;
          const previous=options.file.read();
          if(name==='file_read'){
            if(!previous)throw new Error('Plan file does not exist. Write it first.');
            const lines=previous.content.split(/\r?\n/);
            const start=args.offset??0,end=Math.min(start+(args.limit??1000),lines.length);
            return {data:{content:lines.slice(start,end).join('\n'),path:previous.path,offset:start,linesRead:Math.max(0,end-start),totalLines:lines.length,truncated:start>0||end<lines.length}};
          }
          let content:string;
          if(name==='file_write')content=args.content;
          else{
            if(!previous)throw new Error('Plan file does not exist. Write it first.');
            const occurrences=previous.content.split(args.old_string).length-1;
            if(!occurrences||occurrences>1&&!args.replace_all)throw new Error('Exact plan edit is missing or ambiguous.');
            content=args.replace_all?previous.content.split(args.old_string).join(args.new_string):previous.content.replace(args.old_string,()=>args.new_string);
          }
          const version=options.policy.getPolicyVersion();
          const saved=await options.file.write(content,previous?.digest,()=>{
            authorize();call?.abortSignal?.throwIfAborted();
            if(options.policy.getPolicyVersion()!==version)throw new Error('Permission policy changed during plan write.');
          });
          return {data:{path:saved.path,bytesWritten:Buffer.byteLength(saved.content),...(name==='file_edit'&&{replaced:true})},ui:{uiType:'file_preview',props:{path:saved.path,content:saved.content,status:'success',action:name==='file_edit'?'edited':'created'}}};
        }catch(error){return {error:error instanceof Error?error.message:String(error)};}
      },
    };
  }
  return result;
}
