import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: 'export * from "./development-provider-env";',
    resolveDir: fileURLToPath(new URL('.', import.meta.url))
  },
  format: 'esm', platform: 'node', bundle: true, write: false
})
const { developmentProviderEnv } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`
)

test('development host inherits only provider settings, with process env taking precedence', () => {
  const root = mkdtempSync(join(tmpdir(), 'ocean-provider-env-'))
  try {
    const file = join(root, '.env')
    writeFileSync(file, 'DEEPSEEK_API_KEY=file-key\nDEEPSEEK_BASE_URL=https://example.invalid/v1\nDATABASE_URL=private\n')
    const env = developmentProviderEnv({ DEEPSEEK_API_KEY: 'shell-key' }, file)
    assert.equal(env.DEEPSEEK_API_KEY, 'shell-key')
    assert.equal(env.DEEPSEEK_BASE_URL, 'https://example.invalid/v1')
    assert.equal(env.DATABASE_URL, undefined)
    assert.deepEqual(developmentProviderEnv({}, undefined), {})
    assert.deepEqual(developmentProviderEnv({}, join(root, 'missing')), {})
  } finally { rmSync(root, { recursive: true, force: true }) }
})
