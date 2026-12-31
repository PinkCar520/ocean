import { expect, it } from 'vitest';
import { buildSandboxInvocation, buildSeatbeltProfile } from './backend.js';
import { isDomainAllowed } from './proxy.js';
import { getSandboxPlatform, getSandboxUnavailableReason } from './platform.js';
import type { SandboxConfig } from './config.js';

const config: SandboxConfig = {
  network: { allowedDomains: [], deniedDomains: [], allowLocalBinding: false },
  filesystem: {
    allowWrite: ['/workspace'],
    denyWrite: ['/workspace/.git'],
    denyRead: ['/home/test/.ssh', '/workspace/.env'],
  },
  env: { passthrough: [] },
};

it('builds Linux helper and macOS Seatbelt invocations from the same policy', () => {
  const linux = buildSandboxInvocation('linux', config, 'echo hi', { helperPath: '/opt/ocean-helper', writableTmp: '/tmp/ocean-tmp' });
  expect(linux.argv[0]).toBe('/opt/ocean-helper');
  expect(linux.argv).toContain('--rw');
  expect(linux.argv).toContain('/workspace');
  expect(linux.argv).toContain('--deny-read');
  expect(linux.argv.slice(-3)).toEqual(['/bin/sh', '-c', 'echo hi']);
  expect(linux.argv).not.toContain('--proxy-port');
  const proxied = buildSandboxInvocation('linux', config, 'curl x', { helperPath: '/opt/ocean-helper', writableTmp: '/tmp/ocean-tmp', proxyPort: 43123 });
  expect(proxied.argv).toContain('--proxy-port');
  expect(proxied.env.HTTPS_PROXY).toBe('http://127.0.0.1:43123');
  expect(() => buildSandboxInvocation('linux', config, 'echo hi', { writableTmp: '/tmp/ocean-tmp' })).toThrow('helper');
  expect(() => buildSandboxInvocation('windows', config, 'echo hi', { writableTmp: '/tmp/ocean-tmp' })).toThrow('not supported');
  const profile = buildSeatbeltProfile(config, '/tmp/ocean-tmp', 43123);
  expect(profile).toContain('(deny default)');
  expect(profile).toContain('(allow file-write* (subpath "/workspace"))');
  expect(profile).toContain('(deny file-write* (subpath "/workspace/.git"))');
  expect(profile).toContain('(deny file-read* (subpath "/home/test/.ssh"))');
  expect(profile).toContain('(allow network-outbound (remote ip "localhost:43123"))');
  expect(buildSeatbeltProfile(config, '/tmp/ocean-tmp')).not.toContain('network-outbound');
});

it('matches sandbox domain allowlist patterns with deny winning', () => {
  expect(isDomainAllowed('api.example.com', ['api.example.com'], [])).toBe(true);
  expect(isDomainAllowed('sub.example.com', ['*.example.com'], [])).toBe(true);
  expect(isDomainAllowed('example.com', ['*.example.com'], [])).toBe(false);
  expect(isDomainAllowed('bad.example.com', ['*.example.com'], ['bad.example.com'])).toBe(false);
  expect(isDomainAllowed('other.com', ['*.example.com'], [])).toBe(false);
  expect(isDomainAllowed('API.Example.COM.', ['api.example.com'], [])).toBe(true);
});

it('recognizes platforms and reports unavailable reasons', () => {
  expect(getSandboxPlatform('darwin')).toEqual({ platform: 'macos' });
  expect(getSandboxPlatform('win32')).toEqual({ platform: 'windows' });
  expect(getSandboxPlatform('linux', () => 'Linux Microsoft WSL2')).toEqual({ platform: 'wsl', wslVersion: 2 });
  expect(getSandboxPlatform('linux', () => '4.4 Microsoft')).toEqual({ platform: 'wsl', wslVersion: 1 });
  expect(getSandboxUnavailableReason({ platform: 'wsl', wslVersion: 1 })).toContain('WSL1');
  expect(getSandboxUnavailableReason({ platform: 'linux' }, [])).toContain('enabledPlatforms');
  expect(getSandboxUnavailableReason({ platform: 'linux' })).toBeUndefined();
});

it('carves exact exempt files out of directory denies', () => {
  const exempt: SandboxConfig = {
    ...config,
    filesystem: {
      ...config.filesystem,
      denyWrite: ['/workspace/.ocean'],
      denyRead: ['/workspace/.ocean'],
      exemptFiles: ['/workspace/.ocean/launch.json'],
    },
  };
  const linux = buildSandboxInvocation('linux', exempt, 'echo hi', {
    helperPath: '/opt/ocean-helper', writableTmp: '/tmp/ocean-tmp',
  });
  expect(linux.argv).toContain('--allow-file');
  expect(linux.argv).toContain('/workspace/.ocean/launch.json');
  expect(linux.argv).toContain('--allow-create-dir');
  expect(linux.argv).toContain('/workspace/.ocean');
  const profile = buildSeatbeltProfile(exempt, '/tmp/ocean-tmp');
  const denyAt = profile.indexOf(
    '(deny file-write* (subpath "/workspace/.ocean"))');
  const allowAt = profile.indexOf(
    '(allow file-write* (literal "/workspace/.ocean/launch.json"))');
  expect(denyAt).toBeGreaterThanOrEqual(0);
  expect(allowAt).toBeGreaterThan(denyAt);
  expect(profile).toContain(
    '(allow file-write-create (literal "/workspace/.ocean"))');
  expect(profile).not.toContain(
    '(allow file-write* (subpath "/workspace/.ocean"))');
});
