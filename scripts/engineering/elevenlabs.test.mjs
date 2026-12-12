import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { invocation, ROOT, GENERATED, CLI_PACKAGE } from './elevenlabs.mjs';

test('local development CLI uses an exact release, explicit command and no shell', () => {
  const env = { PATH: '/usr/bin', ELEVENLABS_API_KEY: 'test-only', OTHER_SECRET: 'private' };
  const check = invocation('check', env);
  assert.equal(CLI_PACKAGE, '@elevenlabs/cli@1.16.1');
  assert.deepEqual(check.args, ['-y', CLI_PACKAGE, 'onboard', 'check']);
  assert.equal(check.options.cwd, ROOT);
  assert.equal(check.options.shell, false);
  assert.equal(check.options.env.ELEVENLABS_API_KEY, 'test-only');
  assert.equal(check.options.env.ELEVENLABS_TELEMETRY, 'off');
  assert.throws(() => invocation('init', env));
  assert.throws(() => invocation('say', env));
  for (const mode of ['help', 'skills']) {
    const call = invocation(mode, env);
    assert.equal(call.options.cwd, GENERATED);
    assert.equal(call.options.env.ELEVENLABS_API_KEY, undefined);
    assert.equal(call.options.env.OTHER_SECRET, undefined);
    assert.equal(call.options.env.ELEVENLABS_TELEMETRY, 'off');
  }
  assert.ok(readFileSync(resolve(ROOT,'.gitignore'),'utf8').includes('/reports/engineering/'));
});

test('vendored official skills and license match reviewed upstream Git blob hashes', () => {
  const base = resolve(ROOT,'docs/engineering-harness/elevenlabs');
  const source = JSON.parse(readFileSync(resolve(base,'upstream.json'),'utf8'));
  assert.equal(source.commit, '2a0bc1b03965fc70e6ae1990ccb877da4e2187fe');
  assert.equal(Object.keys(source.blobs).length,14);
  for (const [file, expected] of Object.entries(source.blobs)) {
    const bytes = readFileSync(resolve(base,'upstream',file));
    const actual = createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
    assert.equal(actual, expected, file);
  }
  const skill = readFileSync(resolve(ROOT,'.agents/skills/elevenlabs-development/SKILL.md'),'utf8');
  assert.match(skill,/^---\nname: elevenlabs-development\n/);
  assert.match(skill,/not product runtime Skills/);
});
