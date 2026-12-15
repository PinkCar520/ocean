import { createHash, timingSafeEqual } from 'node:crypto';
import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';

const bindingSchema = z.object({
  userId: z.string().min(1).max(200),
  spaceId: z.string().min(1).max(200),
  subjectId: z.string().min(1).max(200),
  bodyId: z.string().min(1).max(200),
  apiKeyHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

export function oloAgentBinding(env: Record<string, unknown> = process.env) {
  const raw = env.OCEAN_OLO_AGENT_BINDING;
  if (raw === undefined) return undefined;
  try {
    if (typeof raw !== 'string') throw new Error();
    return bindingSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error('Invalid OCEAN_OLO_AGENT_BINDING.');
  }
}

export function requireOloAgentBinding(userId: string, authType: unknown, authorization: unknown,
  subjectId: string, bodyId: string) {
  const binding = oloAgentBinding();
  if (!binding) throw new ServiceUnavailableException('OLO Agent Host is not configured.');
  if (authType !== 'api-key' || typeof authorization !== 'string' || !authorization.startsWith('Bearer ocean_sk_')
      || userId !== binding.userId || subjectId !== binding.subjectId || bodyId !== binding.bodyId)
    throw new ForbiddenException('OLO Agent Host identity is not authorized.');
  const actual = createHash('sha256').update(authorization.slice(7)).digest();
  if (!timingSafeEqual(actual, Buffer.from(binding.apiKeyHash, 'hex')))
    throw new ForbiddenException('OLO Agent Host credential is not authorized.');
  return binding;
}
