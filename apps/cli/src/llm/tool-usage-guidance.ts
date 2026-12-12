/** Model-facing guidance only. The runtime's schemas and authorization remain authoritative.
 * Keep tool routing consistent with the actual catalog, including restricted sessions.
 */
export function toolUsageGuidance(
  hostName: string,
  exposedName: (hostId: string) => string | undefined,
): string {
  const read = exposedName('file_read');
  const grep = exposedName('grep');
  const glob = exposedName('glob');
  const edit = exposedName('file_edit');
  const write = exposedName('file_write');
  switch (hostName) {
    case 'bash': {
      const lines = [
        'Use shell execution for builds, tests, Git, and other operations that need a subprocess.',
        'Use dedicated tools where available for the current request; use a shell alternative only when the dedicated operation cannot express the task or the user specifically requests it. Never use a shell alternative to bypass a denial.',
      ];
      if (read) lines.push(`For file contents or line ranges, choose ${read} rather than cat, head, tail, or sed.`);
      if (grep) lines.push(`For content and symbol searches, choose ${grep} rather than grep or rg commands.`);
      if (glob) lines.push(`For discovering files by name pattern, choose ${glob} rather than find or recursive ls.`);
      if (edit) lines.push(`For targeted source changes, choose ${edit} rather than shell substitutions.`);
      if (write) lines.push(`For creating or replacing a file, choose ${write} rather than shell redirection or heredocs.`);
      lines.push(
        'Keep independent commands separate; combine dependent commands only when needed. Prefer the working-directory argument over an unnecessary cd prefix.',
        'Run validation commands directly, preserving their exit status. Do not pipe tests or type checks into head or tail in a way that conceals failure.',
        'Inspect only what is needed for the requested task and stop once the evidence is sufficient.',
      );
      return lines.join('\n');
    }
    case 'file_read':
      return 'Prefer this tool for inspecting known source files and precise line ranges. Narrow the range when the relevant location is known; avoid rereading unchanged material without a reason.';
    case 'grep':
      return 'Prefer this tool for locating text, symbols and references inside files. Narrow the directory or file pattern and request matching lines when line-level evidence is needed.';
    case 'glob':
      return 'Prefer this tool for discovering files by path or filename patterns; narrow the search root when known.';
    case 'file_edit':
      return 'Prefer this tool for a targeted change to an existing file. Read the relevant content first when necessary and keep changes limited to the requested scope.';
    case 'file_write':
      return 'Use this tool for a new file or an intentionally complete replacement. For a small change to an existing file, prefer the dedicated edit tool when available.';
    default:
      return '';
  }
}
