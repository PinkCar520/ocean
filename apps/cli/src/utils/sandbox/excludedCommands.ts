import { parseShellPermissionRule, matchShellWildcardPattern, stripAllLeadingEnvVars, stripSafeWrappers, splitBashRestrictionCandidates } from '@ocean/core';
export { bashRestrictionCandidates, stripAllLeadingEnvVars } from '@ocean/core';

// Sandbox exclusion matching is separate from permission grants.
const BINARY_HIJACK_VARS = /^(LD_|DYLD_|PATH$)/;
export function containsExcludedCommand(command: string, patterns: readonly string[]): boolean {
  if (!patterns.length) return false;
  if (command.length > 8192 || patterns.length > 128) throw new Error('Sandbox exclusion matching limit exceeded');
  for (const subcommand of splitBashRestrictionCandidates(command)) {
    const candidates = [subcommand];
    const seen = new Set(candidates);
    for (let i = 0; i < candidates.length; i++) {
      if (candidates.length > 64) throw new Error('Sandbox exclusion matching limit exceeded');
      const cmd = candidates[i];
      for (const next of [stripAllLeadingEnvVars(cmd, BINARY_HIJACK_VARS), stripSafeWrappers(cmd)]) {
        if (next && !seen.has(next)) { seen.add(next); candidates.push(next); }
      }
    }
    for (const pattern of patterns) {
      const rule = parseShellPermissionRule(pattern);
      for (const cand of candidates) {
        if (rule.type === 'prefix' && (cand === rule.prefix || cand.startsWith(rule.prefix + ' '))) return true;
        if (rule.type === 'exact' && cand === rule.command) return true;
        if (rule.type === 'wildcard' && matchShellWildcardPattern(rule.pattern, cand)) return true;
      }
    }
  }
  return false;
}
