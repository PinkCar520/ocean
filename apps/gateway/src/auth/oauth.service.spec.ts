import { OAuthService } from './oauth.service';

function setup() {
  const record = { id: 'code-id', userId: 'u', organizationId: 'org', workId: 'work' };
  const tx = {
    authCode: {
      findUnique: jest.fn().mockResolvedValue(record),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    organizationMembership: { findUnique: jest.fn().mockResolvedValue({ userId: 'u' }) },
    apiKey: { create: jest.fn() },
  };
  const service = new OAuthService({ $transaction: (action: (client: typeof tx) => unknown) => action(tx) } as never);
  return { tx, service };
}

it('issues a CLI credential for the organization selected during authorization', async () => {
  const { tx, service } = setup();
  const result = await service.exchangeCodeForApiKey('authorization-code', 'CLI');
  expect(result).toMatchObject({ organizationId: 'org', workId: 'work' });
  expect(tx.apiKey.create).toHaveBeenCalledWith({ data: expect.objectContaining({ organizationId: 'org', userId: 'u' }) });
  expect(tx.authCode.deleteMany).toHaveBeenCalledWith({ where: { id: 'code-id', consumed: false, expiresAt: { gt: expect.any(Date) } } });
});

it('rejects replayed codes and removed members before creating a key', async () => {
  const { tx, service } = setup();
  tx.authCode.deleteMany.mockResolvedValueOnce({ count: 0 });
  await expect(service.exchangeCodeForApiKey('authorization-code', 'CLI')).resolves.toBeNull();
  tx.organizationMembership.findUnique.mockResolvedValue(null);
  await expect(service.exchangeCodeForApiKey('authorization-code', 'CLI')).resolves.toBeNull();
  expect(tx.apiKey.create).not.toHaveBeenCalled();
});
