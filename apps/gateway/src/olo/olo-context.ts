import type { SensitivityContract } from '@ocean/contracts';

/**
 * Context domain: observations assembled into a current view, and the
 * conservative proactive decision rules over that view.
 *
 * The decision layer is side-effect free and never calls a model or a
 * tool: only explicitly opted-in observations are eligible, and hosts
 * persist and present the suggestions. Cooldown history is supplied by
 * the caller (durable rows in the gateway) so evaluation stays pure.
 */

export interface ContextObservation {
  id: string;
  subjectId: string;
  kind: string;
  payload: Record<string, string>;
  observedAt: Date;
  validUntil: Date | null;
  confidence: number;
  sensitivity: SensitivityContract;
  permissionScope: string;
}

export interface ContextView {
  subjectId: string;
  revision: number;
  generatedAt: Date;
  observations: ContextObservation[];
}

export function isCurrentObservation(
  observation: Pick<ContextObservation, 'validUntil'>,
  at: Date,
): boolean {
  return observation.validUntil === null || observation.validUntil > at;
}

/** Assemble the current view: one subject, unexpired evidence only. */
export function assembleContextView(
  subjectId: string,
  revision: number,
  observations: ContextObservation[],
  at: Date,
): ContextView {
  return {
    subjectId,
    revision,
    generatedAt: at,
    observations: observations.filter(
      (item) => item.subjectId === subjectId && isCurrentObservation(item, at),
    ),
  };
}

export interface ProactiveSuggestion {
  subjectId: string;
  eventKey: string;
  kind: string;
  message: string;
  observationId: string;
  proposedAt: Date;
}

export const PROACTIVE_LEAD_TIME_MS = 45 * 60 * 1000;
export const PROACTIVE_COOLDOWN_MS = 2 * 60 * 60 * 1000;
export const PROACTIVE_MIN_CONFIDENCE = 0.8;

export class ProactiveDecisionEngine {
  private readonly leadTimeMs: number;
  private readonly cooldownMs: number;
  private readonly lastProposed = new Map<string, Date>();

  constructor(options: { leadTimeMs?: number; cooldownMs?: number } = {}) {
    this.leadTimeMs = options.leadTimeMs ?? PROACTIVE_LEAD_TIME_MS;
    this.cooldownMs = options.cooldownMs ?? PROACTIVE_COOLDOWN_MS;
    if (this.leadTimeMs <= 0 || this.cooldownMs <= 0) {
      throw new Error('leadTimeMs and cooldownMs must be positive');
    }
  }

  /** Seed durable cooldown history (subjectId + eventKey -> last proposed). */
  seedCooldown(subjectId: string, eventKey: string, proposedAt: Date): void {
    const key = `${subjectId}\u0000${eventKey}`;
    const existing = this.lastProposed.get(key);
    if (!existing || proposedAt > existing) {
      this.lastProposed.set(key, proposedAt);
    }
  }

  evaluate(view: ContextView, at: Date): ProactiveSuggestion[] {
    if (Number.isNaN(at.getTime())) {
      throw new Error('evaluation time must be a valid date');
    }
    if (view.subjectId === '') return [];
    const candidates: { start: Date; item: ContextObservation; eventKey: string }[] = [];
    for (const item of view.observations) {
      if (item.subjectId !== view.subjectId || !isCurrentObservation(item, at)) {
        continue;
      }
      if (item.kind !== 'calendar.event' || item.permissionScope !== 'calendar.read') {
        continue;
      }
      if (
        item.confidence < PROACTIVE_MIN_CONFIDENCE ||
        item.sensitivity === 'sensitive' ||
        item.sensitivity === 'restricted'
      ) {
        continue;
      }
      const payload = item.payload;
      // Contract payload values are strings; opt-in is the literal
      // 'true', never inferred from presence.
      if (payload.proactiveOptIn !== 'true') continue;
      const eventKey = payload.eventId;
      const startsAt = payload.startsAt;
      if (!eventKey || eventKey.trim() === '') continue;
      if (typeof startsAt !== 'string') continue;
      // Timezone-naive timestamps are ambiguous evidence; ignore them.
      if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(startsAt.trim())) continue;
      const start = new Date(startsAt);
      if (Number.isNaN(start.getTime())) continue;
      if (!(at < start && start.getTime() <= at.getTime() + this.leadTimeMs)) {
        continue;
      }
      candidates.push({ start, item, eventKey });
    }
    candidates.sort(
      (a, b) =>
        a.start.getTime() - b.start.getTime() ||
        a.eventKey.localeCompare(b.eventKey) ||
        a.item.id.localeCompare(b.item.id),
    );
    const suggestions: ProactiveSuggestion[] = [];
    for (const { item, eventKey } of candidates) {
      const key = `${view.subjectId}\u0000${eventKey}`;
      const last = this.lastProposed.get(key);
      if (last && at.getTime() - last.getTime() < this.cooldownMs) continue;
      const title = (item.payload.title ?? '').trim() || '日程';
      suggestions.push({
        subjectId: view.subjectId,
        eventKey,
        kind: 'upcoming_calendar_event',
        message: `${title}即将开始，是否需要提前准备？`,
        observationId: item.id,
        proposedAt: at,
      });
      this.lastProposed.set(key, at);
    }
    return suggestions;
  }
}
