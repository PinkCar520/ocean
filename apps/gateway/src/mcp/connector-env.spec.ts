import {
  connectorChildEnv,
  disallowedConnectorEnvName,
  expandConnectorEnv,
} from './connector-env';

describe('connector environment placeholder whitelist', () => {
  it('expands only OCEAN_CONNECTOR_* variables', () => {
    const lookup = (name: string) =>
      ({ OCEAN_CONNECTOR_TOKEN: 'tok', DEEPSEEK_API_KEY: 'secret' })[name];
    expect(expandConnectorEnv('Bearer ${OCEAN_CONNECTOR_TOKEN}', lookup)).toBe(
      'Bearer tok',
    );
    expect(expandConnectorEnv('Bearer ${DEEPSEEK_API_KEY}', lookup)).toBe(
      'Bearer ',
    );
    expect(expandConnectorEnv('${DATABASE_URL:-fallback}', lookup)).toBe(
      'fallback',
    );
    expect(disallowedConnectorEnvName(['${OCEAN_CONNECTOR_X}'])).toBeNull();
    expect(disallowedConnectorEnvName(['${HOME}'])).toBe('HOME');
  });

  it('scans malformed placeholders in linear time, literally', () => {
    const hostile = '${A:-'.repeat(20000);
    expect(expandConnectorEnv(hostile, () => 'x')).toBe(hostile);
    expect(expandConnectorEnv('${}${1X}${A:-b}c${OCEAN_CONNECTOR_X:-d}', () => undefined))
      .toBe('${}${1X}bcd');
  });

  it('child environment does not inherit gateway secrets', () => {
    process.env.OCEAN_TEST_SECRET = 'secret';
    try {
      const env = connectorChildEnv({ EXPLICIT: '1' });
      expect(env.OCEAN_TEST_SECRET).toBeUndefined();
      expect(env.EXPLICIT).toBe('1');
    } finally {
      delete process.env.OCEAN_TEST_SECRET;
    }
  });
});
