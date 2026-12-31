import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: 'export * from "./update-check";',
    resolveDir: fileURLToPath(new URL('.', import.meta.url))
  },
  format: 'esm',
  platform: 'node',
  bundle: true,
  write: false
})
const {
  compareVersions, desktopUpdateStatus,
  parseAttentionNotification, parseBadgeCount
} = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`)

test('compares dotted versions, unknown stays unknown', () => {
  assert.equal(compareVersions('1.3.0', '1.2.9'), 1)
  assert.equal(compareVersions('v1.2', '1.2.0'), 0)
  assert.equal(compareVersions(null, '1.0.0'), null)
  assert.equal(compareVersions('dev', '1.0.0'), null)
})

test('update status from probe data only', () => {
  assert.deepEqual(
    desktopUpdateStatus('1.0.0', {
      desktopLatestVersion: '2.0.0',
      desktopDownloadUrl: 'https://example.test/ocean.dmg'
    }),
    {
      status: 'update', currentVersion: '1.0.0',
      latestVersion: '2.0.0',
      downloadUrl: 'https://example.test/ocean.dmg'
    })
  assert.equal(desktopUpdateStatus('2.0.0', {
    desktopLatestVersion: '2.0.0'
  }).status, 'current')
  assert.equal(desktopUpdateStatus('1.0.0', {}).status, 'unknown')
  assert.equal(desktopUpdateStatus('1.0.0', null).status, 'unknown')
  assert.equal(desktopUpdateStatus('1.0.0', {
    desktopLatestVersion: '2.0.0',
    desktopDownloadUrl: 'http://example.test/ocean.dmg'
  }).downloadUrl, null)
})

test('attention payload validation caps and kinds', () => {
  assert.deepEqual(parseAttentionNotification({
    kind: 'approval-pending', title: 'Ocean', body: '会话', sessionId: 's1'
  }), {
    kind: 'approval-pending', title: 'Ocean', body: '会话', sessionId: 's1'
  })
  assert.equal(parseAttentionNotification({
    kind: 'other', title: 'Ocean', body: '', sessionId: 's1'
  }), null)
  assert.equal(parseAttentionNotification({
    kind: 'turn-completed', title: 'x'.repeat(201), body: '', sessionId: 's1'
  }), null)
  assert.equal(parseAttentionNotification(null), null)
})

test('badge count clamps', () => {
  assert.equal(parseBadgeCount(3), 3)
  assert.equal(parseBadgeCount(-1), 0)
  assert.equal(parseBadgeCount(5000), 999)
  assert.equal(parseBadgeCount('3'), null)
})
