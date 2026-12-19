import { describe, expect, it } from 'vitest';

import {
  createToolResultSchema,
  createUIKit,
  EXTERNAL_UI_FORBIDDEN_TYPES,
  GENERATIVE_UI_TYPES,
  SYSTEM_UI_TYPES,
  uiActionEventSchema,
  uiKitSchema,
  UI_PROTOCOL_VERSION,
} from './index.js';

describe('generative UI contracts', () => {
  it('accepts a versioned diff_viewer card', () => {
    const component = {
      version: 2,
      uiType: 'diff_viewer',
      props: {
        fileName: 'src/app.ts',
        diff: [{ lineNumber: 1, type: 'addition', content: 'export {}' }],
      },
    };

    expect(uiKitSchema.parse(component)).toEqual(component);
    expect(UI_PROTOCOL_VERSION).toBe(2);
  });

  it('accepts file_preview success and error cards', () => {
    expect(
      uiKitSchema.parse({
        version: 2,
        uiType: 'file_preview',
        props: { path: '/a.ts', content: 'x', status: 'success', action: 'edited' },
      }),
    ).toMatchObject({ uiType: 'file_preview' });
    expect(
      uiKitSchema.parse({
        version: 2,
        uiType: 'file_preview',
        props: { path: '/a.ts', content: '', status: 'error', error: 'missing' },
      }),
    ).toMatchObject({ uiType: 'file_preview' });
  });

  it('rejects cards without the current protocol version', () => {
    expect(
      uiKitSchema.safeParse({
        uiType: 'code_block',
        props: { output: 'ok', status: 'success' },
      }).success,
    ).toBe(false);
    expect(
      uiKitSchema.safeParse({
        version: 1,
        uiType: 'code_block',
        props: { output: 'ok', status: 'success' },
      }).success,
    ).toBe(false);
  });

  it('rejects unknown and dead component types', () => {
    for (const uiType of ['unknown_card', 'pipeline_card', 'stats_card', 'text', 'leave_request_form', 'print_console']) {
      expect(uiKitSchema.safeParse({ version: 2, uiType, props: {} }).success).toBe(false);
    }
  });

  it('rejects approval_card: approval is a system component, not generative UI', () => {
    expect(
      uiKitSchema.safeParse({
        version: 2,
        uiType: 'approval_card',
        props: { requestId: 'r1', toolName: 'bash', description: 'run', status: 'pending' },
      }).success,
    ).toBe(false);
    expect(SYSTEM_UI_TYPES).toContain('approval_card');
    expect(GENERATIVE_UI_TYPES).not.toContain('approval_card');
    expect(EXTERNAL_UI_FORBIDDEN_TYPES).toContain('approval_card');
    expect(EXTERNAL_UI_FORBIDDEN_TYPES).toContain('inquiry_card');
  });

  it('createUIKit validates producer payloads and throws on malformed cards', () => {
    expect(
      createUIKit({
        version: 2,
        uiType: 'code_block',
        props: { output: 'ok', status: 'warning' },
      }),
    ).toMatchObject({ uiType: 'code_block' });
    expect(() =>
      createUIKit({
        version: 2,
        uiType: 'code_block',
        // @ts-expect-error producer bug must throw, not degrade in the client
        props: { output: 42, status: 'success' },
      }),
    ).toThrow();
  });

  it('validates the three action channels', () => {
    expect(
      uiActionEventSchema.parse({
        channel: 'tool_call',
        actionId: 'a1',
        serverId: 'srv',
        toolName: 'echo',
        arguments: { text: 'hi' },
      }),
    ).toMatchObject({ channel: 'tool_call' });
    expect(
      uiActionEventSchema.parse({ channel: 'context_update', actionId: 'a2', content: { x: 1 } }),
    ).toMatchObject({ channel: 'context_update' });
    expect(
      uiActionEventSchema.parse({ channel: 'message', actionId: 'a3', content: 'confirm' }),
    ).toMatchObject({ channel: 'message' });
    expect(
      uiActionEventSchema.safeParse({ channel: 'message', actionId: 'a3', content: 1 }).success,
    ).toBe(false);
  });

  it('validates tool data with a caller-provided schema', () => {
    const schema = createToolResultSchema(uiKitSchema);
    const result = {
      data: { version: 2, uiType: 'code_block', props: { output: 'Ready', status: 'success' } },
    };

    expect(schema.parse(result)).toEqual(result);
  });
});
