import {
  assertOutboundUrlAllowed, assertOutboundUrlResolvesAllowed,
  isMetadataHost,
} from './outbound-url';

describe('configured outbound endpoint guard', () => {
  it('allows local and LAN endpoints, refuses metadata services', () => {
    expect(assertOutboundUrlAllowed('http://localhost:11434/v1').hostname)
      .toBe('localhost');
    expect(assertOutboundUrlAllowed('http://192.168.1.10:8080/mcp').hostname)
      .toBe('192.168.1.10');
    for (const url of [
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://100.100.100.200/latest/meta-data/',
      'https://user:pass@example.com/v1',
      'file:///etc/passwd',
    ]) {
      expect(() => assertOutboundUrlAllowed(url)).toThrow();
    }
    expect(isMetadataHost('[fd00:ec2::254]')).toBe(true);
    expect(isMetadataHost('example.com')).toBe(false);
  });

  it('fetch-time guard allows literal local/LAN, refuses blocked space', async () => {
    await expect(assertOutboundUrlResolvesAllowed(
      'http://localhost:11434/v1')).resolves.toBeInstanceOf(URL);
    await expect(assertOutboundUrlResolvesAllowed(
      'http://192.168.1.10:8080/mcp')).resolves.toBeInstanceOf(URL);
    await expect(assertOutboundUrlResolvesAllowed(
      'http://169.254.169.254/latest/meta-data/')).rejects.toThrow();
    await expect(assertOutboundUrlResolvesAllowed(
      'http://[fe80::1]/mcp')).rejects.toThrow();
  });
});
