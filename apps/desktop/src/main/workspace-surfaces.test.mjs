import assert from 'node:assert/strict'
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: 'export * from "./workspace-surfaces";',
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

test('port hints come from scripts and config text', () => {
  assert.deepEqual(
    mod.portHintsFromText('vite --port 5173'), [5173])
  assert.deepEqual(
    mod.portHintsFromText('export default { server: { port: 3000 } }'),
    [3000])
  assert.deepEqual(mod.portHintsFromText('next dev -p 3001'), [3001])
  assert.deepEqual(mod.portHintsFromText('echo hi'), [])
})

test('dev plan reads package.json script and lockfile manager', () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-dev-'))
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({
      scripts: { dev: 'vite --port 5199' }
    }))
    writeFileSync(join(root, 'pnpm-lock.yaml'), '')
    const plan = mod.planDevServer(root)
    assert.equal(plan.script, 'dev')
    assert.equal(plan.command, 'pnpm run dev')
    assert.deepEqual(plan.hintedPorts, [5199])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('extractLocalUrl finds the printed dev URL', () => {
  assert.equal(
    mod.extractLocalUrl('  Local:   http://localhost:5173/\n'),
    'http://localhost:5173')
  assert.equal(mod.extractLocalUrl('no url here'), null)
})

test('dev server start/stop owns a real process', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-dev-run-'))
  const manager = new mod.DevServerManager()
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({
      scripts: { dev: 'node server.js' }
    }))
    writeFileSync(join(root, 'server.js'),
      "require('http').createServer((req,res)=>res.end('ok'))"
      + ".listen(0,'127.0.0.1',function(){"
      + "console.log('http://localhost:'+this.address().port)});\n")
    const started = await manager.start({
      workspace: root,
      permissionMode: 'auto',
      commandOverride: { command: process.execPath, args: ['server.js'] }
    })
    assert.ok(started.running)
    assert.ok(started.running.pid > 0)
    // Wait for the printed URL to land in the session output.
    let info = started
    for (let i = 0; i < 40 && !info.running?.url; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      info = await manager.info(root)
    }
    assert.match(info.running.url, /^http:\/\/localhost:\d+$/)
    const stopped = await manager.stop(root)
    assert.equal(stopped.running, null)
  } finally {
    manager.disposeAll()
    rmSync(root, { recursive: true, force: true })
  }
})

test('manual tier dev start requires confirmation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-dev-manual-'))
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({
      scripts: { dev: 'vite' }
    }))
    const manager = new mod.DevServerManager()
    assert.throws(
      () => manager.start({ workspace: root, permissionMode: 'manual' }),
      /requires confirmation/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('simctl device list parses runtimes and booted first', () => {
  const devices = mod.parseSimctlDevices(JSON.stringify({
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-26-0': [
        {
          udid: 'AAAA-1', name: 'iPhone 16', state: 'Shutdown',
          isAvailable: true
        },
        {
          udid: 'BBBB-2', name: 'iPhone 17 Pro', state: 'Booted',
          isAvailable: true
        }
      ],
      'com.apple.CoreSimulator.SimRuntime.watchOS-12-0': 'nope'
    }
  }))
  assert.equal(devices.length, 2)
  assert.equal(devices[0].name, 'iPhone 17 Pro')
  assert.equal(devices[0].runtime, 'iOS 26 0')
  assert.deepEqual(mod.parseSimctlDevices('not json'), [])
})

test('simulator info is honest off macOS', async () => {
  if (process.platform === 'darwin') return
  const info = await new mod.SimulatorManager().info()
  assert.equal(info.available, false)
  assert.equal(info.reason, 'not-macos')
  assert.deepEqual(info.devices, [])
})

test('pr status names the missing link', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-pr-'))
  try {
    const status = await mod.prStatus(root)
    assert.equal(status.available, false)
    assert.equal(status.reason, 'not-git')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('remote slug parses ssh and https remotes', () => {
  assert.equal(
    mod.parseRemoteSlug('git@github.com:PinkCar520/ocean.git'),
    'PinkCar520/ocean')
  assert.equal(
    mod.parseRemoteSlug('https://github.com/PinkCar520/ocean'),
    'PinkCar520/ocean')
  assert.equal(mod.parseRemoteSlug('https://example.com/x/y'), null)
})

function launchFixture(scripts, launch) {
  const root = mkdtempSync(join(tmpdir(), 'ocean-launch-'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts }))
  if (launch !== undefined) {
    mkdirSync(join(root, '.ocean'))
    writeFileSync(join(root, '.ocean/launch.json'),
      typeof launch === 'string' ? launch : JSON.stringify(launch))
  }
  return root
}

test('launch.json overrides script and port, url becomes a candidate', async () => {
  const root = launchFixture(
    { dev: 'vite', serve: 'node server.js' },
    { script: 'serve', port: 4321, url: 'http://localhost:9999/' })
  try {
    const plan = mod.planDevServer(root)
    assert.equal(plan.script, 'serve')
    assert.equal(plan.command, 'npm run serve')
    assert.equal(plan.configError, null)
    assert.ok(plan.hintedPorts.includes(4321))
    const info = await new mod.DevServerManager().info(root)
    assert.equal(info.configError, null)
    assert.equal(info.candidates[0].url, 'http://localhost:9999')
    assert.equal(info.candidates[0].source, 'config')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('launch.json problems are stated, invalid script fails closed', () => {
  const missing = launchFixture({ dev: 'vite' }, { script: 'nope' })
  const broken = launchFixture({ dev: 'vite' }, '{not json')
  const unknown = launchFixture(
    { dev: 'vite' }, { script: 'dev', bogus: true, port: 70000 })
  try {
    const missingPlan = mod.planDevServer(missing)
    assert.equal(missingPlan.script, null)
    assert.match(missingPlan.configError, /does not exist/)
    const brokenPlan = mod.planDevServer(broken)
    assert.match(brokenPlan.configError, /not valid JSON/)
    // Bad JSON fails closed: no fallback to the detected dev script.
    assert.equal(brokenPlan.script, null)
    assert.equal(brokenPlan.command, null)
    const unknownPlan = mod.planDevServer(unknown)
    // Any problem invalidates the whole file, valid script included.
    assert.equal(unknownPlan.script, null)
    assert.equal(unknownPlan.command, null)
    assert.match(unknownPlan.configError, /unknown key/)
    assert.match(unknownPlan.configError, /port must be/)
    assert.ok(!unknownPlan.hintedPorts.includes(70000))
  } finally {
    for (const root of [missing, broken, unknown]) {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test('absent launch.json is not an error', () => {
  const root = launchFixture({ dev: 'vite --port 5199' })
  try {
    const plan = mod.planDevServer(root)
    assert.equal(plan.script, 'dev')
    assert.equal(plan.configError, null)
    assert.equal(plan.configUrl, null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('invalid launch.json refuses to start, stated, no process', async () => {
  const cases = [
    ['{not json', /not valid JSON/],
    ['[1,2]', /must contain a JSON object/],
    [{ script: 'dev', bogus: true }, /unknown key/],
    [{ script: 'dev', port: 70000 }, /port must be/],
    [{ script: 'dev', url: 'ftp://example.com' }, /url must be/],
    [{ script: 'nope' }, /does not exist/]
  ]
  for (const [launch, pattern] of cases) {
    const root = launchFixture({ dev: 'vite' }, launch)
    try {
      const manager = new mod.DevServerManager()
      const info = await manager.info(root)
      assert.match(info.configError, pattern)
      assert.equal(info.script, null)
      assert.equal(info.command, null)
      assert.throws(
        () => manager.start({ workspace: root, permissionMode: 'auto' }),
        (error) => error.code === 'INVALID_LAUNCH_CONFIG'
          && pattern.test(error.message))
      assert.equal((await manager.info(root)).running, null)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test('unreadable launch.json is a stated error, not absent config', async () => {
  const root = launchFixture({ dev: 'vite' })
  try {
    // A directory where the file belongs: exists, cannot be read.
    mkdirSync(join(root, '.ocean', 'launch.json'), { recursive: true })
    const plan = mod.planDevServer(root)
    assert.match(plan.configError, /could not be read/)
    assert.equal(plan.script, null)
    const manager = new mod.DevServerManager()
    assert.throws(
      () => manager.start({ workspace: root, permissionMode: 'auto' }),
      (error) => error.code === 'INVALID_LAUNCH_CONFIG')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('valid launch.json values are not partially trusted on error', () => {
  const root = launchFixture(
    { dev: 'vite', serve: 'node server.js' },
    { script: 'serve', port: 4321, url: 'http://localhost:9999', bogus: 1 })
  try {
    const plan = mod.planDevServer(root)
    assert.match(plan.configError, /unknown key/)
    assert.equal(plan.script, null)
    assert.equal(plan.configUrl, null)
    assert.ok(!plan.hintedPorts.includes(4321))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('named launch configurations validate and manage independent processes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-launch-'))
  const manager = new mod.DevServerManager()
  try {
    mkdirSync(join(root, '.ocean'))
    writeFileSync(join(root, '.ocean', 'launch.json'), JSON.stringify({
      version: '0.0.1',
      configurations: ['web', 'api'].map((name, i) => ({
        name, runtimeExecutable: process.execPath,
        runtimeArgs: ['-e', 'setInterval(() => {}, 1000)'], port: 55000 + i
      }))
    }))
    assert.equal(mod.readNamedLaunchConfigs(root).length, 2)
    await manager.start({ workspace: root, name: 'web', permissionMode: 'auto' })
    const info = await manager.start({ workspace: root, name: 'api', permissionMode: 'auto' })
    assert.ok(info.servers.every(server => server.running))
    const stopped = await manager.stop(root, 'web')
    assert.equal(stopped.servers[0].running, null)
    assert.ok(stopped.servers[1].running)
    await manager.stop(root, 'api')
  } finally {
    await manager.stop(root, 'web')
    await manager.stop(root, 'api')
    rmSync(root, { recursive: true, force: true })
  }
})

test('failed named dev server retains exit code and recent output for diagnosis', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-launch-failed-'))
  const manager = new mod.DevServerManager()
  const listener = createServer()
  try {
    await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
    const port = listener.address().port
    const output = `Error: Port ${port} is already in use`
    mkdirSync(join(root, '.ocean'))
    writeFileSync(join(root, '.ocean', 'launch.json'), JSON.stringify({
      version: '0.0.1',
      configurations: [{
        name: 'web',
        runtimeExecutable: process.execPath,
        runtimeArgs: ['-e', `console.error(${JSON.stringify(output)}); process.exit(7)`],
        port
      }]
    }))
    await manager.start({ workspace: root, name: 'web', permissionMode: 'auto' })
    let info
    for (let attempt = 0; attempt < 40; attempt++) {
      info = await manager.info(root)
      if (info.servers[0].failure) break
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.equal(info.servers[0].running, null)
    assert.equal(info.servers[0].failure.exitCode, 7)
    assert.match(info.servers[0].failure.outputTail, /already in use/)
    if (process.platform !== 'linux') {
      assert.deepEqual(info.servers[0].failure.portOwner, {
        processName: process.platform === 'win32' ? 'node.exe' : 'node',
        pid: process.pid
      })
    }
  } finally {
    await manager.stop(root, 'web')
    await new Promise(resolve => listener.close(resolve))
    rmSync(root, { recursive: true, force: true })
  }
})

test('discovers scripts without executing them and preserves launch settings on save', () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-detect-'))
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({
      scripts: { web: 'vite --port 5179', gateway: 'node server.js', test: 'vitest', dev: 'next dev' }
    }))
    writeFileSync(join(root, 'pnpm-lock.yaml'), '')
    const candidates = mod.detectDevServerScripts(root)
    assert.deepEqual(candidates.map(c => c.script), ['web', 'gateway', 'dev'])
    assert.deepEqual(candidates[0], { script: 'web', command: 'pnpm run web', framework: 'Vite', port: 5179 })
    assert.throws(() => mod.saveDetectedDevServer(root, 'test', { permissionMode: 'auto' }))
    assert.throws(() => mod.saveDetectedDevServer(root, 'web', { permissionMode: 'manual' }))
    mkdirSync(join(root, '.ocean'))
    const config = join(root, '.ocean', 'launch.json')
    writeFileSync(config, JSON.stringify({ version: '0.0.1', script: 'dev',
      configurations: [{ name: 'api', runtimeExecutable: 'node', runtimeArgs: ['server.js'] }] }))
    mod.saveDetectedDevServer(root, 'web', { permissionMode: 'manual', confirmed: true })
    const saved = JSON.parse(readFileSync(config, 'utf8'))
    assert.equal(saved.script, 'dev')
    assert.equal(saved.configurations[0].name, 'api')
    assert.deepEqual(saved.configurations[1], {
      name: 'web', runtimeExecutable: 'pnpm', runtimeArgs: ['run', 'web'], port: 5179
    })
    assert.throws(() => mod.saveDetectedDevServer(root, 'web', { permissionMode: 'auto' }))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('creates a launch file for a detected script and leaves invalid configuration untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-detect-'))
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }))
    mod.saveDetectedDevServer(root, 'dev', { permissionMode: 'auto' })
    const config = join(root, '.ocean', 'launch.json')
    assert.equal(JSON.parse(readFileSync(config, 'utf8')).configurations[0].name, 'dev')
    writeFileSync(config, '{broken')
    assert.throws(() => mod.saveDetectedDevServer(root, 'dev', { permissionMode: 'auto' }))
    assert.equal(readFileSync(config, 'utf8'), '{broken')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('empty or whitespace launch files allow detection and saving', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-empty-launch-'))
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { web: 'vite', gateway: 'node server.js' } }))
    mkdirSync(join(root, '.ocean'))
    const config = join(root, '.ocean', 'launch.json')
    writeFileSync(config, '  \n\t')
    assert.equal(mod.parseLaunchConfig(root, { web: 'vite' }).invalid, false)
    const manager = new mod.DevServerManager()
    assert.equal((await manager.info(root)).configError, null)
    assert.equal(mod.saveDetectedDevServers(root, ['web', 'gateway'], { permissionMode: 'auto' }), 2)
    assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')).configurations.map(c => c.name), ['web', 'gateway'])
    assert.equal((await manager.info(root)).servers.every(s => s.running === null), true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('bulk save preserves existing entries, deduplicates and rejects invalid files', () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-bulk-launch-'))
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { web: 'vite --port 5173', dev: 'next dev' } }))
    mkdirSync(join(root, '.ocean'))
    const config = join(root, '.ocean', 'launch.json')
    const existing = { name: 'web', runtimeExecutable: 'pnpm', runtimeArgs: ['run', 'web'], port: 5199 }
    writeFileSync(config, JSON.stringify({ version: '0.0.1', configurations: [existing] }))
    assert.equal(mod.detectDevServerScripts(root).find(c => c.script === 'web').port, 5199)
    assert.throws(() => mod.saveDetectedDevServers(root, ['dev'], { permissionMode: 'manual' }))
    assert.equal(mod.saveDetectedDevServers(root, ['web', 'dev', 'dev'], { permissionMode: 'manual', confirmed: true }), 1)
    const saved = JSON.parse(readFileSync(config, 'utf8'))
    assert.deepEqual(saved.configurations[0], existing)
    assert.equal(saved.configurations.length, 2)
    assert.equal(mod.saveDetectedDevServers(root, ['web', 'dev'], { permissionMode: 'auto' }), 0)
    writeFileSync(config, '{broken')
    assert.throws(() => mod.saveDetectedDevServers(root, ['dev'], { permissionMode: 'auto' }))
    assert.equal(readFileSync(config, 'utf8'), '{broken')
    assert.equal(mod.parseLaunchConfig(root, {}).invalid, true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('resolves filtered workspace scripts and their local port settings', () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-filtered-'))
  try {
    for (const name of ['web', 'gateway', 'desktop']) {
      mkdirSync(join(root, 'apps', name, 'src'), { recursive: true })
    }
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: {
      web: 'pnpm --filter web dev', gateway: 'pnpm --filter gateway start:dev',
      desktop: 'pnpm --filter ocean-desktop dev', dev: 'turbo run dev'
    } }))
    writeFileSync(join(root, 'apps/web/package.json'), JSON.stringify({ name: 'web', scripts: { dev: 'next dev --port 5173' } }))
    writeFileSync(join(root, 'apps/gateway/package.json'), JSON.stringify({ name: 'gateway', scripts: { 'start:dev': 'nest start --watch' } }))
    writeFileSync(join(root, 'apps/gateway/src/main.ts'), 'await app.listen(process.env.PORT ?? 3000);')
    writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ name: 'ocean-desktop', scripts: { dev: 'electron-vite dev' } }))
    writeFileSync(join(root, 'apps/desktop/electron.vite.config.ts'), 'server: { port: 5174 }')
    assert.deepEqual(mod.detectDevServerScripts(root).map(s => [s.script, s.port]),
      [['web', 5173], ['gateway', 3000], ['desktop', 5174], ['dev', null]])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('git file actions stage, unstage and discard one path', async () => {
  const { execFileSync } = await import('node:child_process')
  const root = mkdtempSync(join(tmpdir(), 'ocean-git-action-'))
  const git = (...args) => execFileSync('git', args, { cwd: root })
  try {
    git('init', '-q')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    writeFileSync(join(root, 'a.txt'), 'one\n')
    git('add', 'a.txt')
    git('commit', '-qm', 'init')
    writeFileSync(join(root, 'a.txt'), 'two\n')
    await assert.rejects(
      mod.gitFileAction({
        workspace: root, action: 'stage', path: 'a.txt',
        permissionMode: 'manual'
      }),
      (err) => err.code === 'CONFIRMATION_REQUIRED')
    const staged = await mod.gitFileAction({
      workspace: root, action: 'stage', path: 'a.txt',
      permissionMode: 'manual', confirmed: true
    })
    assert.match(staged.status, /^M /)
    const unstaged = await mod.gitFileAction({
      workspace: root, action: 'unstage', path: 'a.txt',
      permissionMode: 'auto'
    })
    assert.match(unstaged.status, /^ M/)
    const discarded = await mod.gitFileAction({
      workspace: root, action: 'discard', path: 'a.txt',
      permissionMode: 'auto'
    })
    assert.equal(discarded.status, '')
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'one\n')
    writeFileSync(join(root, 'new.txt'), 'new\n')
    await mod.gitFileAction({
      workspace: root, action: 'discard', path: 'new.txt',
      permissionMode: 'auto'
    })
    assert.throws(() => readFileSync(join(root, 'new.txt')))
    await assert.rejects(
      mod.gitFileAction({
        workspace: root, action: 'stage', path: '../x',
        permissionMode: 'auto'
      }),
      (err) => err.code === 'INVALID_PATH')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
