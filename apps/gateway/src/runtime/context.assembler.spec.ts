import { ContextAssembler } from './context.assembler';

jest.mock('ai', () => ({
  convertToModelMessages: jest.fn((m: any) => m),
}));

describe('ContextAssembler (Agent Runtime 拆分)', () => {
  function create() {
    return new ContextAssembler();
  }

  it('为缺失 parts 的消息补 text part（AI SDK 兼容）', () => {
    const assembler = create();
    const messages = assembler.sanitizeMessages([
      { role: 'user', content: '你好' },
      {
        role: 'assistant',
        content: '嗨',
        parts: [{ type: 'text', text: '嗨' }],
      },
      null,
    ]);
    expect(messages[0].parts).toEqual([{ type: 'text', text: '你好' }]);
    expect(messages[1].parts).toHaveLength(1);
    expect(messages[2]).toEqual({ role: 'user', content: '', parts: [] });
  });

});
