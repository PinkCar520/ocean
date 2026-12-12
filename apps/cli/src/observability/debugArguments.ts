// Reference utils/debug.ts: --debug=pattern and --debug-to-stderr/-d2e.
// Keep the ordinary boolean --debug option from consuming a positional prompt.
export function normalizeDebugArguments(argv: readonly string[]): string[] {
  const result = argv.slice(0, 2);
  let endOfOptions = false;
  for (const value of argv.slice(2)) {
    if (value === '--') endOfOptions = true;
    if (!endOfOptions && value.startsWith('--debug=')) {
      const filter = value.slice('--debug='.length);
      result.push('--debug');
      if (filter) result.push('--debug-filter=' + filter);
    } else if (!endOfOptions && value === '-d2e') result.push('--debug-to-stderr');
    else result.push(value);
  }
  return result;
}
