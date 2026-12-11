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
