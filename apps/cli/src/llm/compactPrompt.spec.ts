import { expect, it } from 'vitest';
import { parseCompactSummary, summarySystemPrompt } from './compactPrompt.js';

const summary = { goal: 'Find commandCatalog', constraints: ['No changes'], fileChanges: [], failedTests: [], completedTools: [], pendingWork: ['Inspect slashCommands.ts'] };
it('preserves structured technical and user evidence without invalidating legacy summaries', () => {
  const richer = { ...summary, fileEvidence: ['slashCommands.ts: commandCatalog()'], userRequests: ['Explain /help behavior'], resolvedIssues: ['commandCatalog.ts is absent'], currentWork: ['Review parser'], nextSteps: ['Verify commandEnter.ts'] };
  expect(parseCompactSummary(JSON.stringify(summary), false)).toEqual(summary);
  expect(parseCompactSummary(JSON.stringify(richer), true)).toEqual({ ...richer, historyOmitted: true });
  expect(() => parseCompactSummary(JSON.stringify({ ...richer, fileEvidence: {} }), false)).toThrow('field types');
  expect(() => parseCompactSummary(JSON.stringify({ goal: 'missing' }), false)).toThrow('Incomplete');
  expect(summarySystemPrompt(false, false)).toContain('Distinguish a symbol name from its filename');
  expect(summarySystemPrompt(true, true)).toContain('Earlier history was omitted');
});
