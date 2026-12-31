import type { PermissionMode } from '../skill/permission.types';

/**
 * Life-scene permission profile for device turns (docs/specs/olo-device.md).
 *
 * Device turns run the same durable Run, tool registry, permission
 * chain and audit as the main dialogue. This profile only narrows:
 * the effective mode is capped at auto (bypass never applies in the
 * life scene), the tool surface is server-stamped, and payment /
 * message actions always require a per-call human confirmation that
 * no rule, classifier verdict, session grant or hook can replace.
 */

export const LIFE_PERMISSION_PROFILE = 'conservative';

/** Server-stamped tool surface for a device turn. The device cannot
 * widen it: Run creation strips client tool scope for OLO turns and
 * stamps exactly this set. */
export const OLO_LIFE_TOOL_NAMES = [
  'memory',
  'device_reminder_create',
  'device_wake_schedule',
] as const;

export type LifeConfirmationCategory = 'payment' | 'message';

/** Cap the effective mode for the life scene: bypass becomes auto,
 * manual and auto are unchanged. Applied after managed/session/user
 * resolution so no layer can reintroduce bypass for a device turn. */
export function capLifePermissionMode(mode: PermissionMode): PermissionMode {
  return mode === 'bypass' ? 'auto' : mode;
}

const PAYMENT_TOKENS = new Set([
  'pay', 'payment', 'payments', 'checkout', 'purchase', 'buy',
  'transfer', 'remit', 'billing', 'charge', 'refund', 'wallet',
  'bank', 'card', 'invoice', 'order',
]);

const MESSAGE_TOKENS = new Set([
  'message', 'messages', 'send', 'notify', 'notification', 'sms',
  'email', 'mail', 'chat', 'im', 'push',
]);

/** Split a tool name into lowercase word tokens across snake_case,
 * kebab-case, dotted and camelCase boundaries, so `payload` does
 * not match `pay` and `sendMessage` matches `send` + `message`. */
export function toolNameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Forced-confirmation category for a tool call in the life scene.
 * The tool's registered declaration wins; undeclared (external)
 * tools are classified conservatively by name. Classification only
 * ever adds a confirmation, never removes one. `send` alone is not
 * a message (send_file, send_report stay unforced) unless paired
 * with a message token or the exact known message tools.
 */
export function lifeConfirmationCategory(input: {
  toolName: string;
  permissionName?: string;
  declared?: LifeConfirmationCategory;
}): LifeConfirmationCategory | undefined {
  if (input.declared) return input.declared;
  const names = [input.toolName, input.permissionName ?? ''];
  for (const name of names) {
    if (name === 'notify.send' || name === 'send_team_message') return 'message';
  }
  const tokens = new Set(names.flatMap(toolNameTokens));
  if ([...tokens].some(token => PAYMENT_TOKENS.has(token))) return 'payment';
  const messageTokens = [...tokens].filter(token => MESSAGE_TOKENS.has(token));
  if (messageTokens.some(token => token !== 'send')) return 'message';
  if (tokens.has('send') && (tokens.has('message') || tokens.has('messages'))) {
    return 'message';
  }
  return undefined;
}

export function lifeForcedConfirmationRuleId(
  category: LifeConfirmationCategory,
): string {
  return `life:forced-confirmation:${category}`;
}

export function isLifeForcedConfirmationRuleId(
  ruleId: string | null | undefined,
): boolean {
  return ruleId === lifeForcedConfirmationRuleId('payment')
    || ruleId === lifeForcedConfirmationRuleId('message');
}
