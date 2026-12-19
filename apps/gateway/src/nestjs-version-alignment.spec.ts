import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Regression guard: @nestjs/platform-socket.io 12.x against
 * @nestjs/common 11.x broke Gateway startup (ESM import of
 * @nestjs/common/internal without extension) while unit tests stayed
 * green because CI never starts main.js. All @nestjs/* packages that
 * version with the framework must share one major.
 */
describe('nestjs version alignment', () => {
  it('keeps framework packages on a single major', () => {
    const pkg = JSON.parse(
      readFileSync(join(__dirname, '..', 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const frameworkPackages = [
      '@nestjs/common',
      '@nestjs/core',
      '@nestjs/platform-express',
      '@nestjs/platform-socket.io',
      '@nestjs/websockets',
      '@nestjs/cli',
      '@nestjs/schematics',
      '@nestjs/testing',
    ];
    const majors = new Map<string, number>();
    for (const name of frameworkPackages) {
      const range =
        pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
      expect(range).toBeDefined();
      const match = /(\d+)\./.exec(range as string);
      expect(match).not.toBeNull();
      majors.set(name, Number((match as RegExpExecArray)[1]));
    }
    expect(new Set(majors.values()).size).toBe(1);
  });
});
