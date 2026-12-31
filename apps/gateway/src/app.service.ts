import { Injectable } from '@nestjs/common';

export interface VersionProbe {
  version: string | null;
  buildId: string | null;
  desktopLatestVersion: string | null;
  desktopDownloadUrl: string | null;
}

function envText(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

@Injectable()
export class AppService {
  getHello(): string {
    return 'Hello World!';
  }

  /**
   * Public version probe (docs/specs/notification-reliability.md
   * §5): deployment identity only, no user data. Unconfigured
   * fields are null — clients must not claim "up to date" from
   * missing data. The desktop download target is https-only.
   */
  getVersionProbe(): VersionProbe {
    const downloadUrl = envText('OCEAN_DESKTOP_DOWNLOAD_URL');
    return {
      version: envText('OCEAN_VERSION'),
      buildId: envText('OCEAN_BUILD_ID'),
      desktopLatestVersion: envText('OCEAN_DESKTOP_LATEST_VERSION'),
      desktopDownloadUrl: downloadUrl?.startsWith('https://')
        ? downloadUrl : null,
    };
  }
}
