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
  private pausedSessions = new Set<string>();

  subscribe = this.changed.subscribe;
  getSnapshot = (): readonly QueuedInput[] => this.snapshot;
  getPaused = (sessionId: string): boolean => this.pausedSessions.has(sessionId);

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

  /** Reference queueProcessor batches ordinary prompts; keep command boundaries
   * in FIFO order so a local slash or shell action cannot be overtaken. */
  peekBatch(sessionId:string): readonly QueuedInput[] {
    const ordered=this.commandQueue.filter(item=>item.sessionId===sessionId).sort((a,b)=>PRIORITY_ORDER[a.priority]-PRIORITY_ORDER[b.priority]);
    const first=ordered[0];
    if(!first)return [];
    const command=(item:QueuedInput)=>/^[!/]/.test(item.value.trim());
    if(command(first))return [first];
    const boundary=ordered.findIndex(item=>command(item)||item.priority!==first.priority);
    return boundary<0?ordered:ordered.slice(0,boundary);
  }

  removeBatch(items:readonly QueuedInput[]):boolean {
    if(!items.length || new Set(items).size!==items.length || items.some(item=>!this.commandQueue.includes(item)))return false;
    const removed=new Set(items);
    this.commandQueue=this.commandQueue.filter(item=>!removed.has(item));
    for(const item of items)if(!this.commandQueue.some(other=>other.sessionId===item.sessionId))this.pausedSessions.delete(item.sessionId);
    this.notifySubscribers();return true;
  }

  /** Remove only the exact reserved item; never silently dequeue a new
   * command if the user recalled or removed the previous one. */
  remove(command: QueuedInput): boolean {
    const index = this.commandQueue.indexOf(command);
    if (index < 0) return false;
    this.commandQueue.splice(index,1);
    if (!this.commandQueue.some(item=>item.sessionId===command.sessionId)) this.pausedSessions.delete(command.sessionId);
    this.notifySubscribers();
    return true;
  }

  recall(sessionId: string): QueuedInput | undefined {
    const next = this.peek(cmd=>cmd.sessionId===sessionId);
    if (next && this.remove(next)) return next;
  }

  setPaused(sessionId: string, paused: boolean): void {
    if (paused && !this.commandQueue.some(item=>item.sessionId===sessionId)) return;
    if (paused === this.pausedSessions.has(sessionId)) return;
    if (paused) this.pausedSessions.add(sessionId);
    else this.pausedSessions.delete(sessionId);
    this.notifySubscribers();
  }
}
