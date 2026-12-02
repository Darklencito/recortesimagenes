import type { OptimizationLevel, OutputFormat } from '../types';

export interface OptimizeResult {
  blob: Blob;
  originalBytes: number;
  optimizedBytes: number;
  savedBytes: number;
  savedPercent: number;
}

interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const len = data.length;
  const out = new Uint8Array(12 + len);
  const view = new DataView(out.buffer);
  view.setUint32(0, len, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + len));
  view.setUint32(8 + len, crc, false);
  return out;
}

async function deflateZlib(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') {
    throw new Error('CompressionStream no está disponible en este entorno.');
  }
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  await writer.write(raw as unknown as BufferSource);
  await writer.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Median-Cut color quantizer producing up to `maxColors` RGBA palette entries.
 */
function buildPalette(data: Uint8ClampedArray, maxColors: number): { palette: RGBA[]; exact: boolean } {
  const totalPixels = data.length / 4;
  const step = Math.max(1, Math.floor(totalPixels / 180_000));
  const unique = new Map<number, RGBA>();
  const samples: RGBA[] = [];

  for (let i = 0; i < totalPixels; i += step) {
    const idx = i * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const a = data[idx + 3];
    const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    if (!unique.has(key)) {
      const c = { r, g, b, a };
      unique.set(key, c);
      samples.push(c);
    } else if (samples.length < 40_000) {
      samples.push(unique.get(key)!);
    }
  }

  if (unique.size <= maxColors) {
    return { palette: Array.from(unique.values()), exact: step === 1 };
  }

  const buckets: RGBA[][] = [samples];
  while (buckets.length < maxColors) {
    let bestIdx = -1;
    let bestRange = -1;
    let bestChannel: 'r' | 'g' | 'b' | 'a' = 'r';

    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      if (b.length < 2) continue;
      let minR = 255, maxR = 0;
      let minG = 255, maxG = 0;
      let minB = 255, maxB = 0;
      let minA = 255, maxA = 0;
      for (let j = 0; j < b.length; j++) {
        const p = b[j];
        if (p.r < minR) minR = p.r; if (p.r > maxR) maxR = p.r;
        if (p.g < minG) minG = p.g; if (p.g > maxG) maxG = p.g;
        if (p.b < minB) minB = p.b; if (p.b > maxB) maxB = p.b;
        if (p.a < minA) minA = p.a; if (p.a > maxA) maxA = p.a;
      }
      const rR = maxR - minR;
      const rG = maxG - minG;
      const rB = maxB - minB;
      const rA = maxA - minA;
      const range = Math.max(rR, rG, rB, rA);
      if (range > bestRange) {
        bestRange = range;
        bestIdx = i;
        bestChannel = range === rR ? 'r' : range === rG ? 'g' : range === rB ? 'b' : 'a';
      }
    }

    if (bestIdx === -1 || bestRange === 0) break;
    const target = buckets.splice(bestIdx, 1)[0];
    target.sort((x, y) => x[bestChannel] - y[bestChannel]);
    const mid = Math.floor(target.length / 2);
    buckets.push(target.slice(0, mid), target.slice(mid));
  }

  const palette: RGBA[] = buckets.map((b) => {
    let r = 0, g = 0, bl = 0, a = 0;
    for (let i = 0; i < b.length; i++) {
      r += b[i].r;
      g += b[i].g;
      bl += b[i].b;
      a += b[i].a;
    }
    const len = b.length || 1;
    return {
      r: Math.round(r / len),
      g: Math.round(g / len),
      b: Math.round(bl / len),
      a: Math.round(a / len),
    };
  });

  return { palette, exact: false };
}

function findNearestIndex(r: number, g: number, b: number, a: number, palette: RGBA[]): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const p = palette[i];
    const dr = r - p.r;
    const dg = g - p.g;
    const db = b - p.b;
    const da = a - p.a;
    const d = dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114 + da * da;
    if (d < bestDist) {
      bestDist = d;
      best = i;
      if (d === 0) break;
    }
  }
  return best;
}

/**
 * Encodes an ImageData buffer as an indexed PNG-8 (with optional tRNS alpha)
 * using Median-Cut quantization + optional Floyd-Steinberg dithering.
 */
export async function encodePng8(
  imgData: ImageData,
  maxColors = 256,
  dither = true,
): Promise<Blob> {
  const { width, height, data } = imgData;
  const { palette, exact } = buildPalette(data, maxColors);
  const useDither = dither && !exact;

  const cache = new Map<number, number>();
  const scanlines = new Uint8Array(height * (1 + width));

  if (!useDither) {
    for (let y = 0; y < height; y++) {
      const rowStart = y * (1 + width);
      scanlines[rowStart] = 0;
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2], a = data[idx + 3];
        const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
        let palIdx = cache.get(key);
        if (palIdx === undefined) {
          palIdx = findNearestIndex(r, g, b, a, palette);
          if (cache.size < 65_536) cache.set(key, palIdx);
        }
        scanlines[rowStart + 1 + x] = palIdx;
      }
    }
  } else {
    const buf = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) buf[i] = data[i];

    for (let y = 0; y < height; y++) {
      const rowStart = y * (1 + width);
      scanlines[rowStart] = 0;
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const r = Math.max(0, Math.min(255, Math.round(buf[idx])));
        const g = Math.max(0, Math.min(255, Math.round(buf[idx + 1])));
        const b = Math.max(0, Math.min(255, Math.round(buf[idx + 2])));
        const a = Math.max(0, Math.min(255, Math.round(buf[idx + 3])));

        const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
        let palIdx = cache.get(key);
        if (palIdx === undefined) {
          palIdx = findNearestIndex(r, g, b, a, palette);
          if (cache.size < 65_536) cache.set(key, palIdx);
        }
        scanlines[rowStart + 1 + x] = palIdx;

        const chosen = palette[palIdx];
        const er = (buf[idx] - chosen.r) * 0.75;
        const eg = (buf[idx + 1] - chosen.g) * 0.75;
        const eb = (buf[idx + 2] - chosen.b) * 0.75;

        const spread = (nx: number, ny: number, factor: number) => {
          if (nx < 0 || nx >= width || ny >= height) return;
          const nIdx = (ny * width + nx) * 4;
          buf[nIdx] += er * factor;
          buf[nIdx + 1] += eg * factor;
          buf[nIdx + 2] += eb * factor;
        };
        spread(x + 1, y, 7 / 16);
        spread(x - 1, y + 1, 3 / 16);
        spread(x, y + 1, 5 / 16);
        spread(x + 1, y + 1, 1 / 16);
      }
    }
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // color type 3 (indexed)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const plte = new Uint8Array(palette.length * 3);
  const hasAlpha = palette.some((p) => p.a < 255);
  const trns = hasAlpha ? new Uint8Array(palette.length) : null;
  for (let i = 0; i < palette.length; i++) {
    plte[i * 3] = palette[i].r;
    plte[i * 3 + 1] = palette[i].g;
    plte[i * 3 + 2] = palette[i].b;
    if (trns) trns[i] = palette[i].a;
  }

  const compressed = await deflateZlib(scanlines);
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks: Uint8Array[] = [
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('PLTE', plte),
  ];
  if (trns) chunks.push(makeChunk('tRNS', trns));
  chunks.push(makeChunk('IDAT', compressed));
  chunks.push(makeChunk('IEND', new Uint8Array(0)));

  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const pngBytes = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    pngBytes.set(c, offset);
    offset += c.length;
  }

  return new Blob([pngBytes], { type: 'image/png' });
}

function canvasToBlob(canvas: HTMLCanvasElement, format: OutputFormat, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('No se pudo codificar la imagen.'))),
      format,
      format === 'image/png' ? undefined : quality,
    );
  });
}

function levelConfig(level: OptimizationLevel): { maxColors: number; dither: boolean; lossyQuality: number } {
  if (level === 'lossless') return { maxColors: 256, dither: false, lossyQuality: 0.92 };
  if (level === 'aggressive') return { maxColors: 128, dither: true, lossyQuality: 0.76 };
  return { maxColors: 256, dither: true, lossyQuality: 0.85 };
}

/**
 * Optimizes an HTMLCanvasElement (TinyPNG-style PNG-8 quantization for PNG,
 * perceptual quality optimization for JPEG/WEBP) and always returns the
 * smaller of original vs optimized.
 */
export async function optimizeCanvasToBlob(
  canvas: HTMLCanvasElement,
  format: OutputFormat,
  userQuality: number,
  level: OptimizationLevel = 'balanced',
): Promise<OptimizeResult> {
  const baseline = await canvasToBlob(canvas, format, userQuality);
  const originalBytes = baseline.size;
  const cfg = levelConfig(level);

  let candidate: Blob = baseline;

  if (format === 'image/png') {
    try {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const png8 = await encodePng8(imgData, cfg.maxColors, cfg.dither);
        if (png8.size < candidate.size) {
          candidate = png8;
        }
      }
    } catch {
      // Fallback to baseline PNG if getImageData/CompressionStream is unavailable
    }
  } else {
    const targetQ = Math.min(userQuality, cfg.lossyQuality);
    const reencoded = await canvasToBlob(canvas, format, targetQ);
    if (reencoded.size < candidate.size) {
      candidate = reencoded;
    }
  }

  const optimizedBytes = candidate.size;
  const savedBytes = Math.max(0, originalBytes - optimizedBytes);
  const savedPercent = originalBytes > 0 ? Math.round((savedBytes / originalBytes) * 1000) / 10 : 0;

  return {
    blob: candidate,
    originalBytes,
    optimizedBytes,
    savedBytes,
    savedPercent,
  };
}

/**
 * Optimizes an already-encoded Blob (e.g. from a Web Worker slice) in-place.
 */
export async function optimizeBlob(
  blob: Blob,
  format: OutputFormat,
  userQuality: number,
  level: OptimizationLevel = 'balanced',
): Promise<OptimizeResult> {
  const originalBytes = blob.size;
  const cfg = levelConfig(level);

  if (typeof createImageBitmap !== 'function') {
    return { blob, originalBytes, optimizedBytes: originalBytes, savedBytes: 0, savedPercent: 0 };
  }

  try {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d');
    if (!ctx) {
      bmp.close();
      return { blob, originalBytes, optimizedBytes: originalBytes, savedBytes: 0, savedPercent: 0 };
    }
    ctx.drawImage(bmp, 0, 0);
    bmp.close();

    let candidate: Blob = blob;
    if (format === 'image/png') {
      const imgData = ctx.getImageData(0, 0, c.width, c.height);
      const png8 = await encodePng8(imgData, cfg.maxColors, cfg.dither);
      if (png8.size < candidate.size) candidate = png8;
    } else {
      const targetQ = Math.min(userQuality, cfg.lossyQuality);
      const reencoded = await canvasToBlob(c, format, targetQ);
      if (reencoded.size < candidate.size) candidate = reencoded;
    }

    const optimizedBytes = candidate.size;
    const savedBytes = Math.max(0, originalBytes - optimizedBytes);
    const savedPercent = originalBytes > 0 ? Math.round((savedBytes / originalBytes) * 1000) / 10 : 0;
    return { blob: candidate, originalBytes, optimizedBytes, savedBytes, savedPercent };
  } catch {
    return { blob, originalBytes, optimizedBytes: originalBytes, savedBytes: 0, savedPercent: 0 };
  }
}
