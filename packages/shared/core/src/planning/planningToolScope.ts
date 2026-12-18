/** The planning scope can only narrow the Run and operator ceilings. */
export function planningToolScope(requested: string[] | undefined, planOnly: unknown) {
  if (planOnly === undefined || planOnly === false) return requested;
  if (planOnly !== true) throw new Error('Invalid planning scope.');
  // code.diff 不在内：它落 CodeDiff 记录，plan 阶段只读不落库。
  const reads = ['local_file_read', 'NotebookRead', 'artifact.load', 'code.read', 'code.grep', 'code.glob'];
  return requested === undefined ? reads : requested.filter(name => reads.includes(name));
}
