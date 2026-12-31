import { createOloDeviceTools } from './olo-device.tools';

const future = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();
const ctx = { runId: 'run_1', userId: 'user_1', toolCallId: 'tc_1' } as never;

function harness() {
  const dispatch = jest.fn(async (input: any) => ({
    id: 'act_abc', status: 'prepared', capability: input.capability,
    expiresAt: '2026-12-31T00:00:00.000Z',
  }));
  const tools = createOloDeviceTools({ dispatch } as never);
  return { dispatch, tools };
}

describe('registered device tools (docs/specs/olo-device.md)', () => {
  it('registers reminder and wake as non-idempotent writes', () => {
    const { tools } = harness();
    expect(tools.map(tool => tool.name)).toEqual([
      'device_reminder_create', 'device_wake_schedule',
    ]);
    for (const tool of tools) expect(tool.effect).toBe('non-idempotent-write');
  });

  it('dispatches a reminder and reports dispatched/unverified, never done', async () => {
    const { dispatch, tools } = harness();
    const dueDate = future();
    const result = await tools[0].execute(
      { title: '买牛奶', dueDate, notes: '低脂' }, ctx,
    ) as any;
    expect(dispatch).toHaveBeenCalledWith({
      runId: 'run_1', userId: 'user_1', toolCallId: 'tc_1',
      toolName: 'device_reminder_create',
      capability: 'apple.reminders.create.v1',
      arguments: { title: '买牛奶', dueDate, notes: '低脂' },
    });
    expect(result).toMatchObject({
      actionId: 'act_abc', status: 'prepared',
      dispatched: true, verified: false,
    });
    expect(result.note).toContain('not yet executed or verified');
  });

  it('dispatches a wake alarm with departure after wake', async () => {
    const { dispatch, tools } = harness();
    const wakeDate = future();
    const departureDate = new Date(Date.parse(wakeDate) + 1800_000).toISOString();
    const result = await tools[1].execute(
      { title: '赶飞机', wakeDate, departureDate }, ctx,
    ) as any;
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'device_wake_schedule',
      capability: 'apple.alarms.schedule.v1',
      arguments: { title: '赶飞机', wakeDate, departureDate },
    }));
    expect(result.verified).toBe(false);
  });

  it('rejects past dates, inverted departure and unknown fields', async () => {
    const { dispatch, tools } = harness();
    const past = new Date(Date.now() - 1000).toISOString();
    await expect(tools[0].execute({ title: 'x', dueDate: past }, ctx))
      .rejects.toThrow('Invalid reminder');
    const wakeDate = future();
    await expect(tools[1].execute({
      title: 'x', wakeDate,
      departureDate: new Date(Date.parse(wakeDate) - 1000).toISOString(),
    }, ctx)).rejects.toThrow('Invalid wake alarm');
    await expect(tools[0].execute(
      { title: 'x', dueDate: future(), extra: true }, ctx,
    )).rejects.toThrow('Invalid reminder');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('fails terminally without a Run tool-call context', async () => {
    const { dispatch, tools } = harness();
    await expect(tools[0].execute({ title: 'x', dueDate: future() }))
      .rejects.toThrow('Run tool-call context');
    await expect(tools[1].execute(
      { title: 'x', wakeDate: future() },
      { runId: 'run_1', userId: 'user_1' } as never,
    )).rejects.toThrow('Run tool-call context');
    expect(dispatch).not.toHaveBeenCalled();
  });
});
