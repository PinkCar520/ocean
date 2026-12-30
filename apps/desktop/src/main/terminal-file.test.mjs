import assert from 'node:assert/strict'
import {
  mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: 'export * from "./terminal-file";',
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

test('terminal runs a real persistent shell in the workspace', async () => {
  const root = fixture()
  const events = []
  const manager = new mod.TerminalManager((id, event) => events.push({ id, event }))
  try {
    assert.throws(
      () => manager.start({ id: 't0', workspace: root, permissionMode: 'manual' }),
      (err) => err.code === 'CONFIRMATION_REQUIRED')
    manager.start({
      id: 't1', workspace: root, permissionMode: 'auto',
      shell: process.platform === 'win32' ? undefined : '/bin/sh'
    })
    manager.write('t1', process.platform === 'win32'
      ? 'cd src && echo ocean-a7-42\n'
      : 'cd src && pwd && echo ocean-a7-$((40+2))\n')
    const deadline = Date.now() + 10_000
    let output = ''
    while (Date.now() < deadline && !output.includes('ocean-a7-42')) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      output = events.filter((e) => e.event.type === 'data')
        .map((e) => e.event.data).join('')
    }
    assert.match(output, /ocean-a7-42/)
    assert.match(output, /src/)
    manager.kill('t1')
  } finally {
    manager.disposeAll()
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
