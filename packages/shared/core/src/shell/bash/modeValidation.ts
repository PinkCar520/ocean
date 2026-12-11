const ACCEPT_EDITS_ALLOWED_COMMANDS = [
  'mkdir',
  'touch',
  'rm',
  'rmdir',
  'mv',
  'cp',
  'sed',
] as const


export function referenceBashModeCandidate(mode: string, argv: readonly string[]): boolean {
  return mode === 'acceptEdits' && (ACCEPT_EDITS_ALLOWED_COMMANDS as readonly string[]).includes(argv[0] ?? '');
}

/** Adapt acceptEdits to a proven literal nonrecursive create subset.
 * Other reference mode candidates still require full mutation-path
 * validation; the mode must never bypass an explicit Ask or Deny. */
export function referenceBashCreatePaths(mode: string, argv: readonly string[]): string[] | undefined {
  if (!referenceBashModeCandidate(mode,argv)) return;
  const [exe,...args] = argv;
  if (exe !== 'mkdir' && exe !== 'touch') return;
  const paths: string[] = [];
  let options = true;
  for (const arg of args) {
    if (options && arg === '--') { options = false; continue; }
    if (options && arg.startsWith('-')) {
      if (exe === 'mkdir' && arg === '-p') continue;
      return;
    }
    if (!arg || arg.startsWith('-') || arg.startsWith('/') || arg.includes('~') || /[\x00-\x1f\x7f\\:*?[\]{}$]/.test(arg) ||
        arg.split('/').some(part => part === '..')) return;
    paths.push(arg);
  }
  return paths.length ? paths : undefined;
}


export interface BashTransferEvidence {
  kind:'cp'|'mv';
  sources:string[];
  destination:string;
}

/** A portable, literal cp/mv operand subset. This is restriction evidence,
 * not permission to copy, rename, overwrite or recursively traverse.
 * Flags that alter target interpretation (including -t/-T) need their
 * own validation and never inherit this evidence as an Allow. */
export function referenceBashTransferOperands(argv:readonly string[]):BashTransferEvidence|undefined {
  const kind=argv[0];
  if(kind!=='cp'&&kind!=='mv')return;
  const args=argv.slice(argv[1]==='--'?2:1);
  if(args.length<2||args.some(arg=>!arg||arg.startsWith('-')||
    /[\x00-\x1f\x7f\\*?\[\]{}$~]/.test(arg)))return;
  return {kind,sources:args.slice(0,-1),destination:args[args.length-1]};
}
