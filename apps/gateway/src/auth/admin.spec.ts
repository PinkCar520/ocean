import { isAdministrator, requireAdministrator } from './admin';

const user = { workId: 'w1', dbId: 'u1', role: 'developer', authType: 'cookie' };
const prismaWith = (count: number) => ({
  user: { count: jest.fn(async () => count) },
});

describe('administrator gate for global configuration', () => {
  it('honours the OCEAN_ADMIN_WORK_IDS allowlist', async () => {
    await expect(isAdministrator(user, prismaWith(5), 'w2,w1')).resolves.toBe(true);
    await expect(isAdministrator(user, prismaWith(5), 'w2')).resolves.toBe(false);
  });

  it('bootstraps the sole user only when no allowlist is configured', async () => {
    await expect(isAdministrator(user, prismaWith(1), '')).resolves.toBe(true);
    await expect(isAdministrator(user, prismaWith(2), '')).resolves.toBe(false);
    await expect(isAdministrator(user, null, '')).resolves.toBe(false);
  });

  it('device and API-key credentials never administer', async () => {
    await expect(
      isAdministrator({ ...user, role: 'device', authType: 'olo-device' }, prismaWith(1), 'w1'),
    ).resolves.toBe(false);
    await expect(
      isAdministrator({ ...user, authType: 'api-key' }, prismaWith(1), 'w1'),
    ).resolves.toBe(false);
    await expect(requireAdministrator(undefined, prismaWith(1))).rejects.toThrow(
      /Administrator access is required/,
    );
  });
});
