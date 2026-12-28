import { ClassifierBreakerDbStore } from './classifier-breaker.store';

type Row = {
  userId: string; sessionKey: string;
  consecutiveBlocks: number; totalBlocks: number;
  consecutiveNoVerdict: number; paused: boolean; updatedAt: Date;
};

/** Minimal classifierBreakerState delegate with Prisma semantics for
 * the operations resume() uses. `onUpdateMany` lets a test land a
 * concurrent transition between resume's read and its write. */
function fakeDelegate(row: Row, onUpdateMany?: (row: Row) => void) {
  const matches = (where: Record<string, any>): boolean =>
    Object.entries(where).every(([field, cond]) => {
      if (field === 'OR') return (cond as any[]).some(c => matches(c));
      const value = (row as any)[field];
      if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
        if ('gte' in cond) return value >= cond.gte;
        if ('lte' in cond) return value <= cond.lte;
        return false;
      }
      return value === cond;
    });
  return {
    findUnique: async () => ({ ...row }),
    updateMany: async ({ where, data }: any) => {
      onUpdateMany?.(row);
      if (!matches(where)) return { count: 0 };
      Object.assign(row, data);
      row.updatedAt = new Date();
      return { count: 1 };
    },
  };
}

function storeWith(row: Row, onUpdateMany?: (row: Row) => void) {
  const prisma = { classifierBreakerState: fakeDelegate(row, onUpdateMany) };
  return new ClassifierBreakerDbStore(prisma as never, row.userId, row.sessionKey);
}

const pausedRow = (): Row => ({
  userId: 'alice', sessionKey: 'session-1',
  consecutiveBlocks: 3, totalBlocks: 5, consecutiveNoVerdict: 2,
  paused: true, updatedAt: new Date(),
});

describe('ClassifierBreakerDbStore.resume', () => {
  it('clears the pause and streaks, keeping the cumulative count', async () => {
    const row = pausedRow();
    const state = await storeWith(row).resume();
    expect(state).toEqual({
      consecutiveBlocks: 0, totalBlocks: 5, consecutiveNoVerdict: 0, paused: false,
    });
    expect(row.paused).toBe(false);
    expect(row.consecutiveBlocks).toBe(0);
  });

  it('never wipes a block increment that lands during resume', async () => {
    const row = pausedRow();
    // Concurrent recordVerdict('block') between resume's read and
    // write: consecutive 3->4, total 5->6, no-verdict streak cleared.
    const store = storeWith(row, current => {
      current.consecutiveBlocks += 1;
      current.totalBlocks += 1;
      current.consecutiveNoVerdict = 0;
    });
    const state = await store.resume();
    // The newer counts survive and Auto stays paused (fail-closed);
    // the next human approval resumes against the live counters.
    expect(state).toEqual({
      consecutiveBlocks: 4, totalBlocks: 6, consecutiveNoVerdict: 0, paused: true,
    });
    expect(row.consecutiveBlocks).toBe(4);
    expect(row.totalBlocks).toBe(6);
    expect(row.paused).toBe(true);
  });

  it('never wipes a no-verdict increment that lands during resume', async () => {
    const row = pausedRow();
    const store = storeWith(row, current => {
      current.consecutiveNoVerdict += 1;
    });
    const state = await store.resume();
    expect(state.consecutiveNoVerdict).toBe(3);
    expect(state.paused).toBe(true);
    expect(row.consecutiveNoVerdict).toBe(3);
    expect(row.paused).toBe(true);
  });
});
