import { describe, expect, it } from 'vitest';
import {
  buildMentionOptions, isFileMentionId, judgeAttachmentBatch,
  mentionReferenceSync, parseSystemCommandText, pastedFileName,
  planPaste, queuedMessageLabel, referenceFitsCap,
  MAX_ATTACHMENT_FILE_BYTES, MAX_MESSAGE_ATTACHMENT_BYTES,
} from './composer';

const MiB = 1024 * 1024;

describe('attachment caps (one set, local and cloud)', () => {
  it('accepts files that fit and rejects each over-limit file with its reason', () => {
    const verdict = judgeAttachmentBatch(
      [{ sizeBytes: 40 * MiB }],
      [
        { name: 'ok.png', sizeBytes: 5 * MiB },
        { name: 'huge.bin', sizeBytes: MAX_ATTACHMENT_FILE_BYTES + 1 },
        { name: 'overflow.bin', sizeBytes: 6 * MiB },
      ],
    );
    expect(verdict.accepted.map(f => f.name)).toEqual(['ok.png']);
    expect(verdict.rejected).toEqual([
      { file: { name: 'huge.bin', sizeBytes: MAX_ATTACHMENT_FILE_BYTES + 1 },
        reason: 'file-too-large' },
      { file: { name: 'overflow.bin', sizeBytes: 6 * MiB },
        reason: 'message-too-large' },
    ]);
  });

  it('counts existing cards (references included) toward the count cap', () => {
    const existing = Array.from({ length: 10 }, () => ({}));
    const verdict = judgeAttachmentBatch(existing, [
      { name: 'eleventh.txt', sizeBytes: 1 },
    ]);
    expect(verdict.accepted).toEqual([]);
    expect(verdict.rejected[0].reason).toBe('too-many');
  });

  it('a file exactly at each cap fits', () => {
    const verdict = judgeAttachmentBatch(
      [{ sizeBytes: MAX_MESSAGE_ATTACHMENT_BYTES
          - MAX_ATTACHMENT_FILE_BYTES }],
      [{ name: 'edge.bin', sizeBytes: MAX_ATTACHMENT_FILE_BYTES }],
    );
    expect(verdict.accepted).toHaveLength(1);
    expect(verdict.rejected).toEqual([]);
  });
});

describe('paste plan', () => {
  const png = (name: string) =>
    new File(['x'], name, { type: 'image/png' });

  it('mixed paste keeps both halves: files attach, text inserts', () => {
    const plan = planPaste({
      files: [png('shot.png')],
      getData: () => 'look at this',
    });
    expect(plan.files.map(f => f.name)).toEqual(['shot.png']);
    expect(plan.insertText).toBe('look at this');
  });

  it('files-only paste inserts no text; text-only paste is left to the editor', () => {
    expect(planPaste({ files: [png('a.png')], getData: () => '' }))
      .toMatchObject({ insertText: null });
    expect(planPaste({ files: [], getData: () => 'hello' }))
      .toEqual({ files: [], insertText: null });
    expect(planPaste(null)).toEqual({ files: [], insertText: null });
  });

  it('nameless screenshots get a recognizable card name', () => {
    const now = new Date('2026-12-31T10:20:30Z');
    expect(pastedFileName({ name: 'image.png', type: 'image/png' }, now))
      .toBe('pasted-image-20261231-102030.png');
    expect(pastedFileName({ name: '', type: 'image/jpeg' }, now))
      .toBe('pasted-image-20261231-102030.jpg');
    expect(pastedFileName({ name: 'report.pdf', type: 'application/pdf' }, now))
      .toBe('report.pdf');
    const plan = planPaste({ files: [png('image.png')], getData: () => '' }, now);
    expect(plan.files[0].name).toBe('pasted-image-20261231-102030.png');
  });
});

describe('slash system commands', () => {
  it('exact command text executes; anything else is a message', () => {
    expect(parseSystemCommandText('/clear')).toBe('clear');
    expect(parseSystemCommandText('  /prompt  ')).toBe('prompt');
    expect(parseSystemCommandText('/clear please')).toBeNull();
    expect(parseSystemCommandText('/review')).toBeNull();
    expect(parseSystemCommandText('clear')).toBeNull();
  });
});

describe('@ mention options (one shape, both environments)', () => {
  const base = {
    searchLabel: 'Web Search', searchDesc: 'live',
    knowledgeLabel: 'Knowledge', knowledgeDesc: 'docs',
    skills: [{ name: 'review', description: 'Review code' }],
    files: [
      { id: 'repo:src/app.ts', label: 'app.ts', desc: 'src/app.ts' },
      { id: '0:README.md', label: 'README.md', desc: 'README.md' },
    ],
  };

  it('orders search, knowledge, skills, then files', () => {
    expect(buildMentionOptions({ ...base, query: '' })
      .map(o => `${o.type}:${o.id}`)).toEqual([
      'search:search', 'knowledge:internal', 'skill:skill:review',
      'file:repo:src/app.ts', 'file:0:README.md',
    ]);
  });

  it('filters by label and path; unbound cloud still offers skills', () => {
    expect(buildMentionOptions({ ...base, query: 'app' })
      .map(o => o.id)).toEqual(['repo:src/app.ts']);
    expect(buildMentionOptions({ ...base, query: '', files: [] })
      .map(o => o.type)).toEqual(['search', 'knowledge', 'skill']);
  });

  it('recognizes local and cloud file mention ids only', () => {
    expect(isFileMentionId('0:src/app.ts')).toBe(true);
    expect(isFileMentionId('repo:src/app.ts')).toBe(true);
    expect(isFileMentionId('skill:review')).toBe(false);
    expect(isFileMentionId('search')).toBe(false);
    expect(isFileMentionId(undefined)).toBe(false);
  });
});

describe('@ reference cap and restore sync', () => {
  it('references count toward the cap; failed cards free a slot', () => {
    const full = Array.from({ length: 10 }, () => ({ status: 'ready' }));
    expect(referenceFitsCap(full)).toBe(false);
    expect(referenceFitsCap([
      ...full.slice(0, 9), { status: 'failed' },
    ])).toBe(true);
  });

  it('only a previously reported mention deletes its card', () => {
    const seen = new Set(['0:a.ts', '0:b.ts']);
    expect(mentionReferenceSync(seen, ['0:a.ts']).removed)
      .toEqual(['0:b.ts']);
    // Restored card: not in seen, editor reports nothing.
    expect(mentionReferenceSync(new Set(), []).removed).toEqual([]);
    expect(mentionReferenceSync(new Set(['0:a.ts']), [])
      .nextSeen.size).toBe(0);
  });

  it('mention truncation is a visible disabled row', () => {
    const files = Array.from({ length: 35 }, (_, i) => ({
      id: `repo:f${i}.ts`, label: `f${i}.ts`,
    }));
    const options = buildMentionOptions({
      query: '', searchLabel: 's', searchDesc: '', knowledgeLabel: 'k',
      knowledgeDesc: '', skills: [], files, filesTruncated: true,
      truncatedMatchesLabel: (shown, total) => `${shown}/${total}`,
      truncatedSourceLabel: 'source truncated',
    });
    expect(options.filter(o => o.type === 'file')).toHaveLength(30);
    expect(options.slice(-2)).toEqual([
      { id: '__mention_truncated_matches__', label: '30/35',
        type: 'truncated', disabled: true },
      { id: '__mention_truncated_source__', label: 'source truncated',
        type: 'truncated', disabled: true },
    ]);
  });
});

describe('queued message label', () => {
  it('prefers the first text line, then attachment names, then command', () => {
    expect(queuedMessageLabel({ text: 'first\nsecond' })).toBe('first');
    expect(queuedMessageLabel({ text: '  ', attachmentNames: ['a.png'] }))
      .toBe('a.png');
    expect(queuedMessageLabel({ command: 'clear' })).toBe('/clear');
    expect(queuedMessageLabel({})).toBe('…');
    expect(MiB).toBe(1048576);
  });
});
