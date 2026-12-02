import { describe, expect, it } from 'vitest';
import { encodePng8 } from './optimizeImage';

describe('optimizeImage / encodePng8', () => {
  it('genera un PNG-8 válido con cabecera PNG, IHDR, PLTE, IDAT e IEND', async () => {
    const w = 64;
    const h = 64;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        data[i] = (x * 4) % 256;
        data[i + 1] = (y * 4) % 256;
        data[i + 2] = 128;
        data[i + 3] = 255;
      }
    }

    const blob = await encodePng8({ data, width: w, height: h, colorSpace: 'srgb' } as ImageData, 256, true);
    expect(blob.type).toBe('image/png');

    const bytes = new Uint8Array(await blob.arrayBuffer());
    // PNG signature: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    // Check IHDR width & height
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(16, false)).toBe(w);
    expect(view.getUint32(20, false)).toBe(h);
    // Color type 3 = indexed palette
    expect(bytes[25]).toBe(3);

    // Ends with IEND
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toContain('IHDR');
    expect(text).toContain('PLTE');
    expect(text).toContain('IDAT');
    expect(text).toContain('IEND');
  });

  it('incluye chunk tRNS cuando hay píxeles con transparencia', async () => {
    const w = 16;
    const h = 16;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 100;
      data[i + 1] = 180;
      data[i + 2] = 50;
      data[i + 3] = i % 8 === 0 ? 128 : 255;
    }

    const blob = await encodePng8({ data, width: w, height: h, colorSpace: 'srgb' } as ImageData, 64, false);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toContain('tRNS');
  });
});
