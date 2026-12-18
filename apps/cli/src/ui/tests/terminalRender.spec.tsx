import { routeMouseReport, useMouseReports } from '../terminal/liveViewport.js';
import React from 'react';
import { PassThrough, Writable } from 'node:stream';
import { render, useInput, Text, Box } from 'ink';
import { describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { StatusBar } from '../layout/StatusBar.js';
import { HelpPanel, helpTabPresentation } from '../panels/HelpPanel.js';
import { StatusPanel } from '../panels/StatusPanel.js';
import { buildStatusReport, type StatusReport } from '../commands/statusReport.js';
import { TranscriptPanel, transcriptEntries } from '../panels/TranscriptPanel.js';
import { createMessageView } from '../conversation/messageView.js';
import { MessageInput } from '../composer/MessageInput.js';
import { InputQueue } from '../composer/inputQueue.js';
import { SubmissionGuard } from '../composer/submissionGuard.js';
import { useQueueProcessor } from '../composer/useQueueProcessor.js';
import { QueuedInputPreview } from '../composer/QueuedInputPreview.js';
import { commandSuggestionColumns, commandSuggestionWindow, formatCommandSuggestion } from '../composer/PromptInputFooterSuggestions.js';
import { AuthUI } from '../auth/AuthUI.js';
import { ApprovalPrompt, permissionOptions, type ApprovalPromptInput } from '../permissions/ApprovalPrompt.js';
import type { OceanInputHandler } from '../../hooks/useOceanInput.js';
import { SkillsPanel } from '../panels/SkillsPanel.js';
import { ModelPicker } from '../panels/ModelPicker.js';
import { ResumePicker } from '../panels/ResumePicker.js';
import { ContextWarning, calculateTokenWarningState } from '../conversation/ContextWarning.js';
import { SessionStore } from '../../utils/session-store.js';
import { PermissionRuleList } from '../permissions/PermissionRuleList.js';
import type { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { describeRule, shadowingRule } from '../../utils/permissions/permissionRuleDetails.js';
import { createModelRouter } from '../../llm/model-router.js';
import { McpPanel, type McpPanelInput } from '../panels/McpPanel.js';
import { MessageList, RunStatus } from '../conversation/MessageList.js';
import type { JumpHandle } from '../conversation/VirtualMessageList.js';
import ScrollBox, { type ScrollBoxHandle } from '../terminal/ScrollBox.js';
import { useScrollKeybindingHandler } from '../terminal/ScrollKeybindingHandler.js';
import type { DOMElement } from 'ink';
import { startExecutionProgress } from '../conversation/executionProgress.js';
import { attachReferences } from '../references/contextReferences.js';
import { ToolCallDisplay, projectToolHistory, groupReadSearchHistory } from '../conversation/ToolCallDisplay.js';
import type { ModelMessage } from 'ai';
import { stringWidth } from '../markdown/format.js';
import { McpClientManager } from '../../mcp/client.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { LoadedSkill } from '../../types.js';

function terminal(node: React.ReactElement, columns = 80) {
  let output = '';
  const stdout = Object.assign(new Writable({
    write(chunk, _encoding, callback) { output += chunk.toString(); callback(); },
  }), { columns, rows: 40, isTTY: false });
  // Ink enables raw input through the TTY contract (including ref/unref).
  // PassThrough supplies actual readable bytes, but not the TTY lifecycle.
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    ref() { return this; },
    unref() { return this; },
    setRawMode(mode: boolean) { this.isRaw = mode; return this; },
  });
  const app = render(node, {
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    debug: true, exitOnCtrlC: false, patchConsole: false,
  });
  return {
    read: () => stripAnsi(output),
    rerender: (next: React.ReactElement) => app.rerender(next),
    reset: () => { output = ''; },
    key: async (value: string) => {
      await vi.waitFor(() => expect(stdin.isRaw).toBe(true));
      stdin.write(value);
    },
    burst: async (...keys: string[]) => {
      await vi.waitFor(() => expect(stdin.isRaw).toBe(true));
      for (const key of keys) stdin.write(key);
    },
    close: () => { app.unmount(); app.cleanup(); stdin.destroy(); stdout.destroy(); },
  };
}

async function withTerminal(node: React.ReactElement, columns: number, test: (t: ReturnType<typeof terminal>) => Promise<void>) {
  const t = terminal(node, columns);
  try { await test(t); } finally { t.close(); }
}

const skill: LoadedSkill = { source: 'project', manifest: { name: 'code-review', description: 'Review code' }, content: 'Review', sourcePath: '/tmp/code-review/SKILL.md' };

describe('real Ink terminal design regressions', () => {
  it.each([40, 80, 120])('renders brand and composer at %i columns', async columns => {
    await withTerminal(<StatusBar userId="developer" workspace="/workspace" model="deepseek" skills={[]} />, columns, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Ocean Code'));
      expect(t.read()).toContain('Model:');
      expect(t.read()).toContain('deepseek');
      expect(t.read()).toContain('░▄████▄░');
    });
    await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={() => {}} />, columns, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
      expect(t.read()).toContain('─'.repeat(columns - 1));
      for (const line of t.read().split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(columns);
      t.reset(); await t.key('/');
      await vi.waitFor(() => expect(t.read()).toMatch(/\/new\s+Start a new/));
      expect(t.read()).not.toContain('/sessions');
      expect(t.read()).not.toContain('Showing 1-10');
      expect(t.read()).toMatch(/❯ \/help\s+Show/);
      for (const line of t.read().split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(columns);
    });
  });
  it.each([40, 60, 80])('preserves the full model and status fields at %i columns', async columns => {
    await withTerminal(<StatusBar userId="wine" workspace="/workspace" model="deepseek-flash" skills={Array.from({ length: 20 }, () => skill)} permissionMode="Manual" />, columns, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Model: deepseek-flash'));
      const output = t.read();
      expect(output).toContain('User: wine');
      expect(output).toContain('Skills: 20');
      expect(output).toContain('Mode: Manual');
      for (const line of output.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(columns);
    });
  });
  it('keeps the full ordered record searchable without rendering model reasoning or control characters', async () => {
    const records: ModelMessage[] = [
      ...Array.from({ length: 24 }, (_, index) => ({ role: 'user' as const, content: 'Earlier prompt ' + index })),
      { role: 'assistant', content: [
        { type: 'reasoning', text: 'private reasoning' },
        { type: 'text', text: 'First update' },
        { type: 'tool-call', toolName: 'bash', toolCallId: 'git', input: { command: 'git status' } },
        { type: 'text', text: 'Second update' },
      ] },
      { role: 'tool', content: [{ type: 'tool-result', toolName: 'bash', toolCallId: 'git',
        output: { type: 'json', value: { success: true, data: { stdout: 'branch detail', stderr: '\x1b[31m', exitCode: 0 } } } }] },
    ];
    const entries = transcriptEntries(createMessageView(records));
    expect(entries.slice(-4).map(entry => entry.title)).toEqual(['Thinking', 'Ocean', 'Bash', 'Ocean']);
    expect(JSON.stringify(entries)).not.toContain('private reasoning');
    expect(entries.at(-2)?.text).toContain('Stdout\nbranch detail');
    expect(entries.at(-2)?.text).toContain('\\x1b[31m');
    const onClose = vi.fn();
    const inputRouter = { current: null as OceanInputHandler | null };
    function RecordView() {
      useInput((input, key) => inputRouter.current?.(input, key));
      return <TranscriptPanel inputRouter={inputRouter} active entries={entries} onClose={onClose} />;
    }
    await withTerminal(<RecordView />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Second update'));
      t.reset(); await t.key('Earlier prompt 0');
      await vi.waitFor(() => expect(t.read()).toContain('1/1'));
      t.reset(); await t.key('\x15');
      await vi.waitFor(() => expect(t.read()).toContain('Filter entries'));
      await t.key('branch detail');
      await vi.waitFor(() => expect(t.read()).toContain('Stdout'));
      expect(t.read()).toContain('branch detail');
      await t.key('\x1b');
      await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    });
  });

  it('keeps a browsed history entry anchored while new messages arrive and renders only the viewport', async () => {
    const entries=Array.from({length:500},(_,i)=>({id:String(i),title:'Ocean',text:'history item '+i}));
    const inputRouter={current:null as OceanInputHandler|null};
    const onClose=vi.fn();
    function RecordView({records}:{records:typeof entries}){
      useInput((input,key)=>inputRouter.current?.(input,key));
      return <TranscriptPanel inputRouter={inputRouter} active entries={records} onClose={onClose}/>;
    }
    await withTerminal(<RecordView records={entries}/>,80,async t=>{
      await vi.waitFor(()=>expect(t.read()).toContain('history item 499'));
      expect(t.read()).not.toContain('history item 0');
      t.reset(); await t.key('\x1b[D');
      await vi.waitFor(()=>expect(t.read()).toContain('499/500'));
      t.reset();
      t.rerender(<RecordView records={[...entries,{id:'500',title:'Ocean',text:'history item 500'}]}/>);
      await vi.waitFor(()=>expect(t.read()).toContain('499/501'));
      expect(t.read()).toContain('history item 498');
      t.reset(); await t.key('\x1b[B');
      await vi.waitFor(()=>expect(t.read()).toContain('500/501'));
      expect(t.read()).toContain('history item 499');
      t.reset(); await t.key('\x1b[B');
      await vi.waitFor(()=>expect(t.read()).toContain('501/501'));
      t.reset();
      t.rerender(<RecordView records={[...entries,{id:'500',title:'Ocean',text:'history item 500'},{id:'501',title:'Ocean',text:'history item 501'}]}/>);
      await vi.waitFor(()=>expect(t.read()).toContain('502/502'));
      expect(t.read()).toContain('history item 501');
    });
  });

  it('summarizes Git status and leaves the permission panel as the single shell approval surface', async () => {
    await withTerminal(<ToolCallDisplay toolCalls={[
      { id: 'status', name: 'local_git', args: { action: 'status' } },
      { id: 'pull', name: 'bash', args: { command: 'git pull --ff-only' } },
    ]} toolResults={[
      { id: 'status', name: 'local_git', result: { isClean: true, branch: 'feature', sha: 'aabbccdd1122' } },
    ]} approvalCallId="pull" />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('feature · aabbccdd · Working tree clean'));
      expect(t.read()).not.toContain('Bash command');
      expect(t.read()).not.toContain('isClean');
    });
  });

  it('uses contrasting help tab colors with a visible monochrome fallback', () => {
    const lightTab = { label: ' Commands ', bold: true, color: '#FFFFFF', backgroundColor: '#A83D09' };
    const darkTab = { label: ' Commands ', bold: true, color: '#000000', backgroundColor: '#ED5B12' };
    expect(helpTabPresentation('Commands', true, { OCEAN_CLI_THEME: 'light' })).toEqual(lightTab);
    expect(helpTabPresentation('Commands', true, { OCEAN_CLI_THEME: 'dark' })).toEqual(darkTab);
    expect(helpTabPresentation('Commands', true, { OCEAN_CLI_THEME: 'terminal' })).toEqual(lightTab);
    expect(helpTabPresentation('Commands', true, {})).toEqual(lightTab);
    expect(helpTabPresentation('Commands', true, { TERM_PROGRAM: 'Apple_Terminal' })).toEqual(lightTab);
    expect(helpTabPresentation('Commands', true, { COLORFGBG: '0;15' })).toEqual(lightTab);
    expect(helpTabPresentation('Commands', true, { COLORFGBG: '15;0' })).toEqual(darkTab);
    expect(helpTabPresentation('Commands', true, { COLORFGBG: '0;12' })).toEqual(lightTab);
    expect(helpTabPresentation('Commands', true, { NO_COLOR: '1' })).toEqual({
      label: '[Commands]', bold: true, color: undefined, backgroundColor: undefined,
    });
    expect(helpTabPresentation('Commands', true, { FORCE_COLOR: '0' }).label).toBe('[Commands]');
    expect(helpTabPresentation('Overview', false, { OCEAN_CLI_THEME: 'dark' })).toEqual({
      label: ' Overview ', bold: false, color: undefined, backgroundColor: undefined,
    });
  });

  it('browses help commands without a search field or executing them', async () => {
    const select = vi.fn();
    const close = vi.fn();
    const commands = vi.fn(async () => [{ name: '/mcp__test__report', desc: 'Generate release notes. ' + 'Include verified changes and relevant context. '.repeat(8) + 'End of description.', source: 'mcp' as const }]);
    const inputRouter = { current: null as OceanInputHandler | null };

    function RoutedHelp() {
      useInput((input, key) => inputRouter.current?.(input, key));
      return <HelpPanel inputRouter={inputRouter} onSelect={select} onClose={close}
        listMcpCommands={commands} skills={[{ name: '/review-code', desc: 'Review a code change', source: 'project' }]} />;
    }

    await withTerminal(<RoutedHelp />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Get started'));
      const helpLines = t.read().split('\n');
      const header = helpLines.find(line => /^╭─+ Help ──╮$/.test(line));
      expect(header).toBeDefined();
      expect(stringWidth(header!)).toBe(80);
      expect(helpLines.find(line => line.includes('Overview'))).not.toContain('Help');
      const footer = helpLines.find(line => /Esc Close\s*│$/.test(line));
      expect(footer).toBeDefined();
      expect(stringWidth(footer!)).toBe(80);
      expect(helpLines.find(line => line.includes('Overview'))?.indexOf('Overview')).toBe(3);
      expect(helpLines.find(line => line.includes('Get started'))?.indexOf('Get started')).toBe(3);
      expect(helpLines.find(line => line.includes('Reference files'))?.indexOf('@')).toBe(3);
      expect(footer!.indexOf('Tab Switch')).toBe(3);
      expect(footer!).not.toContain('Help');
      expect(helpLines.indexOf(header!)).toBeLessThan(helpLines.indexOf(footer!));
      expect(t.read()).toContain('Input history');
      expect(t.read()).toContain('Resume work');
      expect(t.read()).not.toContain('Ocean help');
      expect(t.read()).not.toContain('Open help from an empty prompt');
      expect(t.read()).not.toContain('Enter Insert');
      expect(commands).not.toHaveBeenCalled();
      t.reset(); await t.key('\t');
      await vi.waitFor(() => expect(t.read()).toContain('Open help from an empty prompt'));
      expect(t.read()).toContain('Navigate input history');
      expect(t.read()).toMatch(/Shift\+Enter\s+Insert a newline/);
      expect(t.read()).toMatch(/Tab\s+Complete a command or reference/);
      expect(t.read()).toContain('Showing 1–14 of 16');
      expect(t.read()).toContain('Hold Space');
      expect(t.read()).not.toContain('Press twice to exit');
      expect(t.read()).not.toContain('❯');
      expect(t.read()).toMatch(/Showing 1–14 of 16\s*│\r?\n│\s*│\r?\n│ {2}↑\/↓ Browse  ·  Tab Switch  ·  Esc Close/);
      expect(t.read()).toMatch(/│ {2}Keyboard shortcuts\s*│\r?\n│\s*│/);
      expect(t.read()).not.toContain('Get started');
      expect(t.read()).not.toContain('Enter Insert');
      t.reset(); await t.key('\x1b[B');
      await vi.waitFor(() => expect(t.read()).toContain('Showing 2–15 of 16'));
      expect(t.read()).toContain('Press twice to exit');
      expect(t.read()).not.toContain('Open help from an empty prompt');
      t.reset(); await t.key('\x1b[6~');
      await vi.waitFor(() => expect(t.read()).toContain('Showing 3–16 of 16'));
      expect(t.read()).toMatch(/Hold Space\s+Record when hold-to-talk is enabled/);
      expect(t.read()).toMatch(/Ctrl\+C\s+Press twice to exit/);
      expect(t.read()).toMatch(/Ctrl\+D\s+Delete forward or exit from an empty prompt/);
      await t.key('\x1b[B');
      await t.key('\r');
      expect(select).not.toHaveBeenCalled();
      expect(commands).not.toHaveBeenCalled();
      t.reset(); await t.key('\x1b[5~');
      await vi.waitFor(() => expect(t.read()).toContain('Showing 1–14 of 16'));
      t.reset(); await t.key('\x1b[Z');
      await vi.waitFor(() => expect(t.read()).toContain('Get started'));
      t.reset(); await t.key('\t');
      await vi.waitFor(() => expect(t.read()).toContain('Open help from an empty prompt'));
      t.reset(); await t.key('\t');
      await vi.waitFor(() => expect(t.read()).toContain('Showing 1–14 of 23'));
      expect(t.read()).toContain(helpTabPresentation('Commands', true).label);
      expect(t.read()).toMatch(/│ {2}Built-in commands/);
      expect(t.read()).toMatch(/│ {2}\/help \[command\]\s*│/);
      expect(t.read()).not.toMatch(/│ {2}Built-in\s*│/);
      expect(t.read()).not.toMatch(/│ {2}Aliases /);
      expect(t.read()).toMatch(/│❯ \/help\s/);
      expect(t.read()).toMatch(/│ {2}\/login\s/);
      expect(t.read()).toMatch(/│\s+Built-in commands\s*│\r?\n│\s*│/);
      expect(t.read().split('\n').some(line => /^╭─+ Help ──╮$/.test(line))).toBe(true);
      expect(t.read()).toMatch(/│ {2}\/help \[command\]\s*│\r?\n│\s*│\r?\n│ {2}↑\/↓ Browse/);
      expect(t.read()).toContain('Showing 1–14 of 23');
      t.reset(); await t.key('\x1b[6~');
      await vi.waitFor(() => expect(t.read()).toContain('Showing 8–21 of 23'));
      t.reset(); await t.key('\x1b[6~');
      await vi.waitFor(() => expect(t.read()).toContain('Showing 10–23 of 23'));
      expect(t.read()).not.toContain('Type to filter');
      expect(t.read()).not.toMatch(/│\s+Search\s/);
      t.reset(); await t.key('\x1b[5~');
      await vi.waitFor(() => expect(t.read()).toContain('Showing 2–15 of 23'));
      t.reset(); await t.key('\x1b[5~');
      await vi.waitFor(() => expect(t.read()).toContain('Showing 1–14 of 23'));
      t.reset(); await t.key('\x1b[C');
      await vi.waitFor(() => expect(t.read()).toContain('/review-code'));
      expect(t.read()).toContain(helpTabPresentation('Extensions', true).label);
      expect(t.read()).toMatch(/│ {2}Available extensions/);
      expect(t.read()).toMatch(/│ {2}\/review-code\s+Project skill\s*│\r?\n│\s*│\r?\n│ {2}Review a code change/);
      const extensionLines = t.read().split('\n');
      const headerLine = extensionLines.find(line => /^╭─+ Help ──╮$/.test(line));
      const sourceLine = extensionLines.find(line => /│ {2}\/review-code\s+Project skill\s*│$/.test(line));
      expect(headerLine).toBeDefined();
      expect(sourceLine).toBeDefined();
      expect(stringWidth(sourceLine!)).toBe(80);
      expect(stringWidth(sourceLine!.slice(0, sourceLine!.indexOf('Project skill') + 'Project skill'.length)))
        .toBe(stringWidth(headerLine!.slice(0, headerLine!.indexOf('Help') + 'Help'.length)));
      expect(t.read()).toMatch(/│ {2}Review a code change\s*│\r?\n│\s*│\r?\n│ {2}↑\/↓ Browse/);
      expect(t.read()).toMatch(/│❯ \/review-code/);
      expect(t.read()).toMatch(/│\s+Available extensions\s*│\r?\n│\s*│/);
      await vi.waitFor(() => expect(t.read()).toContain('/mcp__test__report'));
      expect(t.read()).not.toContain('Type to filter');
      t.reset(); await t.burst('release notes', '\x1b[B');
      await vi.waitFor(() => expect(t.read()).toMatch(/❯ \/mcp__test__report/));
      expect(t.read()).toContain('/review-code');
      expect(t.read()).toMatch(/│ {2}\/mcp__test__report\s+MCP prompt\s*│\r?\n│\s*│\r?\n│ {2}Generate release notes/);
      expect(t.read()).toMatch(/│ {2}[^│\r\n]*…\s*│\r?\n│\s*│\r?\n│ {2}↑\/↓ Browse/);
      expect(t.read()).not.toContain('End of description.');
      await t.key('\r');
      await vi.waitFor(() => expect(select).toHaveBeenCalledWith('/mcp__test__report'));
      expect(select).toHaveBeenCalledOnce();
      await t.key('\x1b');
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
      for (const line of t.read().split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(80);
    });
  });

  it('wraps four help tabs on a narrow terminal and preserves direct command navigation', async () => {
    const select = vi.fn();
    const close = vi.fn();
    const inputRouter = { current: null as OceanInputHandler | null };
    function RoutedHelp() {
      useInput((input, key) => inputRouter.current?.(input, key));
      return <HelpPanel initialQuery="resume" inputRouter={inputRouter} onSelect={select} onClose={close} skills={[]} />;
    }
    await withTerminal(<RoutedHelp />, 40, async t => {
      await vi.waitFor(() => expect(t.read()).toMatch(/❯ \/resume\s/));
      expect(t.read()).toContain('Overview');
      expect(t.read()).toContain('Keyboard shortcuts');
      expect(t.read()).toContain('Extensions');
      expect(t.read()).toContain('Built-in commands');
      expect(t.read().split('\n').some(line => /^╭─+ Help ──╮$/.test(line))).toBe(true);
      expect(t.read()).not.toContain('Get started');
      for (const line of t.read().split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(40);
      await t.key('\r');
      await vi.waitFor(() => expect(select).toHaveBeenCalledWith('/resume'));
    });
  });

  it('renders the /status snapshot in the shared panel frame', async () => {
    const close = vi.fn();
    const inputRouter = { current: null as OceanInputHandler | null };
    const report = buildStatusReport({
      login: 'logged-in', identity: 'Wine', userId: 'developer', credential: 'OCEAN_API_KEY',
      workspace: '/Users/wine/workspace/ocean', model: 'deepseek-flash', effort: 'high', permissionMode: 'Manual',
      sessionId: '5c1d0d2e-9f3a-4c5b-8e7f-0a1b2c3d4e5f', sessionTitle: 'Fix the parser',
      messageCount: 3, queuedInputs: 0, skillsCount: 2, voiceEnabled: false, mcp: { connected: 1, total: 2 },
      version: '1.0.0', node: 'v22.0.0', platform: 'darwin arm64',
    });
    function RoutedStatus() {
      useInput((input, key) => inputRouter.current?.(input, key));
      return <StatusPanel report={report} inputRouter={inputRouter} onClose={close} />;
    }
    await withTerminal(<RoutedStatus />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Logged in'));
      const statusLines = t.read().split('\n');
      const header = statusLines.find(line => /^╭─+ Status ──╮$/.test(line));
      expect(header).toBeDefined();
      expect(stringWidth(header!)).toBe(80);
      // Tabs stay visible on every section; the heading names the open one.
      expect(t.read()).toContain('Account');
      expect(t.read()).toContain('Runtime');
      expect(t.read()).toMatch(/│ {2}Account\s*│/);
      expect(t.read()).toMatch(/│ {2}Login\s+Logged in\s*│/);
      expect(t.read()).toMatch(/│ {2}Identity\s+Wine\s*│/);
      expect(t.read()).toMatch(/│ {2}Credential\s+OCEAN_API_KEY\s*│/);
      expect(t.read()).toMatch(/│ {2}Tab Switch  ·  Esc Close\s*│/);
      expect(t.read()).not.toContain('Show account');
      for (const line of statusLines) expect(stringWidth(line)).toBeLessThanOrEqual(80);
      t.reset(); await t.key('\t');
      await vi.waitFor(() => expect(t.read()).toContain('Fix the parser'));
      expect(t.read()).toMatch(/│ {2}Session\s*│/);
      expect(t.read()).toMatch(/│ {2}Workspace\s+\/Users\/wine\/workspace\/ocean\s*│/);
      expect(t.read()).toMatch(/│ {2}Messages\s+3\s*│/);
      expect(t.read()).toMatch(/│ {2}Voice\s+Off\s*│/);
      for (const line of t.read().split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(80);
      t.reset(); await t.key('\x1b[C');
      await vi.waitFor(() => expect(t.read()).toContain('Platform'));
      expect(t.read()).toMatch(/│ {2}Runtime\s*│/);
      expect(t.read()).toMatch(/│ {2}Model\s+deepseek-flash · high\s*│/);
      expect(t.read()).toMatch(/│ {2}MCP\s+1\/2 connected\s*│/);
      expect(t.read()).toMatch(/│ {2}CLI\s+v1\.0\.0\s*│/);
      t.reset(); await t.key('\x1b[D');
      await vi.waitFor(() => expect(t.read()).toMatch(/│ {2}Session\s*│/));
      t.reset(); await t.key('\x1b[Z');
      await vi.waitFor(() => expect(t.read()).toMatch(/│ {2}Account\s*│/));
      expect(t.read()).not.toContain('darwin arm64');
      t.reset(); await t.key('\x1b[Z');
      await vi.waitFor(() => expect(t.read()).toMatch(/│ {2}Runtime\s*│/));
      expect(t.read()).toContain('darwin arm64');
      for (const line of t.read().split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(80);
      await t.key('\x1b');
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    });
  });

  it('keeps the /status panel inside a narrow terminal', async () => {
    const inputRouter = { current: null as OceanInputHandler | null };
    const report: StatusReport = buildStatusReport({
      login: 'checking', userId: 'developer', workspace: '/workspace', model: 'deepseek', permissionMode: 'Manual · Planning',
      sessionId: '5c1d0d2e-9f3a-4c5b-8e7f-0a1b2c3d4e5f', messageCount: 0, queuedInputs: 0, skillsCount: 0,
      voiceEnabled: false, version: '1.0.0', node: 'v22.0.0', platform: 'darwin arm64',
    });
    function RoutedStatus() {
      useInput((input, key) => inputRouter.current?.(input, key));
      return <StatusPanel report={report} inputRouter={inputRouter} onClose={() => {}} />;
    }
    await withTerminal(<RoutedStatus />, 40, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Checking sign-in…'));
      expect(t.read().split('\n').some(line => /^╭─+ Status ──╮$/.test(line))).toBe(true);
      expect(t.read()).toMatch(/│ {2}Account\s*│/);
      for (const line of t.read().split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(40);
    });
  });

  it('uses the selected command when navigating and submitting', async () => {
    const submit = vi.fn();
    await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit} />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
      await t.key('/'); await vi.waitFor(() => expect(t.read()).toMatch(/\/new\s+Start a new/));
      t.reset(); await t.key('\x1b[B');
      await vi.waitFor(() => expect(t.read()).toMatch(/❯ \/login\s+Sign in/));
      await t.key('\r'); await vi.waitFor(() => expect(submit).toHaveBeenCalledWith('/login'));
    });
  });
  it('submits the last selected command without waiting for a React render between arrows and Enter', async () => {
    const submit = vi.fn();
    await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit} />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
      await t.key('/');
      await vi.waitFor(() => expect(t.read()).toMatch(/❯ \/help\s+Show/));
      await t.burst('\x1b[B', '\x1b[B', '\r');
      await vi.waitFor(() => expect(submit).toHaveBeenCalledWith('/logout'));
      expect(submit).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
    });
  });
  it('preserves Chinese text and Unicode editing', async () => {
    const submit = vi.fn();
    await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit} />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
      t.reset();
      await t.key('你好世界');
      await vi.waitFor(() => expect(t.read()).toContain('你好世界'));
      // The old frame contains the shorter string too. Wait for a new
      // rendered frame after deletion before sending Enter, so Ink cannot
      // coalesce the backspace and carriage return into one input batch.
      t.reset();
      await t.key('\x7f');
      await vi.waitFor(() => {
        expect(t.read()).toContain('你好世');
        expect(t.read()).not.toContain('你好世界');
      });
      t.reset();
      await t.key('\r');
      await vi.waitFor(() => expect(submit).toHaveBeenCalledWith('你好世'));
      expect(submit).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
    });
  });
  it('renders login and supports keyboard selection', async () => {
    const select = vi.fn();
    await withTerminal(<AuthUI onSelect={select} />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Sign in with Browser'));
      t.reset(); await t.key('\x1b[B');
      await vi.waitFor(() => expect(t.read()).toContain('❯ 2. Sign in with Device Code'));
      await t.key('\r'); await vi.waitFor(() => expect(select).toHaveBeenCalledWith('headless'));
    });
  });
  it('cancels the login menu with Escape', async () => {
    const select = vi.fn();
    await withTerminal(<AuthUI onSelect={select} />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Esc to exit'));
      await t.key('\x1b');
      await vi.waitFor(() => expect(select).toHaveBeenCalledWith('cancel'));
    });
  });

  it.each([['\x03', 'Ctrl-C'], ['\x04', 'Ctrl-D']])('requires a second %s exit press during authorization', async (key, label) => {
    const select = vi.fn(), save = vi.fn();
    let signal: AbortSignal | undefined;
    const authorize = vi.fn((_action, s: AbortSignal, status: (message: string) => void) => {
      signal = s; status('Waiting for authorization in browser...');
      return new Promise<{ apiKey: string }>(() => {});
    });
    await withTerminal(<AuthUI onSelect={select} operations={{ authorize, save }} />, 80, async t => {
      await t.key('1');
      await vi.waitFor(() => expect(t.read()).toContain('Waiting for authorization in browser...'));
      await t.key(key);
      await vi.waitFor(() => expect(t.read()).toContain('Press ' + label + ' again to exit'));
      expect(select).not.toHaveBeenCalled();
      expect(signal?.aborted).toBe(false);
      await t.key(key);
      await vi.waitFor(() => expect(select).toHaveBeenCalledWith('exit'));
      expect(signal?.aborted).toBe(true);
      expect(save).not.toHaveBeenCalled();
    });
  });

  it('cancels authorization, ignores a late result and allows a fresh attempt', async () => {
    const select = vi.fn(), save = vi.fn().mockResolvedValue(undefined);
    let oldSignal: AbortSignal | undefined;
    let late: (value: { apiKey: string }) => void = () => {};
    const authorize = vi.fn()
      .mockImplementationOnce((_action, signal: AbortSignal, status: (message: string) => void) => {
        oldSignal = signal; status('Waiting for authorization in browser...');
        return new Promise<{ apiKey: string }>(resolve => { late = resolve; });
      })
      .mockResolvedValueOnce({ apiKey: 'new-fixture-key', userId: 'fixture' });
    await withTerminal(<AuthUI onSelect={select} operations={{ authorize, save }} />, 80, async t => {
      await t.key('1');
      await vi.waitFor(() => expect(t.read()).toContain('Waiting for authorization in browser...'));
      t.reset(); await t.key('\x1b');
      await vi.waitFor(() => expect(t.read()).toContain('Sign in with Device Code'));
      expect(oldSignal?.aborted).toBe(true);
      late({ apiKey: 'stale-fixture-key' });
      await Promise.resolve();
      expect(save).not.toHaveBeenCalled();
      await t.key('2');
      await vi.waitFor(() => expect(select).toHaveBeenCalledWith('headless', 'fixture'));
      expect(save).toHaveBeenCalledExactlyOnceWith({ apiKey: 'new-fixture-key', userId: 'fixture' });
      expect(t.read()).not.toContain('new-fixture-key');
    });
  });

  it('supports retry after authorization failure and masks API key input', async () => {
    const select = vi.fn(), save = vi.fn().mockResolvedValue(undefined);
    const authorize = vi.fn().mockRejectedValue(new Error('upstream failure'));
    await withTerminal(<AuthUI onSelect={select} operations={{ authorize, save }} />, 80, async t => {
      await t.key('1');
      await vi.waitFor(() => expect(t.read()).toContain('Enter to retry'));
      t.reset(); await t.key('\r');
      await vi.waitFor(() => expect(t.read()).toContain('Sign in with Device Code'));
      await t.key('3');
      await vi.waitFor(() => expect(t.read()).toContain('Enter API Key:'));
      await t.key('fixture-secret');
      await vi.waitFor(() => expect(t.read()).toContain('**************'));
      expect(t.read()).not.toContain('fixture-secret');
      t.reset(); await t.key('\x1b');
      await vi.waitFor(() => expect(t.read()).toContain('Sign in with Device Code'));
      expect(save).not.toHaveBeenCalled();
    });
  });

  it.each([40, 80, 120])('renders a focused masked API key field at %i columns', async columns => {
    const select = vi.fn(), save = vi.fn().mockResolvedValue(undefined);
    const authorize = vi.fn();
    await withTerminal(<AuthUI onSelect={select} operations={{ authorize, save }} />, columns, async t => {
      await t.key('3');
      await vi.waitFor(() => {
        expect(t.read()).toContain('Enter API Key:');
        expect(t.read()).toMatch(/Enter API Key: +│ +Paste your API/);
        expect(t.read()).toMatch(/│ +╭─+╮/);
      });
      t.reset();
      const secret = 'fixture-' + 'x'.repeat(100);
      await t.key(secret);
      await vi.waitFor(() => expect(t.read()).toContain('****************'));
      expect(t.read()).not.toContain(secret);
      expect(t.read()).not.toContain('fixture-');
      for (const line of t.read().split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(columns);
      await t.key('\r');
      await vi.waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ apiKey: secret }));
    });
  });

  it('renders approval and keeps denial semantics', async () => {
    const decide = vi.fn();
    const pending = { id: 'test', request: { toolName: 'bash', args: { command: 'pwd' }, sessionId: 's', workspace: '/workspace', policyVersion: 'p' }, resolve: vi.fn() };
    await withTerminal(<ApprovalPrompt pending={pending} onDecide={decide} />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Do you want to proceed?'));
      expect(t.read()).toContain('Yes, allow this exact operation during this session');
      await t.key('3'); await vi.waitFor(() => expect(decide).toHaveBeenCalledWith('test', expect.objectContaining({ kind: 'rejected' })));
    });
  });
  it('renders skills and toggles the actual selected skill', async () => {
    const toggle = vi.fn();
    await withTerminal(<SkillsPanel skills={[skill]} enabled={() => false} onToggle={toggle} onClose={() => {}} />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Search skills'));
      expect(t.read()).toContain('code-review');
      await t.key('\r'); await vi.waitFor(() => expect(toggle).toHaveBeenCalledWith(skill));
    });
  });
  it('renders MCP empty state and closes without connecting', async () => {
    const close = vi.fn();
    const manager = { getManagedServers: () => [] } as unknown as McpClientManager;
    await withTerminal(<McpPanel manager={manager} onClose={close} />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('No MCP servers configured'));
      await t.key('\x1b'); await vi.waitFor(() => expect(close).toHaveBeenCalled());
    });
  });
  it('renders Markdown messages and distinguishes tool errors from success', async () => {
    await withTerminal(<MessageList messages={[{role:'assistant',content:'## Result\n\n中文 **bold** and `code`'}]} streamingText="" isThinking={false} toolCalls={[]} toolResults={[]} commandOutput={null} commandType={null} error={null} />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('中文 bold and code'));
      expect(t.read()).toContain('Result');
    });
    await withTerminal(<ToolCallDisplay toolCalls={[{id:'one',name:'bash',args:{command:'pwd'}}]} toolResults={[{id:'one',name:'bash',result:{error:'failed'}}]} />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('✗ failed'));
      expect(t.read()).not.toContain('✓');
    });
  });
});

it('accepts a newly rendered async reference candidate on the first Tab without submitting', async () => {
  const submit = vi.fn();
  const listReferenceFiles = async () => ['reference-fixture.txt'];
  await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit} listReferenceFiles={listReferenceFiles} />, 120, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
    await t.key('inspect @reference-');
    await vi.waitFor(() => expect(t.read()).toContain('@reference-fixture.txt'));
    t.reset();
    await t.key('\t');
    await vi.waitFor(() => expect(t.read()).toMatch(/❯\s+inspect @reference-fixture\.txt/));
    expect(submit).not.toHaveBeenCalled();
    await t.key('\r');
    await vi.waitFor(() => expect(submit).toHaveBeenCalledWith('inspect @reference-fixture.txt '));
    expect(submit).toHaveBeenCalledTimes(1);
  });
});


it('opens a connected MCP server tool catalog with one Enter after detail rendering', async () => {
  const close = vi.fn();
  const configure = vi.fn();
  const manager = {
    getManagedServers: () => [{ name: 'fixture', scope: 'User', file: '/tmp/mcp.json', trusted: true, transport: 'stdio', status: 'connected', tools: ['mcp__fixture__echo'] }],
    configureServer: configure,
    getAllTools: vi.fn(async () => []),
  } as unknown as McpClientManager;
  await withTerminal(<McpPanel manager={manager} onClose={close} />, 120, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('1 tools'));
    t.reset(); await t.key('\r');
    await vi.waitFor(() => {
      expect(t.read()).toContain('Status: connected');
      expect(t.read()).toMatch(/❯\s+View tools/);
    });
    t.reset(); await t.key('\r');
    await vi.waitFor(() => {
      expect(t.read()).toContain('mcp__fixture__echo');
      expect(t.read()).toContain('Esc to go back');
    });
    expect(configure).not.toHaveBeenCalled();
    t.reset(); await t.key('\x1b');
    await vi.waitFor(() => expect(t.read()).toMatch(/❯\s+View tools/));
    t.reset(); await t.key('\x1b');
    await vi.waitFor(() => expect(t.read()).toContain('Manage MCP servers'));
    await t.key('\x1b');
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });
});

it('publishes MCP connection transitions atomically and accepts one key per action after completion', async () => {
  let enabled = true;
  let release: (() => void) | undefined;
  const configure = vi.fn(async (_name: string, next?: boolean) => {
    if (next !== undefined) enabled = next;
    await new Promise<void>(resolve => { release = resolve; });
  });
  const manager = {
    getManagedServers: () => [{ name: 'fixture', scope: 'User', file: '/tmp/mcp.json', trusted: true, transport: 'stdio',
      status: enabled ? 'connected' : 'disabled', tools: enabled ? ['mcp__fixture__echo'] : [] }],
    configureServer: configure,
    getAllTools: vi.fn(async () => []),
  } as unknown as McpClientManager;
  await withTerminal(<McpPanel manager={manager} onClose={() => {}} />, 120, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('1 tools'));
    t.reset(); await t.key('\r');
    await vi.waitFor(() => expect(t.read()).toMatch(/❯\s+View tools/));
    t.reset(); await t.key('\x1b[B');
    await vi.waitFor(() => expect(t.read()).toMatch(/❯\s+Disable server/));
    t.reset(); await t.key('\r');
    await vi.waitFor(() => expect(configure).toHaveBeenCalledWith('fixture', false));
    await vi.waitFor(() => expect(t.read()).toContain('Updating connection'));
    // Polling must not publish disabled while the transition still owns input.
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(t.read()).not.toContain('Status: disabled');
    t.reset(); release!();
    await vi.waitFor(() => expect(t.read()).toContain('Status: disabled'));
    expect(t.read()).toMatch(/❯\s+View tools/);
    t.reset(); await t.key('\x1b[B');
    await vi.waitFor(() => expect(t.read()).toMatch(/❯\s+Enable server/));
    t.reset(); await t.key('\r');
    await vi.waitFor(() => expect(configure).toHaveBeenLastCalledWith('fixture', true));
    t.reset(); release!();
    await vi.waitFor(() => expect(t.read()).toContain('Status: connected'));
    expect(configure).toHaveBeenCalledTimes(2);
  });
});


it('routes the first MCP panel key through the already active app input owner', async () => {
  const manager = { getManagedServers: () => [{
    name: 'fixture', scope: 'User', file: '', transport: 'stdio', trusted: true,
    status: 'connected', tools: ['mcp__fixture__echo'],
  }] } as unknown as McpClientManager;
  function App() {
    const [open, setOpen] = React.useState(false);
    const router = React.useRef<McpPanelInput | null>(null);
    useInput((input, key) => {
      if (router.current) { router.current(input, key); return; }
      if (input === 'm') setOpen(true);
    });
    return open ? <McpPanel manager={manager} inputRouter={router} onClose={() => setOpen(false)} /> : <Text>Open MCP</Text>;
  }
  await withTerminal(<App />, 120, async terminal => {
    await terminal.key('m');
    await vi.waitFor(() => expect(terminal.read()).toContain('1 tools'));
    terminal.reset(); await terminal.key('\r');
    await vi.waitFor(() => expect(terminal.read()).toMatch(/❯\s+View tools/));
    terminal.reset(); await terminal.key('\r');
    await vi.waitFor(() => expect(terminal.read()).toContain('mcp__fixture__echo'));
    terminal.reset(); await terminal.key('\x1b');
    await vi.waitFor(() => expect(terminal.read()).toContain('Disable server'));
  });
});


it('keeps Working outside the composer and shows only resolved reference summaries', async () => {
  const content = await attachReferences('inspect @scripts/installCli.py @docs/', async (tool) => tool === 'glob'
    ? { files: ['guide.md'] } : { content: 'PRIVATE_BODY_NOT_FOR_UI\nline two' });
  await withTerminal(<MessageList messages={[{ role: 'user', content }]} streamingText="" isThinking={false}
    toolCalls={[]} toolResults={[]} commandOutput={null} commandType={null} error={null} />, 120, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('Read scripts/installCli.py (2 lines)'));
    expect(terminal.read()).toContain('Listed directory docs/');
    expect(terminal.read()).not.toContain('PRIVATE_BODY_NOT_FOR_UI');
  });
  await withTerminal(<MessageInput isWaiting={false} isThinking onSubmit={() => {}} />, 80, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('─'.repeat(79)));
    expect(terminal.read()).not.toContain('Working...');
  });
  await withTerminal(<RunStatus active />, 80, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('Working...'));
  });
});

it('approval uses the last keyboard selection and consumes a decision once', async () => {
  const decide = vi.fn();
  const pending = { id: 'test', request: { toolName: 'bash', args: { command: 'pwd' }, sessionId: 's', workspace: '/workspace', policyVersion: 'p' }, resolve: vi.fn() };
  await withTerminal(<ApprovalPrompt pending={pending} onDecide={decide} />, 80, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('Yes, allow this exact operation during this session'));
    await terminal.key('\x1b[B');
    await vi.waitFor(() => expect(terminal.read()).toMatch(/❯ 2\. Yes, allow this exact operation during this session/));
    await terminal.key('\r');
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith('test', { kind: 'approved', scope: 'session' }));
    await terminal.key('\r');
    expect(decide).toHaveBeenCalledOnce();
  });
});


it('correlates out-of-order tool receipts by invocation ID, not position', async () => {
  await withTerminal(<ToolCallDisplay toolCalls={[
    { id: 'one', name: 'file_read', args: { path: 'first.ts' } },
    { id: 'two', name: 'file_read', args: { path: 'second.ts' } },
  ]} toolResults={[
    { id: 'two', name: 'file_read', result: { data: { linesRead: 7, content: 'PRIVATE_BODY' } } },
    { id: 'one', name: 'file_read', result: { error: 'not found' } },
  ]} />, 120, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toMatch(/Read\(first.ts\)[\s\S]*not found[\s\S]*Read\(second.ts\)[\s\S]*Read 7 lines/));
    expect(terminal.read()).not.toContain('PRIVATE_BODY');
  });
});

it('projects persisted tool messages, including reused IDs across turns, and expands only on demand', async () => {
  const messages: ModelMessage[] = [
    { role: 'user', content: 'first' },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'same', toolName: 'file_read', input: { path: 'first.ts' } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'same', toolName: 'file_read', output: { type: 'json', value: { data: { linesRead: 1, content: 'FIRST_BODY' } } } }] },
    { role: 'assistant', content: 'first reply' },
    { role: 'user', content: 'second' },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'same', toolName: 'file_read', input: { path: 'second.ts' } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'same', toolName: 'file_read', output: { type: 'error-text', value: 'missing second' } }] },
  ];
  const groups = projectToolHistory(messages);
  expect(groups.get(1)?.results[0].result).toMatchObject({ data: { linesRead: 1 } });
  expect(groups.get(5)?.results[0].result).toEqual({ error: 'missing second' });
  await withTerminal(<MessageList messages={messages} streamingText="" isThinking={false}
    toolCalls={[]} toolResults={[]} commandOutput={null} commandType={null} error={null} />, 120, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('missing second'));
    expect(terminal.read()).toContain('Read(first.ts)');
    expect(terminal.read()).not.toContain('FIRST_BODY');
  });
  await withTerminal(<MessageList messages={messages} streamingText="" isThinking={false} expandToolResults
    toolCalls={[]} toolResults={[]} commandOutput={null} commandType={null} error={null} />, 120, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('FIRST_BODY'));
  });
});


it('routes modal approval keys exclusively and keeps the composer draft unchanged', async () => {
  const decide = vi.fn();
  const pending = { id: 'test', request: { toolName: 'bash', args: { command: 'pwd' }, sessionId: 's', workspace: '/workspace', policyVersion: 'p' }, resolve: vi.fn() };
  function App() {
    const [open, setOpen] = React.useState(false);
    const composer = React.useRef<OceanInputHandler | null>(null);
    const approval = React.useRef<ApprovalPromptInput | null>(null);
    useInput((input, key) => {
      if (approval.current) { approval.current(input, key); return; }
      if (input === 'm') { setOpen(true); return; }
      composer.current?.(input, key);
    });
    return <><MessageInput isWaiting isThinking={false} isActive={!open} inputRouter={composer} onSubmit={() => {}} />
      {open && <ApprovalPrompt pending={pending} inputRouter={approval} onDecide={(id, decision) => { decide(id, decision); setOpen(false); }} />}</>;
  }
  await withTerminal(<App />, 120, async terminal => {
    await terminal.key('draft');
    await vi.waitFor(() => expect(terminal.read()).toContain('draft'));
    terminal.reset(); await terminal.key('m');
    await vi.waitFor(() => expect(terminal.read()).toContain('Do you want to proceed?'));
    terminal.reset(); await terminal.key('1');
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith('test', { kind: 'approved', scope: 'once' }));
    await vi.waitFor(() => expect(terminal.read()).toContain('draft'));
    expect(terminal.read()).not.toContain('draft1');
  });
});


it('groups adjacent successful reads and searches without swallowing failures or assistant text', async () => {
  const pair = (id: string, name: string, input: Record<string, string>, value: any): ModelMessage[] => [
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: name, input }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName: name, output: { type: 'json', value } }] },
  ];
  const messages: ModelMessage[] = [
    { role: 'user', content: 'inspect' },
    ...pair('a', 'file_read', { path: 'a.ts' }, { data: { linesRead: 2, content: 'A_BODY' } }),
    ...pair('b', 'file_read', { path: 'b.ts' }, { data: { linesRead: 1, content: 'B_BODY' } }),
    ...pair('c', 'grep', { pattern: 'needle' }, { data: { matches: ['a.ts:1:needle'] } }),
    ...pair('d', 'file_read', { path: 'missing.ts' }, { error: 'not found' }),
    { role: 'assistant', content: 'boundary' },
    ...pair('e', 'glob', { pattern: '*.ts' }, { data: { files: ['a.ts'] } }),
  ];
  const projection = groupReadSearchHistory(messages, projectToolHistory(messages));
  expect(projection.groups.get(1)?.calls.map(call => call.id)).toEqual(['a', 'b', 'c']);
  expect([...projection.hidden]).toEqual([3, 5]);
  expect(projection.groups.get(7)?.calls[0].id).toBe('d');
  expect(projection.groups.get(10)?.calls[0].id).toBe('e');
  await withTerminal(<MessageList messages={messages} streamingText="" isThinking={false}
    toolCalls={[]} toolResults={[]} commandOutput={null} commandType={null} error={null} />, 120, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('Read 2 files, Searched 1 time'));
    expect(terminal.read()).toContain('not found');
    expect(terminal.read()).toContain('boundary');
    expect(terminal.read()).not.toContain('A_BODY');
  });
  await withTerminal(<MessageList messages={messages} streamingText="" isThinking={false} expandToolResults
    toolCalls={[]} toolResults={[]} commandOutput={null} commandType={null} error={null} />, 120, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('A_BODY'));
    expect(terminal.read()).toContain('B_BODY');
    expect(terminal.read()).toContain('not found');
  });
});


it('uses the reference Read permission dialog layout and only the trusted read-directory grant', async () => {
  const request = { toolName: 'file_read', args: { path: '/outside/pptx/SKILL.md' }, sessionId: 's', workspace: '/workspace', policyVersion: 'p',
    permissionSuggestions: [{ type: 'addRules' as const, rules: [{ toolName: 'Read' as const, ruleContent: '//outside/pptx/**' }], behavior: 'allow' as const, destination: 'session' as const }] };
  const options = permissionOptions(request);
  expect(options).toHaveLength(3);
  expect(options[1].decision.scope).toBe('permissionUpdates');
  const decide = vi.fn();
  await withTerminal(<ApprovalPrompt pending={{ id: 'read', request, resolve: vi.fn() }} onDecide={decide} />, 120, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('Read file'));
    expect(terminal.read()).toContain('Read(/outside/pptx/SKILL.md)');
    expect(terminal.read()).toContain('Do you want to proceed?');
    expect(terminal.read()).toContain('allow reading from /outside/pptx/');
    expect(terminal.read()).toContain('Esc to cancel');
    expect(terminal.read()).not.toContain('Arguments:');
    await terminal.key('2');
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith('read', { kind: 'approved', scope: 'permissionUpdates' }));
  });
});


it('retains a generated but uncommitted reply with an explicit warning after a persistence failure', async () => {
  await withTerminal(<MessageList messages={[]} streamingText="" isThinking={false}
    uncommittedReply="Generated answer survives" toolCalls={[]} toolResults={[]}
    commandOutput={null} commandType={null} error="Agent final reply commit conflict" />, 120, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('Generated answer survives'));
    expect(terminal.read()).toContain('not committed to the session');
    expect(terminal.read()).toContain('Agent final reply commit conflict');
  });
});

it('model picker separates focus from selection and commits only once', async () => {
  const router = createModelRouter({ defaultAiProvider: 'local', localModel: 'alpha,beta' });
  const select = vi.fn();
  await withTerminal(<ModelPicker router={router} onSelect={select} onCancel={() => {}} />, 80, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('Select model'));
    expect(t.read()).toMatch(/❯ 1\. Default \(recommended\) ✓/);
    t.reset(); await t.key('\x1b[B');
    await vi.waitFor(() => expect(t.read()).toMatch(/❯ 2\. alpha/));
    expect(select).not.toHaveBeenCalled();
    await t.key('\r');
    await vi.waitFor(() => expect(select).toHaveBeenCalledWith('alpha', undefined));
    expect(select).toHaveBeenCalledTimes(1);
  });
});
it('model picker scrolls and cancels without committing', async () => {
  const router = createModelRouter({ defaultAiProvider: 'local', localModel: Array.from({length: 15}, (_, i) => 'model-' + i).join(',') });
  const select = vi.fn(), cancel = vi.fn();
  await withTerminal(<ModelPicker router={router} onSelect={select} onCancel={cancel} />, 80, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('Showing 1-10 of 16'));
    t.reset(); await t.key('\x1b[A');
    await vi.waitFor(() => expect(t.read()).toContain('Showing 7-16 of 16'));
    await t.key('\x1b');
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    expect(select).not.toHaveBeenCalled();
  });
});


it('recalls older prompts and restores the original draft without sending', async () => {
  const submit = vi.fn();
  await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit} loadHistory={() => ['latest prompt', 'older prompt']} />, 80, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
    await t.key('my draft');
    await vi.waitFor(() => expect(t.read()).toContain('my draft'));
    t.reset(); await t.key('\x1b[A');
    await vi.waitFor(() => expect(t.read()).toContain('latest prompt'));
    t.reset(); await t.key('\x1b[A');
    await vi.waitFor(() => expect(t.read()).toContain('older prompt'));
    t.reset(); await t.key('\x1b[B');
    await vi.waitFor(() => expect(t.read()).toContain('latest prompt'));
    t.reset(); await t.key('\x1b[B');
    await vi.waitFor(() => expect(t.read()).toContain('my draft'));
    expect(submit).not.toHaveBeenCalled();
  });
});

it('searches history with Ctrl+R and fills the composer without auto-submission', async () => {
  const submit = vi.fn();
  await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit} loadHistory={() => ['first prompt', 'find me', 'last prompt']} />, 80, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
    await t.key('\x12');
    await vi.waitFor(() => expect(t.read()).toContain('Search prompts'));
    t.reset(); await t.key('find');
    await vi.waitFor(() => { expect(t.read()).toContain('find me'); expect(t.read()).not.toContain('first prompt'); });
    t.reset(); await t.key('\r');
    await vi.waitFor(() => { expect(t.read()).toContain('find me'); expect(t.read()).not.toContain('Search prompts'); });
    expect(submit).not.toHaveBeenCalled();
    await t.key('\r');
    await vi.waitFor(() => expect(submit).toHaveBeenCalledWith('find me'));
  });
});


it('matches reference slash column widths, padding, Unicode truncation and centered window', () => {
  const items = [{ name: '/help', desc: 'Show   available\ncommands' }, { name: '/permissions', desc: 'Permission mode' }];
  expect(commandSuggestionColumns(items, 80)).toBe(17);
  expect(commandSuggestionColumns(items, 40)).toBe(16);
  const row = formatCommandSuggestion(items[0], 17, 80);
  expect(row.name).toBe('/help' + ' '.repeat(12));
  expect(row.description).toBe('Show available commands');
  const narrow = formatCommandSuggestion({ name: '/超长命令名称', desc: '中文中文中文中文' }, 8, 20);
  expect(stringWidth(narrow.name)).toBe(8);
  expect(stringWidth(narrow.description)).toBeLessThanOrEqual(8);
  expect(narrow.name).toContain('…');
  expect(narrow.description).toContain('…');
  expect(commandSuggestionWindow(19, 0, 40)).toEqual({ start: 0, end: 6 });
  expect(commandSuggestionWindow(19, 8, 40)).toEqual({ start: 5, end: 11 });
  expect(commandSuggestionWindow(19, 18, 40)).toEqual({ start: 13, end: 19 });
});


it('reviews real denied operation entries and requests retry only on explicit confirmation', async () => {
  const onRetry = vi.fn(), onClose = vi.fn();
  const policy = { getPermissionPanelSnapshot: () => ({ mode: 'manual', autoPolicies: {}, planning: false, version: 'v1', editable: true, rules: [], directories: [] }) } as unknown as PermissionPolicy;
  const denial = { id: 'denied-1', toolName: 'bash', display: 'echo denied-fixture', reason: 'Denied by active permission policy', timestamp: 1, retryCommand: 'echo denied-fixture' };
  await withTerminal(<PermissionRuleList policy={policy} workspace="/workspace" sessionId="s" denials={[denial]} onRetry={onRetry} onClose={onClose} />, 100, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('Recently denied'));
    expect(t.read()).toContain('echo denied-fixture');
    t.reset(); await t.key('\r');
    await vi.waitFor(() => expect(t.read()).toContain('Denied tool details'));
    t.reset(); await t.key('r');
    await vi.waitFor(() => expect(t.read()).toContain('Retry denied command?'));
    expect(onRetry).not.toHaveBeenCalled();
    t.reset(); await t.key('\x1b[B');
    await vi.waitFor(() => expect(t.read()).toMatch(/❯ Request retry/));
    await t.key('\r');
    await vi.waitFor(() => expect(onRetry).toHaveBeenCalledWith([denial]));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

it('explains shadowed permission rules without altering precedence', () => {
  const allow = { action: 'allow' as const, pattern: 'Bash(ls:*)', source: 'local' };
  const deny = { action: 'deny' as const, pattern: 'Bash', source: 'managed' };
  expect(shadowingRule(allow, [allow, deny])).toEqual(deny);
  expect(describeRule(allow.pattern)).toContain('starting with ls');
});


it('selects multiple recent denials and confirms a batch without changing rules', async () => {
  const onRetry = vi.fn();
  const policy = { getPermissionPanelSnapshot: () => ({ mode: 'manual', autoPolicies: {}, planning: false, version: 'v1', editable: true, rules: [], directories: [] }) } as unknown as PermissionPolicy;
  const denials = [1, 2].map(i => ({ id: String(i), toolName: 'bash', display: 'echo item-' + i, reason: 'Denied', timestamp: 1, retryCommand: 'echo item-' + i }));
  await withTerminal(<PermissionRuleList policy={policy} workspace="/workspace" sessionId="s" denials={denials} onRetry={onRetry} onClose={() => {}} />, 100, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('Recently denied'));
    t.reset(); await t.key(' ');
    await vi.waitFor(() => expect(t.read()).toContain('1 selected for retry'));
    t.reset(); await t.key('\x1b[B');
    await vi.waitFor(() => expect(t.read()).toMatch(/❯ ✗ echo item-2/));
    t.reset(); await t.key(' ');
    await vi.waitFor(() => expect(t.read()).toContain('2 selected for retry'));
    t.reset(); await t.key('r');
    await vi.waitFor(() => expect(t.read()).toContain('Retry denied commands?'));
    expect(onRetry).not.toHaveBeenCalled();
    t.reset(); await t.key('\x1b[B');
    await vi.waitFor(() => expect(t.read()).toMatch(/❯ Request retry/));
    await t.key('\r');
    await vi.waitFor(() => expect(onRetry).toHaveBeenCalledWith(denials));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});


it('moves between tab header, editable search and a focused permission rule', async () => {
  const onClose = vi.fn();
  const policy = { getPermissionPanelSnapshot: () => ({
    mode: 'manual', autoPolicies: {}, planning: false, version: 'v1', editable: true, directories: [],
    rules: [{ action: 'allow', pattern: 'Bash(git status)', source: 'local' }, { action: 'allow', pattern: 'Read', source: 'managed' }],
  }) } as unknown as PermissionPolicy;
  await withTerminal(<PermissionRuleList policy={policy} workspace="/workspace" sessionId="s" onClose={onClose} />, 100, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('↓ return'));
    t.reset(); await t.key('\x1b[B');
    await vi.waitFor(() => expect(t.read()).toMatch(/❯ Add a new rule/));
    t.reset(); await t.key('\x1b[A');
    await vi.waitFor(() => expect(t.read()).toContain('↓ return'));
    t.reset(); await t.key('git');
    await vi.waitFor(() => expect(t.read()).toContain('Type to filter'));
    expect(t.read()).not.toContain('Read  managed');
    t.reset(); await t.key('\r');
    await vi.waitFor(() => expect(t.read()).toMatch(/❯ Bash\(git status\)/));
    t.reset(); await t.key('\r');
    await vi.waitFor(() => expect(t.read()).toContain('Rule details'));
    expect(t.read()).toContain('read-only');
    expect(onClose).not.toHaveBeenCalled();
  });
});


// Unlike the preceding panel tests this exercises SDK transport shutdown and
// reconnect while Ink's single app input owner remains active.
it('runs the real stdio server lifecycle through the routed MCP panel', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-mcp-panel-'));
  const manager = new McpClientManager({ workspacePath: root });
  function App() {
    const router = React.useRef<McpPanelInput | null>(null);
    useInput((input, key) => router.current?.(input, key));
    return <McpPanel manager={manager} inputRouter={router} onClose={() => {}} />;
  }
  try {
    const config = join(root, 'mcp.json');
    await writeFile(config, JSON.stringify({ mcpServers: { fixture: {
      command: process.execPath, args: [resolve('src/mcp/fixtures/echo.mjs')], enabled: true,
    } } }));
    await manager.loadConfig(config);
    await manager.connectAll();
    await manager.getAllTools();
    await withTerminal(<App />, 120, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('1 tools'));
      t.reset(); await t.key('\r');
      await vi.waitFor(() => expect(t.read()).toMatch(/❯\s+View tools/));
      t.reset(); await t.key('\x1b[B');
      await vi.waitFor(() => expect(t.read()).toMatch(/❯\s+Disable server/));
      t.reset(); await t.key('\r');
      await vi.waitFor(() => expect(t.read()).toContain('Status: disabled'), { timeout: 5000 });
      expect(manager.getServerStatuses()).toEqual([{ name: 'fixture', status: 'disabled' }]);
      t.reset(); await t.key('\x1b[B');
      await vi.waitFor(() => expect(t.read()).toMatch(/❯\s+Enable server/));
      t.reset(); await t.key('\r');
      await vi.waitFor(() => expect(t.read()).toContain('Status: connected'), { timeout: 5000 });
      expect(await manager.callTool('mcp__fixture__echo', { text: 'panel-reconnected' }))
        .toMatchObject({ content: [{ text: 'panel-reconnected' }] });
    });
  } finally { await manager.disconnectAll(); await rm(root, { recursive: true, force: true }); }
}, 15000);


it('edits whole Emoji and combining graphemes without splitting or normalizing the draft', async () => {
  const submit = vi.fn();
  await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit} />, 80, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
    const family = '👨‍👩‍👧‍👦';
    t.reset(); await t.key('中' + family + 'e\u0301');
    await vi.waitFor(() => expect(t.read()).toContain('中' + family + 'e\u0301'));
    t.reset(); await t.key('\x1b[D');
    await vi.waitFor(() => expect(t.read()).toContain('中' + family + 'e\u0301'));
    // The test sink records whole render frames, not the current terminal.
    // Reset after the cursor-only frame; retain the negative deletion check.
    t.reset(); await t.key('\x7f');
    await vi.waitFor(() => { expect(t.read()).toContain('中e\u0301'); expect(t.read()).not.toContain(family); });
    t.reset(); await t.key('X');
    await vi.waitFor(() => expect(t.read()).toContain('中Xe\u0301'));
    t.reset(); await t.key('\x04');
    await vi.waitFor(() => expect(t.read()).toContain('中X'));
    expect(t.read()).not.toContain('e\u0301');
    await t.key('\r');
    await vi.waitFor(() => expect(submit).toHaveBeenCalledWith('中X'));
  });
});

it('preserves cursor editing within history search without submitting a model request', async () => {
  const submit = vi.fn();
  await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit} loadHistory={() => ['中X', 'other']} />, 80, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
    await t.key('\x12');
    await vi.waitFor(() => expect(t.read()).toContain('Search prompts'));
    t.reset(); await t.key('中😀X');
    await vi.waitFor(() => expect(t.read()).toContain('中😀X'));
    t.reset(); await t.key('\x1b[D');
    await new Promise(resolve => setTimeout(resolve, 80));
    await t.key('\x7f');
    await vi.waitFor(() => expect(t.read()).toContain('Filter history: 中X'));
    t.reset(); await t.key('\r');
    await vi.waitFor(() => { expect(t.read()).toContain('中X'); expect(t.read()).not.toContain('Search prompts'); });
    expect(submit).not.toHaveBeenCalled();
  });
});

it('completes a reference at the middle cursor in real Ink and preserves the rest of the prompt', async () => {
  const submit = vi.fn();
  const listReferenceFiles = async () => ['src/only.ts'];
  await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit} listReferenceFiles={listReferenceFiles} />, 120, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('Type your query'));
    await t.key('read @src/o then');
    await vi.waitFor(() => expect(t.read()).toContain('read @src/o then'));
    t.reset();
    for (let i = 0; i < ' then'.length; i++) {
      await t.key('\x1b[D');
      // Ink's escape-sequence parser may merge a burst of cursor keys.
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    await vi.waitFor(() => expect(t.read()).toContain('@src/only.ts'));
    t.reset(); await t.key('\t');
    await vi.waitFor(() => expect(t.read()).toContain('read @src/only.ts then'));
    expect(submit).not.toHaveBeenCalled();
    await t.key('\r');
    await vi.waitFor(() => expect(submit).toHaveBeenCalledWith('read @src/only.ts then'));
  });
});


it('fills a prompt command with named args on Enter and submits only after arguments are typed',async()=>{
  const submit=vi.fn();
  await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit}
    skillCommands={[{name:'/review',desc:'Review code',argumentHint:'<file> <mode>',argNames:['file','mode']}]} />,120,async t=>{
    await vi.waitFor(()=>expect(t.read()).toContain('Type your query'));
    await t.key('/rev');
    await vi.waitFor(()=>expect(t.read()).toContain('/review'));
    t.reset(); await t.key('\r');
    await vi.waitFor(()=>expect(t.read()).toContain('<file> <mode>'));
    expect(submit).not.toHaveBeenCalled();
    t.reset(); await t.key('"a b.ts" ');
    await vi.waitFor(()=>expect(t.read()).toContain('[mode]'));
    t.reset(); await t.key('strict');
    await vi.waitFor(()=>expect(t.read()).toContain('strict'));
    await t.key('\r');
    await vi.waitFor(()=>expect(submit).toHaveBeenCalledWith('/review "a b.ts" strict'));
  });
});


it('resumes a title match using its stable session ID',async()=>{
  const submit=vi.fn();
  const listCommandArguments=async()=>[{value:'session-123',label:'Fix checkout (session-123)',description:'Resume session'}];
  await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit} listCommandArguments={listCommandArguments}/>,120,async t=>{
    await vi.waitFor(()=>expect(t.read()).toContain('Type your query'));
    await t.key('/resume Fix');
    await vi.waitFor(()=>expect(t.read()).toContain('Fix checkout'));
    await t.key('\r');
    await vi.waitFor(()=>expect(submit).toHaveBeenCalledWith('/resume session-123'));
  });
});


it('requests explicit directory queries and completes an external directory without submitting',async()=>{
  const submit=vi.fn();
  const listCommandArguments=vi.fn(async (_command:string,_signal?:AbortSignal,query?:string)=>query==='../ext'
    ? [{value:'/tmp/external dir/',label:'/tmp/external dir/',description:'Directory'}]:[]);
  await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit} listCommandArguments={listCommandArguments}/>,120,async t=>{
    await vi.waitFor(()=>expect(t.read()).toContain('Type your query'));
    await t.key('/add-dir ../ext');
    await vi.waitFor(()=>expect(t.read()).toContain('/tmp/external dir/'));
    expect(listCommandArguments).toHaveBeenCalledWith('/add-dir',expect.anything(),'../ext');
    t.reset();await t.key('\t');
    await vi.waitFor(()=>expect(t.read()).toContain('/add-dir /tmp/external dir/'));
    expect(submit).not.toHaveBeenCalled();
    await t.key('\r');
    await vi.waitFor(()=>expect(submit).toHaveBeenCalledWith('/add-dir /tmp/external dir/'));
  });
});


it('completes an explicit shell path without executing it or opening @ suggestions',async()=>{
  const submit=vi.fn();
  await withTerminal(<MessageInput isWaiting isThinking={false} onSubmit={submit}
    listReferenceFiles={async()=>['src/space file.ts']} />,120,async t=>{
    await vi.waitFor(()=>expect(t.read()).toContain('Type your query'));
    await t.key('!cat src/sp');
    await vi.waitFor(()=>expect(t.read()).toContain('src/space file.ts'));
    t.reset();await t.key('\t');
    await vi.waitFor(()=>expect(t.read()).toContain("!cat 'src/space file.ts'"));
    expect(submit).not.toHaveBeenCalled();
    await t.key('\r');
    await vi.waitFor(()=>expect(submit).toHaveBeenCalledWith("!cat 'src/space file.ts' "));
  });
});


it('opens resume search, previews and selects a durable session without model input', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-resume-terminal-'));
  try {
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(root, 'Fix checkout');
    await store.save(session.id, root, [{ role: 'user', content: 'Preview fixture' }]);
    const selected = vi.fn(async (_id: string) => {});
    await withTerminal(<ResumePicker store={store} workspace={root} currentId="current" onSelect={selected} onCancel={() => {}} />, 80, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('Fix checkout'));
      t.reset();
      await t.key('checkout');
      await vi.waitFor(() => expect(t.read()).toMatch(/⌕ checkout/));
      t.reset();
      await t.key('\x16');
      await vi.waitFor(() => expect(t.read()).toContain('Preview fixture'));
      t.reset();
      await t.key('\r');
      await vi.waitFor(() => expect(selected).toHaveBeenCalledWith(session.id));
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('toggles all-project discovery and guides foreign resume without switching the current host', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-resume-projects-'));
  try {
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(join(root, 'other'), 'Foreign fixture');
    await store.save(session.id, session.workspace, [{ role: 'user', content: 'FOREIGN_PRIVATE_BODY' }]);
    const selected = vi.fn(async (_id: string) => {});
    await withTerminal(<ResumePicker store={store} workspace={root} currentId="current" onSelect={selected} onCancel={() => {}} />, 120, async t => {
      await vi.waitFor(() => expect(t.read()).toContain('No conversations found to resume'));
      t.reset();
      await t.key('\x01');
      await vi.waitFor(() => expect(t.read()).toContain('Foreign fixture'));
      expect(t.read()).toContain('All projects');
      expect(t.read()).not.toContain('FOREIGN_PRIVATE_BODY');
      t.reset();
      await t.key('\r');
      await vi.waitFor(() => expect(t.read()).toContain('This conversation is from a different directory'));
      expect(t.read()).toContain('ocean --resume');
      expect(selected).not.toHaveBeenCalled();
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('warns near the actual compact threshold and suppresses stale warnings after compaction', async () => {
  expect(calculateTokenWarningState(940000, 962904)).toMatchObject({ isAboveWarningThreshold: false });
  expect(calculateTokenWarningState(950000, 962904)).toMatchObject({ isAboveWarningThreshold: true, percentLeft: 1 });
  expect(calculateTokenWarningState(2000, 24000).isAboveWarningThreshold).toBe(false);
  const metrics = { strategy: 'none' as const, beforeTokens: 950000, afterTokens: 950000, budget: 962904 };
  await withTerminal(<ContextWarning metrics={metrics} />, 80, async t => {
    await vi.waitFor(() => expect(t.read()).toContain('1% estimated context left until auto-compact'));
  });
  await withTerminal(<ContextWarning metrics={{ ...metrics, strategy: 'summary' }} />, 80, async t => {
    expect(t.read()).not.toContain('context left');
  });
});


it('shows the trusted Bash prefix and persists only by explicit second-option consent', async () => {
  const request = { toolName:'bash', args:{command:'npm run fixture -- first'}, sessionId:'s', workspace:'/workspace', policyVersion:'p',
    permissionSuggestions:[{type:'addRules' as const, rules:[{toolName:'Bash' as const,ruleContent:'npm run fixture:*'}],behavior:'allow' as const,destination:'localSettings' as const}] };
  expect(permissionOptions(request)).toHaveLength(3);
  const decide = vi.fn();
  await withTerminal(<ApprovalPrompt pending={{id:'bash-rule',request,resolve:vi.fn()}} onDecide={decide} />,120,async terminal => {
    await vi.waitFor(()=>expect(terminal.read()).toContain("don't ask again for npm run fixture commands in this project"));
    await terminal.key('2');
    await vi.waitFor(()=>expect(decide).toHaveBeenCalledWith('bash-rule',{kind:'approved',scope:'permissionUpdates'}));
  });
});


it.each([40, 80, 120])('renders streaming and completed text with identical spacing and no output cursor at %i columns', async columns => {
  const content = 'Streaming fixture';
  const common = { isThinking: true, toolCalls: [], toolResults: [], commandOutput: null, commandType: null, error: null };
  let streamingGap: string | undefined;
  await withTerminal(<><MessageList {...common} messages={[]} streamingText={content} /><Text>STREAM_END</Text></>, columns, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('STREAM_END'));
    const output = terminal.read();
    expect(output).not.toContain('▊');
    const start = output.indexOf(content);
    expect(start).toBeGreaterThanOrEqual(0);
    streamingGap = output.slice(start + content.length, output.indexOf('STREAM_END', start)).replace(/[^\n]/g, '');
  });
  await withTerminal(<><MessageList {...common} messages={[]} streamingText="" pendingAssistant={{ role: 'assistant', content }} /><Text>COMMIT_END</Text></>, columns, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('COMMIT_END'));
    const output = terminal.read();
    const start = output.indexOf(content);
    expect(start).toBeGreaterThanOrEqual(0);
    const committedGap = output.slice(start + content.length, output.indexOf('COMMIT_END', start)).replace(/[^\n]/g, '');
    expect(streamingGap).toBe(committedGap);
    expect(output).not.toContain('▊');
  });
});

it('keeps the existing spinner for waiting and tools but suppresses it during visible text output', async () => {
  await withTerminal(<><RunStatus active mode="requesting" /><Text>REQUEST_FRAME</Text></>, 80, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('Working...'));
    expect(terminal.read()).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Working\.\.\./);
    terminal.reset();
    terminal.rerender(<><RunStatus active mode="responding" streamingText="Streaming answer" /><Text>TEXT_FRAME</Text></>);
    await vi.waitFor(() => expect(terminal.read()).toContain('TEXT_FRAME'));
    expect(terminal.read()).not.toContain('Responding...');
    expect(terminal.read()).not.toContain('Esc to interrupt');
    terminal.reset();
    terminal.rerender(<><RunStatus active mode="thinking" streamingText="Earlier completed block" /><Text>THINK_FRAME</Text></>);
    await vi.waitFor(() => expect(terminal.read()).toContain('Thinking...'));
    terminal.reset();
    terminal.rerender(<><RunStatus active mode="tool-use" streamingText="Earlier completed block" /><Text>TOOL_FRAME</Text></>);
    await vi.waitFor(() => expect(terminal.read()).toContain('Running tools...'));
    terminal.reset();
    terminal.rerender(<><RunStatus active={false} /><Text>IDLE_FRAME</Text></>);
    await vi.waitFor(() => expect(terminal.read()).toContain('IDLE_FRAME'));
    expect(terminal.read()).not.toContain('Esc to interrupt');
  });
});


it.each([40, 80, 120])('fits execution status, elapsed time and token evidence within %i columns', async columns => {
  const now = performance.now();
  const progress = { ...startExecutionProgress(now - 42_000, { tasks: [{ status: 'doing', subject: '检查用户项目中较长的任务描述' }] }),
    completedTokens: 1024, requestChars: 80, lastActivityAt: 42_000 };
  await withTerminal(<RunStatus active mode="tool-use" progress={progress} hasActiveTools />, columns, async terminal => {
    await vi.waitFor(() => expect(terminal.read()).toContain('Running tools...'));
    const output = terminal.read();
    expect(output).not.toContain('waiting for model');
    if (columns >= 80) {
      expect(output).toContain('42s');
      expect(output).toContain('~1,044 tokens');
    }
    for (const line of output.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(columns);
  });
});


it('renders persisted text and tool blocks in order and keeps private reasoning hidden', async () => {
  const messages: ModelMessage[] = [
    { role: 'assistant', content: [
      {type:'text',text:'BEFORE_TOOL'},
      {type:'reasoning',text:'PRIVATE_REASONING'},
      {type:'tool-call',toolCallId:'ordered',toolName:'file_read',input:{path:'ordered.ts'}},
      {type:'text',text:'AFTER_TOOL'},
    ] },
    { role:'tool',content:[{type:'tool-result',toolCallId:'ordered',toolName:'file_read',output:{type:'json',value:{data:{linesRead:3,content:'PRIVATE_FILE'}}}}] },
  ];
  await withTerminal(<MessageList messages={messages} streamingText="" isThinking={false}
    toolCalls={[]} toolResults={[]} commandOutput={null} commandType={null} error={null}/>, 80, async t => {
    await vi.waitFor(()=>expect(t.read()).toMatch(/BEFORE_TOOL[\s\S]*Read\(ordered\.ts\)[\s\S]*Read 3 lines[\s\S]*AFTER_TOOL/));
    expect(t.read()).not.toMatch(/PRIVATE_REASONING|PRIVATE_FILE/);
  });
});

it('transitions from streaming to pending to durable text without duplicate rows or unexecuted tool proposals', async () => {
  const common = {isThinking:true,toolCalls:[],toolResults:[],commandOutput:null,commandType:null,error:null};
  const user: ModelMessage = {role:'user',content:'inspect'};
  const assistant: ModelMessage = {role:'assistant',content:[{type:'text',text:'ONE_VISIBLE_REPLY'},{type:'reasoning',text:'PRIVATE_REASONING'},{type:'tool-call',toolCallId:'later',toolName:'bash',input:{command:'UNEXECUTED_PROPOSAL'}}]};
  const textOnly: ModelMessage = {role:'assistant',content:'ONE_VISIBLE_REPLY'};
  await withTerminal(<><MessageList {...common} messages={[user]} streamingText="ONE_VISIBLE_REPLY"/><Text>LIVE_FRAME</Text></>,80,async t=>{
    await vi.waitFor(()=>expect(t.read()).toContain('LIVE_FRAME'));
    expect(t.read().match(/ONE_VISIBLE_REPLY/g)).toHaveLength(1);
    t.reset();
    t.rerender(<><MessageList {...common} messages={[user]} streamingText="" pendingAssistant={assistant}/><Text>PENDING_FRAME</Text></>);
    await vi.waitFor(()=>expect(t.read()).toContain('PENDING_FRAME'));
    expect(t.read().match(/ONE_VISIBLE_REPLY/g)).toHaveLength(1);
    expect(t.read()).not.toMatch(/PRIVATE_REASONING|UNEXECUTED_PROPOSAL/);
    t.reset();
    t.rerender(<><MessageList {...common} messages={[user,textOnly]} streamingText=""/><Text>DURABLE_FRAME</Text></>);
    await vi.waitFor(()=>expect(t.read()).toContain('DURABLE_FRAME'));
    expect(t.read().match(/ONE_VISIBLE_REPLY/g)).toHaveLength(1);
  });
});


it('queues real composer Enter presses while busy and drains once after ownership releases',async()=>{
  const queue=new InputQueue(), guard=new SubmissionGuard();
  const release=guard.tryAcquire()!;
  const execute=vi.fn(async(items:readonly import('../composer/inputQueue.js').QueuedInput[])=>{
    const done=guard.tryAcquire();
    if(!done)return;
    try { queue.removeBatch(items); await Promise.resolve(); }
    finally{done();}
  });
  function Harness(){
    const entries=React.useSyncExternalStore(queue.subscribe,queue.getSnapshot);
    const paused=queue.getPaused('s');
    const busy=React.useSyncExternalStore(guard.subscribe,guard.getSnapshot);
    useQueueProcessor({queue,guard,sessionId:'s',blocked:false,executeQueuedInput:execute});
    return <><QueuedInputPreview entries={entries} paused={paused} sessionId="s"/>
      <MessageInput isWaiting={!busy} isThinking={busy} queueWhileBusy
        onSubmit={value=>queue.enqueue(value,'s')} onRecallQueuedInput={()=>queue.recall('s')?.value}/></>;
  }
  await withTerminal(<Harness/>,80,async t=>{
    await vi.waitFor(()=>expect(t.read()).toContain('Type a follow-up to queue'));
    await t.key('first followup');
    await vi.waitFor(()=>expect(t.read()).toContain('first followup'));
    await t.key('\r');
    await vi.waitFor(()=>expect(queue.getSnapshot().map(x=>x.value)).toEqual(['first followup']));
    await t.key('second followup');
    await vi.waitFor(()=>expect(t.read()).toContain('second followup'));
    await t.key('\r');
    await vi.waitFor(()=>expect(queue.getSnapshot().map(x=>x.value)).toEqual(['first followup','second followup']));
    expect(execute).not.toHaveBeenCalled();
    queue.setPaused('s',true);
    release();
    await vi.waitFor(()=>expect(t.read()).toContain('Queue paused'));
    expect(execute).not.toHaveBeenCalled();
    queue.setPaused('s',false);
    await vi.waitFor(()=>expect(execute.mock.calls.map(([items])=>items.map(item=>item.value))).toEqual([['first followup','second followup']]));
    expect(queue.getSnapshot()).toHaveLength(0);
  });
});


it('opens the shared virtual history one page before the live tail when invoked by PageUp', async () => {
  const entries = Array.from({length:100}, (_, i) => ({id:'entry:'+i,title:'Ocean',text:'HISTORY_ENTRY_'+i}));
  const inputRouter = {current:null};
  await withTerminal(<TranscriptPanel entries={entries} inputRouter={inputRouter} active initialPageUp onClose={()=>{}} />, 80, async t => {
    await vi.waitFor(()=>expect(t.read()).toContain('Conversation record'));
    expect(t.read()).toMatch(/HISTORY_ENTRY_9[0-8]/);
    expect(t.read()).not.toContain('HISTORY_ENTRY_0');
  });
});


it('keeps reference native rendering bounded while preserving access to earlier messages',async()=>{
  const messages:ModelMessage[]=Array.from({length:1000},(_,i)=>({role:'user',content:'VIRTUAL_MESSAGE_'+i}));
  await withTerminal(<MessageList messages={messages} streamingText="" isThinking={false} toolCalls={[]} toolResults={[]} commandOutput={null} commandType={null} error={null}/>,80,async t=>{
    await vi.waitFor(()=>expect(t.read()).toContain('VIRTUAL_MESSAGE_999'));
    expect(t.read()).toContain('PageUp for earlier conversation');
    expect(t.read()).not.toMatch(/VIRTUAL_MESSAGE_0\b/);
  });
});


it('clips the ScrollBox to its visible rows and scrolls into a multiline message',async()=>{
  function View(){
    const scroll=React.useRef<ScrollBoxHandle>(null);
    useInput((_input,key)=>{
      if(key.pageDown)scroll.current?.scrollBy(3);
      if(key.end)scroll.current?.scrollToBottom();
      if(key.home)scroll.current?.scrollTo(0);
    });
    return <><ScrollBox ref={scroll} height={3}><Text>{Array.from({length:12},(_,i)=>'SCROLL_ROW_'+String(i).padStart(2,'0')).join('\n')}</Text></ScrollBox><Text>FIXED_FOOTER</Text></>;
  }
  await withTerminal(<View/>,80,async t=>{
    await vi.waitFor(()=>expect(t.read()).toContain('SCROLL_ROW_00'));
    expect(t.read()).not.toContain('SCROLL_ROW_03');
    t.reset();await t.key('\x1b[6~');
    await vi.waitFor(()=>expect(t.read()).toContain('SCROLL_ROW_03'));
    expect(t.read()).toContain('SCROLL_ROW_05');
    expect(t.read()).not.toContain('SCROLL_ROW_06');
    expect(t.read()).toContain('FIXED_FOOTER');
  });
});

it('pins ScrollBox to the tail as content grows and supports element anchoring',async()=>{
  const scroll=React.createRef<ScrollBoxHandle>();
  const target=React.createRef<DOMElement>();
  function View({count}:{count:number}){
    return <ScrollBox ref={scroll} height={3} stickyScroll>
      {Array.from({length:count},(_,i)=><Box key={i} ref={i===2?target:undefined}><Text>{'ANCHOR_ROW_'+String(i).padStart(2,'0')}</Text></Box>)}
    </ScrollBox>;
  }
  await withTerminal(<View count={8}/>,80,async t=>{
    await vi.waitFor(()=>expect(t.read()).toContain('ANCHOR_ROW_07'));
    expect(scroll.current?.isSticky()).toBe(true);
    t.reset();t.rerender(<View count={12}/>);
    await vi.waitFor(()=>expect(t.read()).toContain('ANCHOR_ROW_11'));
    t.reset();scroll.current?.scrollToElement(target.current!);
    await vi.waitFor(()=>expect(t.read()).toContain('ANCHOR_ROW_02'));
    expect(scroll.current?.isSticky()).toBe(false);
    expect(scroll.current?.getScrollTop()).toBe(2);
    expect(scroll.current?.getViewportHeight()).toBe(3);
  });
});


it('uses real rich message rows, routes paging keys and preserves the reading position during new output',async()=>{
  const scroll=React.createRef<ScrollBoxHandle>();
  const onLatest=vi.fn();
  const messages:ModelMessage[]=Array.from({length:1000},(_,i)=>({role:'user',content:'FULL_HISTORY_'+String(i).padStart(4,'0')}));
  function View({items}:{items:ModelMessage[]}){
    const handleScroll=useScrollKeybindingHandler({scrollRef:scroll,isActive:true,onLatest});
    useInput((input,key)=>{handleScroll(input,key);});
    return <><MessageList messages={items} streamingText="" isThinking={false} toolCalls={[]} toolResults={[]} commandOutput={null} commandType={null} error={null} historyViewport={{height:12,scrollRef:scroll}}/><Text>HISTORY_COMPOSER</Text></>;
  }
  await withTerminal(<View items={messages}/>,80,async t=>{
    await vi.waitFor(()=>expect(t.read()).toContain('FULL_HISTORY_0999'));
    expect(scroll.current?.isSticky()).toBe(true);
    await t.key('\x1b[5~');
    await vi.waitFor(()=>expect(scroll.current?.getScrollHeight()).toBeGreaterThan(1000));
    await vi.waitFor(()=>expect(scroll.current?.isSticky()).toBe(false));
    t.reset();scroll.current?.scrollTo(0);
    await vi.waitFor(()=>expect(t.read()).toContain('FULL_HISTORY_0000'),{timeout:4000});
    expect(t.read()).toContain('HISTORY_COMPOSER');
    const appended:ModelMessage[]=[...messages,{role:'assistant',content:'FULL_HISTORY_NEW_REPLY'}];
    t.reset();t.rerender(<View items={appended}/>);
    await vi.waitFor(()=>expect(t.read()).toContain('FULL_HISTORY_0000'));
    expect(scroll.current?.isSticky()).toBe(false);
    expect(scroll.current?.getScrollTop()).toBe(0);
    expect(t.read()).not.toContain('FULL_HISTORY_NEW_REPLY');
    t.reset();await t.key('\x1b[6~');
    await vi.waitFor(()=>expect(scroll.current?.getScrollTop()).toBeGreaterThan(0));
    expect(onLatest).not.toHaveBeenCalled();
    t.reset();scroll.current?.scrollToBottom();
    await vi.waitFor(()=>expect(t.read()).toContain('FULL_HISTORY_NEW_REPLY'),{timeout:4000});
    t.reset();await t.key('\x1b[6~');
    await vi.waitFor(()=>expect(onLatest).toHaveBeenCalledTimes(1));
  });
});

it('navigates all indexed occurrences in a mounted virtual message without a private screen scanner', async()=>{
  const scroll = React.createRef<ScrollBoxHandle>();
  const jump = React.createRef<JumpHandle>();
  const matches = vi.fn();
  const items:ModelMessage[] = [{role:'user',content:'needle needle needle'}];
  await withTerminal(
    <MessageList messages={items} streamingText="" isThinking={false} toolCalls={[]} toolResults={[]}
      commandOutput={null} commandType={null} error={null}
      historyViewport={{height:12,scrollRef:scroll}} jumpRef={jump} onSearchMatchesChange={matches}/>,
    80, async t=>{
      await vi.waitFor(()=>expect(t.read()).toContain('needle needle needle'));
      await vi.waitFor(()=>expect(jump.current).not.toBeNull());
      jump.current!.setSearchQuery('needle');
      await vi.waitFor(()=>expect(matches).toHaveBeenLastCalledWith(3,1));
      jump.current!.nextMatch();
      await vi.waitFor(()=>expect(matches).toHaveBeenLastCalledWith(3,2));
      jump.current!.nextMatch();
      await vi.waitFor(()=>expect(matches).toHaveBeenLastCalledWith(3,3));
      jump.current!.nextMatch();
      await vi.waitFor(()=>expect(matches).toHaveBeenLastCalledWith(3,1));
      jump.current!.prevMatch();
      await vi.waitFor(()=>expect(matches).toHaveBeenLastCalledWith(3,3));
    });
});

it('keeps logo and composer outside the wheel viewport as the composer grows',async()=>{
  const scroll=React.createRef<ScrollBoxHandle>();
  const items:ModelMessage[]=Array.from({length:60},(_,i)=>({role:'user',content:'WHEEL_ROW_'+i}));
  function Chat({lines}:{lines:number}){
    const route=useScrollKeybindingHandler({scrollRef:scroll,isActive:true});
    useMouseReports(true,up=>route('',{wheelUp:up,wheelDown:!up} as Parameters<typeof route>[1]));
    useInput(input=>{routeMouseReport(input,()=>{});});
    return <Box height={18} flexDirection="column">
      <Box flexShrink={0}><Text>OCEAN_LOGO</Text></Box>
      <MessageList messages={items} streamingText="" isThinking={false} toolCalls={[]} toolResults={[]}
        commandOutput={null} commandType={null} error={null} historyViewport={{height:19,scrollRef:scroll}}/>
      <Box height={lines} flexShrink={0}><Text>FIXED_INPUT</Text></Box>
    </Box>;
  }
  await withTerminal(<Chat lines={2}/>,80,async t=>{
    await vi.waitFor(()=>expect(scroll.current?.getViewportHeight()).toBe(15));
    await vi.waitFor(()=>expect(t.read()).toContain('WHEEL_ROW_59'));
    t.reset();t.rerender(<Chat lines={5}/>);
    await vi.waitFor(()=>expect(scroll.current?.getViewportHeight()).toBe(12));
    t.reset();await t.key('\x1b[<64;8;9M');
    await vi.waitFor(()=>expect(scroll.current?.isSticky()).toBe(false));
    await vi.waitFor(()=>expect(t.read()).toContain('FIXED_INPUT'));
    expect(t.read()).toContain('OCEAN_LOGO');
  });
});
