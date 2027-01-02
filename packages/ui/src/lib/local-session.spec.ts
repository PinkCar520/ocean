import { describe, expect, it } from 'vitest';
import {
  applyLocalEvent, diffCardFromStructuredDiff, initialLocalRunState,
  insertForkMarker, localAuditEvents, LocalAuditReporter,
  localInquirySteps, localRunAssistantMessage, localTurnIndexOf, localTurnsToMessages,
  localUserMessage,
  parseSessionEnvironments,
  applyLocalTitleOverlay, deriveLocalTitle, parseLocalTitles,
  parseLocalBranches, parseLocalWorktrees, branchPillVisible, filterBranches,
  applyBranchPick, defaultDraftEnvironment,
  parseSessionAdditionalDirs,
  resolveSessionEnvironment, resolveSelectedWorkspacePath,
  LocalMemorySyncError, saveMemorySensitiveTopics,
  syncLocalMemorySensitiveTopics,
  type LocalMemorySensitiveTopicsBridge,
  type LocalAuditBatch, type LocalChatEvent,
} from './local-session';

const started: LocalChatEvent = {
  type: 'started', model: { id: 'deepseek-flash', provider: 'deepseek' },
  priceTier: 'offPeak', classifier: { wired: true, triggered: false },
  tools: ['file_edit'], permissionMode: 'auto',
  sandbox: { enabled: true, platform: 'macos', available: true },
};

describe('local session state', () => {
  it('folds tool, classifier, approval and completion events', () => {
    let state = applyLocalEvent(initialLocalRunState, started);
    state = applyLocalEvent(state, { type: 'tool', name: 'file_edit', phase: 'call', toolCallId: 'c1' });
    state = applyLocalEvent(state, {
      type: 'classifier',
      record: { toolName: 'file_edit', outcome: 'allow', reason: 'ok', latencyMs: 12,
        paused: false, consecutiveBlocks: 0, totalBlocks: 0, stage: 1 },
    });
    state = applyLocalEvent(state, {
      type: 'approval-request', approvalId: 'a1', toolName: 'bash', input: { command: 'ls' },
    });
    state = applyLocalEvent(state, {
      type: 'tool', name: 'file_edit', phase: 'result', toolCallId: 'c1', ok: true,
      path: 'src/a.ts',
      structuredDiff: { status: 'ready', added: 1, removed: 1, omitted: 0, rows: [
        { kind: 'deletion', oldLine: 2, text: 'old' },
        { kind: 'addition', newLine: 2, text: 'new' },
      ] },
    });
    state = applyLocalEvent(state, { type: 'text', delta: 'done' });
    state = applyLocalEvent(state, {
      type: 'completed', text: 'done',
      model: { id: 'deepseek-flash', provider: 'deepseek' }, priceTier: 'offPeak',
    });
    expect(state.status).toBe('completed');
    expect(state.tools[0].ok).toBe(true);
    expect(state.tools[0].card?.files[0].path).toBe('src/a.ts');
    expect(state.tools[0].card?.totalAdditions).toBe(1);
    expect(state.approvals).toEqual([]);
  });

  it('folds rewind capture warnings into run state', () => {
    let state = applyLocalEvent(initialLocalRunState, started);
    state = applyLocalEvent(state, {
      type: 'rewind-warning', turnIndex: 2, status: 'failed',
      message: 'Checkpoint record could not be written: EACCES',
    });
    expect(state.rewindWarnings).toEqual([{
      turnIndex: 2, status: 'failed',
      message: 'Checkpoint record could not be written: EACCES',
    }]);
    // Same turn again: one banner, status updated in place.
    state = applyLocalEvent(state, {
      type: 'rewind-warning', turnIndex: 2, status: 'partial',
      message: 'again',
    });
    expect(state.rewindWarnings).toHaveLength(1);
    expect(state.rewindWarnings[0].status).toBe('partial');
    // A new run starts clean.
    state = applyLocalEvent(state, started);
    expect(state.rewindWarnings).toEqual([]);
  });

  it('folds host warnings and audits delegate_task presence', () => {
    let state = applyLocalEvent(initialLocalRunState, {
      ...started, tools: ['file_edit', 'delegate_task'],
    });
    state = applyLocalEvent(state, {
      type: 'warning', message: 'Skill discovery failed: EACCES',
    });
    expect(state.warnings).toEqual(['Skill discovery failed: EACCES']);
    const batch = localAuditEvents([
      { ...started, tools: ['file_edit', 'delegate_task'] },
    ], []);
    expect(batch[0]).toMatchObject({ kind: 'run-started', delegateTask: true });
    // Delegation load failure keeps its diagnostic cause in the audit.
    const failed = localAuditEvents([
      { ...started, tools: ['file_edit'], delegationError: 'ENOTDIR: not a directory' },
    ], []);
    expect(failed[0]).toMatchObject({
      kind: 'run-started', delegateTask: false,
      delegationError: 'ENOTDIR: not a directory',
    });
    // A new run starts clean.
    state = applyLocalEvent(state, started);
    expect(state.warnings).toEqual([]);
  });

  it('folds worktree info and audits only the isolation flag', () => {
    const withWorktree: LocalChatEvent = {
      ...started,
      worktree: { name: 'session-x', path: '/repo/.ocean/worktrees/session-x',
        branch: 'ocean/session-x', created: true },
    };
    const state = applyLocalEvent(initialLocalRunState, withWorktree);
    expect(state.worktree?.branch).toBe('ocean/session-x');
    const batch = localAuditEvents([withWorktree], []);
    expect(batch[0]).toMatchObject({ kind: 'run-started', worktree: true });
    expect(JSON.stringify(batch)).not.toContain('/repo/');
  });

  it('maps structured diff rows and rejects unavailable diffs', () => {
    expect(diffCardFromStructuredDiff('a.ts', { status: 'unavailable' })).toBeNull();
    const card = diffCardFromStructuredDiff(undefined, {
      status: 'ready', added: 2, removed: 0, omitted: 3,
      rows: [{ kind: 'addition', newLine: 1, text: 'x' }],
    });
    expect(card?.files[0].path).toBe('local file');
    expect(card?.truncated).toBe(true);
    expect(card?.diffId).toBeUndefined();
  });

  it('builds a metadata-only audit batch', () => {
    const batch = localAuditEvents([
      started,
      { type: 'text', delta: 'secret reply' },
      { type: 'tool', name: 'file_edit', phase: 'result', ok: true, path: '/home/user/secret.ts' },
      { type: 'classifier', record: { toolName: 'file_edit', outcome: 'block',
        reason: 'risky', latencyMs: 9, paused: false, consecutiveBlocks: 1, totalBlocks: 1 } },
      { type: 'completed', text: 'secret reply',
        model: { id: 'deepseek-flash', provider: 'deepseek' }, priceTier: 'offPeak' },
    ], [{ toolName: 'bash', approved: false }]);
    expect(batch.map((e) => e.kind)).toEqual([
      'run-started', 'tool', 'classifier', 'run-completed', 'approval',
    ]);
    const serialized = JSON.stringify(batch);
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('/home/user');
  });

  it('reports audit incrementally and retries failed posts from the queue', async () => {
    const sent: LocalAuditBatch[] = [];
    let failNext = true;
    let stored: LocalAuditBatch[] = [];
    const reporter = new LocalAuditReporter(async (batch) => {
      if (failNext) { failNext = false; throw new Error('offline'); }
      sent.push(structuredClone(batch));
    }, { read: () => stored, write: (b) => { stored = structuredClone(b); } });
    reporter.enqueue({ spaceId: 'work', sessionId: 's1', runId: 'r1',
      events: [{ kind: 'run-started' }] });
    await reporter.flush();
    expect(sent).toEqual([]);
    expect(reporter.pendingCount).toBe(1);
    expect(stored).toHaveLength(1);
    reporter.enqueue({ spaceId: 'work', sessionId: 's1', runId: 'r1',
      events: [{ kind: 'run-completed' }] });
    await reporter.flush();
    expect(sent.flatMap((b) => b.events.map((e) => e.kind)))
      .toEqual(['run-started', 'run-completed']);
    expect(reporter.pendingCount).toBe(0);
    expect(stored).toEqual([]);
  });

  it('parses sticky session environments and drops junk', () => {
    expect(parseSessionEnvironments('{"a":"local","b":"cloud","c":"ssh"}'))
      .toEqual({ a: 'local', b: 'cloud' });
    expect(parseSessionEnvironments('not json')).toEqual({});
    expect(parseSessionEnvironments(null)).toEqual({});
  });

  it('maps stored turns and a finished run into the shared message model', () => {
    const history = localTurnsToMessages('s1', [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]);
    expect(history.map((m) => [m.id, m.role, m.content])).toEqual([
      ['local-s1-0', 'user', 'hi'],
      ['local-s1-1', 'assistant', 'hello'],
    ]);

    let state = applyLocalEvent(initialLocalRunState, started);
    state = applyLocalEvent(state, { type: 'tool', name: 'file_edit', phase: 'call', toolCallId: 'c1' });
    state = applyLocalEvent(state, {
      type: 'tool', name: 'file_edit', phase: 'result', toolCallId: 'c1', ok: true,
      path: 'src/a.ts',
      structuredDiff: { status: 'ready', added: 1, removed: 0, omitted: 0, rows: [
        { kind: 'addition', newLine: 1, text: 'new' },
      ] },
    });
    state = applyLocalEvent(state, { type: 'text', delta: 'done' });
    const message = localRunAssistantMessage('m1', state);
    expect(message.role).toBe('assistant');
    expect(message.content).toBe('done');
    const tool = message.parts.find((part) => part.type === 'tool-invocation');
    expect(tool).toMatchObject({ toolName: 'file_edit', state: 'output-available' });
    // Diff rides as the tool result diff field for the shared inline card.
    expect((tool?.output as any).diff.files[0].path).toBe('src/a.ts');
    expect(message.parts.at(-1)).toEqual({ type: 'text', text: 'done' });
  });

  it('live and stored projections carry the same warning/truncated marks', () => {
    let state = applyLocalEvent(initialLocalRunState, started);
    state = applyLocalEvent(state, { type: 'tool', name: 'bash', phase: 'call', toolCallId: 'c1' });
    state = applyLocalEvent(state, {
      type: 'tool', name: 'bash', phase: 'result', toolCallId: 'c1', ok: true,
      output: 'w', status: 'warning', truncated: true,
    });
    const live = localRunAssistantMessage('m1', state).parts
      .find((part) => part.type === 'tool-invocation');
    expect(live?.output).toMatchObject({ status: 'warning', truncated: true });

    const history = localTurnsToMessages('s1', [{
      role: 'assistant', content: '',
      parts: [{
        type: 'tool', toolCallId: 'c1', name: 'bash', ok: true,
        output: 'w', status: 'warning', truncated: true,
      }],
    }]);
    expect(history[0].parts[0].output)
      .toMatchObject({ status: 'warning', truncated: true });
  });

  it('maps a stored rich turn to text and tool-invocation parts in order', () => {
    const history = localTurnsToMessages('s1', [
      { role: 'user', content: 'read it' },
      {
        role: 'assistant',
        content: 'reading\n\nhello',
        parts: [
          { type: 'text', text: 'reading' },
          {
            type: 'tool', toolCallId: 'c1', name: 'file_read',
            ok: true, input: { path: 'a.txt' },
          },
          {
            type: 'tool', toolCallId: 'c2', name: 'bash',
            ok: false, input: { command: 'ls' }, error: 'boom',
          },
          { type: 'tool', toolCallId: 'c3', name: 'grep' },
          {
            type: 'tool', toolCallId: 'c4', name: 'file_edit', ok: true,
            input: { path: 'src/a.ts' },
            structuredDiff: { status: 'ready', added: 1, removed: 0,
              omitted: 0, rows: [
                { kind: 'addition', newLine: 1, text: 'new' }] },
          },
          { type: 'text', text: 'hello' },
        ],
      },
    ]);
    expect(history[1].parts).toEqual([
      { type: 'text', text: 'reading' },
      {
        type: 'tool-invocation', toolCallId: 'c1', toolName: 'file_read',
        state: 'output-available', input: { path: 'a.txt' },
        output: { ok: true },
      },
      {
        type: 'tool-invocation', toolCallId: 'c2', toolName: 'bash',
        state: 'output-error', input: { command: 'ls' },
        output: { error: 'boom', ok: false },
      },
      {
        type: 'tool-invocation', toolCallId: 'c3', toolName: 'grep',
        state: 'input-available', input: {},
      },
      expect.objectContaining({
        type: 'tool-invocation', toolCallId: 'c4',
        state: 'output-available',
        output: expect.objectContaining({
          diff: expect.objectContaining({
            files: [expect.objectContaining({ path: 'src/a.ts' })],
          }),
        }),
      }),
      { type: 'text', text: 'hello' },
    ]);
  });
});


describe('local environment authority + title overlay (#3)', () => {
  it('server mark wins over localStorage, which is only a fallback', () => {
    expect(resolveSessionEnvironment({
      serverEnvironment: 'local', storedEnvironment: 'cloud',
    })).toBe('local');
    expect(resolveSessionEnvironment({
      serverEnvironment: 'cloud', storedEnvironment: 'local',
      hasLocalHistory: true,
    })).toBe('cloud');
    expect(resolveSessionEnvironment({
      serverEnvironment: null, storedEnvironment: 'local',
    })).toBe('local');
    expect(resolveSessionEnvironment({
      serverEnvironment: undefined, hasLocalHistory: true,
    })).toBe('local');
    expect(resolveSessionEnvironment({})).toBe('cloud');
  });

  it('derives a deterministic title from the first line, 24 chars max', () => {
    expect(deriveLocalTitle('  修复登录页闪退  \n第二行不算')).toBe('修复登录页闪退');
    expect(deriveLocalTitle('a'.repeat(40))).toBe('a'.repeat(24));
    expect(deriveLocalTitle('   \n正文')).toBe('');
  });

  it('overlay only replaces default titles of local-marked rows', () => {
    const rows = [
      { id: '1', title: 'New Chat', executionEnvironment: 'local' },
      { id: '2', title: '已重命名', executionEnvironment: 'local' },
      { id: '3', title: 'New Chat', executionEnvironment: 'cloud' },
      { id: '4', title: '新对话', executionEnvironment: null },
    ];
    const merged = applyLocalTitleOverlay(rows, {
      '1': '本地标题', '2': '不应覆盖', '3': '不应覆盖', '4': '不应覆盖',
    });
    expect(merged.map((r) => r.title)).toEqual([
      '本地标题', '已重命名', 'New Chat', '新对话',
    ]);
    expect(parseLocalTitles('{"a":"标题","b":1}')).toEqual({ a: '标题' });
    expect(parseLocalTitles('junk')).toEqual({});
    expect(parseLocalTitles('{"__proto__":{"polluted":true},"constructor":"x"}'))
      .toEqual({});
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('worktree overlay parses branch records and drops junk keys', () => {
    expect(parseLocalWorktrees('{"a":"ocean/session-a","b":"","c":1}'))
      .toEqual({ a: 'ocean/session-a', b: '' });
    expect(parseLocalWorktrees('junk')).toEqual({});
    expect(parseLocalWorktrees('{"__proto__":"x","constructor":"y"}')).toEqual({});
  });

  it('branch pill shows only for a local git-bound session', () => {
    const base = {
      environment: 'local' as const, workspacePath: '/repo',
      workspaceIsGit: true,
    };
    expect(branchPillVisible(base)).toBe(true);
    // Cloud has no branch capability: no pill.
    expect(branchPillVisible({ ...base, environment: 'cloud' })).toBe(false);
    // Non-git folder and failed/pending detection: no pill.
    expect(branchPillVisible({ ...base, workspaceIsGit: false })).toBe(false);
    expect(branchPillVisible({ ...base, workspaceIsGit: null })).toBe(false);
    // Unbound folder: no pill. (Locked sessions keep the pill as a
    // read-only identifier; editability is the caller's gate.)
    expect(branchPillVisible({ ...base, workspacePath: undefined })).toBe(false);
  });

  it('branch overlay parses picks and drops junk keys', () => {
    expect(parseLocalBranches('{"a":"feat/x","b":"","c":1}'))
      .toEqual({ a: 'feat/x' });
    expect(parseLocalBranches('junk')).toEqual({});
    expect(parseLocalBranches('{"__proto__":"x","constructor":"y"}')).toEqual({});
  });

  it('draft folder carries into the created session before binding loads', () => {
    // Draft: the picked folder wins.
    expect(resolveSelectedWorkspacePath({
      sessionId: null, draftWorkspacePath: '/repo-b',
    })).toBe('/repo-b');
    // Just created, binding read still pending and no workspacePath
    // prop (Desktop): the carried draft folder must win over the
    // first-registered-workspace fallback the caller would use, or
    // the first turn applies the branch pick in the wrong repo.
    expect(resolveSelectedWorkspacePath({
      sessionId: 's1', draftWorkspacePath: '/repo-b',
      draftBoundWorkspace: { sessionId: 's1', path: '/repo-b' },
    })).toBe('/repo-b');
    // The carry only matches its own session; other sessions keep
    // the prop/binding resolution.
    expect(resolveSelectedWorkspacePath({
      sessionId: 's2', draftWorkspacePath: '/repo-b',
      draftBoundWorkspace: { sessionId: 's1', path: '/repo-b' },
    })).toBeUndefined();
    expect(resolveSelectedWorkspacePath({
      sessionId: 's1', workspacePath: '/repo-a',
      draftBoundWorkspace: { sessionId: 's1', path: '/repo-b' },
    })).toBe('/repo-a');
  });

  it('a refused branch switch errors visibly in the main flow', () => {
    // Dirty checkout: host errors before 'started', no text streams.
    const state = applyLocalEvent(initialLocalRunState, {
      type: 'error',
      message: 'Cannot switch to branch feat/x: the workspace has '
        + 'uncommitted or untracked changes.',
    });
    const message = localRunAssistantMessage('m1', state);
    expect(message.content).toContain('Cannot switch to branch feat/x');
    expect(message.parts.at(-1)).toEqual({
      type: 'text',
      text: 'Cannot switch to branch feat/x: the workspace has '
        + 'uncommitted or untracked changes.',
    });
  });

  it('branch search filters case-insensitively, order preserved', () => {
    const branches = ['main', 'feat/Memory', 'fix/easy-batch'];
    expect(filterBranches(branches, '')).toEqual(branches);
    expect(filterBranches(branches, 'FEAT')).toEqual(['feat/Memory']);
    expect(filterBranches(branches, 'batch')).toEqual(['fix/easy-batch']);
    expect(filterBranches(branches, 'nope')).toEqual([]);
  });

  it('new draft defaults local on Desktop, cloud on Web', () => {
    expect(defaultDraftEnvironment(true)).toBe('local');
    expect(defaultDraftEnvironment(false)).toBe('cloud');
  });

  it('branch pick switches immediately; worktree pick only records the base', async () => {
    const calls: Array<[string, string]> = [];
    const switchBranch = async (path: string, branch: string) => {
      calls.push([path, branch]);
      return { branch, switched: true };
    };
    // Worktree off, non-default draft folder: checkout switches at
    // pick time, before any send.
    await expect(applyBranchPick({
      worktree: false, workspacePath: '/repo-b', branch: 'feat/x',
      currentBranch: 'main', switchBranch,
    })).resolves.toBe('switched');
    expect(calls).toEqual([['/repo-b', 'feat/x']]);
    // Worktree on: main checkout must not move; pick is the base.
    await expect(applyBranchPick({
      worktree: true, workspacePath: '/repo-b', branch: 'feat/y',
      currentBranch: 'feat/x', switchBranch,
    })).resolves.toBe('recorded');
    expect(calls).toEqual([['/repo-b', 'feat/x']]);
    // Already on the branch: no host call.
    await expect(applyBranchPick({
      worktree: false, workspacePath: '/repo-b', branch: 'feat/x',
      currentBranch: 'feat/x', switchBranch,
    })).resolves.toBe('already');
    expect(calls).toHaveLength(1);
    // Dirty refusal throws so the caller keeps the pill on the old
    // branch and shows the reason; nothing is recorded as applied.
    await expect(applyBranchPick({
      worktree: false, workspacePath: '/repo-b', branch: 'main',
      currentBranch: 'feat/x',
      switchBranch: async () => {
        throw new Error('Cannot switch to branch main: uncommitted changes.');
      },
    })).rejects.toThrow(/uncommitted/);
    // No host capability: explicit refusal, never a silent record.
    await expect(applyBranchPick({
      worktree: false, workspacePath: '/repo-b', branch: 'main',
      currentBranch: 'feat/x',
    })).rejects.toThrow(/cannot switch branches/);
  });

  it('carries the checkpoint id from tool event to diff-card output', () => {
    let state = applyLocalEvent(initialLocalRunState, started);
    state = applyLocalEvent(state, {
      type: 'tool', name: 'file_edit', phase: 'call', toolCallId: 'c1',
    });
    state = applyLocalEvent(state, {
      type: 'tool', name: 'file_edit', phase: 'result', toolCallId: 'c1',
      ok: true, path: 'src/a.ts',
      checkpointId: '123e4567-e89b-12d3-a456-426614174000',
      structuredDiff: { status: 'ready', added: 1, removed: 0, omitted: 0, rows: [] },
    });
    expect(state.tools[0].checkpointId)
      .toBe('123e4567-e89b-12d3-a456-426614174000');
    const message = localRunAssistantMessage('m1', state);
    expect(message.parts[0]).toMatchObject({
      output: { checkpointId: '123e4567-e89b-12d3-a456-426614174000' },
    });
    // Checkpoint ids never enter the metadata-only audit batch.
    expect(JSON.stringify(localAuditEvents([
      { type: 'tool', name: 'file_edit', phase: 'result', ok: true,
        checkpointId: '123e4567-e89b-12d3-a456-426614174000' },
    ], []))).not.toContain('123e4567');
  });

  it('inserts the fork marker at the retained position and counts turns', () => {
    const history = localTurnsToMessages('s1', [
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'reply one' },
      { role: 'user', content: 'two (new branch)' },
    ]);
    const marked = insertForkMarker('s1', history, {
      turnIndex: 1, retainedTurns: 2, at: '2026-12-20T00:00:00Z',
    });
    expect(marked.map((m) => m.forkMarker ? 'fork' : m.content))
      .toEqual(['one', 'reply one', 'fork', 'two (new branch)']);
    expect(localTurnIndexOf(marked, history[0].id)).toBe(0);
    expect(localTurnIndexOf(marked, history[2].id)).toBe(1);
    expect(localTurnIndexOf(marked, marked[2].id)).toBe(-1);
    expect(localTurnIndexOf(marked, 'missing')).toBe(-1);
    expect(insertForkMarker('s1', history, undefined)).toEqual(history);
  });
  it('maps AskUserQuestion input to wizard steps, rejects other tools (A6)', () => {
    const input = { questions: [
      { question: 'Which?', header: 'Pick', multiSelect: false,
        options: [{ label: 'A', description: 'first' }, { label: 'B', description: 'second' }] },
      { question: 'Extras?', header: 'More', multiSelect: true,
        options: [{ label: 'X', description: 'x' }] },
    ] };
    expect(localInquirySteps('AskUserQuestion', input)).toEqual([
      { id: 'q1', header: 'Pick', question: 'Which?', type: 'single_select',
        options: ['A', 'B'],
        optionDetails: [{ label: 'A', description: 'first' }, { label: 'B', description: 'second' }] },
      { id: 'q2', header: 'More', question: 'Extras?', type: 'multi_select',
        options: ['X'], optionDetails: [{ label: 'X', description: 'x' }] },
    ]);
    expect(localInquirySteps('bash', input)).toBeUndefined();
    expect(localInquirySteps('AskUserQuestion', { questions: [] })).toBeUndefined();
    expect(localInquirySteps('AskUserQuestion', null)).toBeUndefined();
  });
});


describe('session additional directories (entry 7)', () => {
  it('parses per-session folder lists defensively', () => {
    expect(parseSessionAdditionalDirs(
      '{"s1":["/a","/b","/a"],"s2":[],"s3":"nope","__proto__":["/x"]}'))
      .toEqual({ s1: ['/a', '/b'] });
    expect(parseSessionAdditionalDirs('junk')).toEqual({});
    expect(parseSessionAdditionalDirs(null)).toEqual({});
  });
});

describe('memory sensitive-topic switch, one control cloud + local', () => {
  function fakeBridge(initial: boolean, effective?: boolean) {
    const calls: string[] = [];
    let local = initial;
    const bridge: LocalMemorySensitiveTopicsBridge = {
      getLocalMemorySensitiveTopics: async () => {
        calls.push('get');
        return { enabled: local };
      },
      setLocalMemorySensitiveTopics: async (enabled) => {
        calls.push(`set:${enabled}`);
        local = effective ?? enabled;
        return { enabled: local };
      },
    };
    return { bridge, calls, local: () => local };
  }

  it('load reconciles the local mirror to the displayed cloud value', async () => {
    const inLine = fakeBridge(true);
    await syncLocalMemorySensitiveTopics(inLine.bridge, true);
    expect(inLine.calls).toEqual(['get']); // no write when already in line

    const drifted = fakeBridge(false);
    await syncLocalMemorySensitiveTopics(drifted.bridge, true);
    expect(drifted.calls).toEqual(['get', 'set:true']);
    expect(drifted.local()).toBe(true);

    const handEdited = fakeBridge(true);
    await syncLocalMemorySensitiveTopics(handEdited.bridge, false);
    expect(handEdited.local()).toBe(false);
  });

  it('load surfaces a managed override instead of diverging silently', async () => {
    const locked = fakeBridge(false, false);
    await expect(syncLocalMemorySensitiveTopics(locked.bridge, true))
      .rejects.toBeInstanceOf(LocalMemorySyncError);
    const down: LocalMemorySensitiveTopicsBridge = {
      getLocalMemorySensitiveTopics: async () => { throw new Error('host down'); },
      setLocalMemorySensitiveTopics: async () => { throw new Error('host down'); },
    };
    await expect(syncLocalMemorySensitiveTopics(down, false))
      .rejects.toBeInstanceOf(LocalMemorySyncError);
  });

  it('web flip writes the cloud preference only', async () => {
    const saved: boolean[] = [];
    await saveMemorySensitiveTopics({
      next: true, previous: false,
      saveCloud: async (next) => { saved.push(next); },
    });
    expect(saved).toEqual([true]);
  });

  it('desktop flip writes local first, then cloud', async () => {
    const { bridge, calls, local } = fakeBridge(false);
    const order: string[] = [];
    await saveMemorySensitiveTopics({
      bridge, next: true, previous: false,
      saveCloud: async () => { order.push(...calls, 'cloud'); },
    });
    expect(order).toEqual(['set:true', 'cloud']);
    expect(local()).toBe(true);
  });

  it('desktop flip leaves cloud untouched when local cannot take effect', async () => {
    const locked = fakeBridge(false, false);
    let cloudSaved = false;
    await expect(saveMemorySensitiveTopics({
      bridge: locked.bridge, next: true, previous: false,
      saveCloud: async () => { cloudSaved = true; },
    })).rejects.toBeInstanceOf(LocalMemorySyncError);
    expect(cloudSaved).toBe(false);
  });

  it('desktop flip rolls the local mirror back when the cloud save fails', async () => {
    const { bridge, calls, local } = fakeBridge(false);
    await expect(saveMemorySensitiveTopics({
      bridge, next: true, previous: false,
      saveCloud: async () => { throw new Error('gateway down'); },
    })).rejects.toThrow('gateway down');
    expect(calls).toEqual(['set:true', 'set:false']);
    expect(local()).toBe(false);
  });
});

describe('local user message skill part (issue 12)', () => {
  it('carries the skill pick in the same part shape as cloud', () => {
    expect(localUserMessage('m1', 'review this', undefined, 'review').parts)
      .toEqual([
        { type: 'skill', name: 'review', provider: 'ocean' },
        { type: 'text', text: 'review this' },
      ]);
    expect(localUserMessage('m2', 'hi').parts)
      .toEqual([{ type: 'text', text: 'hi' }]);
  });
});

describe('local reasoning stream', () => {
  it('accumulates reasoning deltas into the live turn', () => {
    const events = [
      { type: 'reasoning', delta: '先看目录' },
      { type: 'reasoning', delta: '结构。' },
      { type: 'text', delta: '完成' },
    ] as const;
    const state = events.reduce(applyLocalEvent, initialLocalRunState);
    expect(state.reasoning).toBe('先看目录结构。');
    expect(state.text).toBe('完成');
  });

  it('leads the turn with reasoning, the same order the stored record has', () => {
    const state = applyLocalEvent(
      applyLocalEvent(initialLocalRunState, { type: 'reasoning', delta: '想一想' }),
      { type: 'text', delta: '答案' },
    );
    const message = localRunAssistantMessage('m1', state);
    expect(message.parts?.[0]).toMatchObject({ type: 'reasoning', text: '想一想' });
    expect(message.parts?.map((part: any) => part.type))
      .toEqual(['reasoning', 'text']);
  });
});

describe('measured local context usage (docs/specs/composer-message-flow.md §8)', () => {
  it('completed event carries measured usage into run state', () => {
    let state = applyLocalEvent(initialLocalRunState, started);
    state = applyLocalEvent(state, {
      type: 'completed', text: 'done',
      model: { id: 'deepseek-flash', provider: 'deepseek' },
      priceTier: 'offPeak',
      usage: { inputTokens: 18234, outputTokens: 512 },
    });
    expect(state.usage).toEqual({ inputTokens: 18234, outputTokens: 512 });
  });

  it('a new run does not inherit the previous measured usage', () => {
    let state = applyLocalEvent(initialLocalRunState, {
      type: 'completed', text: 'done',
      model: { id: 'm', provider: 'p' }, priceTier: 'peak',
      usage: { inputTokens: 100, outputTokens: 10 },
    });
    state = applyLocalEvent(state, started);
    expect(state.usage).toBeUndefined();
  });
});
