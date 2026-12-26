import {
  CLASSIFIER_BREAKER_IDLE_TTL_MS,
  CLASSIFIER_CONSECUTIVE_BLOCK_LIMIT,
  CLASSIFIER_NO_VERDICT_LIMIT,
  CLASSIFIER_TOTAL_BLOCK_LIMIT,
  classifierBreakerPaused,
  type ClassifierBreakerState,
  type ClassifierBreakerStore,
} from '@ocean/core';
import type { PrismaClient } from '@prisma/client';
import { createHash } from 'crypto';

/**
 * Session-level DB circuit breaker for the Auto classifier (issue 6).
 *
 * The counting scope is the session, not the process: Gateway and
 * Worker are separate containers, and the previous in-process map let
 * each of them count its own 3/20 — alternating processes reset the
 * breaker. One row per (userId, sessionKey) in
 * `classifier_breaker_states` is now the single source of truth.
 *
 * Transitions mirror core's AutoClassifierSession exactly:
 * - block: consecutive+1, total+1, no-verdict streak cleared; reaching
 *   3 consecutive or 20 total pauses Auto; the total counter resets to
 *   0 when it triggers (the returned snapshot still shows 20).
 * - allow: consecutive and no-verdict streaks cleared; a paused
 *   breaker is NOT resumed by an allow (only human approval resumes).
 * - no verdict: streak+1, never toward the block thresholds; at 10
 *   the stored streak resets (turn terminated) while the snapshot
 *   shows 10.
 * - resume (human approved the popped action): paused cleared,
 *   consecutive/no-verdict cleared, total kept unless it triggered.
 * - rows idle for 24h expire back to a fresh breaker (A10 horizon).
 *
 * Increments are single-statement atomic updates (Prisma `increment`
 * compiles to `col = col + 1`), so concurrent Gateway/Worker calls
 * cannot lose a count. The pause flag fix-up after a threshold
 * crossing is conditional and idempotent; `paused` is also derived
 * from the counters on every read, so the brief window between the
 * increment and the fix-up still reads as paused. Any DB failure
 * rejects and core falls back to asking the human — never to allow.
 */

type BreakerRow = {
  consecutiveBlocks: number;
  totalBlocks: number;
  consecutiveNoVerdict: number;
  paused: boolean;
  updatedAt: Date;
};

const ZERO: ClassifierBreakerState = {
  consecutiveBlocks: 0, totalBlocks: 0, consecutiveNoVerdict: 0, paused: false,
};

/** Bound the stored key; session ids are uuids in practice, anything
 * longer is hashed so a hostile sessionKey cannot bloat the row. */
export function breakerSessionKey(sessionKey: string): string {
  return sessionKey.length <= 200
    ? sessionKey
    : `sha256-${createHash('sha256').update(sessionKey).digest('hex')}`;
}

export class ClassifierBreakerDbStore implements ClassifierBreakerStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly userId: string,
    private readonly sessionKey: string,
    private readonly now: () => number = Date.now,
  ) {}

  private get delegate() {
    const delegate = this.prisma.classifierBreakerState;
    if (!delegate) throw new Error('classifier breaker store unavailable');
    return delegate;
  }

  private get where() {
    return { userId_sessionKey: { userId: this.userId, sessionKey: this.sessionKey } };
  }

  private state(row: BreakerRow): ClassifierBreakerState {
    return {
      consecutiveBlocks: row.consecutiveBlocks,
      totalBlocks: row.totalBlocks,
      consecutiveNoVerdict: row.consecutiveNoVerdict,
      paused: classifierBreakerPaused(row),
    };
  }

  /** Reset an idle-expired row in place; conditional on the expiry
   * cutoff so a concurrent fresh write is never clobbered. */
  private async expireIfIdle(row: BreakerRow | null): Promise<BreakerRow | null> {
    if (!row) return null;
    const cutoff = new Date(this.now() - CLASSIFIER_BREAKER_IDLE_TTL_MS);
    if (row.updatedAt > cutoff) return row;
    const reset = await this.delegate.updateMany({
      where: {
        userId: this.userId, sessionKey: this.sessionKey,
        updatedAt: { lte: cutoff },
      },
      data: {
        consecutiveBlocks: 0, totalBlocks: 0,
        consecutiveNoVerdict: 0, paused: false,
      },
    });
    if (!reset.count) {
      // Another process refreshed the row first; re-read its state.
      return this.delegate.findUnique({ where: this.where });
    }
    return { ...ZERO, updatedAt: new Date(this.now()) };
  }

  async load(): Promise<ClassifierBreakerState> {
    const row = await this.expireIfIdle(
      await this.delegate.findUnique({ where: this.where }));
    return row ? this.state(row) : { ...ZERO };
  }

  async recordVerdict(verdict: 'allow' | 'block'): Promise<ClassifierBreakerState> {
    await this.expireIfIdle(await this.delegate.findUnique({ where: this.where }));
    if (verdict === 'allow') {
      const row = await this.delegate.upsert({
        where: this.where,
        create: { userId: this.userId, sessionKey: this.sessionKey },
        update: { consecutiveBlocks: 0, consecutiveNoVerdict: 0 },
      });
      return this.state(row);
    }
    const row = await this.delegate.upsert({
      where: this.where,
      create: {
        userId: this.userId, sessionKey: this.sessionKey,
        consecutiveBlocks: 1, totalBlocks: 1,
      },
      update: {
        consecutiveBlocks: { increment: 1 },
        totalBlocks: { increment: 1 },
        consecutiveNoVerdict: 0,
      },
    });
    const observed = this.state(row);
    if (observed.paused) {
      // Persist the pause (and the cumulative reset) conditionally so
      // concurrent crossings stay idempotent.
      await this.delegate.updateMany({
        where: {
          userId: this.userId, sessionKey: this.sessionKey,
          OR: [
            { consecutiveBlocks: { gte: CLASSIFIER_CONSECUTIVE_BLOCK_LIMIT } },
            { totalBlocks: { gte: CLASSIFIER_TOTAL_BLOCK_LIMIT } },
          ],
        },
        data: { paused: true },
      });
      if (row.totalBlocks >= CLASSIFIER_TOTAL_BLOCK_LIMIT) {
        await this.delegate.updateMany({
          where: {
            userId: this.userId, sessionKey: this.sessionKey,
            totalBlocks: { gte: CLASSIFIER_TOTAL_BLOCK_LIMIT },
          },
          data: { totalBlocks: 0 },
        });
      }
    }
    return observed;
  }

  async recordNoVerdict(): Promise<ClassifierBreakerState> {
    await this.expireIfIdle(await this.delegate.findUnique({ where: this.where }));
    const row = await this.delegate.upsert({
      where: this.where,
      create: {
        userId: this.userId, sessionKey: this.sessionKey,
        consecutiveNoVerdict: 1,
      },
      update: { consecutiveNoVerdict: { increment: 1 } },
    });
    const observed = this.state(row);
    if (row.consecutiveNoVerdict >= CLASSIFIER_NO_VERDICT_LIMIT) {
      await this.delegate.updateMany({
        where: {
          userId: this.userId, sessionKey: this.sessionKey,
          consecutiveNoVerdict: { gte: CLASSIFIER_NO_VERDICT_LIMIT },
        },
        data: { consecutiveNoVerdict: 0 },
      });
    }
    return observed;
  }

  /** Human approved the popped action: resume Auto for this session.
   * No-op (and no row created) when the breaker is not paused.
   * The clear is a compare-and-swap on the exact counters just read:
   * a block/no-verdict increment landing between the read and this
   * write changes a counter, the conditional update matches nothing,
   * and the newer counts survive (Auto stays paused, fail-closed)
   * instead of being wiped by an absolute assignment. */
  async resume(): Promise<ClassifierBreakerState> {
    const row = await this.expireIfIdle(
      await this.delegate.findUnique({ where: this.where }));
    if (!row || !classifierBreakerPaused(row)) {
      return row ? this.state(row) : { ...ZERO };
    }
    const cleared = {
      paused: false, consecutiveBlocks: 0, consecutiveNoVerdict: 0,
      totalBlocks: row.totalBlocks >= CLASSIFIER_TOTAL_BLOCK_LIMIT
        ? 0 : row.totalBlocks,
    };
    const result = await this.delegate.updateMany({
      where: {
        userId: this.userId, sessionKey: this.sessionKey,
        consecutiveBlocks: row.consecutiveBlocks,
        totalBlocks: row.totalBlocks,
        consecutiveNoVerdict: row.consecutiveNoVerdict,
        paused: row.paused,
      },
      data: cleared,
    });
    if (result.count) return this.state({ ...cleared, updatedAt: row.updatedAt });
    // Concurrent transition won the race; report the live state
    // untouched rather than clearing counts this resume never saw.
    const current = await this.expireIfIdle(
      await this.delegate.findUnique({ where: this.where }));
    return current ? this.state(current) : { ...ZERO };
  }
}
