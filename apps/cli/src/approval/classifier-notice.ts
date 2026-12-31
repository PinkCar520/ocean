import type { ClassifierNotice } from '@ocean/core';

/** CLI approval-surface line for an Auto ask the classifier did not
 * decide (docs/specs/permissions-and-approval.md): same states and wording as the approval
 * card, localized by the terminal locale. */
export function classifierNoticeLine(
  notice: ClassifierNotice,
  locale: string = process.env.LC_ALL ?? process.env.LANG ?? '',
): string {
  const zh = /^zh(?:[-_.;]|$)/i.test(locale.trim());
  const lines: Record<ClassifierNotice, [string, string]> = {
    timeout: [
      '自动档判定超时，未能自动判定，因此需要您确认。',
      'Auto review timed out, so this needs your confirmation.',
    ],
    unparseable: [
      '自动档判定结果无法解析，未能自动判定，因此需要您确认。',
      'Auto review returned an unreadable verdict, so this needs your confirmation.',
    ],
    unavailable: [
      '自动档判定暂不可用，未能自动判定，因此需要您确认。',
      'Auto review is unavailable, so this needs your confirmation.',
    ],
    disabled: [
      '自动档判定已禁用，因此需要您确认。',
      'Auto review is disabled, so this needs your confirmation.',
    ],
    shadow: [
      '自动档判定处于影子模式（仅观察、不生效），因此需要您确认。',
      'Auto review is in shadow mode (observation only), so this needs your confirmation.',
    ],
    paused: [
      '自动档判定已熔断暂停（多次拦截后暂停），因此需要您确认；批准本次操作后恢复自动判定。',
      'Auto review is paused after repeated blocks, so this needs your confirmation; approving this resumes it.',
    ],
  };
  return lines[notice][zh ? 0 : 1];
}
