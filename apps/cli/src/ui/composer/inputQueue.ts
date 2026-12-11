import { createSignal } from './signal.js';

export type QueuePriority = 'now' | 'next' | 'later';
export type QueuedInput = Readonly<{ id: number; value: string; sessionId: string; priority: QueuePriority }>;
const PRIORITY_ORDER: Record<QueuePriority, number> = {
  now: 0,
  next: 1,
  later: 2,
};

/** Adapt messageQueueManager's priority/FIFO and immutable external-store
 * snapshot to one CLI host. Session identity prevents cross-session dispatch.
 * The reference's notifications/subagent channels are not CLI user input. */
export class InputQueue {
  private commandQueue: QueuedInput[] = [];
  private snapshot: readonly QueuedInput[] = Object.freeze([]);
  private changed = createSignal();
  private nextId = 0;
  private paused = false;

  subscribe = this.changed.subscribe;
  getSnapshot = (): readonly QueuedInput[] => this.snapshot;
  getPaused = (): boolean => this.paused;

  private notifySubscribers(): void {
    this.snapshot = Object.freeze([...this.commandQueue]);
    this.changed.emit();
  }

  enqueue(value: string, sessionId: string, priority: QueuePriority = 'next'): QueuedInput {
    const command = Object.freeze({id:++this.nextId,value,sessionId,priority});
    this.commandQueue.push(command);
    this.notifySubscribers();
    return command;
  }

  peek(filter?: (cmd: QueuedInput) => boolean): QueuedInput | undefined {
    if (this.commandQueue.length === 0) return undefined;
    let bestIdx = -1;
    let bestPriority = Infinity;
    for (let i = 0; i < this.commandQueue.length; i++) {
      const cmd = this.commandQueue[i]!;
      if (filter && !filter(cmd)) continue;
      const priority = PRIORITY_ORDER[cmd.priority];
      if (priority < bestPriority) {
        bestIdx = i;
        bestPriority = priority;
      }
    }
    return bestIdx === -1 ? undefined : this.commandQueue[bestIdx];
  }

  /** Remove only the exact reserved item; never silently dequeue a new
   * command if the user recalled or removed the previous one. */
  remove(command: QueuedInput): boolean {
    const index = this.commandQueue.indexOf(command);
    if (index < 0) return false;
    this.commandQueue.splice(index,1);
    if (!this.commandQueue.length) this.paused = false;
    this.notifySubscribers();
    return true;
  }

  recall(sessionId: string): QueuedInput | undefined {
    const next = this.peek(cmd=>cmd.sessionId===sessionId);
    if (next && this.remove(next)) return next;
  }

  setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    this.notifySubscribers();
  }
}
