import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: 'export * from "./git-changes";',
    resolveDir: fileURLToPath(new URL('.', import.meta.url))
  },
  format: 'esm',
  platform: 'node',
  bundle: true,
  external: ['electron'],
  write: false
})
const mod = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`
)

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'ocean-changes-'))
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  writeFileSync(join(root, 'a.ts'), 'one\n')
  writeFileSync(join(root, 'b.ts'), 'bee\n')
  writeFileSync(join(root, '.gitignore'), 'ignored.log\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-m', 'init')
  return root
}

test('working tree groups staged/unstaged/untracked, ignores gitignored', async () => {
  const root = makeRepo()
  try {
    writeFileSync(join(root, 'a.ts'), 'one\nstaged\n')
    git(root, 'add', 'a.ts')
    writeFileSync(join(root, 'a.ts'), 'one\nstaged\nunstaged\n')
    writeFileSync(join(root, 'b.ts'), 'bee\nshell edit\n')
    writeFileSync(join(root, 'new.md'), 'hello\n')
    writeFileSync(join(root, 'ignored.log'), 'nope\n')
    const snap = await mod.localGitChanges(root, 'working-tree')
    assert.equal(snap.git, true)
    assert.equal(snap.branch, 'main')
    const byKey = new Map(snap.files.map((f) => [`${f.group}:${f.path}`, f]))
    assert.ok(byKey.has('staged:a.ts'))
    assert.ok(byKey.has('unstaged:a.ts'))
    assert.ok(byKey.has('unstaged:b.ts'))
    assert.ok(byKey.has('untracked:new.md'))
    assert.ok(!snap.files.some((f) => f.path === 'ignored.log'))
    assert.ok(byKey.get('untracked:new.md').hunks.length > 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('branch scope includes committed and uncommitted', async () => {
  const root = makeRepo()
  try {
    git(root, 'checkout', '-b', 'feature')
    writeFileSync(join(root, 'a.ts'), 'one\ncommitted\n')
    git(root, 'commit', '-am', 'feature work')
    writeFileSync(join(root, 'b.ts'), 'bee\nuncommitted\n')
    writeFileSync(join(root, 'fresh.md'), 'fresh\n')
    const snap = await mod.localGitChanges(root, 'branch')
    assert.equal(snap.defaultBranch, 'main')
    const paths = snap.files.map((f) => f.path)
    assert.ok(paths.includes('a.ts'))
    assert.ok(paths.includes('b.ts'))
    assert.ok(paths.includes('fresh.md'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('revert unstaged, staged and untracked touches only that file', async () => {
  const root = makeRepo()
  try {
    writeFileSync(join(root, 'a.ts'), 'one\nstaged\n')
    git(root, 'add', 'a.ts')
    writeFileSync(join(root, 'b.ts'), 'bee\nunstaged\n')
    writeFileSync(join(root, 'new.md'), 'hello\n')
    await mod.revertLocalGitChange({
      workspace: root, path: 'b.ts', group: 'unstaged',
      permissionMode: 'auto', confirmed: true
    })
    let snap = await mod.localGitChanges(root, 'working-tree')
    assert.ok(!snap.files.some((f) => f.path === 'b.ts'))
    assert.ok(snap.files.some((f) => f.path === 'a.ts'))
    await mod.revertLocalGitChange({
      workspace: root, path: 'new.md', group: 'untracked',
      permissionMode: 'auto', confirmed: true
    })
    assert.equal(existsSync(join(root, 'new.md')), false)
    await mod.revertLocalGitChange({
      workspace: root, path: 'a.ts', group: 'staged',
      permissionMode: 'auto', confirmed: true
    })
    snap = await mod.localGitChanges(root, 'working-tree')
    assert.deepEqual(snap.files, [])
    await assert.rejects(
      mod.revertLocalGitChange({
        workspace: root, path: 'a.ts', group: 'unstaged',
        permissionMode: 'auto', confirmed: true
      }),
      /no longer exists/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('non-git folder and rename/binary presentation data', async () => {
  const plain = mkdtempSync(join(tmpdir(), 'ocean-plain-'))
  const root = makeRepo()
  try {
    const snap = await mod.localGitChanges(plain, 'working-tree')
    assert.equal(snap.git, false)
    assert.equal(snap.reason, 'not-git')
    git(root, 'mv', 'a.ts', 'renamed.ts')
    writeFileSync(join(root, 'bin.dat'), Buffer.from([0, 1, 2, 0, 3]))
    const snap2 = await mod.localGitChanges(root, 'working-tree')
    const renamed = snap2.files.find((f) => f.path === 'renamed.ts')
    assert.equal(renamed.status, 'renamed')
    assert.equal(renamed.previousPath, 'a.ts')
    const bin = snap2.files.find((f) => f.path === 'bin.dat')
    assert.equal(bin.binary, true)
    assert.ok(bin.sizeBytes > 0)
  } finally {
    rmSync(plain, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})

test('merge conflict is grouped conflicted', async () => {
  const root = makeRepo()
  try {
    git(root, 'checkout', '-b', 'side')
    writeFileSync(join(root, 'a.ts'), 'side\n')
    git(root, 'commit', '-am', 'side')
    git(root, 'checkout', 'main')
    writeFileSync(join(root, 'a.ts'), 'main\n')
    git(root, 'commit', '-am', 'main change')
    assert.throws(() => git(root, 'merge', 'side'))
    const snap = await mod.localGitChanges(root, 'working-tree')
    const conflicts = snap.files.filter((f) => f.path === 'a.ts')
    assert.equal(conflicts.length, 1)
    assert.equal(conflicts[0].group, 'conflicted')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('subdirectory binding scopes paths; bogus previousPath cannot revert a second file', async () => {
  const root = makeRepo()
  try {
    mkdirSync(join(root, 'sub'), { recursive: true })
    writeFileSync(join(root, 'sub/inner.ts'), 'inner\n')
    writeFileSync(join(root, 'outside.ts'), 'outside\n')
    git(root, 'add', '-A'); git(root, 'commit', '-m', 'add sub')
    writeFileSync(join(root, 'sub/inner.ts'), 'inner changed\n')
    writeFileSync(join(root, 'outside.ts'), 'outside changed\n')
    writeFileSync(join(root, 'sub/fresh.ts'), 'fresh\n')
    const snap = await mod.localGitChanges(join(root, 'sub'), 'working-tree')
    assert.deepEqual(snap.files.map((f) => f.path).sort(),
      ['fresh.ts', 'inner.ts'])
    const fresh = snap.files.find((f) => f.path === 'fresh.ts')
    assert.ok(fresh.hunks.length > 0)
    // Bogus rename source must not drag outside.ts into the revert.
    git(root, 'add', 'sub/inner.ts')
    await assert.rejects(mod.revertLocalGitChange({
      workspace: join(root, 'sub'), path: 'inner.ts',
      previousPath: '../outside.ts', group: 'staged',
      permissionMode: 'bypass', confirmed: true,
    }))
    await assert.rejects(mod.revertLocalGitChange({
      workspace: join(root, 'sub'), path: 'inner.ts',
      previousPath: 'fresh.ts', group: 'staged',
      permissionMode: 'bypass', confirmed: true,
    }))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
