import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

// Capture belongs to the root user turn. Nested agents inherit its scope, not
// the currently selected UI session. Independent concurrent turns stay isolated.
const diagnosticScope = new AsyncLocalStorage<string>();
export function sessionDiagnosticKey(workspace: string, sessionId: string): string {
  return createHash('sha256').update(JSON.stringify([resolve(workspace), sessionId])).digest('hex');
}
export function withSessionDiagnostics<T>(workspace: string, sessionId: string, work: () => T): T {
  return diagnosticScope.getStore() ? work() : diagnosticScope.run(sessionDiagnosticKey(workspace, sessionId), work);
}
export function currentDiagnosticScope(): string | undefined { return diagnosticScope.getStore(); }
