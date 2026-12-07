/** Session-scoped observational record; cannot grant permissions or execute tools. */
export interface RecentDenial {
  id: string;
  toolName: string;
  display: string;
  reason: string;
  timestamp: number;
  retryCommand?: string;
}
export type DenialEvent = { invocationId: string; toolName: string; input: unknown; reason: string };
const MAX_DENIALS = 20;
const safeDisplay = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 512);
export class RecentDenials {
  private entries: RecentDenial[] = [];
  record(event: DenialEvent): void {
    const input = event.input as { command?: unknown } | undefined;
    const shell = /^(?:local_)?(?:bash|powershell)$/i.test(event.toolName);
    const command = shell && typeof input?.command === 'string' ? input.command : undefined;
    const retryCommand = command && command.length <= 4096 && !/[\u0000-\u001f\u007f-\u009f]/.test(command) ? command : undefined;
    const item: RecentDenial = {
      id: event.invocationId, toolName: safeDisplay(event.toolName),
      display: safeDisplay(command ?? event.toolName), reason: safeDisplay(event.reason),
      timestamp: Date.now(), ...(retryCommand && { retryCommand }),
    };
    this.entries = [item, ...this.entries.filter(e => e.id !== item.id)].slice(0, MAX_DENIALS);
  }
  list(): readonly RecentDenial[] { return this.entries.map(e => ({ ...e })); }
  clear(): void { this.entries = []; }
}
