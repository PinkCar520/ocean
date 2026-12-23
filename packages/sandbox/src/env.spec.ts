import { expect, it } from 'vitest';
import { buildSandboxEnv, isSandboxEnvHardDenied } from './env.js';
import { sandboxEnvPassthrough, type SandboxConfig } from './config.js';

const host = {
  PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', TERM: 'xterm-256color',
  SHELL: '/bin/zsh', HOME: '/home/host', TMPDIR: '/host/tmp',
  ANTHROPIC_API_KEY: 'sk-ant-host-secret',
  OPENAI_API_KEY: 'sk-host-secret',
  DEEPSEEK_API_KEY: 'host-secret',
  OCEAN_API_KEY: 'host-secret',
  DATABASE_URL: 'postgres://ocean:host-secret@db.internal/ocean',
  AWS_SECRET_ACCESS_KEY: 'host-secret',
  GH_TOKEN: 'ghp_user_token',
  MY_TOOL_HOME: '/opt/mytool',
  RANDOM_HOST_VAR: 'not-allowlisted',
  HTTPS_PROXY: 'http://user:host-secret@proxy.internal:8080',
  LD_PRELOAD: '/tmp/evil.so',
};

it('builds from empty: host and provider keys are invisible by default', () => {
  const env = buildSandboxEnv(host, { sandboxHome: '/tmp/ocean-sandbox-tmp-x' });
  for (const name of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY',
    'OCEAN_API_KEY', 'DATABASE_URL', 'AWS_SECRET_ACCESS_KEY', 'GH_TOKEN',
    'RANDOM_HOST_VAR', 'HTTPS_PROXY', 'LD_PRELOAD'])
    expect(env[name], name).toBeUndefined();
  expect(Object.values(env)).not.toContain('sk-ant-host-secret');
});

it('keeps the base allowlist and points HOME/TMPDIR at the sandbox dir', () => {
  const env = buildSandboxEnv(host, { sandboxHome: '/tmp/ocean-sandbox-tmp-x' });
  expect(env.PATH).toBe('/usr/bin:/bin');
  expect(env.LANG).toBe('en_US.UTF-8');
  expect(env.TERM).toBe('xterm-256color');
  expect(env.SHELL).toBe('/bin/zsh');
  expect(env.HOME).toBe('/tmp/ocean-sandbox-tmp-x');
  expect(env.TMPDIR).toBe('/tmp/ocean-sandbox-tmp-x');
  expect(env.XDG_CACHE_HOME).toBe('/tmp/ocean-sandbox-tmp-x/.cache');
  const bare = buildSandboxEnv({}, { sandboxHome: '/tmp/sbx' });
  expect(bare.PATH).toContain('/usr/bin');
  expect(bare.SHELL).toBe('/bin/sh');
});

it('honors explicitly named passthrough, including a user credential', () => {
  const env = buildSandboxEnv(host, {
    sandboxHome: '/tmp/sbx', passthrough: ['GH_TOKEN', 'MY_TOOL_HOME', 'MISSING_VAR'],
  });
  expect(env.GH_TOKEN).toBe('ghp_user_token');
  expect(env.MY_TOOL_HOME).toBe('/opt/mytool');
  expect(env.MISSING_VAR).toBeUndefined();
});

it('hard-denies platform/provider keys even when explicitly named', () => {
  const env = buildSandboxEnv(host, {
    sandboxHome: '/tmp/sbx',
    passthrough: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY',
      'OCEAN_API_KEY', 'DATABASE_URL', 'AWS_SECRET_ACCESS_KEY',
      'HOME', 'HTTPS_PROXY', 'LD_PRELOAD', 'NODE_OPTIONS'],
  });
  for (const name of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY',
    'OCEAN_API_KEY', 'DATABASE_URL', 'AWS_SECRET_ACCESS_KEY',
    'HTTPS_PROXY', 'LD_PRELOAD', 'NODE_OPTIONS'])
    expect(env[name], name).toBeUndefined();
  expect(env.HOME).toBe('/tmp/sbx');
  expect(isSandboxEnvHardDenied('ANTHROPIC_API_KEY')).toBe(true);
  expect(isSandboxEnvHardDenied('GH_TOKEN')).toBe(false);
});

it('treats a config without env as no passthrough, never host inheritance', () => {
  // Regression (deploy #325): a hand-built config omitting `env`
  // crashed the runner reading config.env.passthrough. Absent env
  // must resolve to an empty passthrough at the library boundary.
  const legacy: SandboxConfig = {
    network: { allowedDomains: [], deniedDomains: [], allowLocalBinding: false },
    filesystem: { allowWrite: ['/workspace'], denyWrite: [], denyRead: [] },
  };
  expect(sandboxEnvPassthrough(legacy)).toEqual([]);
  expect(sandboxEnvPassthrough({ ...legacy, env: {} })).toEqual([]);
  expect(sandboxEnvPassthrough({ ...legacy, env: { passthrough: ['GH_TOKEN'] } }))
    .toEqual(['GH_TOKEN']);
  const env = buildSandboxEnv(host, {
    sandboxHome: '/tmp/sbx', passthrough: sandboxEnvPassthrough(legacy),
  });
  expect(env.GH_TOKEN).toBeUndefined();
  expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  expect(env.RANDOM_HOST_VAR).toBeUndefined();
});

it('scrub drops credential-shaped values smuggled under innocuous names', () => {
  const env = buildSandboxEnv({
    ...host,
    INNOCENT: 'sk-ant-smuggled',
    SERVICE_ENDPOINT: 'https://user:password@internal.example.com',
    PLAIN: 'hello',
  }, { sandboxHome: '/tmp/sbx', passthrough: ['INNOCENT', 'SERVICE_ENDPOINT', 'PLAIN'] });
  expect(env.INNOCENT).toBeUndefined();
  expect(env.SERVICE_ENDPOINT).toBeUndefined();
  expect(env.PLAIN).toBe('hello');
});
