import { describe, expect, it } from 'vitest';
import { parsePDFPageRange } from '@ocean/local-tools/utils/pdfUtils.js';
import { readPDFPagesForHost } from '@ocean/local-tools/utils/pdf.js';
import { execFileSync } from 'node:child_process';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
function hasPoppler() {
  try { execFileSync('pdfinfo', ['-v'], { stdio: 'ignore' }); execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; }
}
function fixture() {
  let text = '%PDF-1.4\n';
  const bodies = ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>','<< /Length 0 >>\nstream\n\nendstream'];
  const offsets = [0];
  bodies.forEach((body, i) => { offsets.push(Buffer.byteLength(text)); text += `${i+1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(text);
  text += 'xref\n0 5\n0000000000 65535 f \n' + offsets.slice(1).map(n => String(n).padStart(10,'0')+' 00000 n \n').join('') + `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return text;
}
describe('reference PDF module', () => {
  it('parses only safe one-based ranges', () => {
    expect(parsePDFPageRange('1-5')).toEqual({ firstPage: 1, lastPage: 5 });
    expect(parsePDFPageRange('3-')).toEqual({ firstPage: 3, lastPage: Infinity });
    for (const value of ['0', '4-2','1junk','1-2-3','99999999999999999999']) expect(parsePDFPageRange(value)).toBeNull();
  });
  it.skipIf(!hasPoppler())('renders an actual PDF through an authorized descriptor', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocean-pdf-test-'));
    try {
      const path = join(dir,'one.pdf');
      await writeFile(path,fixture());
      const handle = await open(path,'r');
      try {
        const result = await readPDFPagesForHost(handle,'1');
        expect(result).toMatchObject({ kind:'pdf_pages', firstPage:1,lastPage:1,totalPages:1,parts:[{ type:'image',mediaType:'image/jpeg',base64:expect.any(String) }] });
        expect(result.parts[0]!.base64.length).toBeGreaterThan(10);
      } finally { await handle.close(); }
    } finally { await rm(dir,{recursive:true,force:true}); }
  }, 15000);
});
