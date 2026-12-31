import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  localAttachmentSummary,
  ReferenceAttachmentError,
  resolveLocalAttachments,
  sniffLocalMediaType,
} from './desktop-local-attachments.js';

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);
const PDF = Buffer.from('%PDF-1.7\nbody');
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 1, 2]);

const inline = (name: string, mediaType: string, bytes: Buffer) => ({
  name, mediaType, dataBase64: bytes.toString('base64'),
});

describe('desktop local attachments (entry 7)', () => {
  let root: string;
  let extra: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'ocean-att-root-'));
    extra = await mkdtemp(path.join(tmpdir(), 'ocean-att-extra-'));
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(extra, 'note.md'), '# extra\n');
    await writeFile(path.join(root, 'img.png'), PNG);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(extra, { recursive: true, force: true });
  });

  test('sniffs binary formats and text', () => {
    expect(sniffLocalMediaType(PNG)).toBe('image/png');
    expect(sniffLocalMediaType(PDF)).toBe('application/pdf');
    expect(sniffLocalMediaType(Buffer.from('hello'))).toBe('text/plain');
    expect(sniffLocalMediaType(ZIP)).toBeNull();
    expect(sniffLocalMediaType(Buffer.alloc(0))).toBeNull();
  });

  test('inline image and PDF become model parts', async () => {
    const parts = await resolveLocalAttachments([
      inline('a.png', 'image/png', PNG),
      inline('b.pdf', 'application/pdf', PDF),
    ], [root]);
    expect(parts.map((part) => part.type)).toEqual(
      ['text', 'image', 'text', 'file']);
    expect(parts[1]).toMatchObject({ mediaType: 'image/png' });
    expect(parts[3]).toMatchObject({
      mediaType: 'application/pdf', filename: 'b.pdf',
    });
  });

  test('disguised binary never becomes an image part', async () => {
    const parts = await resolveLocalAttachments(
      [inline('evil.png', 'image/png', ZIP)], [root]);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ type: 'text' });
    expect((parts[0] as { text: string }).text)
      .toContain('do not match the declared type');
  });

  test('text is extracted; unsupported types get an explicit note', async () => {
    const parts = await resolveLocalAttachments([
      inline('a.md', 'text/markdown', Buffer.from('# hi')),
      inline('a.zip', 'application/zip', ZIP),
    ], [root]);
    expect((parts[0] as { text: string }).text).toContain('# hi');
    expect((parts[1] as { text: string }).text)
      .toContain('not a supported inline format');
  });

  test('@ references read confined to primary and additional roots', async () => {
    const parts = await resolveLocalAttachments([
      { name: 'a.ts', mediaType: 'application/octet-stream', referencePath: '0:src/a.ts' },
      { name: 'note.md', mediaType: 'application/octet-stream', referencePath: '1:note.md' },
      { name: 'img.png', mediaType: 'application/octet-stream', referencePath: '0:img.png' },
    ], [root, extra]);
    expect((parts[0] as { text: string }).text)
      .toContain('export const a = 1;');
    expect((parts[1] as { text: string }).text).toContain('# extra');
    expect(parts.map((part) => part.type)).toContain('image');
  });

  test('@ references cannot escape via .., absolute paths, or symlinks', async () => {
    await symlink('/etc/hostname', path.join(root, 'escape.txt'))
      .catch(() => undefined);
    // A reference that cannot be read aborts the send with its
    // path attached, so the composer marks that card failed.
    for (const referencePath of [
      '0:../secret', '0:/etc/passwd', '9:src/a.ts', '0:escape.txt',
      '0:missing.ts',
    ]) {
      await expect(resolveLocalAttachments([
        { name: 'x', mediaType: 'text/plain', referencePath },
      ], [root])).rejects.toMatchObject({
        name: 'ReferenceAttachmentError', referencePath,
      });
    }
  });

  test('binary, truncated and over-cap references abort the send', async () => {
    await writeFile(path.join(root, 'blob.bin'), ZIP);
    await writeFile(path.join(root, 'big.txt'),
      Buffer.alloc(1024 * 1024 + 1, 'a'));
    await expect(resolveLocalAttachments([
      { name: 'blob.bin', mediaType: 'application/octet-stream',
        referencePath: '0:blob.bin' },
    ], [root])).rejects.toBeInstanceOf(ReferenceAttachmentError);
    await expect(resolveLocalAttachments([
      { name: 'big.txt', mediaType: 'application/octet-stream',
        referencePath: '0:big.txt' },
    ], [root])).rejects.toBeInstanceOf(ReferenceAttachmentError);
    const many = [
      ...Array.from({ length: 10 }, (_, index) =>
        inline(`f${index}.txt`, 'text/plain', Buffer.from('x'))),
      { name: 'a.ts', mediaType: 'application/octet-stream',
        referencePath: '0:src/a.ts' },
    ];
    await expect(resolveLocalAttachments(many, [root]))
      .rejects.toMatchObject({ referencePath: '0:src/a.ts' });
  });

  test('more than 10 attachments are noted, never silently dropped', async () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      inline(`f${index}.txt`, 'text/plain', Buffer.from('x')));
    const parts = await resolveLocalAttachments(many, [root]);
    expect(parts).toHaveLength(11);
    expect((parts.at(-1) as { text: string }).text)
      .toContain('2 further attachment(s) were not inlined');
  });

  test('summary stores names only', () => {
    expect(localAttachmentSummary([
      inline('a.png', 'image/png', PNG),
    ])).toBe('\n\n[Attached: a.png]');
    expect(localAttachmentSummary(undefined)).toBe('');
  });
});
