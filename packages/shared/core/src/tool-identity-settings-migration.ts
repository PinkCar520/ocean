import { BUILTIN_TOOL_NAMES } from '@ocean/contracts';
import { isPermissionSettings, type PermissionSettings } from './permission-policy.js';

/**
 * Offline preparation for the canonical tool-identity cutover.
 * Never call this from the permission evaluator. A successful result is
 * a candidate document, not authorization to write it or activate the new
 * runtime. All settings layers and persisted records must be reviewed as
 * one migration; no compatibility aliases are installed by this module.
 */
export type ToolIdentitySettingsBlocker = {
  location: string;
  reason: 'invalid-settings' | 'ambiguous-tool-scope' | 'wildcard-tool-scope' |
    'malformed-rule' | 'existing-canonical-rule' | 'explicit-policy-version';
};

export type ToolIdentitySettingsPreparation =
  | { status: 'ready'; changed: boolean; settings: PermissionSettings }
  | { status: 'blocked'; blockers: ToolIdentitySettingsBlocker[] };

const exactRenames = new Map<string, string>([
  ['bash', BUILTIN_TOOL_NAMES.Bash],
  ['local_bash', BUILTIN_TOOL_NAMES.Bash],
  ['powershell', BUILTIN_TOOL_NAMES.PowerShell],
  ['local_powershell', BUILTIN_TOOL_NAMES.PowerShell],
  ['grep', BUILTIN_TOOL_NAMES.Grep],
  ['glob', BUILTIN_TOOL_NAMES.Glob],
]);

// Legacy file identities and whole-tool rules need review before replacement.
// Reference Read(path) and Edit(path) are canonical filesystem rules, not aliases;
// the name preflight preserves them unchanged below. Do not infer a broader
// permission grant from an old concrete tool name or transport-prefixed name.
const ambiguousFileNames = new Set([
  'Read', 'Edit', 'Write', 'NotebookEdit', 'file_read', 'file_edit',
  'file_write', 'file_patch', 'notebook_edit', 'notebook_read',
  'local_file_read', 'local_file_edit', 'local_file_write',
  'local_file_patch', 'local_notebook_read', 'local_notebook_edit',
]);

export function prepareToolIdentitySettings(input: unknown): ToolIdentitySettingsPreparation {
  if (!isPermissionSettings(input)) return {
    status: 'blocked', blockers: [{ location: '$', reason: 'invalid-settings' }],
  };

  const blockers: ToolIdentitySettingsBlocker[] = [];
  let changed = false;
  const migrate = (pattern: string, location: string): string => {
    const block = (reason: ToolIdentitySettingsBlocker['reason']) => {
      blockers.push({ location, reason });
      return pattern;
    };
    const open = pattern.indexOf('(');
    const scoped = open > 0 && pattern.endsWith(')');
    const name = scoped ? pattern.slice(0, open) : pattern;
    if ((!scoped && /[()]/.test(pattern)) || !name || name !== name.trim())
      return block('malformed-rule');
    // Preserve the whole-catalog wildcard; do not infer equivalence of
    // narrower wildcards from a partial list of built-in tools.
    if (name === '*' && !scoped) return pattern;
    if (/[*?]/.test(name)) return block('wildcard-tool-scope');
    // Reference filesystem.ts:getPatternsByRoot uses Read/Edit as operation
    // rule categories, independently of the concrete tool name. Preserve a
    // canonical path-scoped rule exactly, rather than treating it as an alias.
    // Whole-tool rules (including empty or '*' content) need a distinct review.
    // This is a name preflight only, not a proof of old/new authorization parity.
    if (scoped && (name === BUILTIN_TOOL_NAMES.Read || name === BUILTIN_TOOL_NAMES.Edit)) {
      const content = pattern.slice(open + 1, -1);
      if (content !== '' && content !== '*') return pattern;
    }
    if (ambiguousFileNames.has(name)) return block('ambiguous-tool-scope');
    // Previously these canonical search names were not the actual runtime
    // IDs. Existing rules might become active for the first time.
    if (name === BUILTIN_TOOL_NAMES.Grep || name === BUILTIN_TOOL_NAMES.Glob)
      return block('existing-canonical-rule');
    // Search tools have no supported path-scoped rule semantics in this
    // cutover. A previously ineffective rule must not silently gain effect.
    if (scoped && (name === 'grep' || name === 'glob'))
      return block('ambiguous-tool-scope');
    const replacement = exactRenames.get(name);
    if (!replacement) return pattern;
    changed = true;
    return replacement + (scoped ? pattern.slice(open) : '');
  };

  const settings: PermissionSettings = structuredClone(input);
  if (settings.rules) settings.rules = settings.rules.map((rule, i) => ({
    ...rule, pattern: migrate(rule.pattern, `rules[${i}].pattern`),
  }));
  for (const action of ['allow', 'ask', 'deny'] as const) {
    if (settings[action]) settings[action] = settings[action]!.map((pattern, i) =>
      migrate(pattern, `${action}[${i}]`));
    if (settings.permissions?.[action]) settings.permissions[action] =
      settings.permissions[action]!.map((pattern, i) =>
        migrate(pattern, `permissions.${action}[${i}]`));
  }
  // Admin-provided version strings are authority fences. The migration
  // must not invent a new administrator policy version or retain a stale one.
  if (changed && settings.version !== undefined) blockers.push({
    location: 'version', reason: 'explicit-policy-version',
  });
  return blockers.length ? { status: 'blocked', blockers } : { status: 'ready', changed, settings };
}
