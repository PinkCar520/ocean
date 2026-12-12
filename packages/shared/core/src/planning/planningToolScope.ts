/** The planning scope can only narrow the Run and operator ceilings. */
export function planningToolScope(requested: string[] | undefined, planOnly: unknown) {
  if (planOnly === undefined || planOnly === false) return requested;
  if (planOnly !== true) throw new Error('Invalid planning scope.');
  const reads = ['local_file_read', 'NotebookRead', 'artifact.load'];
  return requested === undefined ? reads : requested.filter(name => reads.includes(name));
}
