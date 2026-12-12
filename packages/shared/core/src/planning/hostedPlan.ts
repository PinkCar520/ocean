import { hostedPlanStateSchema, hostedPlanReadSchema, hostedPlanWriteSchema, hostedPlanEditSchema, type HostedPlanState } from '@ocean/contracts';
import { internalDigest } from './internalStorage.js';
import { validatePlanContent, replacePlanText } from './planDocument.js';

export const PLAN_ENTRY_QUESTION = 'Enter read-only planning before implementation?';
export const PLAN_ENTRY_APPROVE = 'Enter planning';
export const PLAN_ENTRY_DECLINE = 'Do not enter planning';

export function hostedPlanPath(runId: string, sessionId: string): string {
  return 'ocean-plan://' + internalDigest(JSON.stringify([runId, sessionId])) + '/plan.md';
}

/** Only the trusted user-approval transaction may create this document. */
export function createHostedPlan(runId: string, sessionId: string, policyVersion: string): HostedPlanState {
  return hostedPlanStateSchema.parse({ runId, sessionId, path: hostedPlanPath(runId, sessionId),
    policyVersion, revision: 0, content: null, digest: null });
}

export function readHostedPlan(value: unknown, runId: string, sessionId: unknown): HostedPlanState {
  const plan = hostedPlanStateSchema.parse(value);
  if (plan.runId !== runId || plan.sessionId !== sessionId || plan.path !== hostedPlanPath(runId, plan.sessionId))
    throw new Error('Private plan identity changed.');
  if (plan.content === null) {
    if (plan.digest !== null || plan.revision !== 0) throw new Error('Invalid private plan revision.');
  } else {
    validatePlanContent(plan.content);
    if (plan.revision < 1 || plan.digest !== internalDigest(plan.content)) throw new Error('Private plan content changed.');
  }
  return plan;
}

export const hostedPlanFileTools = [
  { name: 'Read', inputSchema: hostedPlanReadSchema, description: 'Read the current private Markdown plan document. Use file_path and optional line offset/limit.' },
  { name: 'Write', inputSchema: hostedPlanWriteSchema, description: 'Write the complete private Markdown plan document. Use only the exact private path supplied by the host.' },
  { name: 'Edit', inputSchema: hostedPlanEditSchema, description: 'Replace exact text in the current private Markdown plan document. Use only its exact private path.' },
] as const;
export function isHostedPlanFileTool(name: string): boolean {
  return hostedPlanFileTools.some(tool => tool.name === name);
}

/** Pure document operation; the Host commits both this state and the tool
 * result under the same ownership-fenced transaction. No workspace I/O. */
export function applyHostedPlanFileTool(plan: HostedPlanState, name: string, input: unknown) {
  let content: string;
  if (name === 'Read') {
    const args = hostedPlanReadSchema.parse(input);
    if (args.file_path !== plan.path || plan.content === null) throw new Error('Private plan file is unavailable.');
    const lines = plan.content.split(/\r?\n/);
    const start = Math.max(0, (args.offset ?? 1) - 1), end = Math.min(lines.length, start + (args.limit ?? 16000));
    return { plan, result: { data: { path: plan.path, content: lines.slice(start, end).join('\n'), totalLines: lines.length, linesRead: Math.max(0, end - start) } } };
  }
  if (name === 'Write') {
    const args = hostedPlanWriteSchema.parse(input);
    if (args.path !== plan.path) throw new Error('Only the current private plan file may be written.');
    content = args.content;
  } else if (name === 'Edit') {
    const args = hostedPlanEditSchema.parse(input);
    if (args.path !== plan.path || plan.content === null) throw new Error('Private plan file is unavailable.');
    content = replacePlanText(plan.content, args.old_string, args.new_string, args.replace_all);
  } else throw new Error('Unknown private plan operation.');
  validatePlanContent(content);
  const next = { ...plan, content, digest: internalDigest(content), revision: plan.revision + 1 };
  return { plan: next, result: { data: { path: next.path, bytesWritten: Buffer.byteLength(content), digest: next.digest, revision: next.revision } } };
}
