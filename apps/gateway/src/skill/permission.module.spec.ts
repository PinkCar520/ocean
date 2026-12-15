import { Module, Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PermissionModule } from './permission.module';
import { PermissionService } from './permission.service';

@Injectable()
class FirstConsumer {
  constructor(readonly permission: PermissionService) {}
}
@Injectable()
class SecondConsumer {
  constructor(readonly permission: PermissionService) {}
}
@Module({ imports: [PermissionModule], providers: [FirstConsumer], exports: [FirstConsumer, PermissionModule] })
class FirstCapability {}
@Module({ imports: [FirstCapability, PermissionModule], providers: [SecondConsumer], exports: [SecondConsumer] })
class SecondCapability {}

describe('Permission capability dependency composition', () => {
  it('shares the actual permission provider across importing and re-exporting consumers', async () => {
    const app = await Test.createTestingModule({ imports: [FirstCapability, SecondCapability] }).compile();
    try {
      expect(app.get(FirstConsumer).permission).toBe(app.get(SecondConsumer).permission);
      expect(app.get(FirstConsumer).permission).toBe(app.get(PermissionService));
    } finally { await app.close(); }
  });
  it('rejects a missing required permission provider', async () => {
    await expect(Test.createTestingModule({ providers: [FirstConsumer] }).compile()).rejects.toThrow();
  });
});
