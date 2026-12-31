import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('should return "Hello World!"', () => {
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  describe('version probe', () => {
    const names = [
      'OCEAN_VERSION', 'OCEAN_BUILD_ID',
      'OCEAN_DESKTOP_LATEST_VERSION', 'OCEAN_DESKTOP_DOWNLOAD_URL',
    ];
    afterEach(() => names.forEach((name) => delete process.env[name]));

    it('reports nulls when deployment identity is unconfigured', () => {
      expect(appController.getVersion()).toEqual({
        version: null, buildId: null,
        desktopLatestVersion: null, desktopDownloadUrl: null,
      });
    });

    it('reports configured identity and rejects non-https downloads', () => {
      process.env.OCEAN_VERSION = '1.2.0';
      process.env.OCEAN_BUILD_ID = 'build-42';
      process.env.OCEAN_DESKTOP_LATEST_VERSION = '1.3.0';
      process.env.OCEAN_DESKTOP_DOWNLOAD_URL = 'http://example.test/ocean.dmg';
      expect(appController.getVersion()).toEqual({
        version: '1.2.0', buildId: 'build-42',
        desktopLatestVersion: '1.3.0', desktopDownloadUrl: null,
      });
      process.env.OCEAN_DESKTOP_DOWNLOAD_URL = 'https://example.test/ocean.dmg';
      expect(appController.getVersion().desktopDownloadUrl)
        .toBe('https://example.test/ocean.dmg');
    });
  });
});
