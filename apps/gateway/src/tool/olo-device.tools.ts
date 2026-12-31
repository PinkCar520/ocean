import { z } from 'zod';
import type { OloDeviceActionService } from '../olo/olo-device-action.service';
import { TerminalToolError, type Tool, type ToolContext } from './tool.types';

const futureDateTime = z.string().datetime({ offset: true }).refine(
  value => Date.parse(value) > Date.now(),
  'dueDate/wakeDate must be in the future.',
);

const reminderSchema = z.object({
  title: z.string().trim().min(1).max(500),
  dueDate: futureDateTime,
  notes: z.string().trim().min(1).max(2000).optional(),
}).strict();

const wakeSchema = z.object({
  title: z.string().trim().min(1).max(500),
  wakeDate: futureDateTime,
  departureDate: z.string().datetime({ offset: true }).optional(),
}).strict().refine(
  value => value.departureDate === undefined
    || Date.parse(value.departureDate) >= Date.parse(value.wakeDate),
  'departureDate must not be before wakeDate.',
);

function requireRunContext(ctx?: ToolContext): ToolContext & { toolCallId: string } {
  if (!ctx?.runId || !ctx.userId || !ctx.toolCallId) {
    throw new TerminalToolError('Device action requires a Run tool-call context.');
  }
  return { ...ctx, toolCallId: ctx.toolCallId };
}

function dispatched(action: {
  id: string;
  status: string;
  capability: string;
  expiresAt?: string | null;
}) {
  return {
    actionId: action.id,
    capability: action.capability,
    status: action.status,
    dispatched: true,
    verified: false,
    expiresAt: action.expiresAt ?? null,
    note: 'Dispatched to the registered device; not yet executed or verified. '
      + 'Do not claim the device action is done until a verified receipt exists.',
  };
}

/**
 * Reminder and Wake as registered device tools (docs/specs/olo-device.md).
 * They run through the same permission chain as every other tool;
 * execution only persists a device action for the turn's registered
 * device and reports dispatched/unverified. The device executes,
 * read-back verifies and reports the receipt against the Run.
 */
export function createOloDeviceTools(actions: OloDeviceActionService): Tool[] {
  return [
    {
      name: 'device_reminder_create',
      description: 'Create a reminder on the registered device bound to this life-scene turn. '
        + 'Dispatches a persistent device action; the result is dispatched/unverified until '
        + 'the device reports a verified receipt.',
      inputSchema: reminderSchema,
      effect: 'non-idempotent-write',
      async execute(input, ctx) {
        const parsed = reminderSchema.safeParse(input);
        if (!parsed.success) {
          throw new TerminalToolError(`Invalid reminder: ${parsed.error.message}`);
        }
        const context = requireRunContext(ctx);
        const action = await actions.dispatch({
          runId: context.runId,
          userId: context.userId,
          toolCallId: context.toolCallId,
          toolName: 'device_reminder_create',
          capability: 'apple.reminders.create.v1',
          arguments: {
            title: parsed.data.title,
            dueDate: parsed.data.dueDate,
            ...(parsed.data.notes ? { notes: parsed.data.notes } : {}),
          },
        });
        return dispatched(action);
      },
    },
    {
      name: 'device_wake_schedule',
      description: 'Schedule a wake alarm on the registered device bound to this life-scene turn. '
        + 'Dispatches a persistent device action; the result is dispatched/unverified until '
        + 'the device reports a verified receipt.',
      inputSchema: wakeSchema,
      effect: 'non-idempotent-write',
      async execute(input, ctx) {
        const parsed = wakeSchema.safeParse(input);
        if (!parsed.success) {
          throw new TerminalToolError(`Invalid wake alarm: ${parsed.error.message}`);
        }
        const context = requireRunContext(ctx);
        const action = await actions.dispatch({
          runId: context.runId,
          userId: context.userId,
          toolCallId: context.toolCallId,
          toolName: 'device_wake_schedule',
          capability: 'apple.alarms.schedule.v1',
          arguments: {
            title: parsed.data.title,
            wakeDate: parsed.data.wakeDate,
            ...(parsed.data.departureDate
              ? { departureDate: parsed.data.departureDate }
              : {}),
          },
        });
        return dispatched(action);
      },
    },
  ];
}
