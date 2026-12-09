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
