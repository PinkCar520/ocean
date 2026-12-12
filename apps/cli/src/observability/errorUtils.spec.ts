import { describe, it, expect } from 'vitest';
import { extractConnectionErrorDetails, formatAPIError, getSSLErrorHint } from './errorUtils.js';
describe('reference API error diagnostics', () => {
  it('walks nested TLS causes', () => {
    const root = Object.assign(new Error('certificate'), { code: 'CERT_HAS_EXPIRED' });
    const error = new Error('fetch failed', { cause: root });
    expect(extractConnectionErrorDetails(error)).toEqual({ code: 'CERT_HAS_EXPIRED', message: 'certificate', isSSLError: true });
    expect(getSSLErrorHint(error)).toContain('NODE_EXTRA_CA_CERTS');
    expect(formatAPIError(error)).toContain('expired');
  });
  it('handles deserialized errors and HTML titles', () => {
    expect(formatAPIError({ error: { error: { message: '<html><title>Bad gateway</title></html>' } } })).toBe('Bad gateway');
    expect(formatAPIError({ status: 503 })).toBe('API error (status 503)');
  });
  it('bounds cyclic causes', () => {
    const error = new Error('cycle'); error.cause = error;
    expect(extractConnectionErrorDetails(error)).toBeNull();
  });
});
