import { parseSedSubstitution, type SedSubstitution } from './sedEditParser.js';

export type SedEvidence =
  | {kind:'print'; paths:string[]; scripts:string[]}
  | {kind:'substitution'; paths:string[]; scripts:string[]; substitution:SedSubstitution}
  | {kind:'edit'; paths:string[]; scripts:string[]; substitution:SedSubstitution};

/** Reference sedValidation responsibilities: flag allowlist, script/file
 * separation, print and substitution validation. Operate on proven argv,
 * not shell-quote output or arbitrary strings. Unknown semantics need review.
 * The edit result is descriptive evidence, never an automatic write grant. */
export function analyzeSed(argv:readonly string[]):SedEvidence|undefined {
  if(argv[0]!=='sed' || argv.length>128)return;
  let quiet=false, edit=false, printOnlyOption=false;
  const scripts:string[]=[],paths:string[]=[];
  let operands=false, explicitScript=false;
  for(let i=1;i<argv.length;i++){
    const arg=argv[i];
    if(/[\x00-\x1f\x7f]/.test(arg))return;
    if(!operands && arg==='--'){operands=true;continue;}
    if(!operands && arg.startsWith('-')){
      if(arg==='-e' || arg==='--expression'){
        if(i+1>=argv.length || paths.length || (scripts.length && !explicitScript))return;
        scripts.push(argv[++i]);explicitScript=true;continue;
      }
      if(arg.startsWith('--expression=')){
        if(paths.length || (scripts.length && !explicitScript))return;
        scripts.push(arg.slice('--expression='.length));explicitScript=true;continue;
      }
      if(arg==='-i' || arg==='--in-place'){
        if(edit || quiet || paths.length || scripts.length)return;
        // Bare -i is not portable between GNU and BSD. An edit candidate
        // remains review-only; never infer safe native write semantics.
        edit=true;continue;
      }
      if(arg==='--quiet'||arg==='--silent'){quiet=true;continue;}
      if(arg==='--zero-terminated'){printOnlyOption=true;continue;}
      if(['--regexp-extended','--posix'].includes(arg))continue;
      if(/^-[nErz]+$/.test(arg)){
        if(arg.includes('n'))quiet=true;
        if(arg.includes('z'))printOnlyOption=true;
        continue;
      }
      return;
    }
    if(!scripts.length){scripts.push(arg);continue;}
    // Options after an operand are not certified, including GNU permutation.
    if(arg.startsWith('-') || !arg)return;
    paths.push(arg);operands=true;
  }
  if(!scripts.length || scripts.some(s=>!s || s.length>4096 || /[\x00-\x1f\x7f]/.test(s)))return;
  if(!edit && quiet && scripts.every(s=>s.split(';').every(p=>/^(?:\d+(?:,\d+)?)?p$/.test(p.trim()))))
    return {kind:'print',paths,scripts};
  if(quiet || printOnlyOption || scripts.length!==1)return;
  const substitution=parseSedSubstitution(scripts[0]);
  if(!substitution)return;
  if(edit)return paths.length===1?{kind:'edit',paths,scripts,substitution}:undefined;
  // Reference stdout substitution is limited to stdin, no file operands.
  if(paths.length)return;
  return {kind:'substitution',paths,scripts,substitution};
}
export function sedCommandIsAllowedByAllowlist(argv:readonly string[]):boolean {
  const result=analyzeSed(argv);
  return !!result && result.kind!=='edit';
}
