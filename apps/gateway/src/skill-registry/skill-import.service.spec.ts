import { SkillImportService } from './skill-import.service';

describe('local Skill manifest import', () => {
 const fixture = (policy: string) => [
  '---',
  'name: Internal fixture',
  'description: Offline test metadata',
  policy,
  '---',
  'Use the fixture only.',
 ].join('\n');
 const testImporter = () => {
  const create = jest.fn(async ({ data }: { data: unknown }) => data);
  const prisma = { skill: { findUnique: jest.fn().mockResolvedValue(null), create } };
  return { create, importer: new SkillImportService(prisma as never) };
 };

 it.each([
  ['allowed-tools: [echo, read]\nrequires-approval: [echo]', ['echo', 'read'], ['echo']],
  ['allowed-tools: "echo, read"\nrequires-approval: echo', ['echo', 'read'], ['echo']],
  ['allowed-tools: []\nrequires-approval: []', [], []],
  ['allowed-tools: "Bash(git status *) Read"', ['Bash(git status *)', 'Read'], undefined],
 ])('stores tool policy under the runtime contract names (%s)', async (policy, allowed, approval) => {
  const { importer, create } = testImporter();
  await importer.importSkill({ source: 'local', fileContent: fixture(policy) }, 'owner');
  expect(create).toHaveBeenCalledWith(expect.objectContaining({
   data: expect.objectContaining({
    userId: 'owner',
    manifest: expect.objectContaining({ 'allowed-tools': allowed, ...(approval === undefined ? {} : { 'requires-approval': approval }) }),
   }),
  }));
 });

 it.each(['file:///tmp/skill', 'ssh://example.test/repo', 'https://user:password@example.test/repo', 'not-a-url'])('rejects unsupported Git import URL before registry access (%s)', async (url) => {
  const { importer, create } = testImporter();
  await expect(importer.importSkill({ source: 'git', url }, 'owner')).rejects.toThrow('HTTPS repository URL');
  expect(create).not.toHaveBeenCalled();
 });

 it.each([null, 'other-user'])('does not overwrite a slug owned by %s', async (userId) => {
  const update = jest.fn();
  const create = jest.fn();
  const prisma = { skill: { findUnique: jest.fn().mockResolvedValue({ id: 'existing', userId }), update, create } };
  const importer = new SkillImportService(prisma as never);
  await expect(importer.importSkill({ source: 'local', fileContent: fixture('allowed-tools: []') }, 'owner')).rejects.toThrow('another owner');
  expect(update).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
 });

 it('rejects missing owner before any registry access', async () => {
  const { importer, create } = testImporter();
  await expect(importer.importSkill({ source: 'local', fileContent: fixture('allowed-tools: []') }, '')).rejects.toThrow('authenticated owner');
  expect(create).not.toHaveBeenCalled();
 });

 it('keeps absent policy distinct from an empty restriction', async () => {
  const { importer, create } = testImporter();
  await importer.importSkill({ source: 'local', fileContent: fixture('compatibility: fixture') }, 'owner');
  const manifest = (create.mock.calls[0][0].data as { manifest: Record<string, unknown> }).manifest;
  expect(manifest).not.toHaveProperty('allowed-tools');
  expect(manifest).not.toHaveProperty('requires-approval');
 });
});
