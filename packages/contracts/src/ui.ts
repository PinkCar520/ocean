import { z } from 'zod';

/**
 * Generative UI protocol (Gen2).
 *
 * Only cards a tool result may legitimately produce live here. System
 * components (approval, elicitation) are owned by the host: they are never
 * part of this protocol, so no producer — first-party or external MCP —
 * can forge one through a `ui` payload. Dead card types from the first
 * protocol draft (pipeline_card, stats_card, leave_request_form,
 * print_console, text) were removed rather than kept as compatibility.
 */
export const UI_PROTOCOL_VERSION = 2;

/** Card types the generative protocol can carry. */
export const GENERATIVE_UI_TYPES = [
  'task_plan',
  'code_block',
  'diff_viewer',
  'file_preview',
  'inquiry_card',
] as const;
export type UIComponentType = (typeof GENERATIVE_UI_TYPES)[number];
export const uiComponentTypeSchema = z.enum(GENERATIVE_UI_TYPES);

/**
 * System-owned interaction surfaces. These render only from host state,
 * never from a generative `ui` payload; isolation checks reject them.
 */
export const SYSTEM_UI_TYPES = ['approval_card', 'elicitation'] as const;
export type SystemUIType = (typeof SYSTEM_UI_TYPES)[number];

/**
 * Types an external (MCP) producer must never emit: every system type,
 * plus inquiry_card, which only first-party tools may raise.
 */
export const EXTERNAL_UI_FORBIDDEN_TYPES = [
  ...SYSTEM_UI_TYPES,
  'inquiry_card',
] as const;

const uiBaseShape = {
  version: z.literal(UI_PROTOCOL_VERSION),
  uiId: z.string().min(1).optional(),
  uiMeta: z.record(z.string(), z.unknown()).optional(),
};

export const uiTaskStepSchema = z.object({
  label: z.string(),
  tool: z.string(),
  description: z.string(),
});
export type UITaskStep = z.infer<typeof uiTaskStepSchema>;
export const uiTaskPlanPropsSchema = z.object({
  title: z.string(),
  steps: z.array(uiTaskStepSchema),
  actionId: z.string(),
});
export type UITaskPlanProps = z.infer<typeof uiTaskPlanPropsSchema>;
export const uiTaskPlanSchema = z.object({
  ...uiBaseShape,
  uiType: z.literal('task_plan'),
  props: uiTaskPlanPropsSchema,
});
export type UITaskPlan = z.infer<typeof uiTaskPlanSchema>;

export const uiCodeBlockPropsSchema = z.object({
  command: z.string().optional(),
  output: z.string(),
  // 'warning': command/search succeeded with stderr or zero matches.
  status: z.enum(['success', 'warning', 'error']),
  language: z.string().optional(),
});
export type UICodeBlockProps = z.infer<typeof uiCodeBlockPropsSchema>;
export const uiCodeBlockSchema = z.object({
  ...uiBaseShape,
  uiType: z.literal('code_block'),
  props: uiCodeBlockPropsSchema,
});
export type UICodeBlock = z.infer<typeof uiCodeBlockSchema>;

export const uiDiffLineSchema = z.object({
  lineNumber: z.number().int().nonnegative(),
  type: z.enum(['context', 'addition', 'deletion']),
  content: z.string(),
});
export type UIDiffLine = z.infer<typeof uiDiffLineSchema>;
export const uiDiffViewerPropsSchema = z.object({
  fileName: z.string(),
  language: z.string().optional(),
  draft: z.boolean().optional(),
  diff: z.array(uiDiffLineSchema),
  // Host-extracted structured diff (diff-card rendering); opaque here.
  structuredDiff: z.unknown().optional(),
});
export type UIDiffViewerProps = z.infer<typeof uiDiffViewerPropsSchema>;
export const uiDiffViewerSchema = z.object({
  ...uiBaseShape,
  uiType: z.literal('diff_viewer'),
  props: uiDiffViewerPropsSchema,
});
export type UIDiffViewer = z.infer<typeof uiDiffViewerSchema>;

export const uiFilePreviewPropsSchema = z.object({
  path: z.string(),
  content: z.string(),
  status: z.enum(['success', 'error']),
  action: z.enum(['created', 'edited']).optional(),
  error: z.string().optional(),
  // Host-extracted structured diff (diff-card rendering); opaque here.
  structuredDiff: z.unknown().optional(),
});
export type UIFilePreviewProps = z.infer<typeof uiFilePreviewPropsSchema>;
export const uiFilePreviewSchema = z.object({
  ...uiBaseShape,
  uiType: z.literal('file_preview'),
  props: uiFilePreviewPropsSchema,
});
export type UIFilePreview = z.infer<typeof uiFilePreviewSchema>;

export const uiInquiryStepSchema = z.object({
  id: z.string(),
  question: z.string(),
  header: z.string(),
  type: z.enum(['single_select', 'multi_select', 'text']),
  options: z.array(z.string()).optional(),
  optionDetails: z
    .array(
      z.object({
        label: z.string(),
        description: z.string(),
        preview: z.string().optional(),
      }),
    )
    .optional(),
});
export type UIInquiryStep = z.infer<typeof uiInquiryStepSchema>;
export const uiInquiryCardPropsSchema = z.object({
  skillName: z.string(),
  description: z.string().optional(),
  inquiries: z.array(uiInquiryStepSchema),
  requestId: z.string().optional(),
  toolName: z.string().optional(),
});
export type UIInquiryCardProps = z.infer<typeof uiInquiryCardPropsSchema>;
export const uiInquiryCardSchema = z.object({
  ...uiBaseShape,
  uiType: z.literal('inquiry_card'),
  props: uiInquiryCardPropsSchema,
});
export type UIInquiryCard = z.infer<typeof uiInquiryCardSchema>;

export const uiKitSchema = z.discriminatedUnion('uiType', [
  uiTaskPlanSchema,
  uiCodeBlockSchema,
  uiDiffViewerSchema,
  uiFilePreviewSchema,
  uiInquiryCardSchema,
]);
export type UIKit = z.infer<typeof uiKitSchema>;
export type UIBase = Pick<UIKit, 'version' | 'uiType' | 'uiId' | 'uiMeta'>;

/**
 * Producer-side self-validation: build every `ui` payload through this so
 * a malformed card throws at the producer instead of degrading silently
 * in the client.
 */
export function createUIKit(input: UIKit): UIKit {
  return uiKitSchema.parse(input);
}

/**
 * Action return channels, kept separate:
 * - tool_call: deterministic structured call; the server result is
 *   authoritative and the UI re-renders from it.
 * - context_update: overwrite-style state sync for the model; no reply.
 * - message: only when the model must decide what happens next.
 */
export const uiActionEventSchema = z.discriminatedUnion('channel', [
  z.object({
    channel: z.literal('tool_call'),
    actionId: z.string().min(1),
    serverId: z.string().min(1),
    toolName: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()),
  }),
  z.object({
    channel: z.literal('context_update'),
    actionId: z.string().min(1),
    content: z.unknown(),
  }),
  z.object({
    channel: z.literal('message'),
    actionId: z.string().min(1),
    content: z.string(),
  }),
]);
export type UiActionEvent = z.infer<typeof uiActionEventSchema>;

export interface ToolResult<T = unknown> {
  data: T;
  ui?: UIKit;
  error?: string;
}
export const createToolResultSchema = <T extends z.ZodType>(dataSchema: T) =>
  z.object({
    data: dataSchema,
    ui: uiKitSchema.optional(),
    error: z.string().optional(),
  });
export const toolResultSchema = createToolResultSchema(z.unknown());
