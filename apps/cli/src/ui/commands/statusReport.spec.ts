import { expect, it } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildStatusReport, type StatusField, type StatusReport, type StatusReportInput } from './statusReport.js';

const base: StatusReportInput = {
  login: 'checking',
  userId: 'developer',
  workspace: '/workspace',
  model: 'deepseek',
  permissionMode: 'default',
  sessionId: 'session-1',
  sessionTitle: 'Fix the parser',
  messageCount: 3,
  queuedInputs: 1,
  skillsCount: 2,
  voiceEnabled: false,
  version: '1.0.0',
  node: 'v22.0.0',
  platform: 'darwin arm64',
};

const field = (report: StatusReport, section: string, label: string): StatusField => {
  const found = report.find(entry => entry.title === section)?.fields.find(entry => entry.label === label);
  if (!found) throw new Error(`Missing ${section}/${label}`);
  return found;
};

it('keeps the three status tabs stable while account facts resolve', () => {
  expect(buildStatusReport(base).map(section => section.title)).toEqual(['Account', 'Session', 'Runtime']);
});

it('reports the pending login state before credentials resolve', () => {
  const report = buildStatusReport(base);
  expect(field(report, 'Account', 'Login')).toEqual({ label: 'Login', value: 'Checking sign-in…', tone: 'muted' });
  expect(field(report, 'Account', 'Identity').tone).toBe('muted');
  expect(field(report, 'Account', 'Credential')).toEqual({ label: 'Credential', value: 'None', tone: 'muted' });
});

it('reports a signed-in identity with the credential source', () => {
  const report = buildStatusReport({ ...base, login: 'logged-in', identity: 'Wine', credential: 'OCEAN_API_KEY' });
  expect(field(report, 'Account', 'Login')).toEqual({ label: 'Login', value: 'Logged in', tone: 'accent' });
  expect(field(report, 'Account', 'Identity').value).toBe('Wine');
  expect(field(report, 'Account', 'User ID').value).toBe('developer');
  expect(field(report, 'Account', 'Credential').value).toBe('OCEAN_API_KEY');
});

it('reports a signed-out session without inventing an identity', () => {
  const report = buildStatusReport({ ...base, login: 'logged-out' });
  expect(field(report, 'Account', 'Login')).toEqual({ label: 'Login', value: 'Not logged in', tone: 'muted' });
  expect(field(report, 'Account', 'Identity').value).toBe('—');
});

it('summarises the session, model and runtime facts', () => {
  const report = buildStatusReport({
    ...base, login: 'logged-in', effort: 'high', voiceEnabled: true,
    mcp: { connected: 1, total: 3 }, workspace: '/workspace/nested',
  });
  expect(field(report, 'Session', 'Session').value).toBe('session-1');
  expect(field(report, 'Session', 'Title').value).toBe('Fix the parser');
  expect(field(report, 'Session', 'Workspace').value).toBe('/workspace/nested');
  expect(field(report, 'Session', 'Messages').value).toBe('3');
  expect(field(report, 'Session', 'Queued').value).toBe('1');
  expect(field(report, 'Session', 'Voice').value).toBe('On');
  expect(field(report, 'Runtime', 'Model').value).toBe('deepseek · high');
  expect(field(report, 'Runtime', 'Skills').value).toBe('2');
  expect(field(report, 'Runtime', 'MCP')).toEqual({ label: 'MCP', value: '1/3 connected' });
  expect(field(report, 'Runtime', 'CLI').value).toBe('v1.0.0');
  expect(field(report, 'Runtime', 'Node').value).toBe('v22.0.0');
  expect(field(report, 'Runtime', 'Platform').value).toBe('darwin arm64');
});

it('collapses the home directory in the reported workspace', () => {
  const report = buildStatusReport({ ...base, login: 'logged-out', workspace: join(homedir(), 'code', 'ocean') });
  expect(field(report, 'Session', 'Workspace').value).toBe('~/code/ocean');
});

it('distinguishes an unconfigured MCP layer and an untitled draft session', () => {
  const report = buildStatusReport({ ...base, login: 'logged-out', sessionTitle: '   ' });
  expect(field(report, 'Runtime', 'MCP')).toEqual({ label: 'MCP', value: 'No servers configured', tone: 'muted' });
  expect(field(report, 'Session', 'Title').value).toBe('New session');
  expect(field(report, 'Runtime', 'Model').value).toBe('deepseek');
});
