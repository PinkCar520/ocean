/** Sed script evidence only: no JavaScript regex emulation or file mutation.
 * POSIX/GNU/BSD sed substitutions retain native execution semantics. */
export interface SedSubstitution {
  pattern: string;
  replacement: string;
  flags: string;
}
export function parseSedSubstitution(script:string): SedSubstitution | undefined {
  if (!script.startsWith('s/') || script.length>4096 ||
      /[;\x00-\x1f\x7f{}]/.test(script)) return;
  const fields:string[]=[];
  let value='';
  for(let i=2;i<script.length;i++){
    const ch=script[i];
    if(ch==='\\'){
      if(i+1>=script.length)return;
      // Only escaped slash/backslash in the supported grammar. Other escapes
      // may have GNU-specific semantics; leave them for explicit approval.
      const next=script[++i];
      if(next!=='/' && next!=='\\')return;
      value+=ch+next;
    }else if(ch==='/'){
      fields.push(value);value='';
      if(fields.length===2){
        const flags=script.slice(i+1);
        if(!fields[0] || !/^[gpimIM]*[1-9]?[gpimIM]*$/.test(flags))return;
        return {pattern:fields[0],replacement:fields[1],flags};
      }
    }else value+=ch;
  }
}
