import assert from 'node:assert/strict'
import {
  mkdtempSync, rmSync, writeFileSync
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
