import assert from 'node:assert/strict'
import {
  mkdirSync, mkdtempSync, rmSync, writeFileSync
} from 'node:fs'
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
