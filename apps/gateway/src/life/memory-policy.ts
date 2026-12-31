/**
 * Memory candidate adjudication (DESIGN.md §4.6): every long-term
 * memory write is a candidate first — candidate → adjudication →
 * storage, with the decision and its reason recorded in audit.
 *
 * The rules are deliberately conservative and side-effect free:
 * - restricted sensitivity is always rejected and never stored;
 * - sensitive topics store only under the owner's sensitive-topic
 *   switch (or the owner's own explicit manual entry, which is
 *   consent in itself), otherwise the candidate waits for owner
 *   confirmation instead of taking effect;
 * - low-confidence candidates (< 0.8) wait for confirmation;
 * - a candidate with no write authorization (global switch off,
 *   incognito, session memory off, side chat) never takes effect;
 * - an explicit owner request, or an authorized automatic write-back
 *   under the owner's memory switches, stores.
 *
 * `ask` is not a rejection: the candidate is kept as a pending row
 * in the same table, invisible to recall/retrieval until the owner
 * approves it. `reject` stores nothing.
 */

export type MemorySource = 'chat' | 'olo' | 'code';
export type MemoryVisibility = 'life' | 'work';
/** Which surface a turn runs on; decides which domains it may see. */
export type MemoryDomain = 'chat' | 'olo' | 'work';
export type MemorySensitivity = 'public' | 'personal' | 'sensitive' | 'restricted';
export type MemoryDecision = 'store' | 'ask' | 'reject';

export const MEMORY_MIN_AUTO_CONFIDENCE = 0.8;

export interface MemoryCandidate {
  source: MemorySource;
  visibility: MemoryVisibility;
  sensitivity: MemorySensitivity;
  /** 0..1; model/device supplied, defaults to 1 for explicit saves. */
  confidence: number;
  /** The owner explicitly asked for this fact to be remembered
   * (manual entry, or an explicit remember request in this turn). */
  explicitUserRequest: boolean;
  /** Standing write authorization for automatic write-back: the
   * global memory switch is on and this turn is not incognito,
   * session-off or a side chat. */
  authorizedAutoWrite: boolean;
  /** Model/device marked this a sensitive personal topic. */
  sensitiveTopic: boolean;
  /** Owner's sensitive-topic switch. */
  sensitiveTopicsEnabled: boolean;
}

export interface MemoryAdjudication {
  decision: MemoryDecision;
  /** Stable machine-readable reason, recorded in audit. */
  reason:
    | 'explicit_user_request'
    | 'authorized_auto_write'
    | 'restricted_sensitivity'
    | 'sensitive_topic_not_enabled'
    | 'low_confidence'
    | 'no_write_authorization';
}

export function adjudicateMemoryCandidate(
  candidate: MemoryCandidate,
): MemoryAdjudication {
  if (candidate.sensitivity === 'restricted') {
    return { decision: 'reject', reason: 'restricted_sensitivity' };
  }
  // Only the owner's own main-dialogue explicit request overrides a
  // paused switch; a device/code candidate claiming explicitness is
  // an unverified assertion and still needs standing authorization.
  const explicitOverride =
    candidate.explicitUserRequest && candidate.source === 'chat';
  if (!explicitOverride && !candidate.authorizedAutoWrite) {
    return { decision: 'ask', reason: 'no_write_authorization' };
  }
  const sensitive =
    candidate.sensitiveTopic || candidate.sensitivity === 'sensitive';
  if (sensitive && !candidate.sensitiveTopicsEnabled) {
    return { decision: 'ask', reason: 'sensitive_topic_not_enabled' };
  }
  if (
    !Number.isFinite(candidate.confidence) ||
    candidate.confidence < MEMORY_MIN_AUTO_CONFIDENCE
  ) {
    return { decision: 'ask', reason: 'low_confidence' };
  }
  return candidate.explicitUserRequest
    ? { decision: 'store', reason: 'explicit_user_request' }
    : { decision: 'store', reason: 'authorized_auto_write' };
}

/** Domains a turn surface may read/write. Main dialogue is the
 * owner's unified surface and sees both domains; device-perception
 * turns see life only, code/work task turns see work only. */
export function visibleVisibilities(
  domain: MemoryDomain,
): MemoryVisibility[] {
  if (domain === 'olo') return ['life'];
  if (domain === 'work') return ['work'];
  return ['life', 'work'];
}

/** Default visibility for a write from each source. */
export function defaultVisibility(source: MemorySource): MemoryVisibility {
  return source === 'code' ? 'work' : 'life';
}

/** A turn surface may only write into a domain it can see; an
 * out-of-domain request is clamped to the surface default rather
 * than leaking across the boundary. */
export function resolveVisibility(
  domain: MemoryDomain,
  source: MemorySource,
  requested: unknown,
): MemoryVisibility {
  const visible = visibleVisibilities(domain);
  if (
    (requested === 'life' || requested === 'work') &&
    visible.includes(requested)
  ) {
    return requested;
  }
  return defaultVisibility(source);
}

export function isMemorySource(value: unknown): value is MemorySource {
  return value === 'chat' || value === 'olo' || value === 'code';
}

export function isMemoryVisibility(
  value: unknown,
): value is MemoryVisibility {
  return value === 'life' || value === 'work';
}

export function isMemorySensitivity(
  value: unknown,
): value is MemorySensitivity {
  return (
    value === 'public' ||
    value === 'personal' ||
    value === 'sensitive' ||
    value === 'restricted'
  );
}

/** Map a run's space type + profile to its memory domain. Device
 * turns are life-domain; main-dialogue turns (a chat user message
 * is attached) are the unified surface; every other run follows
 * its space type. */
export function memoryDomainForRun(input: {
  spaceType?: string | null;
  productProfile?: unknown;
  chatUserMessageId?: unknown;
}): MemoryDomain {
  if (input.productProfile === 'olo') return 'olo';
  if (typeof input.chatUserMessageId === 'string' && input.chatUserMessageId) {
    return 'chat';
  }
  return input.spaceType === 'life' ? 'olo' : 'work';
}

export function memorySourceForDomain(domain: MemoryDomain): MemorySource {
  if (domain === 'olo') return 'olo';
  if (domain === 'work') return 'code';
  return 'chat';
}
