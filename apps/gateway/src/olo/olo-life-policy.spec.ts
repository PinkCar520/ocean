import {
  capLifePermissionMode,
  isLifeForcedConfirmationRuleId,
  lifeConfirmationCategory,
  lifeForcedConfirmationRuleId,
  OLO_LIFE_TOOL_NAMES,
  toolNameTokens,
} from './olo-life-policy';

describe('life-scene permission profile (docs/specs/olo-device.md)', () => {
  it('caps bypass at auto and leaves manual/auto unchanged', () => {
    expect(capLifePermissionMode('bypass')).toBe('auto');
    expect(capLifePermissionMode('auto')).toBe('auto');
    expect(capLifePermissionMode('manual')).toBe('manual');
  });

  it('stamps exactly memory plus the registered device tools', () => {
    expect([...OLO_LIFE_TOOL_NAMES]).toEqual([
      'memory',
      'device_reminder_create',
      'device_wake_schedule',
    ]);
  });

  it('tokenizes tool names across snake/kebab/dotted/camel boundaries', () => {
    expect(toolNameTokens('send_team_message')).toEqual(['send', 'team', 'message']);
    expect(toolNameTokens('notify.send')).toEqual(['notify', 'send']);
    expect(toolNameTokens('sendMessageNow')).toEqual(['send', 'message', 'now']);
    expect(toolNameTokens('payload_inspect')).toEqual(['payload', 'inspect']);
    expect(toolNameTokens('HTTPRequest')).toEqual(['http', 'request']);
  });

  it('declared category wins over name classification', () => {
    expect(lifeConfirmationCategory({
      toolName: 'memory', declared: 'payment',
    })).toBe('payment');
    expect(lifeConfirmationCategory({
      toolName: 'pay_invoice', declared: 'message',
    })).toBe('message');
  });

  it('classifies known and external message tools conservatively', () => {
    for (const toolName of [
      'notify.send', 'send_team_message', 'sendMessage', 'email_send',
      'sms_dispatch', 'push_notification', 'chat_post',
    ]) {
      expect(lifeConfirmationCategory({ toolName })).toBe('message');
    }
    // permissionName is classified too (MCP-style names).
    expect(lifeConfirmationCategory({
      toolName: 'mcp_call_tool', permissionName: 'mcp__mail__send_email',
    })).toBe('message');
  });

  it('classifies payment tools by name token', () => {
    for (const toolName of [
      'pay_invoice', 'checkout', 'wallet_transfer', 'card_charge',
      'bankRemit', 'order_place', 'refund_issue',
    ]) {
      expect(lifeConfirmationCategory({ toolName })).toBe('payment');
    }
  });

  it('does not force confirmation for unrelated tools', () => {
    for (const toolName of [
      'memory', 'device_reminder_create', 'device_wake_schedule',
      'send_file', 'send_report', 'payload_inspect', 'local_file_read',
    ]) {
      expect(lifeConfirmationCategory({ toolName })).toBeUndefined();
    }
  });

  it('forced-confirmation rule ids round-trip', () => {
    expect(lifeForcedConfirmationRuleId('payment'))
      .toBe('life:forced-confirmation:payment');
    expect(isLifeForcedConfirmationRuleId('life:forced-confirmation:message')).toBe(true);
    expect(isLifeForcedConfirmationRuleId('life:forced-confirmation:other')).toBe(false);
    expect(isLifeForcedConfirmationRuleId(null)).toBe(false);
    expect(isLifeForcedConfirmationRuleId(undefined)).toBe(false);
  });
});
