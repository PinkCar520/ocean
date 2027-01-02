import type { PermissionNotice } from '@ocean/core';

/** CLI approval-surface line for a path-check ask
 * (docs/specs/permissions-and-approval.md): the real reason, localized
 * by the terminal locale, never dressed up as a rule denial. */
export function permissionNoticeLine(
  notice: PermissionNotice,
  locale: string = process.env.LC_ALL ?? process.env.LANG ?? '',
): string {
  const zh = /^zh(?:[-_.;]|$)/i.test(locale.trim());
  const lines: Record<PermissionNotice, [string, string]> = {
    'symlink-alias': [
      '路径经过符号链接，无法确定性放行，因此需要您确认。',
      'The path goes through a symbolic link, so this needs your confirmation.',
    ],
    'unproven-read-only': [
      '无法证明该操作只读，因此需要您确认。',
      'This operation could not be proven read-only, so it needs your confirmation.',
    ],
    'validation-failed': [
      '路径校验未能完成，因此需要您确认。',
      'Path validation could not be completed, so this needs your confirmation.',
    ],
    'rule-ask': [
      '命中询问规则，因此需要您确认。',
      'An ask rule matched, so this needs your confirmation.',
    ],
    'restriction-ask': [
      '命中安全限制，因此需要您确认。',
      'A safety restriction matched, so this needs your confirmation.',
    ],
    'rule-denied': [
      '已被权限规则拒绝，无法放行。',
      'Denied by a permission rule; it cannot be allowed.',
    ],
    'credential-denied': [
      '已被安全限制拒绝：涉及凭据文件，无法放行。',
      'Denied by a safety restriction: credential file; it cannot be allowed.',
    ],
    'protected-denied': [
      '已被安全限制拒绝：涉及受保护路径，无法放行。',
      'Denied by a safety restriction: protected path; it cannot be allowed.',
    ],
    'outside-workspace-denied': [
      '已被安全限制拒绝：路径在工作区之外，无法放行。',
      'Denied by a safety restriction: path outside the workspace; it cannot be allowed.',
    ],
    'planning-denied': [
      '规划态下已被拒绝，无法放行。',
      'Denied while planning; it cannot be allowed.',
    ],
    'classifier-denied': [
      '自动档判定已拦截，无法放行。',
      'Auto review blocked this; it cannot be allowed.',
    ],
    'restriction-denied': [
      '已被安全限制拒绝，无法放行。',
      'Denied by a safety restriction; it cannot be allowed.',
    ],
  };
  return lines[notice][zh ? 0 : 1];
}
