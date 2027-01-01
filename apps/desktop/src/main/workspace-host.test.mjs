import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import { build } from 'esbuild'

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: 'export * from "./workspace-host"; export * from "./workspace-host-identity"; export * from "./machine-name";',
    resolveDir: fileURLToPath(new URL('.', import.meta.url))
  },
  format: 'esm',
  platform: 'node',
  bundle: true,
  write: false,
  plugins: [{
    name: 'electron-test',
    setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }))
      builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
        contents: 'export const { app, safeStorage, utilityProcess } = globalThis.workspaceHostTestElectron;'
      }))
    }
  }]
})

const children = []
globalThis.workspaceHostTestElectron = {
  app: { isPackaged: true, getAppPath: () => '/nonexistent' },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'test',
    encryptStringAsync: async (value) => Buffer.from(value, 'utf8').reverse(),
    decryptStringAsync: async (value) => ({
      result: Buffer.from(value).reverse().toString('utf8'),
      shouldReEncrypt: false
    })
  },
  utilityProcess: {
    fork() {
      const child = Object.assign(new EventEmitter(), {
        messages: [],
        kill() { setImmediate(() => child.emit('exit')) },
        postMessage(message) {
          child.messages.push(message)
          if (message && typeof message === 'object' && 'gateway' in message) {
            child.config = message
            child.emit('message', 'online')
          }
        }
      })
      children.push(child)
      setImmediate(() => child.emit('spawn'))
      return child
    }
  }
}
const { WorkspaceHost, workspaceHostIdentity, machineDisplayName } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`
)
delete globalThis.workspaceHostTestElectron

test('switching accounts never claims the legacy ID or another account credential', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ocean-host-'))
  try {
    const legacy = '1f02365c-6a96-4123-a572-5c11d97d7044'
    writeFileSync(join(directory, 'workspace-host.json'), JSON.stringify({ hostId: legacy }))
    const alice = workspaceHostIdentity(directory, 'https://gateway', 'alice')
    const bob = workspaceHostIdentity(directory, 'https://gateway', 'bob')
    assert.notEqual(alice.hostId, legacy)
    assert.notEqual(bob.hostId, legacy)
    assert.notEqual(alice.hostId, bob.hostId)
    assert.notEqual(alice.credentialPath, bob.credentialPath)
    assert.deepEqual(workspaceHostIdentity(directory, 'https://gateway', 'alice'), alice)
    assert.notEqual(workspaceHostIdentity(directory, 'https://other', 'alice').hostId, alice.hostId)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('account switch stops the previous process and switching back uses its encrypted credential', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ocean-host-'))
  const host = new WorkspaceHost('https://gateway', directory, 'host.cjs')
  const previousFetch = globalThis.fetch
  const registrations = []
  const renames = []
  globalThis.fetch = async (url, request) => {
    const accountId = request.headers.Authorization.slice('Bearer '.length)
    if (url.endsWith('/account')) return Response.json({ accountId })
    if (url.endsWith('/name')) {
      renames.push({ accountId, ...JSON.parse(request.body) })
      return Response.json({ success: true, data: {} })
    }
    assert.equal(children.at(-1)?.listenerCount('exit') ?? 0, 0)
    const { hostId } = JSON.parse(request.body)
    const credential = 'ocean_wh_' + (accountId === 'alice' ? 'ab' : 'cd').repeat(32)
    registrations.push({ accountId, hostId, credential })
    return Response.json({ success: true, data: { hostId, credential } })
  }
  const waitOnline = async () => {
    for (let attempt = 0; attempt < 100 && host.status().health !== 'online'; attempt++) {
      await pause(5)
    }
    assert.equal(host.status().health, 'online')
    return { status: host.status(), config: children.at(-1).config }
  }
  try {
    host.login('alice')
    const alice = await waitOnline()
    host.login('bob')
    assert.equal(host.status().info, undefined)
    const bob = await waitOnline()
    assert.notEqual(alice.status.info.hostId, bob.status.info.hostId)
    assert.notEqual(alice.config.credential, bob.config.credential)

    host.login('alice')
    assert.deepEqual(await waitOnline(), alice)
    assert.deepEqual(registrations.map(({ accountId }) => accountId), ['alice', 'bob'])
    // Existing registration: stored name refreshed, no re-register.
    assert.equal(renames.length, 1)
    assert.equal(renames[0].accountId, 'alice')
    assert.equal(renames[0].hostId, alice.status.info.hostId)
    assert.equal(renames[0].name, alice.status.info.name)
    assert.ok(renames[0].name.length > 0)
    const files = readdirSync(directory).filter((name) => name.endsWith('.credential'))
    assert.equal(files.length, 2)
    for (const name of files) {
      assert.equal(readFileSync(join(directory, name), 'utf8').includes('ocean_wh_'), false)
    }
    assert.equal(JSON.stringify(host.status()).includes('credential'), false)
  } finally {
    await host.stop()
    globalThis.fetch = previousFetch
    rmSync(directory, { recursive: true, force: true })
  }
  assert.deepEqual(host.status(), { info: undefined, health: 'signed-out' })
})

test('local chat forwards to the host process and streams events back', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ocean-host-local-'))
  const host = new WorkspaceHost('https://gateway', directory, 'host.cjs')
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, request) => {
    if (url.endsWith('/account')) return Response.json({ accountId: 'alice' })
    const { hostId } = JSON.parse(request.body)
    return Response.json({
      success: true,
      data: { hostId, credential: 'ocean_wh_' + 'ab'.repeat(32) }
    })
  }
  try {
    assert.throws(
      () => host.localChat({ requestId: 'early', prompt: 'hi' }, () => {}),
      /not running/
    )
    assert.throws(() => host.localStatus(), /not running/)
    assert.throws(() => host.localMemorySensitiveTopics(true), /not running/)

    host.login('alice')
    for (let attempt = 0; attempt < 100 && host.status().health !== 'online'; attempt++) {
      await pause(5)
    }
    assert.equal(host.status().health, 'online')
    const child = children.at(-1)

    const events = []
    const chat = host.localChat(
      { requestId: 'r1', prompt: 'hi', history: [{ role: 'user', content: 'earlier' }] },
      (event) => events.push(event)
    )
    assert.deepEqual(child.messages.at(-1), {
      type: 'local-chat',
      requestId: 'r1',
      prompt: 'hi',
      history: [{ role: 'user', content: 'earlier' }]
    })
    assert.throws(
      () => host.localChat({ requestId: 'r1', prompt: 'again' }, () => {}),
      /already in progress/
    )
    child.emit('message', {
      type: 'local-chat-event',
      requestId: 'r1',
      event: { type: 'text', delta: 'he' }
    })
    child.emit('message', {
      type: 'local-chat-event',
      requestId: 'other',
      event: { type: 'text', delta: 'ignored' }
    })
    child.emit('message', {
      type: 'local-chat-event',
      requestId: 'r1',
      event: {
        type: 'completed',
        text: 'hello',
        model: { id: 'm', provider: 'deepseek' },
        priceTier: 'offPeak'
      }
    })
    await chat
    assert.deepEqual(events.map((event) => event.type), ['text', 'completed'])

    const statusPromise = host.localStatus()
    const statusRequest = child.messages.at(-1)
    assert.equal(statusRequest.type, 'local-status')
    child.emit('message', {
      type: 'local-status-result',
      requestId: statusRequest.requestId,
      status: {
        model: { id: 'm', provider: 'deepseek' },
        priceTier: 'offPeak',
        classifier: { wired: true, triggered: false }
      }
    })
    assert.deepEqual(await statusPromise, {
      model: { id: 'm', provider: 'deepseek' },
      priceTier: 'offPeak',
      classifier: { wired: true, triggered: false }
    })

    const skillsPromise = host.localSkills('/tmp/repo', ['/tmp/extra'])
    const skillsRequest = child.messages.at(-1)
    assert.equal(skillsRequest.type, 'local-skills')
    assert.equal(skillsRequest.workspace, '/tmp/repo')
    assert.deepEqual(skillsRequest.additionalDirectories, ['/tmp/extra'])
    child.emit('message', {
      type: 'local-skills-result',
      requestId: skillsRequest.requestId,
      result: [{ name: 'review', description: 'Review code', source: 'project' }]
    })
    assert.deepEqual(await skillsPromise, [
      { name: 'review', description: 'Review code', source: 'project' }
    ])

    // Memory sensitive-topic switch: read and write round-trip, and a
    // host-side failure rejects instead of resolving a guessed value.
    const memoryRead = host.localMemorySensitiveTopics()
    const memoryReadRequest = child.messages.at(-1)
    assert.equal(memoryReadRequest.type, 'local-memory-sensitive-topics')
    assert.equal('enabled' in memoryReadRequest, false)
    child.emit('message', {
      type: 'local-memory-sensitive-topics-result',
      requestId: memoryReadRequest.requestId,
      result: { enabled: false }
    })
    assert.deepEqual(await memoryRead, { enabled: false })

    const memoryWrite = host.localMemorySensitiveTopics(true)
    const memoryWriteRequest = child.messages.at(-1)
    assert.equal(memoryWriteRequest.type, 'local-memory-sensitive-topics')
    assert.equal(memoryWriteRequest.enabled, true)
    child.emit('message', {
      type: 'local-memory-sensitive-topics-result',
      requestId: memoryWriteRequest.requestId,
      error: 'Memory settings are managed; the local switch is read-only.'
    })
    await assert.rejects(memoryWrite, /managed/)

    const cancelled = []
    const cancelChat = host.localChat(
      { requestId: 'r2', prompt: 'stop me' },
      (event) => cancelled.push(event)
    )
    host.cancelLocalChat('r2')
    assert.deepEqual(child.messages.at(-1), { type: 'local-chat-cancel', requestId: 'r2' })
    child.emit('message', {
      type: 'local-chat-event',
      requestId: 'r2',
      event: { type: 'error', message: 'aborted' }
    })
    await cancelChat
    assert.deepEqual(cancelled, [{ type: 'error', message: 'aborted' }])

    // A host exit settles in-flight chats with an error instead of hanging.
    const orphaned = []
    const orphanChat = host.localChat(
      { requestId: 'r3', prompt: 'anyone there' },
      (event) => orphaned.push(event)
    )
    child.emit('exit')
    await orphanChat
    assert.equal(orphaned.length, 1)
    assert.equal(orphaned[0].type, 'error')
    assert.match(orphaned[0].message, /exited/)
  } finally {
    await host.stop()
    globalThis.fetch = previousFetch
    rmSync(directory, { recursive: true, force: true })
  }
})

test('local approval asks forward to the chat listener and answers return to the host', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ocean-host-approval-'))
  const host = new WorkspaceHost('https://gateway', directory, 'host.cjs')
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, request) => {
    if (url.endsWith('/account')) return Response.json({ accountId: 'alice' })
    const { hostId } = JSON.parse(request.body)
    return Response.json({
      success: true,
      data: { hostId, credential: 'ocean_wh_' + 'ab'.repeat(32) }
    })
  }
  try {
    assert.equal(host.respondLocalApproval('r1', 'a1', true), false)
    assert.throws(() => host.localBranch('/tmp/repo'), /not running/)

    host.login('alice')
    for (let attempt = 0; attempt < 100 && host.status().health !== 'online'; attempt++) {
      await pause(5)
    }
    assert.equal(host.status().health, 'online')
    const child = children.at(-1)

    const events = []
    const chat = host.localChat(
      { requestId: 'r1', prompt: 'edit it', workspace: '/tmp/repo', permissionMode: 'manual' },
      (event) => events.push(event)
    )
    assert.deepEqual(child.messages.at(-1), {
      type: 'local-chat',
      requestId: 'r1',
      prompt: 'edit it',
      workspace: '/tmp/repo',
      permissionMode: 'manual'
    })
    child.emit('message', {
      type: 'local-approval-request',
      requestId: 'r1',
      approvalId: 'a1',
      toolName: 'file_write',
      input: { path: 'a.txt', content: 'x' },
      classifierNotice: 'timeout'
    })
    assert.deepEqual(events, [{
      type: 'approval-request',
      approvalId: 'a1',
      toolName: 'file_write',
      input: { path: 'a.txt', content: 'x' },
      classifierNotice: 'timeout'
    }])
    assert.equal(host.respondLocalApproval('r1', 'a1', true), true)
    assert.deepEqual(child.messages.at(-1), {
      type: 'local-approval-response',
      requestId: 'r1',
      approvalId: 'a1',
      approved: true
    })
    // An approval ask for an unknown run is denied, never left hanging.
    child.emit('message', {
      type: 'local-approval-request',
      requestId: 'gone',
      approvalId: 'a2',
      toolName: 'bash',
      input: { command: 'ls' }
    })
    assert.deepEqual(child.messages.at(-1), {
      type: 'local-approval-response',
      requestId: 'gone',
      approvalId: 'a2',
      approved: false
    })
    child.emit('message', {
      type: 'local-chat-event',
      requestId: 'r1',
      event: {
        type: 'completed',
        text: 'done',
        model: { id: 'm', provider: 'deepseek' },
        priceTier: 'offPeak'
      }
    })
    await chat

    const branchPromise = host.localBranch('/tmp/repo')
    const branchRequest = child.messages.at(-1)
    assert.equal(branchRequest.type, 'local-branch')
    assert.equal(branchRequest.workspacePath, '/tmp/repo')
    child.emit('message', {
      type: 'local-branch-result',
      requestId: branchRequest.requestId,
      result: { status: 'branch', branch: 'feat/x', verified: true }
    })
    assert.deepEqual(await branchPromise, {
      status: 'branch',
      branch: 'feat/x',
      verified: true
    })

    // Branch list / session lookup / commit-first removal
    // round-trip on the same pending-request channel.
    const gitPromise = host.listLocalBranches('/tmp/repo')
    let request = child.messages.at(-1)
    assert.equal(request.type, 'local-branches')
    assert.equal(request.workspacePath, '/tmp/repo')
    child.emit('message', {
      type: 'local-branches-result',
      requestId: request.requestId,
      result: { git: true, current: 'main', branches: ['main', 'feat/x'] }
    })
    assert.deepEqual(await gitPromise, {
      git: true, current: 'main', branches: ['main', 'feat/x']
    })

    const switchPromise = host.switchLocalBranch('/tmp/repo', 'feat/x')
    request = child.messages.at(-1)
    assert.equal(request.type, 'local-branch-switch')
    assert.equal(request.workspacePath, '/tmp/repo')
    assert.equal(request.branch, 'feat/x')
    child.emit('message', {
      type: 'local-branch-switch-result',
      requestId: request.requestId,
      result: { branch: 'feat/x', switched: true }
    })
    assert.deepEqual(await switchPromise, { branch: 'feat/x', switched: true })

    const dirtyPromise = host.switchLocalBranch('/tmp/repo', 'main')
    request = child.messages.at(-1)
    child.emit('message', {
      type: 'local-branch-switch-result',
      requestId: request.requestId,
      error: 'Cannot switch to branch main: uncommitted changes.'
    })
    await assert.rejects(dirtyPromise, /uncommitted changes/)

    const sessionPromise = host.localSessionWorktree('/tmp/repo', 's1')
    request = child.messages.at(-1)
    assert.equal(request.type, 'local-session-worktree')
    assert.equal(request.sessionId, 's1')
    child.emit('message', {
      type: 'local-session-worktree-result',
      requestId: request.requestId,
      result: null
    })
    assert.equal(await sessionPromise, null)

    const removePromise = host.removeLocalWorktree('/tmp/repo', 'session-x', true)
    request = child.messages.at(-1)
    assert.equal(request.type, 'local-worktree-remove')
    assert.equal(request.commitFirst, true)
    child.emit('message', {
      type: 'local-worktree-remove-result',
      requestId: request.requestId,
      error: 'Committing worktree changes failed: empty ident'
    })
    await assert.rejects(removePromise, /Committing worktree changes failed/)
  } finally {
    await host.stop()
    globalThis.fetch = previousFetch
    rmSync(directory, { recursive: true, force: true })
  }
})

test('machine display name is the system friendly name verbatim, never guessed', async () => {
  const calls = []
  const mac = await machineDisplayName('darwin', async (command, args) => {
    calls.push([command, args])
    return "John's MacBook Air\n"
  }, () => 'Johns-MacBook-Air.local')
  assert.equal(mac, "John's MacBook Air")
  assert.deepEqual(calls, [['/usr/sbin/scutil', ['--get', 'ComputerName']]])

  // Friendly source unavailable: hostname verbatim, no hyphen/apostrophe
  // guessing and no .local stripping.
  const fallback = await machineDisplayName('darwin',
    async () => { throw new Error('scutil failed') },
    () => 'Johns-MacBook-Air.local')
  assert.equal(fallback, 'Johns-MacBook-Air.local')

  const linux = await machineDisplayName('linux',
    async () => 'Studio Workstation\n', () => 'studio-ws')
  assert.equal(linux, 'Studio Workstation')
  const linuxEmpty = await machineDisplayName('linux',
    async () => '\n', () => 'studio-ws')
  assert.equal(linuxEmpty, 'studio-ws')

  const windows = await machineDisplayName('win32',
    async () => { throw new Error('must not run') }, () => 'DESKTOP-ABC123')
  assert.equal(windows, 'DESKTOP-ABC123')
})

test('session scan and history issued while the host starts wait for ready', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ocean-host-starting-'))
  const host = new WorkspaceHost('https://gateway', directory, 'host.cjs')
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, request) => {
    if (url.endsWith('/account')) return Response.json({ accountId: 'alice' })
    const { hostId } = JSON.parse(request.body)
    return Response.json({
      success: true,
      data: { hostId, credential: 'ocean_wh_' + 'ab'.repeat(32) }
    })
  }
  try {
    // Signed out rejects at once instead of waiting.
    await assert.rejects(host.listLocalSessions(), /not running/)

    host.login('alice')
    // Issued during startup: must wait, not fail "still starting".
    const scan = host.listLocalSessions()
    const history = host.localHistory('s-local')
    let child
    for (let attempt = 0; attempt < 100; attempt++) {
      child = children.at(-1)
      if (child?.messages.some((m) => m.type === 'local-sessions')
          && child.messages.some((m) => m.type === 'local-history')) break
      await pause(5)
    }
    const scanRequest = child.messages.find((m) => m.type === 'local-sessions')
    const historyRequest = child.messages.find((m) => m.type === 'local-history')
    assert.equal(scanRequest.action, 'list')
    assert.equal(historyRequest.sessionId, 's-local')
    child.emit('message', {
      type: 'local-sessions-result',
      requestId: scanRequest.requestId,
      result: { sessions: [{ id: 's-local' }], unreadableCount: 0 }
    })
    child.emit('message', {
      type: 'local-history-result',
      requestId: historyRequest.requestId,
      result: { turns: [], exists: true }
    })
    assert.deepEqual(await scan, {
      sessions: [{ id: 's-local' }], unreadableCount: 0
    })
    assert.deepEqual(await history, { turns: [], exists: true })
  } finally {
    await host.stop()
    globalThis.fetch = previousFetch
    rmSync(directory, { recursive: true, force: true })
  }
})
