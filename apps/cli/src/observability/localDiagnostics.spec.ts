import { it, expect } from 'vitest';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { createLocalSpanProcessor } from './cliTracing.js';
import { enableDebugLogging, closeDebugLogging, diagnosticCommand, readDebugSnapshot, toPerfettoTrace } from './debugLog.js';
import './registerLocalToolDiagnostics.js';
import { dirname } from 'node:path';
import { readFileSync, rmSync } from 'node:fs';

it('captures the existing Core span locally and exports a private process-scoped bundle', async () => {
  const path = enableDebugLogging()!;
  let exported: string | undefined;
  const provider = new NodeTracerProvider({ spanProcessors: [createLocalSpanProcessor()] });
  try {
    const span = provider.getTracer('ocean.agent').startSpan('ocean.model.call', { attributes: { 'ocean.host': 'cli', 'ocean.secret': 'private-value' } });
    span.addEvent('ocean.permission.decision', { 'ocean.permission.action': 'allow', 'ocean.secret': 'private-value' });
    span.end();
    expect(readDebugSnapshot()?.content).toContain('ocean.model.call');
    expect(readDebugSnapshot()?.content).not.toContain('private-value');
    expect(readDebugSnapshot()?.content).toContain('ocean.permission.decision');
    const timeline = toPerfettoTrace(readDebugSnapshot()!.content.trim().split('\n').map(line => JSON.parse(line)), false);
    expect(timeline.traceEvents).toEqual([expect.objectContaining({ name: 'ocean.model.call', ph: 'X', ts: 0 })]);
    exported = diagnosticCommand('export').replace('Process diagnostic bundle exported: ', '');
    expect(JSON.parse(readFileSync(exported, 'utf8'))).toMatchObject({ scope: 'cli-process', events: [{ event: 'trace.span', name: 'ocean.model.call' }] });
  } finally {
    await provider.shutdown();
    closeDebugLogging();
    rmSync(dirname(path), { recursive: true, force: true });
    if (exported?.startsWith('/')) rmSync(dirname(exported), { recursive: true, force: true });
  }
});

it('isolates diagnostics for concurrent root sessions including explicit diagnosis', async () => {
  const { withSessionDiagnostics, sessionDiagnosticKey } = await import('./sessionScope.js');
  const { logOTelEvent } = await import('./events.js');
  const { buildDebugPrompt } = await import('../skills/bundled/debug.js');
  const path = enableDebugLogging()!;
  try {
    await Promise.all(['a', 'b'].map((id, i) => withSessionDiagnostics('/workspace', id, async () => {
      await Promise.resolve();
      await logOTelEvent('api_query', { message_count: String(i+1) });
    })));
    const a = sessionDiagnosticKey('/workspace', 'a');
    const snapshot = readDebugSnapshot(1024*1024, a)!;
    expect(snapshot.content).toContain('"message_count":"1"');
    expect(snapshot.content).not.toContain('"message_count":"2"');
    expect(buildDebugPrompt(a, 'timeout')).toContain('"message_count":"1"');
    expect(buildDebugPrompt(a, 'timeout')).not.toContain('"message_count":"2"');
  } finally { closeDebugLogging(); rmSync(dirname(path), { recursive: true, force: true }); }
});

it('attributes a span to the session where it started, even when ended elsewhere', async () => {
  const { withSessionDiagnostics, sessionDiagnosticKey } = await import('./sessionScope.js');
  const path = enableDebugLogging()!;
  const provider = new NodeTracerProvider({ spanProcessors: [createLocalSpanProcessor()] });
  try {
    const span = withSessionDiagnostics('/workspace', 'a', () => provider.getTracer('ocean.agent').startSpan('ocean.model.call'));
    withSessionDiagnostics('/workspace', 'b', () => span.end());
    expect(readDebugSnapshot(1024*1024, sessionDiagnosticKey('/workspace', 'a'))?.content).toContain('ocean.model.call');
    expect(readDebugSnapshot(1024*1024, sessionDiagnosticKey('/workspace', 'b'))?.content).toBe('');
  } finally { await provider.shutdown(); closeDebugLogging(); rmSync(dirname(path), { recursive: true, force: true }); }
});

it('does not attribute an unscoped span to an unrelated session at end', async () => {
  const { withSessionDiagnostics, sessionDiagnosticKey } = await import('./sessionScope.js');
  const path = enableDebugLogging()!;
  const provider = new NodeTracerProvider({ spanProcessors: [createLocalSpanProcessor()] });
  try {
    const span = provider.getTracer('ocean.agent').startSpan('ocean.model.call');
    withSessionDiagnostics('/workspace', 'b', () => span.end());
    expect(readDebugSnapshot()?.content).toContain('ocean.model.call');
    expect(readDebugSnapshot(1024*1024, sessionDiagnosticKey('/workspace', 'b'))?.content).toBe('');
  } finally { await provider.shutdown(); closeDebugLogging(); rmSync(dirname(path), { recursive: true, force: true }); }
});


it('records only bounded Git operation metadata within the active debug capture', async () => {
  const { beginGitObservation } = await import('@ocean/local-tools/tools/gitOperationTracking.js');
  const before = beginGitObservation('git commit -m private-message', 'bash');
  const path = enableDebugLogging()!;
  try {
    before('[private-branch abc1234] private-message', '');
    expect(readDebugSnapshot()?.content).toBe('');
    const receipt = beginGitObservation('git commit -m private-message', 'bash')('[private-branch abc1234] private-message', '');
    expect(receipt).toMatchObject({ operation: 'commit', commitSha: 'abc1234' });
    const evidence = readDebugSnapshot()!.content;
    expect(JSON.parse(evidence.trim())).toMatchObject({ event: 'git.operation', operation: 'commit', shell: 'bash', evidence: 'command_output' });
    expect(evidence).not.toMatch(/private-branch|private-message|abc1234/);
  } finally { closeDebugLogging(); rmSync(dirname(path), { recursive: true, force: true }); }
});
