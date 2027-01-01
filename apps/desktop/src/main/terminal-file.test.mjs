import assert from 'node:assert/strict'
import {
  mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: 'export * from "./terminal-file"; export * from "./terminal-pty";',
    resolveDir: fileURLToPath(new URL('.', import.meta.url))
  },
  format: 'esm',
  platform: 'node',
  bundle: true,
  write: false
})
const mod = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`
)

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ocean-a7-'))
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src/a.txt'), 'hello\n')
  writeFileSync(join(root, 'bin.dat'), Buffer.from([0, 1, 2]))
  return root
}

test('file tree/read stay inside the workspace', () => {
  const root = fixture()
  try {
    const listing = mod.listWorkspaceDir(root, '')
    assert.deepEqual(listing.entries.map((e) => e.name), ['src', 'bin.dat'])
    assert.equal(mod.readWorkspaceFile(root, 'src/a.txt').content, 'hello\n')
    assert.equal(mod.readWorkspaceFile(root, 'bin.dat').binary, true)
    for (const bad of ['../outside', 'src/../../outside', '/etc/passwd']) {
      assert.throws(() => mod.readWorkspaceFile(root, bad),
        (err) => ['PATH_OUTSIDE_WORKSPACE', 'INVALID_PATH'].includes(err.code))
    }
    const outside = mkdtempSync(join(tmpdir(), 'ocean-a7-out-'))
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(join(outside, 'secret.txt'), join(root, 'link.txt'))
    assert.throws(() => mod.readWorkspaceFile(root, 'link.txt'),
      (err) => err.code === 'PATH_OUTSIDE_WORKSPACE')
    rmSync(outside, { recursive: true, force: true })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('save enforces manual confirmation and mtime conflict', () => {
  const root = fixture()
  try {
    assert.throws(
      () => mod.writeWorkspaceFile(root, 'src/a.txt', 'x', { permissionMode: 'manual' }),
      (err) => err.code === 'CONFIRMATION_REQUIRED')
    const before = mod.readWorkspaceFile(root, 'src/a.txt')
    const saved = mod.writeWorkspaceFile(root, 'src/a.txt', 'edited\n', {
      permissionMode: 'manual', confirmed: true, expectedMtimeMs: before.mtimeMs
    })
    assert.equal(readFileSync(join(root, 'src/a.txt'), 'utf8'), 'edited\n')
    assert.throws(
      () => mod.writeWorkspaceFile(root, 'src/a.txt', 'stale', {
        permissionMode: 'auto', expectedMtimeMs: before.mtimeMs - 10_000
      }),
      (err) => err.code === 'FILE_CHANGED')
    assert.ok(saved.mtimeMs >= before.mtimeMs)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function fakePtyFactory(spawned) {
  return (options) => {
    const pty = {
      pid: 4242 + spawned.length,
      options,
      written: [],
      resizes: [],
      killed: [],
      dataListener: null,
      exitListener: null,
      write(data) { this.written.push(data) },
      resize(cols, rows) { this.resizes.push([cols, rows]) },
      kill(signal) { this.killed.push(signal ?? 'SIGHUP') },
      onData(listener) { this.dataListener = listener; return { dispose() {} } },
      onExit(listener) { this.exitListener = listener; return { dispose() {} } },
      emitData(data) { this.dataListener?.(data) },
      emitExit(exitCode, signal) { this.exitListener?.({ exitCode, signal }) }
    }
    spawned.push(pty)
    return pty
  }
}

test('terminal start is idempotent per id and reattaches with buffer', async () => {
  const root = fixture()
  const events = []
  const spawned = []
  const manager = new mod.TerminalManager(
    (id, event) => events.push({ id, event }), fakePtyFactory(spawned))
  try {
    const first = await manager.start({
      id: 't1', workspace: root, cols: 100, rows: 30, shell: '/bin/sh'
    })
    assert.equal(first.cwd, root)
    assert.equal(spawned.length, 1)
    assert.equal(spawned[0].options.cols, 100)
    assert.equal(spawned[0].options.env.TERM, 'xterm-256color')
    spawned[0].emitData('prompt $ ')
    // StrictMode remount / renderer reload: same id, same workspace
    // reattaches the same shell instead of spawning or killing it.
    const again = await manager.start({
      id: 't1', workspace: root, cols: 120, rows: 40, shell: '/bin/sh'
    })
    assert.equal(spawned.length, 1)
    assert.equal(again.buffer, 'prompt $ ')
    assert.equal(again.generation, first.generation)
    assert.deepEqual(spawned[0].resizes, [[120, 40]])
    manager.write('t1', 'echo hi\r')
    manager.interrupt('t1')
    assert.deepEqual(spawned[0].written, ['echo hi\r', '\x03'])
    manager.resize('t1', 90, 25)
    assert.deepEqual(spawned[0].resizes.at(-1), [90, 25])
    const snapshot = manager.snapshot('t1')
    assert.equal(snapshot.status, 'running')
    assert.equal(snapshot.buffer, 'prompt $ ')
    assert.equal(snapshot.cols, 90)
  } finally {
    manager.disposeAll()
    rmSync(root, { recursive: true, force: true })
  }
})

test('terminal exit, restart replacement and kill-forget semantics', async () => {
  const root = fixture()
  const events = []
  const spawned = []
  const manager = new mod.TerminalManager(
    (id, event) => events.push({ id, event }), fakePtyFactory(spawned))
  try {
    await manager.start({ id: 't1', workspace: root, shell: '/bin/sh' })
    spawned[0].emitData('bye\r\n')
    spawned[0].emitExit(3, undefined)
    const exit = events.find((e) => e.event.type === 'exit')
    assert.equal(exit.event.exitCode, 3)
    assert.equal(manager.snapshot('t1').status, 'exited')
    assert.equal(manager.size, 0)
    assert.throws(() => manager.write('t1', 'x'),
      (err) => err.code === 'TERMINAL_NOT_FOUND')
    // Starting an exited id replaces it with a fresh shell and a
    // new generation, so late events from the old shell are droppable.
    const restarted = await manager.start({
      id: 't1', workspace: root, shell: '/bin/sh'
    })
    assert.equal(spawned.length, 2)
    assert.ok(restarted.generation > exit.event.generation)
    // Kill forgets the session: snapshot is gone, reopening is fresh.
    manager.kill('t1')
    assert.deepEqual(spawned[1].killed, ['SIGHUP'])
    assert.equal(manager.snapshot('t1'), null)
    spawned[1].emitExit(0, 1)
    const killExit = events.filter((e) => e.event.type === 'exit').at(-1)
    assert.equal(killExit.event.signal, 'SIGHUP')
    await manager.start({ id: 't1', workspace: root, shell: '/bin/sh' })
    assert.equal(spawned.length, 3)
  } finally {
    manager.disposeAll()
    rmSync(root, { recursive: true, force: true })
  }
})

test('terminal workspace change replaces the shell; limits are explicit', async () => {
  const root = fixture()
  const other = fixture()
  const spawned = []
  const manager = new mod.TerminalManager(() => {}, fakePtyFactory(spawned))
  try {
    await manager.start({ id: 't1', workspace: root, shell: '/bin/sh' })
    const moved = manager.start({ id: 't1', workspace: other, shell: '/bin/sh' })
    // Replacement waits for the old shell to die before respawning.
    spawned[0].emitExit(0, 1)
    assert.equal((await moved).cwd, other)
    assert.equal(spawned.length, 2)
    for (let i = 0; i < mod.MAX_TERMINALS - 1; i += 1) {
      await manager.start({ id: `extra-${i}`, workspace: root, shell: '/bin/sh' })
    }
    await assert.rejects(
      manager.start({ id: 'one-too-many', workspace: root, shell: '/bin/sh' }),
      (err) => err.code === 'TOO_MANY_TERMINALS')
    await assert.rejects(
      manager.start({ id: 'bad', workspace: join(root, 'nope'), shell: '/bin/sh' }),
      (err) => err.code === 'WORKSPACE_NOT_FOUND' || err.code === 'PATH_NOT_FOUND')
  } finally {
    manager.disposeAll()
    rmSync(root, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})

test('terminal without a PTY backend fails explicitly, not silently', async () => {
  const root = fixture()
  try {
    const manager = new mod.TerminalManager(() => {})
    await assert.rejects(
      manager.start({ id: 't1', workspace: root }),
      (err) => err.code === 'PTY_UNAVAILABLE')
    const broken = new mod.TerminalManager(() => {}, () => {
      throw new Error('posix_spawnp failed')
    })
    await assert.rejects(
      broken.start({ id: 't1', workspace: root, shell: '/bin/sh' }),
      (err) => err.code === 'PTY_SPAWN_FAILED'
        && err.message.includes('posix_spawnp failed'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('default shell is a login shell; Windows prefers PowerShell', () => {
  assert.deepEqual(
    mod.defaultShell('darwin', { SHELL: '/bin/zsh' }),
    { command: '/bin/zsh', args: ['-l'] })
  assert.deepEqual(
    mod.defaultShell('linux', { SHELL: '/usr/bin/fish' }),
    { command: '/usr/bin/fish', args: ['-l'] })
  assert.deepEqual(
    mod.defaultShell('linux', {}),
    { command: '/bin/bash', args: ['-l'] })
  assert.deepEqual(
    mod.defaultShell('win32', { COMSPEC: 'C:\\Windows\\cmd.exe', PATH: '' }),
    { command: 'C:\\Windows\\cmd.exe', args: [] })
})

test('spawn-helper executable bit is restored on macOS', () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-pty-'))
  try {
    const dir = join(root, 'prebuilds', 'darwin-arm64')
    mkdirSync(dir, { recursive: true })
    const helper = join(dir, 'spawn-helper')
    writeFileSync(helper, '#!/bin/sh\n', { mode: 0o644 })
    mod.ensureSpawnHelperExecutable('darwin', 'arm64', [root])
    assert.ok(statSync(helper).mode & 0o111)
    // Non-macOS is a no-op and never throws on missing paths.
    mod.ensureSpawnHelperExecutable('linux', 'x64', [join(root, 'nope')])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('terminal env strips app secrets', () => {
  const env = mod.terminalEnv({
    PATH: '/bin', MY_API_KEY: 'x', OCEAN_FOO: 'y', HOME: '/home/u'
  })
  assert.equal(env.PATH, '/bin')
  assert.equal(env.HOME, '/home/u')
  assert.equal(env.MY_API_KEY, undefined)
  assert.equal(env.OCEAN_FOO, undefined)
})

test('create-only write makes parents, never clobbers, rejects symlinks', () => {
  const root = fixture()
  const outside = mkdtempSync(join(tmpdir(), 'ocean-a7-out-'))
  try {
    const created = mod.writeWorkspaceFile(
      root, '.ocean/launch.json', '{}\n',
      { permissionMode: 'auto', create: true })
    assert.equal(created.path, '.ocean/launch.json')
    assert.equal(
      readFileSync(join(root, '.ocean/launch.json'), 'utf8'), '{}\n')
    assert.throws(
      () => mod.writeWorkspaceFile(
        root, '.ocean/launch.json', '{"x":1}',
        { permissionMode: 'auto', create: true }),
      (err) => err.code === 'FILE_EXISTS')
    assert.equal(
      readFileSync(join(root, '.ocean/launch.json'), 'utf8'), '{}\n')
    symlinkSync(outside, join(root, 'escape'))
    assert.throws(
      () => mod.writeWorkspaceFile(
        root, 'escape/evil.txt', 'x',
        { permissionMode: 'auto', create: true }),
      (err) => err.code === 'PATH_OUTSIDE_WORKSPACE')
    assert.throws(
      () => mod.writeWorkspaceFile(
        root, '../evil.txt', 'x',
        { permissionMode: 'auto', create: true }),
      (err) => err.code === 'INVALID_PATH')
    assert.throws(
      () => mod.writeWorkspaceFile(
        root, '.ocean/other.json', '{}',
        { permissionMode: 'manual', create: true }),
      (err) => err.code === 'CONFIRMATION_REQUIRED')
    // Protected paths match the file-tool/shell rule; only the root
    // launch configuration is exempt (docs/specs/permissions-and-approval.md).
    for (const bad of ['.ocean/settings.json', '.git/config',
      'sub/.ocean/launch.json']) {
      assert.throws(
        () => mod.writeWorkspaceFile(
          root, bad, '{}', { permissionMode: 'auto', create: true }),
        (err) => err.code === 'PROTECTED_PATH', bad)
    }
    assert.equal(mod.isProtectedWorkspaceWritePath('.ocean/launch.json'), false)
    // A symlink into the protected tree denies by its real relative
    // path; a symlink to the root launch file stays writable.
    mkdirSync(join(root, '.ocean'), { recursive: true })
    writeFileSync(join(root, '.ocean/settings.json'), '{}\n')
    symlinkSync(join(root, '.ocean/settings.json'), join(root, 'link.json'))
    assert.throws(
      () => mod.writeWorkspaceFile(
        root, 'link.json', '{"evil":true}', { permissionMode: 'auto' }),
      (err) => err.code === 'PROTECTED_PATH')
    assert.equal(
      readFileSync(join(root, '.ocean/settings.json'), 'utf8'), '{}\n')
    symlinkSync(join(root, '.ocean'), join(root, 'ocean-link'))
    assert.throws(
      () => mod.writeWorkspaceFile(
        root, 'ocean-link/settings.json', '{"evil":true}',
        { permissionMode: 'auto' }),
      (err) => err.code === 'PROTECTED_PATH')
    symlinkSync(join(root, '.ocean/launch.json'), join(root, 'launch-link.json'))
    mod.writeWorkspaceFile(
      root, 'launch-link.json', '{"port":3000}\n',
      { permissionMode: 'auto' })
    assert.equal(
      readFileSync(join(root, '.ocean/launch.json'), 'utf8'),
      '{"port":3000}\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('listing hides system files, keeps dot files, sorts dirs first', () => {
  const root = fixture()
  try {
    writeFileSync(join(root, '.DS_Store'), 'junk')
    writeFileSync(join(root, 'Thumbs.db'), 'junk')
    writeFileSync(join(root, '._a.txt'), 'junk')
    writeFileSync(join(root, '.gitignore'), 'node_modules\n')
    mkdirSync(join(root, '.git'))
    mkdirSync(join(root, 'App.xcodeproj'))
    writeFileSync(join(root, 'file10.txt'), 'x')
    writeFileSync(join(root, 'file2.txt'), 'x')
    const names = mod.listWorkspaceDir(root, '').entries.map((e) => e.name)
    assert.deepEqual(names, [
      'App.xcodeproj', 'src', '.gitignore', 'bin.dat', 'file2.txt', 'file10.txt'
    ])
    assert.equal(mod.isSystemWorkspaceEntryName('.DS_Store'), true)
    assert.equal(mod.isSystemWorkspaceEntryName('.gitignore'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('image read returns a preview data URL, text read does not', () => {
  const root = fixture()
  try {
    // 1x1 transparent PNG
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      'base64')
    writeFileSync(join(root, 'logo.png'), png)
    const image = mod.readWorkspaceFile(root, 'logo.png')
    assert.equal(image.binary, true)
    assert.equal(image.mediaType, 'image/png')
    assert.ok(image.dataUrl.startsWith('data:image/png;base64,'))
    assert.equal(image.truncated, false)
    const text = mod.readWorkspaceFile(root, 'src/a.txt')
    assert.equal(text.dataUrl, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('file search traverses fully with gitignore and common-dir ignores', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-search-'))
  try {
    // One directory past the 500-entry tree listing cap: the match
    // sits beyond it and must still be found.
    mkdirSync(join(root, 'many'))
    for (let i = 0; i < 620; i += 1) {
      writeFileSync(join(root, 'many', `f${String(i).padStart(4, '0')}.txt`), 'x')
    }
    writeFileSync(join(root, 'many', 'zz-needle.txt'), 'x')
    // node_modules would eat any directory quota; it is skipped.
    mkdirSync(join(root, 'node_modules/pkg'), { recursive: true })
    writeFileSync(join(root, 'node_modules/pkg/needle.txt'), 'x')
    mkdirSync(join(root, 'src/generated'), { recursive: true })
    writeFileSync(join(root, 'src/generated/needle.txt'), 'x')
    writeFileSync(join(root, 'src/needle.ts'), 'x')
    writeFileSync(join(root, '.gitignore'), 'generated/\n*.log\n!keep.log\n')
    writeFileSync(join(root, 'keep.log'), 'x')
    writeFileSync(join(root, 'drop.log'), 'x')
    mkdirSync(join(root, 'pkg'), { recursive: true })
    writeFileSync(join(root, 'pkg/.gitignore'), 'local-needle.txt\n')
    writeFileSync(join(root, 'pkg/local-needle.txt'), 'x')
    writeFileSync(join(root, 'pkg/needle.txt'), 'x')

    const result = await mod.searchWorkspaceFiles(root, {
      query: 'needle', respectIgnore: true, showDotFiles: true
    })
    const paths = result.entries.map((e) => e.path)
    assert.ok(paths.includes('many/zz-needle.txt'), paths.join(','))
    assert.ok(paths.includes('src/needle.ts'))
    assert.ok(paths.includes('pkg/needle.txt'))
    assert.ok(!paths.some((path) => path.includes('node_modules')))
    assert.ok(!paths.some((path) => path.includes('generated')))
    assert.ok(!paths.includes('pkg/local-needle.txt'))
    assert.equal(result.truncated, false)

    const logs = await mod.searchWorkspaceFiles(root, {
      query: '.log', respectIgnore: true, showDotFiles: true
    })
    assert.deepEqual(
      logs.entries.filter((e) => e.kind === 'file').map((e) => e.path),
      ['keep.log'])

    // Ignore off: full traversal finds the ignored copies too.
    const all = await mod.searchWorkspaceFiles(root, {
      query: 'needle', respectIgnore: false, showDotFiles: true
    })
    const allPaths = all.entries.map((e) => e.path)
    assert.ok(allPaths.includes('node_modules/pkg/needle.txt'))
    assert.ok(allPaths.includes('src/generated/needle.txt'))
    assert.ok(allPaths.includes('pkg/local-needle.txt'))

    // Cancellation stops the walk with a stated error.
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(
      mod.searchWorkspaceFiles(root, {
        query: 'needle', respectIgnore: true, showDotFiles: true
      }, controller.signal),
      (err) => err.code === 'SEARCH_CANCELLED')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
