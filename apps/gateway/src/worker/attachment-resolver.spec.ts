import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_FILE_BYTES,
  MAX_TEXT_CHARS,
  estimateAttachmentRefTokens,
  estimateAttachmentTokens,
  resolveAttachmentRefs,
} from './attachment-resolver';

describe('resolveAttachmentRefs (A1)', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ocean-uploads-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const ref = (name: string, contentType: string, file: string) =>
    ({ name, contentType, url: `/public/uploads/${file}` });

  it('resolves an image to a base64 file attachment', () => {
    writeFileSync(join(dir, 'u1.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const [resolved] = resolveAttachmentRefs([ref('photo.png', 'image/png', 'u1.png')], dir);
    expect(resolved).toEqual({
      kind: 'file', name: 'photo.png', mediaType: 'image/png',
      dataBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
    });
  });

  it('resolves a PDF to a base64 file attachment', () => {
    writeFileSync(join(dir, 'u2.pdf'), '%PDF-1.7 fake');
    const [resolved] = resolveAttachmentRefs([ref('doc.pdf', 'application/pdf', 'u2.pdf')], dir);
    expect(resolved).toMatchObject({ kind: 'file', mediaType: 'application/pdf', name: 'doc.pdf' });
  });

  it('extracts text-like files by content type and by extension', () => {
    writeFileSync(join(dir, 'u3.bin'), '# Title\nhello');
    writeFileSync(join(dir, 'u4.bin'), 'const x = 1;');
    const [md, ts] = resolveAttachmentRefs([
      ref('notes.md', 'text/markdown', 'u3.bin'),
      ref('main.ts', 'application/octet-stream', 'u4.bin'),
    ], dir);
    expect(md).toEqual({ kind: 'text', name: 'notes.md', mediaType: 'text/markdown', text: '# Title\nhello' });
    expect(ts).toMatchObject({ kind: 'text', text: 'const x = 1;' });
  });

  it('truncates long text extraction and notes the truncation', () => {
    writeFileSync(join(dir, 'u5.txt'), 'a'.repeat(MAX_TEXT_CHARS + 5000));
    const [resolved] = resolveAttachmentRefs([ref('big.txt', 'text/plain', 'u5.txt')], dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') {
      expect(resolved.text).toContain('[Attachment truncated:');
      expect(resolved.text.length).toBeLessThan(MAX_TEXT_CHARS + 200);
    }
  });

  it('never silently drops a missing file', () => {
    const [resolved] = resolveAttachmentRefs([ref('gone.png', 'image/png', 'nope.png')], dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') expect(resolved.text).toContain('could not be found');
  });

  it('degrades unsupported binaries to an explanatory note', () => {
    writeFileSync(join(dir, 'u6.zip'), Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const [resolved] = resolveAttachmentRefs([ref('bundle.zip', 'application/zip', 'u6.zip')], dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') {
      expect(resolved.text).toContain('bundle.zip');
      expect(resolved.text).toContain('application/zip');
      expect(resolved.text).toContain('4 bytes');
    }
  });

  it('degrades an oversize image to a note instead of inlining it', () => {
    writeFileSync(join(dir, 'u7.png'), Buffer.alloc(MAX_FILE_BYTES + 1));
    const [resolved] = resolveAttachmentRefs([ref('huge.png', 'image/png', 'u7.png')], dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') expect(resolved.text).toContain('exceeds');
  });

  it.each([
    { name: 'x.png', contentType: 'image/png', url: 'https://evil.example/x.png' },
    { name: 'x.txt', contentType: 'text/plain', url: '/public/uploads/../secret.txt' },
    { name: 'x.txt', contentType: 'text/plain', url: '/public/uploads/..' },
    { name: 'x.txt', contentType: 'text/plain', url: '/etc/passwd' },
    'not-a-ref',
    null,
  ])('rejects traversal/external/malformed ref %j with a note', (bad) => {
    const [resolved] = resolveAttachmentRefs([bad], dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') expect(resolved.text).toContain('unavailable');
  });

  it('does not follow a symlink out of the uploads directory', () => {
    const outside = join(dir, '..', `outside-${process.pid}.txt`);
    writeFileSync(outside, 'secret');
    try {
      symlinkSync(outside, join(dir, 'link.txt'));
      const [resolved] = resolveAttachmentRefs([ref('link.txt', 'text/plain', 'link.txt')], dir);
      expect(resolved.kind).toBe('text');
      if (resolved.kind === 'text') {
        expect(resolved.text).toContain('unavailable');
        expect(resolved.text).not.toContain('secret');
      }
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it('caps at 10 attachments and tolerates non-array input', () => {
    writeFileSync(join(dir, 'u8.txt'), 'hi');
    const refs = Array.from({ length: 15 }, () => ref('a.txt', 'text/plain', 'u8.txt'));
    expect(resolveAttachmentRefs(refs, dir)).toHaveLength(10);
    expect(resolveAttachmentRefs(undefined, dir)).toEqual([]);
    expect(resolveAttachmentRefs('nope', dir)).toEqual([]);
  });

  it('estimates tokens without counting base64 as text', () => {
    const image = { kind: 'file' as const, name: 'p.png', mediaType: 'image/png', dataBase64: 'a'.repeat(4_000_000) };
    expect(estimateAttachmentTokens(image)).toBe(1600);
    const pdf = { kind: 'file' as const, name: 'd.pdf', mediaType: 'application/pdf', dataBase64: 'a'.repeat(4_000_000) };
    expect(estimateAttachmentTokens(pdf)).toBeLessThanOrEqual(16_384);

    writeFileSync(join(dir, 'u9.txt'), 'a'.repeat(4000));
    expect(estimateAttachmentRefTokens([ref('a.txt', 'text/plain', 'u9.txt')], dir)).toBeGreaterThan(900);
    expect(estimateAttachmentRefTokens([ref('gone.txt', 'text/plain', 'nope.txt')], dir)).toBeLessThan(100);
    expect(estimateAttachmentRefTokens(undefined, dir)).toBe(0);
  });
});
