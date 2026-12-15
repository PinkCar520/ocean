import { gatewayProductToolNames, intersectGatewayToolNames, validateGatewayProductConfig } from './gateway-product-profile';

describe('Gateway product capability ceiling', () => {
  it('distinguishes absent and explicit empty configuration', () => {
    expect(gatewayProductToolNames({})).toBeUndefined();
    expect(gatewayProductToolNames({ OCEAN_GATEWAY_TOOL_NAMES: '[]' })).toEqual([]);
    expect(gatewayProductToolNames({ OCEAN_GATEWAY_TOOL_NAMES: '["echo"]' })).toEqual(['echo']);
  });
  it.each(['', 'null', '"echo"', '{}', '["echo", 1]', '[""]'])('rejects malformed deployment configuration (%p)', raw => {
    expect(() => validateGatewayProductConfig({ OCEAN_GATEWAY_TOOL_NAMES: raw })).toThrow('Invalid OCEAN_GATEWAY_TOOL_NAMES');
  });
  it('intersects a frozen Run scope without granting additional tools', () => {
    expect(intersectGatewayToolNames(undefined, ['echo'])).toEqual(['echo']);
    expect(intersectGatewayToolNames([], ['echo'])).toEqual([]);
    expect(intersectGatewayToolNames(['echo', 'notify.send'], ['echo', 'web.get'])).toEqual(['echo']);
    expect(intersectGatewayToolNames(['echo'], [])).toEqual([]);
  });
});
