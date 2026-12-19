import { describe, expect, it } from 'vitest';

import { parseUIKit } from './parseUIKit';

describe('parseUIKit', () => {
  it('returns a validated known component', () => {
    const component = {
      version: 2,
      uiType: 'code_block',
      props: { output: 'Hello', status: 'success' },
    };

    expect(parseUIKit(component)).toEqual({ status: 'known', value: component });
  });

  it('accepts file_preview', () => {
    const component = {
      version: 2,
      uiType: 'file_preview',
      props: { path: '/a.ts', content: 'x', status: 'success' },
    };

    expect(parseUIKit(component)).toEqual({ status: 'known', value: component });
  });

  it('classifies unknown types without echoing the payload', () => {
    const parsed = parseUIKit({ version: 2, uiType: 'future_component', props: { secret: 1 } });

    expect(parsed).toEqual({ status: 'unknown_type', uiType: 'future_component' });
    expect(JSON.stringify(parsed)).not.toContain('secret');
  });

  it('rejects approval_card as unknown_type (system component isolation)', () => {
    expect(
      parseUIKit({
        version: 2,
        uiType: 'approval_card',
        props: { requestId: 'r1', toolName: 'bash', description: 'run', status: 'pending' },
      }),
    ).toEqual({ status: 'unknown_type', uiType: 'approval_card' });
  });

  it('classifies missing or old versions as unsupported_version', () => {
    expect(
      parseUIKit({ uiType: 'code_block', props: { output: 'x', status: 'success' } }),
    ).toEqual({ status: 'unsupported_version', uiType: 'code_block', version: undefined });
    expect(
      parseUIKit({ version: 1, uiType: 'code_block', props: { output: 'x', status: 'success' } }),
    ).toEqual({ status: 'unsupported_version', uiType: 'code_block', version: 1 });
  });

  it('classifies malformed props as invalid_payload', () => {
    expect(
      parseUIKit({ version: 2, uiType: 'code_block', props: { output: 42, status: 'success' } }),
    ).toEqual({ status: 'invalid_payload', uiType: 'code_block' });
    expect(parseUIKit(null)).toEqual({ status: 'invalid_payload' });
    expect(parseUIKit({ props: {} })).toEqual({ status: 'invalid_payload' });
  });
});
