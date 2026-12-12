import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { AgentExecutionEngine, canonicalPermissionInput } from '@ocean/core';
import { PrismaRuntimeEventStore } from './runtime-event-store';

type Call = { id: string; name: string; input: unknown };
const engine = (tx: Prisma.TransactionClient) => AgentExecutionEngine.durable(new PrismaRuntimeEventStore(tx));
const digest = (value: unknown) => createHash('sha256').update(canonicalPermissionInput(value)).digest('hex');

/** The transport envelope (plan review, entry prompt) is host-only. Retain the
 * original model bytes to validate the Core proposal after JSONB round trips. */
export async function queueCoreInquiry(tx: Prisma.TransactionClient, runId: string, modelCall: Call, envelope: Call) {
  if (modelCall.id !== envelope.id || modelCall.name !== envelope.name)
    throw new Error('Inquiry model and transport identity mismatch');
  const modelInputJson = JSON.stringify(modelCall.input);
  if (modelInputJson === undefined) throw new Error('Invalid inquiry model input');
  await engine(tx).queueDurableInquiry(runId, modelCall);
  return { inquiry: true, coreInquiry: { modelInputJson, envelopeDigest: digest(envelope.input) } };
}

function restoreInquiry(call: Call, checkpoint: unknown): Call | undefined {
  if (!checkpoint || typeof checkpoint !== 'object' || !Object.hasOwn(checkpoint, 'coreInquiry')) return undefined;
  const marker = (checkpoint as { coreInquiry?: { modelInputJson?: unknown; envelopeDigest?: unknown } }).coreInquiry;
  if (!marker || typeof marker.modelInputJson !== 'string' || marker.envelopeDigest !== digest(call.input))
    throw new Error('Pending inquiry transport changed');
  return { id: call.id, name: call.name, input: JSON.parse(marker.modelInputJson) };
}

export function isJournaledInquiry(checkpoint: unknown): boolean {
  return !!checkpoint && typeof checkpoint === 'object' && Object.hasOwn(checkpoint, 'coreInquiry');
}

/** Old pending rows do not have a Core proposal; retain their recovery path.
 * New records must match their durable proposal and host transport envelope. */
export async function settleCoreInquiry(tx: Prisma.TransactionClient, runId: string, call: Call, checkpoint: unknown,
  response: unknown, cancelRun = false) {
  const modelCall = restoreInquiry(call, checkpoint);
  if (modelCall) await engine(tx).settleDurableInquiry(runId, modelCall, response, cancelRun);
}
export async function cancelCoreInquiry(tx: Prisma.TransactionClient, runId: string, call: Call, checkpoint: unknown) {
  const modelCall = restoreInquiry(call, checkpoint);
  if (modelCall) await engine(tx).cancelPendingDurableInquiry(runId, modelCall);
}
