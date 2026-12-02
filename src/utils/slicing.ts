import type { Guides, GuideSegment, GridConfig, SliceRect } from '../types';

/** Cumulative rounding: edges at round(i * total / n) so slices cover exactly [0,total] with no gaps/overlaps. */
function edges(total: number, parts: number): number[] {
  const n = Math.max(1, Math.floor(parts));
  const out: number[] = [0];
  for (let i = 1; i < n; i++) out.push(Math.round((i * total) / n));
  out.push(total);
  return out;
}

function normalizeCuts(cuts: number[], total: number): number[] {
  const uniq = Array.from(new Set(cuts.map((v) => Math.round(v)).filter((v) => v > 0 && v < total)));
  uniq.sort((a, b) => a - b);
  return uniq;
}

export function guidesFromGrid(width: number, height: number, grid: GridConfig): Guides {
  return {
    xs: edges(width, grid.cols).slice(1, -1),
    ys: edges(height, grid.rows).slice(1, -1),
  };
}

export function computeSlicesFromGrid(width: number, height: number, grid: GridConfig): SliceRect[] {
  const xs = edges(width, grid.cols);
  const ys = edges(height, grid.rows);
  const rects: SliceRect[] = [];
  for (let row = 0; row < ys.length - 1; row++) {
    for (let col = 0; col < xs.length - 1; col++) {
      const x = xs[col];
      const y = ys[row];
      rects.push({
        x,
        y,
        width: xs[col + 1] - x,
        height: ys[row + 1] - y,
        row: row + 1,
        col: col + 1,
      });
    }
  }
  return rects;
}

function normalizeSegments(segments: GuideSegment[] | undefined, posTotal: number, spanTotal: number): GuideSegment[] {
  if (!segments || segments.length === 0) return [];
  const out: GuideSegment[] = [];
  for (const s of segments) {
    const pos = Math.round(s.pos);
    const start = Math.max(0, Math.min(spanTotal, Math.round(Math.min(s.start, s.end))));
    const end = Math.max(0, Math.min(spanTotal, Math.round(Math.max(s.start, s.end))));
    if (pos > 0 && pos < posTotal && end - start > 0) {
      out.push({ pos, start, end });
    }
  }
  return out;
}

interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export function computeSlicesFromGuides(width: number, height: number, guides: Guides): SliceRect[] {
  const vSegs: GuideSegment[] = [
    ...normalizeCuts(guides.xs, width).map((pos) => ({ pos, start: 0, end: height })),
    ...normalizeSegments(guides.vSegments, width, height),
  ];
  const hSegs: GuideSegment[] = [
    ...normalizeCuts(guides.ys, height).map((pos) => ({ pos, start: 0, end: width })),
    ...normalizeSegments(guides.hSegments, height, width),
  ];

  // Fast path when there are no partial segments
  if (!guides.vSegments?.length && !guides.hSegments?.length) {
    const xs = [0, ...normalizeCuts(guides.xs, width), width];
    const ys = [0, ...normalizeCuts(guides.ys, height), height];
    const rects: SliceRect[] = [];
    for (let row = 0; row < ys.length - 1; row++) {
      for (let col = 0; col < xs.length - 1; col++) {
        const x = xs[col];
        const y = ys[row];
        const w = xs[col + 1] - x;
        const h = ys[row + 1] - y;
        if (w <= 0 || h <= 0) continue;
        rects.push({ x, y, width: w, height: h, row: row + 1, col: col + 1 });
      }
    }
    return rects;
  }

  // Recursive guillotine subdivision for mixed full + region-scoped guides
  const leaves: Box[] = [];
  const queue: Box[] = [{ x1: 0, y1: 0, x2: width, y2: height }];

  while (queue.length > 0) {
    const b = queue.shift()!;
    if (b.x2 <= b.x1 || b.y2 <= b.y1) continue;

    // Prefer horizontal full-span cuts across this box first, then vertical full-span cuts
    const hCuts = Array.from(
      new Set(
        hSegs
          .filter((s) => s.pos > b.y1 && s.pos < b.y2 && s.start <= b.x1 && s.end >= b.x2)
          .map((s) => s.pos),
      ),
    ).sort((a, c) => a - c);

    if (hCuts.length > 0) {
      const ys = [b.y1, ...hCuts, b.y2];
      for (let i = 0; i < ys.length - 1; i++) {
        queue.push({ x1: b.x1, y1: ys[i], x2: b.x2, y2: ys[i + 1] });
      }
      continue;
    }

    const vCuts = Array.from(
      new Set(
        vSegs
          .filter((s) => s.pos > b.x1 && s.pos < b.x2 && s.start <= b.y1 && s.end >= b.y2)
          .map((s) => s.pos),
      ),
    ).sort((a, c) => a - c);

    if (vCuts.length > 0) {
      const xs = [b.x1, ...vCuts, b.x2];
      for (let i = 0; i < xs.length - 1; i++) {
        queue.push({ x1: xs[i], y1: b.y1, x2: xs[i + 1], y2: b.y2 });
      }
      continue;
    }

    leaves.push(b);
  }

  // Sort in reading order (top-to-bottom, left-to-right)
  leaves.sort((a, b) => (a.y1 !== b.y1 ? a.y1 - b.y1 : a.x1 - b.x1));

  // Assign logical row & col numbers
  const yOrder = Array.from(new Set(leaves.map((l) => l.y1))).sort((a, b) => a - b);
  const rowCounts = new Map<number, number>();

  return leaves.map((l) => {
    const row = yOrder.indexOf(l.y1) + 1;
    const col = (rowCounts.get(row) ?? 0) + 1;
    rowCounts.set(row, col);
    return {
      x: l.x1,
      y: l.y1,
      width: l.x2 - l.x1,
      height: l.y2 - l.y1,
      row,
      col,
    };
  });
}

/**
 * Splits a specific slice region into `parts` equal pieces along `axis`,
 * adding global guides if the region spans the full image, or region-scoped
 * segment guides otherwise.
 */
export function splitRegionInGuides(
  guides: Guides,
  rect: Pick<SliceRect, 'x' | 'y' | 'width' | 'height'>,
  axis: 'vertical' | 'horizontal',
  parts: number,
  totalWidth: number,
  totalHeight: number,
): Guides {
  const n = Math.max(2, Math.floor(parts));
  const vSegments = [...(guides.vSegments ?? [])];
  const hSegments = [...(guides.hSegments ?? [])];
  let xs = [...guides.xs];
  let ys = [...guides.ys];

  if (axis === 'vertical') {
    const isFull = rect.y === 0 && rect.height === totalHeight;
    for (let i = 1; i < n; i++) {
      const pos = Math.round(rect.x + (i * rect.width) / n);
      if (pos <= 0 || pos >= totalWidth) continue;
      if (isFull) {
        xs.push(pos);
      } else {
        const dup = vSegments.some((s) => s.pos === pos && s.start === rect.y && s.end === rect.y + rect.height);
        if (!dup) vSegments.push({ pos, start: rect.y, end: rect.y + rect.height });
      }
    }
    xs = normalizeCuts(xs, totalWidth);
  } else {
    const isFull = rect.x === 0 && rect.width === totalWidth;
    for (let i = 1; i < n; i++) {
      const pos = Math.round(rect.y + (i * rect.height) / n);
      if (pos <= 0 || pos >= totalHeight) continue;
      if (isFull) {
        ys.push(pos);
      } else {
        const dup = hSegments.some((s) => s.pos === pos && s.start === rect.x && s.end === rect.x + rect.width);
        if (!dup) hSegments.push({ pos, start: rect.x, end: rect.x + rect.width });
      }
    }
    ys = normalizeCuts(ys, totalHeight);
  }

  return {
    xs,
    ys,
    ...(vSegments.length > 0 ? { vSegments } : {}),
    ...(hSegments.length > 0 ? { hSegments } : {}),
  };
}

/**
 * Generates an asymmetric mailing layout: 1 vertical split at `leftRatio`
 * and `rightRows` horizontal pieces on the right column only.
 */
export function asymmetricMailingGuides(
  width: number,
  height: number,
  leftRatio = 0.5,
  rightRows = 3,
): Guides {
  const splitX = Math.max(1, Math.min(width - 1, Math.round(width * leftRatio)));
  const rows = Math.max(2, Math.floor(rightRows));
  const hSegments: GuideSegment[] = [];
  for (let i = 1; i < rows; i++) {
    const pos = Math.round((i * height) / rows);
    if (pos > 0 && pos < height) {
      hSegments.push({ pos, start: splitX, end: width });
    }
  }
  return {
    xs: [splitX],
    ys: [],
    hSegments,
  };
}

export function gridLinePositions(width: number, height: number, grid: GridConfig): { xs: number[]; ys: number[] } {
  return { xs: edges(width, grid.cols), ys: edges(height, grid.rows) };
}

export interface CutSpacing {
  /** Margen exterior (px) en los bordes de la fuente. */
  margin: number;
  /** Separación (px) entre piezas; se reparte gutter/2 por lado interno. */
  gutter: number;
  /** Sangrado (px): expande cada pieza hacia afuera (solapa con la vecina), limitado a la fuente. */
  bleed: number;
}

export const ZERO_SPACING: CutSpacing = { margin: 0, gutter: 0, bleed: 0 };

export function applySpacing(rects: SliceRect[], width: number, height: number, sp: CutSpacing): SliceRect[] {
  const margin = Math.max(0, sp.margin || 0);
  const gutter = Math.max(0, sp.gutter || 0);
  const bleed = Math.max(0, sp.bleed || 0);
  if (!margin && !gutter && !bleed) return rects;

  return rects.map((r) => {
    const right = r.x + r.width;
    const bottom = r.y + r.height;
    const onLeft = r.x === 0;
    const onTop = r.y === 0;
    const onRight = right === width;
    const onBottom = bottom === height;

    const il = onLeft ? margin : gutter / 2;
    const ir = onRight ? margin : gutter / 2;
    const it = onTop ? margin : gutter / 2;
    const ib = onBottom ? margin : gutter / 2;

    let nx = r.x + il - bleed;
    let ny = r.y + it - bleed;
    let nr = right - ir + bleed;
    let nb = bottom - ib + bleed;

    nx = Math.max(0, Math.min(nx, width - 1));
    ny = Math.max(0, Math.min(ny, height - 1));
    nr = Math.max(nx + 1, Math.min(nr, width));
    nb = Math.max(ny + 1, Math.min(nb, height));

    return { ...r, x: Math.round(nx), y: Math.round(ny), width: Math.round(nr - nx), height: Math.round(nb - ny) };
  });
}
