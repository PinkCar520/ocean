import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveWorkspaceRoute, workspaceTabPath, workspaceProjectPath, normalizeWorkspacePath, workspaceNavigationKey } from '../src/features/workspace/routes.ts';

test('all existing workspace tab paths round-trip without changing URLs', () => {
  for (const tab of ['chat','all_chats','library','skill_studio','projects','workflows']) {
    assert.equal(resolveWorkspaceRoute(workspaceTabPath(tab)).activeTab, tab);
  }
  assert.equal(resolveWorkspaceRoute('/app/skills/studio').activeTab, 'skill_studio');
  assert.equal(resolveWorkspaceRoute('/app/skills-other').activeTab, 'chat');
  assert.equal(workspaceTabPath('constructor'), '/app');
});
test('deep links and server bootstrap overrides retain identity', () => {
  assert.equal(resolveWorkspaceRoute('/app/chat/session-1').activeSessionId, 'session-1');
  assert.equal(resolveWorkspaceRoute('/app/chat/session-1','server-id').activeSessionId, 'server-id');
  assert.equal(resolveWorkspaceRoute('/app/projects/project-1').routeProjectId, 'project-1');
  assert.equal(resolveWorkspaceRoute('/app',undefined,'library').activeTab, 'library');
  assert.equal(workspaceProjectPath('a/b'), '/app/projects/a%2Fb');
});
test('legacy chat destinations and state keys use the same route contract', () => {
  assert.equal(normalizeWorkspacePath('/chat/session-1'), '/app/chat/session-1');
  assert.equal(normalizeWorkspacePath('/app'), '/app');
  assert.equal(workspaceNavigationKey('/app/chat/a?prompt=test#fragment'), workspaceNavigationKey('/app/chat/a'));
  assert.notEqual(workspaceNavigationKey('/app/chat/a'), workspaceNavigationKey('/app/chat/b'));
});
