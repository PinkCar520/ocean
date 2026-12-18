import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ripGrep, ripgrepCommand } from '@ocean/local-tools/utils/ripgrep.js'

describe('packaged native ripgrep', () => {
  let root = ''
  afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); root = '' })
  const signal = () => new AbortController().signal

  it('uses the packaged executable and returns real native search results', async () => {
    expect(isAbsolute(ripgrepCommand().rgPath)).toBe(true)
    root = await mkdtemp(join(tmpdir(), 'ocean-native-rg-'))
    const file = join(root, 'a.txt')
    await writeFile(file, 'first\nneedle\n')
    await expect(ripGrep(['--files', '--null', '--no-ignore'], root, signal(), { delimiter: '\0' })).resolves.toEqual([file])
    await expect(ripGrep(['-n', '--no-heading', '--with-filename', '--null', '-e', 'needle'], file, signal())).resolves.toEqual([file + '\0' + '2:needle'])
    await expect(ripGrep(['-e', 'missing'], file, signal())).resolves.toEqual([])
  })

  it('distinguishes invalid regex, an empty explicit input, and cancellation', async () => {
    await expect(ripGrep(['-e', '['], '-', signal())).rejects.toThrow('Ripgrep failed')
    await expect(ripGrep(['-e', 'needle'], '-', signal())).resolves.toEqual([])
    await expect(ripGrep(['-e', 'needle'], [], signal())).rejects.toThrow('explicit search target')
    const abort = new AbortController()
    abort.abort(new Error('cancelled'))
    await expect(ripGrep(['-e', 'needle'], '-', abort.signal)).rejects.toThrow('cancelled')
  })
})
