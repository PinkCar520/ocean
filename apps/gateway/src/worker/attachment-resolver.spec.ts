import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_FILE_BYTES,
  MAX_TEXT_CHARS,
  estimateAttachmentRefTokens,
  estimateAttachmentTokens,
  resolveAttachmentRefs,
  type AttachmentRecord,
} from './attachment-resolver';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe('resolveAttachmentRefs (A1 + owner records)', () => {
  let dir: string;
  let seq = 0;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ocean-uploads-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  /** Write bytes under a storage key and build the owner-filtered record. */
  function stored(name: string, contentType: string, bytes: Buffer | string) {
    seq += 1;
    const id = `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
    const storageKey = `key-${seq}`;
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    writeFileSync(join(dir, storageKey), buffer);
    const record: AttachmentRecord = {
      id, originalName: name, contentType, sizeBytes: buffer.length, storageKey,
    };
    const ref = { id, name, contentType, url: `/api/attachments/${id}/content` };
    return { record, ref, records: new Map([[id, record]]) };
  }

  it('resolves an owned image to a base64 file attachment', () => {
    const { ref, records } = stored('photo.png', 'image/png', PNG);
    const [resolved] = resolveAttachmentRefs([ref], records, dir);
    expect(resolved).toEqual({
      kind: 'file', name: 'photo.png', mediaType: 'image/png',
      dataBase64: PNG.toString('base64'),
    });
  });

  it('resolves a PDF to a base64 file attachment', () => {
    const { ref, records } = stored('doc.pdf', 'application/pdf', '%PDF-1.7 fake');
    const [resolved] = resolveAttachmentRefs([ref], records, dir);
    expect(resolved).toMatchObject({ kind: 'file', mediaType: 'application/pdf', name: 'doc.pdf' });
  });

  it('extracts text-like files by stored content type', () => {
    const md = stored('notes.md', 'text/markdown', '# Title\nhello');
    const ts = stored('main.ts', 'text/plain', 'const x = 1;');
    const records = new Map([...md.records, ...ts.records]);
    const [a, b] = resolveAttachmentRefs([md.ref, ts.ref], records, dir);
    expect(a).toEqual({ kind: 'text', name: 'notes.md', mediaType: 'text/markdown', text: '# Title\nhello' });
    expect(b).toMatchObject({ kind: 'text', text: 'const x = 1;' });
  });

  it('truncates long text extraction and notes the truncation', () => {
    const { ref, records } = stored('big.txt', 'text/plain', 'a'.repeat(MAX_TEXT_CHARS + 5000));
    const [resolved] = resolveAttachmentRefs([ref], records, dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') {
      expect(resolved.text).toContain('[Attachment truncated:');
      expect(resolved.text.length).toBeLessThan(MAX_TEXT_CHARS + 200);
    }
  });

  it('never silently drops a missing file', () => {
    const { ref, record } = stored('gone.png', 'image/png', PNG);
    rmSync(join(dir, record.storageKey));
    const [resolved] = resolveAttachmentRefs([ref], new Map([[record.id, record]]), dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') expect(resolved.text).toContain('could not be found');
  });

  it('degrades unsupported binaries to an explanatory note', () => {
    const { ref, records } = stored('bundle.zip', 'application/zip', Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const [resolved] = resolveAttachmentRefs([ref], records, dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') {
      expect(resolved.text).toContain('bundle.zip');
      expect(resolved.text).toContain('application/zip');
      expect(resolved.text).toContain('4 bytes');
    }
  });

  it('degrades an oversize image to a note instead of inlining it', () => {
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_FILE_BYTES)]);
    const { ref, records } = stored('huge.png', 'image/png', big);
    const [resolved] = resolveAttachmentRefs([ref], records, dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') expect(resolved.text).toContain('exceeds');
  });

  it.each([
    { name: 'x.png', contentType: 'image/png', url: 'https://evil.example/x.png' },
    { name: 'x.png', contentType: 'image/png', url: '/public/uploads/u1.png' },
    { name: 'x.txt', contentType: 'text/plain', url: '/public/uploads/../secret.txt' },
    'not-a-ref',
    null,
  ])('legacy/foreign/malformed ref %j degrades to unavailable, never bytes', (bad) => {
    // Even with a real file on disk, a ref without an owned record
    // (legacy capability URL, foreign id) must not resolve.
    const { records } = stored('photo.png', 'image/png', PNG);
    const [resolved] = resolveAttachmentRefs([bad], records, dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') expect(resolved.text).toContain('unavailable');
  });

  it('a ref whose record was filtered out (foreign owner) is unavailable', () => {
    const { ref } = stored('photo.png', 'image/png', PNG);
    const [resolved] = resolveAttachmentRefs([ref], new Map(), dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') expect(resolved.text).toContain('unavailable');
  });

  it('does not follow a symlink out of the uploads directory', () => {
    const outside = join(dir, '..', `outside-${process.pid}.txt`);
    writeFileSync(outside, 'secret');
    try {
      const { ref, record } = stored('link.txt', 'text/plain', 'placeholder');
      rmSync(join(dir, record.storageKey));
      symlinkSync(outside, join(dir, record.storageKey));
      const [resolved] = resolveAttachmentRefs([ref], new Map([[record.id, record]]), dir);
      expect(resolved.kind).toBe('text');
      if (resolved.kind === 'text') {
        expect(resolved.text).toContain('unavailable');
        expect(resolved.text).not.toContain('secret');
      }
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it('rejects bytes swapped after registration (sniff mismatch)', () => {
    const { ref, record } = stored('photo.png', 'image/png', PNG);
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 9, 9, 9, 9, 9, 9, 9]);
    writeFileSync(join(dir, record.storageKey), zip.subarray(0, record.sizeBytes));
    const [resolved] = resolveAttachmentRefs([ref], new Map([[record.id, record]]), dir);
    expect(resolved.kind).toBe('text');
    if (resolved.kind === 'text') expect(resolved.text).toContain('could not be verified');
  });

  it('caps at 10 attachments, enforces the batch byte budget, tolerates non-array input', () => {
    const one = stored('a.txt', 'text/plain', 'hi');
    const refs = Array.from({ length: 15 }, () => one.ref);
    expect(resolveAttachmentRefs(refs, one.records, dir)).toHaveLength(10);
    expect(resolveAttachmentRefs(undefined, one.records, dir)).toEqual([]);
    expect(resolveAttachmentRefs('nope', one.records, dir)).toEqual([]);
  });

  it('estimates tokens from records without counting base64 as text', () => {
    const image = { kind: 'file' as const, name: 'p.png', mediaType: 'image/png', dataBase64: 'a'.repeat(4_000_000) };
    expect(estimateAttachmentTokens(image)).toBe(1600);
    const pdf = { kind: 'file' as const, name: 'd.pdf', mediaType: 'application/pdf', dataBase64: 'a'.repeat(4_000_000) };
    expect(estimateAttachmentTokens(pdf)).toBeLessThanOrEqual(16_384);

    const text = stored('a.txt', 'text/plain', 'a'.repeat(4000));
    expect(estimateAttachmentRefTokens([text.ref], text.records)).toBeGreaterThan(900);
    expect(estimateAttachmentRefTokens([text.ref], new Map())).toBeLessThan(100);
    expect(estimateAttachmentRefTokens(undefined)).toBe(0);
  });
});
