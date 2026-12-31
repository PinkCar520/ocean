import { MODULE_METADATA } from '@nestjs/common/constants';
import { OloModule } from '../olo/olo.module';
import { RunModule } from './run.module';

describe('RunModule dependencies', () => {
  it('imports OloModule for standalone RunModule consumers', () => {
    const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, RunModule);
    expect(imports).toContain(OloModule);
  });
});
