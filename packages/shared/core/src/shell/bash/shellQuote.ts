/** Reference parseForSecurity prechecks: reject parser/shell word-boundary
 * differentials before deriving literal authority. Quoted glob characters
 * can be data; unquoted globs remain executable shell expansion. */
export function literalPatternContext(source: string): boolean {
  let quote = '';
  for (const ch of source) {
    if (ch === '\\') return false;
    if (quote) {
      if (ch === quote) quote = '';
      else if (quote === '"' && (ch.charCodeAt(0) === 36 || ch.charCodeAt(0) === 96)) return false;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/[*?\[\]~$<>(){}#\x60]/.test(ch)) {
      return false;
    }
  }
  return !quote;
}

