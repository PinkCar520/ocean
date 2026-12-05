import type { PanelRule } from '../permission-policy.js';

/** Display-only interpretation of Ocean's existing persisted Tool(specifier) grammar. */
export function describeRule(pattern: string): string {
  const match = /^([^()]+)\((.*)\)$/.exec(pattern);
  const tool = match?.[1] ?? pattern;
  const specifier = match?.[2].replace(/\\\(/g, '(').replace(/\\\)/g, ')').replace(/\\\\/g, '\\');
  const content = specifier && specifier !== '*' ? specifier : undefined;
  if (/^(?:local_)?(?:bash|powershell)$/i.test(tool)) {
    if (!content) return 'Any ' + tool + ' command';
    if (content.endsWith(':*')) return 'Any ' + tool + ' command starting with ' + content.slice(0, -2);
    return 'Command pattern: ' + content;
  }
  return content ? tool + ' matching ' + content : 'Any use of the ' + tool + ' tool';
}

/** Conservative reference-style shadow warning. Advisory, never changes authorization. */
export function shadowingRule(rule: PanelRule, rules: readonly PanelRule[]): PanelRule | undefined {
  if (rule.action !== 'allow') return;
  const tool = rule.pattern.split('(')[0];
  const restricts = (r: PanelRule) => r.pattern === rule.pattern || r.pattern === tool || r.pattern === tool + '(*)' || r.pattern === '*';
  return rules.find(r => r.action === 'deny' && restricts(r)) ?? rules.find(r => r.action === 'ask' && restricts(r));
}
