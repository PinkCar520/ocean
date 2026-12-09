/**
 * Only simple literal commands have enough evidence for automatic read-only
 * approval. Unsupported shell syntax remains on the interactive path.
 */
export function inspectBashCommand(input: Record<string, unknown>) {
  const command = input.command;
  if (typeof command !== 'string' || command.length > 4096 ||
      /[^\x20-\x7e]|[`$\\<>(){}\[\]*?!#]/.test(command)) {
    return { segments: [], reason: 'Shell syntax requires review' };
  }
  const segments = command.split(/&&|\|\||[;|]/).map(segment => segment.trim());
  if (segments.length > 12 || segments.some(segment => !segment || segment.includes('&') ||
      (!/^echo '[A-Za-z0-9 _=.-]*'$|^echo "[A-Za-z0-9 _=.-]*"$/.test(segment) && /['"]/.test(segment)))) {
    return { segments: [], reason: 'Shell syntax requires review' };
  }
  const unclassified = segments.find(segment => !(
    /^(?:pwd|git remote(?: -v| --verbose)?|git status(?: -sb| --short| --branch)*|git log(?: --oneline| -n [1-9][0-9]{0,2}| -[1-9][0-9]{0,2}| --oneline -[1-9][0-9]{0,2})?)$/.test(segment) ||
    /^echo (?:[A-Za-z0-9_=.-]+|'[A-Za-z0-9 _=.-]*'|"[A-Za-z0-9 _=.-]*")$/.test(segment) ||
    /^(?:head|tail) (?:-n )?-[1-9][0-9]{0,2}$|^(?:head|tail) -n [1-9][0-9]{0,2}$/.test(segment)
  ));
  return { segments, reason: input.cwd && input.cwd !== '.' ? 'An explicit working directory requires review'
    : unclassified ? 'Needs approval for ' + unclassified.slice(0, 160) : undefined };
}
