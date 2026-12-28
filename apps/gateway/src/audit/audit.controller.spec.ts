import { MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AuditModule } from './audit.module';
import { AuditController } from './audit.controller';
import type { AuditService } from './audit.service';

describe('AuditController route registration', () => {
  it('registers the audit controller on the audit module', () => {
    const controllers = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AuditModule);
    expect(controllers).toContain(AuditController);
    expect(Reflect.getMetadata(PATH_METADATA, AuditController)).toBe('api/audit');
    expect(Reflect.getMetadata(PATH_METADATA, AuditController.prototype.recordLocalRun)).toBe('local-run');
  });

  it('delegates local-run batches to the service for the authenticated user', async () => {
    const recordLocalRun = jest.fn().mockResolvedValue({ recorded: 1 });
    const controller = new AuditController({ recordLocalRun } as unknown as AuditService);

    await expect(controller.recordLocalRun(
      { spaceId: 'work', runId: 'run-1', events: [{ kind: 'run-started' }] },
      { user: { dbId: 'signed-in-user' } },
    )).resolves.toEqual({ success: true, data: { recorded: 1 } });
    expect(recordLocalRun).toHaveBeenCalledWith('signed-in-user', 'work', {
      sessionId: null,
      runId: 'run-1',
      events: [expect.objectContaining({ kind: 'run-started' })],
    });
  });
});
