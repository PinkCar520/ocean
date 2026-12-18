import { describe, expect, it } from 'vitest';
import { getImageCreator, getImageProcessor } from '@ocean/local-tools/tools/FileReadTool/imageProcessor.js';
import { resizeImageForHost, createImageMetadataText } from '@ocean/local-tools/utils/imageResizer.js';

describe('reference image resizing', () => {
  it('resizes wide images and retains original coordinate metadata', async () => {
    const create = await getImageCreator();
    const input = await create({create:{width:3000,height:1500,channels:3,background:{r:10,g:20,b:30}}}).png().toBuffer();
    const result = await resizeImageForHost(input);
    expect(result.dimensions).toEqual({originalWidth:3000,originalHeight:1500,displayWidth:2000,displayHeight:1000});
    expect(result.mediaType).toBe('image/png');
    const sharp = await getImageProcessor();
    expect(await sharp(result.buffer).metadata()).toMatchObject({width:2000,height:1000});
    expect(createImageMetadataText(result.dimensions!)).toContain('Multiply coordinates by 1.50');
  }, 15000);
  it('rejects invalid headers, corrupt images and aborted calls', async () => {
    await expect(resizeImageForHost(Buffer.from('fake'))).rejects.toThrow('Unsupported or invalid image format');
    await expect(resizeImageForHost(Buffer.from([137,80,78,71,13,10,26,10]))).rejects.toThrow();
    const ctrl = new AbortController(); ctrl.abort(new Error('cancelled'));
    await expect(resizeImageForHost(Buffer.from('fake'),ctrl.signal)).rejects.toThrow('cancelled');
  });
});
