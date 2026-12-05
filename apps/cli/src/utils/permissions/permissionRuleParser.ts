/** Reference escaping and whole-tool notation, adapted to Ocean's existing
 * Core rule grammar. Malformed text is rejected rather than broadened. */
export type PermissionRuleValue = { toolName: string; ruleContent?: string };
export function escapeRuleContent(content: string): string {
  return content.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}
export function unescapeRuleContent(content: string): string {
  return content.replace(/\\\(/g, '(').replace(/\\\)/g, ')').replace(/\\\\/g, '\\');
}
export function permissionRuleValueToString(value: PermissionRuleValue): string {
  return value.ruleContent ? value.toolName + '(' + escapeRuleContent(value.ruleContent) + ')' : value.toolName;
}
function isEscaped(text: string, index: number): boolean {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) count++;
  return count % 2 === 1;
}
export function permissionRuleValueFromString(text: string): PermissionRuleValue {
  const pattern = text.trim();
  if (!pattern || pattern.length > 512 || /[\u0000-\u001f\u007f]/.test(pattern)) throw new Error('Enter a tool name or Tool(specifier).');
  const open = pattern.indexOf('(');
  const toolName = open === -1 ? pattern : pattern.slice(0, open);
  if (!/^[A-Za-z0-9_.:*?-]+$/.test(toolName)) throw new Error('Invalid permission tool name.');
  if (open === -1) return { toolName };
  if (!pattern.endsWith(')') || isEscaped(pattern, pattern.length - 1)) throw new Error('Invalid permission rule parentheses.');
  // Raw balanced parentheses inside command patterns remain valid input.
  let depth = 0;
  for (let i = open + 1; i < pattern.length - 1; i++) {
    if (isEscaped(pattern, i)) continue;
    if (pattern[i] === '(') depth++;
    if (pattern[i] === ')' && --depth < 0) throw new Error('Unbalanced permission rule parentheses.');
  }
  if (depth) throw new Error('Unbalanced permission rule parentheses.');
  const ruleContent = unescapeRuleContent(pattern.slice(open + 1, -1));
  return !ruleContent || ruleContent === '*' ? { toolName } : { toolName, ruleContent };
}
