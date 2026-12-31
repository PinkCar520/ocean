/**
 * Memory candidate adjudication (docs/specs/memory.md): every long-term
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
 * - a candidate with no write authorization (incognito, session
 *   memory off, side chat) is rejected and stores nothing — a
 *   no-write turn must not leave even a pending row behind;
 * - while memory is paused (global switch off) every candidate is
 *   rejected, explicit requests included: pause means no read and
 *   no write until the owner turns memory back on;
 * - an explicit owner request, or an authorized automatic write-back
 *   under the owner's memory switches, stores. Explicitness is a
 *   server-side verdict (owner manual entry, or a remember request
 *   detected in the owner's own turn text); a model/device claim is
 *   never trusted as-is.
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
  /** Server-verified explicit owner request (manual entry, or a
   * remember request detected server-side in the owner's turn).
   * Callers must not pass a model/device self-report through. */
  explicitUserRequest: boolean;
  /** Global memory switch is off (paused): reject, never pend. */
  memoryPaused?: boolean;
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
    | 'no_write_authorization'
    | 'memory_paused'
    | 'memory_full';
}

export function adjudicateMemoryCandidate(
  candidate: MemoryCandidate,
): MemoryAdjudication {
  if (candidate.sensitivity === 'restricted') {
    return { decision: 'reject', reason: 'restricted_sensitivity' };
  }
  if (candidate.memoryPaused) {
    return { decision: 'reject', reason: 'memory_paused' };
  }
  if (!candidate.authorizedAutoWrite) {
    return { decision: 'reject', reason: 'no_write_authorization' };
  }
  // A server-verified explicit owner request is consent in itself:
  // it stores directly (activating a pending twin of the same fact)
  // even when the sensitive-topic switch is off or the candidate
  // confidence is low. Restricted, paused and no-authorization
  // rejects above still win.
  if (candidate.explicitUserRequest) {
    return { decision: 'store', reason: 'explicit_user_request' };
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
  return { decision: 'store', reason: 'authorized_auto_write' };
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

/**
 * Server-side detection of an explicit remember request in the
 * owner's own turn text. The memory tool's model-supplied
 * `explicitUserRequest` flag is a claim, not evidence: explicitness
 * is granted only when the owner's words actually ask for it.
 * Deliberately narrow (remember/记一下/记住 phrasing); a miss simply
 * adjudicates as automatic write-back, which still stores under
 * standing authorization and otherwise pends for confirmation.
 */
const EXPLICIT_REMEMBER_PATTERN =
  /(记住|记一下|记下来|别忘了|不要忘|请记|帮我记|确认(保存|记住|记录)|同意(保存|记住|记录)|就(这样|按这个)记|保存(吧|下来)|可以(保存|记住)|remember (this|that|to)|don'?t forget|keep in mind|yes,? (please )?(save|remember) (it|this|that))/i;

/** Negated remember/save phrasing is a refusal, not a request:
 * 「不要记住」「别记」「不用保存」「don't remember this」 must never
 * read as explicit consent. 「不要忘/别忘了」 (don't forget) is the
 * opposite idiom and stays positive, so the negation guard only
 * covers 记/保存/remember verbs, never 忘/forget. A negated clause
 * anywhere vetoes the turn: consent is never inferred from a turn
 * that also says not to remember. */
const NEGATED_REMEMBER_PATTERN =
  /((不要|别|不用|无需|不必|不想|禁止|勿)(再)?(记住|记下|记|保存|记录)|不(要|想)被记住|don'?t remember|do not remember|never remember|don'?t save (this|that|it)|do not save (this|that|it))/i;

export function detectExplicitRememberRequest(
  userRequest: unknown,
): boolean {
  return (
    typeof userRequest === 'string' &&
    !NEGATED_REMEMBER_PATTERN.test(userRequest) &&
    EXPLICIT_REMEMBER_PATTERN.test(userRequest)
  );
}
