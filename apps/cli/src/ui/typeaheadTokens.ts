/**
 * Cursor-aware token extraction and replacement adapted from
 * restored-src/src/hooks/useTypeahead.tsx (extractCompletionToken) and
 * restored-src/src/hooks/fileSuggestions.ts (applyFileSuggestion).
 * Only explicit, whitespace-delimited @ references are accepted by Ocean.
 */
const AT_TOKEN_HEAD_RE = /^@[\p{L}\p{N}\p{M}_\-./\\()[\]~:#]*/u;
const PATH_CHAR_HEAD_RE = /^[\p{L}\p{N}\p{M}_\-./\\()[\]~:#]+/u;

export type ReferenceToken = { token: string; startPos: number; isQuoted: boolean; query: string };

export function extractReferenceToken(text: string, cursorPos: number): ReferenceToken | undefined {
  if (!text || text.startsWith('/')) return;
  const before = text.slice(0, cursorPos);
  const after = text.slice(cursorPos);
  const quoted = /(?:^|\s)@"([^"\r\n]*)$/.exec(before);
  if (quoted) {
    const startPos = quoted.index + (quoted[0].startsWith('@') ? 0 : 1);
    const suffix = /^[^"\r\n]*"?/.exec(after)?.[0] ?? '';
    return { token: before.slice(startPos) + suffix, startPos, isQuoted: true, query: quoted[1] };
  }
  const atIdx = before.lastIndexOf('@');
  if (atIdx < 0 || (atIdx > 0 && !/\s/.test(before[atIdx - 1]!))) return;
  const fromAt = before.slice(atIdx);
  const head = AT_TOKEN_HEAD_RE.exec(fromAt)?.[0];
  if (head !== fromAt) return;
  const suffix = PATH_CHAR_HEAD_RE.exec(after)?.[0] ?? '';
  return { token: head + suffix, startPos: atIdx, isQuoted: false, query: head.slice(1) };
}

/** Adapted from findMidInputSlashCommand in the reference commandSuggestions.ts. */
export function findMidInputSlashCommand(input: string, cursorOffset: number) {
  if (input.startsWith('/')) return;
  const match = input.slice(0, cursorOffset).match(/\s\/([a-zA-Z0-9_:-]*)$/);
  if (!match || match.index === undefined) return;
  const startPos = match.index + 1;
  const fullCommand = input.slice(startPos + 1).match(/^[a-zA-Z0-9_:-]*/)?.[0] ?? '';
  return { token: '/' + fullCommand, startPos, partialCommand: match[1] };
}

/** Replace only the token, keeping the rest of the prompt and its cursor position. */
export function replaceCompletionToken(input: string, token: { token: string; startPos: number }, replacement: string) {
  const suffix = input.slice(token.startPos + token.token.length);
  const separator = /^\s/.test(suffix) ? '' : ' ';
  return {
    value: input.slice(0, token.startPos) + replacement + separator + suffix,
    cursorOffset: token.startPos + replacement.length + (separator ? 1 : suffix.startsWith(' ') ? 1 : 0),
  };
}
