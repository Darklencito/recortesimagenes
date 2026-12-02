import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Circle, Layer, Line, Rect, Stage } from 'react-konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import type { CutMode, GridConfig, Guides, GuideSegment, SourceImage } from '../types';
import { applySpacing, computeSlicesFromGrid, computeSlicesFromGuides, gridLinePositions, splitRegionInGuides, ZERO_SPACING } from '../utils/slicing';
import type { CutSpacing } from '../utils/slicing';

interface Props {
  source: SourceImage | null;
  mode: CutMode;
  grid: GridConfig;
  guides: Guides;
  onGuidesChange: (guides: Guides) => void;
  spacing?: CutSpacing;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  previewOpen?: boolean;
  slicesCount?: number;
  onTogglePreview?: () => void;
  resizeMode?: boolean;
  targetDimensions?: { width: number; height: number };
  onToggleResizeMode?: () => void;
  selectedRegionIndex?: number | null;
  onSelectRegion?: (index: number | null) => void;
}

const toolBtn = 'inline-flex h-7 min-w-7 items-center justify-center rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700';

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

export function ImageWorkspace({
  source,
  mode,
  grid,
  guides,
  onGuidesChange,
  spacing = ZERO_SPACING,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  previewOpen,
  slicesCount = 0,
  onTogglePreview,
  resizeMode = false,
  targetDimensions,
  onToggleResizeMode,
  selectedRegionIndex = null,
  onSelectRegion,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [viewport, setViewport] = useState({ w: 900, h: 620 });
  const [zoom, setZoom] = useState(1);
  const [panMode, setPanMode] = useState(false);
  const panRef = useRef({ x: 0, y: 0, left: 0, top: 0, active: false });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        setViewport({
          w: Math.max(200, e.contentRect.width),
          h: Math.max(200, e.contentRect.height),
        });
      }
    });
    ro.observe(el);
    setViewport({
      w: Math.max(200, el.clientWidth),
      h: Math.max(200, el.clientHeight),
    });
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    setZoom(1);
    setPanMode(false);
  }, [source]);

  const layout = useMemo(() => {
    if (!source) return null;
    const maxW = Math.max(160, viewport.w - 32);
    const maxH = Math.max(160, viewport.h - 32);
    const fit = Math.min(1, maxW / source.width, maxH / source.height);
    const scale = fit * zoom;
    return {
      fit,
      scale,
      w: Math.max(1, Math.floor(source.width * scale)),
      h: Math.max(1, Math.floor(source.height * scale)),
    };
  }, [source, viewport.w, viewport.h, zoom]);

  useEffect(() => {
    const display = canvasRef.current;
    const src = source?.canvas;
    if (!display || !src || !layout) return;
    display.width = layout.w;
    display.height = layout.h;
    const ctx = display.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, layout.w, layout.h);
    ctx.drawImage(src, 0, 0, layout.w, layout.h);
  }, [source, layout]);

  if (!source || !layout) {
    return (
      <section className="flex h-full min-h-[320px] items-center justify-center rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
          </div>
          <p className="font-medium text-slate-700 dark:text-slate-300">Tu lienzo aparecerá aquí</p>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Carga un PDF, PNG, JPG o WEBP para comenzar.</p>
        </div>
      </section>
    );
  }

  const { fit, scale: ds, w: dw, h: dh } = layout;
  const toDisplay = (px: number) => px * ds;
  const toSource = (px: number) => Math.round(px / ds);

  const gridLines = gridLinePositions(source.width, source.height, grid);
  const baseSlices = mode === 'grid' ? computeSlicesFromGrid(source.width, source.height, grid) : computeSlicesFromGuides(source.width, source.height, guides);
  const slices = applySpacing(baseSlices, source.width, source.height, spacing);

  function snap(value: number, total: number, extraSnaps: number[] = []): number {
    const tol = Math.max(3, Math.round(6 / ds));
    for (const c of extraSnaps) {
      if (Math.abs(value - c) <= tol) return c;
    }
    for (const f of [0.25, 1 / 3, 0.5, 2 / 3, 0.75]) {
      const c = Math.round(total * f);
      if (Math.abs(value - c) <= tol) return c;
    }
    return value;
  }

  function updateAttachedHSegments(oldX: number, newX: number, hSegs: GuideSegment[] | undefined): GuideSegment[] | undefined {
    if (!hSegs || hSegs.length === 0 || oldX === newX) return hSegs;
    return hSegs.map((s) => ({
      ...s,
      start: s.start === oldX ? newX : s.start,
      end: s.end === oldX ? newX : s.end,
    }));
  }

  function updateAttachedVSegments(oldY: number, newY: number, vSegs: GuideSegment[] | undefined): GuideSegment[] | undefined {
    if (!vSegs || vSegs.length === 0 || oldY === newY) return vSegs;
    return vSegs.map((s) => ({
      ...s,
      start: s.start === oldY ? newY : s.start,
      end: s.end === oldY ? newY : s.end,
    }));
  }

  function dragVertical(index: number, e: KonvaEventObject<DragEvent>) {
    const oldX = guides.xs[index];
    const raw = clamp(toSource(e.target.x()), 1, source!.width - 1);
    const x = clamp(snap(raw, source!.width), 1, source!.width - 1);
    const xs = Array.from(new Set([...guides.xs.slice(0, index), x, ...guides.xs.slice(index + 1)])).sort((a, b) => a - b);
    const hSegments = updateAttachedHSegments(oldX, x, guides.hSegments);
    onGuidesChange({ ...guides, xs, ...(hSegments ? { hSegments } : {}) });
  }
  function dragHorizontal(index: number, e: KonvaEventObject<DragEvent>) {
    const oldY = guides.ys[index];
    const raw = clamp(toSource(e.target.y()), 1, source!.height - 1);
    const y = clamp(snap(raw, source!.height), 1, source!.height - 1);
    const ys = Array.from(new Set([...guides.ys.slice(0, index), y, ...guides.ys.slice(index + 1)])).sort((a, b) => a - b);
    const vSegments = updateAttachedVSegments(oldY, y, guides.vSegments);
    onGuidesChange({ ...guides, ys, ...(vSegments ? { vSegments } : {}) });
  }

  function dragVSegment(index: number, e: KonvaEventObject<DragEvent>) {
    const segs = [...(guides.vSegments ?? [])];
    const cur = segs[index];
    if (!cur) return;
    const raw = clamp(toSource(e.target.x()), 1, source!.width - 1);
    const x = clamp(snap(raw, source!.width, guides.xs), 1, source!.width - 1);
    segs[index] = { ...cur, pos: x };
    const hSegments = updateAttachedHSegments(cur.pos, x, guides.hSegments);
    onGuidesChange({ ...guides, vSegments: segs, ...(hSegments ? { hSegments } : {}) });
  }

  function dragHSegment(index: number, e: KonvaEventObject<DragEvent>) {
    const segs = [...(guides.hSegments ?? [])];
    const cur = segs[index];
    if (!cur) return;
    const raw = clamp(toSource(e.target.y()), 1, source!.height - 1);
    const y = clamp(snap(raw, source!.height, guides.ys), 1, source!.height - 1);
    segs[index] = { ...cur, pos: y };
    const vSegments = updateAttachedVSegments(cur.pos, y, guides.vSegments);
    onGuidesChange({ ...guides, hSegments: segs, ...(vSegments ? { vSegments } : {}) });
  }

  function dragVEndpoint(index: number, which: 'start' | 'end', e: KonvaEventObject<DragEvent>) {
    const segs = [...(guides.vSegments ?? [])];
    const cur = segs[index];
    if (!cur) return;
    const raw = clamp(toSource(e.target.y()), 0, source!.height);
    const snapped = clamp(snap(raw, source!.height, [0, source!.height, ...guides.ys]), 0, source!.height);
    const nextStart = which === 'start' ? Math.min(snapped, cur.end - 4) : cur.start;
    const nextEnd = which === 'end' ? Math.max(snapped, cur.start + 4) : cur.end;
    if (nextStart <= 0 && nextEnd >= source!.height) {
      segs.splice(index, 1);
      const xs = Array.from(new Set([...guides.xs, cur.pos])).sort((a, b) => a - b);
      onGuidesChange({ ...guides, xs, vSegments: segs.length > 0 ? segs : undefined });
    } else {
      segs[index] = { ...cur, start: nextStart, end: nextEnd };
      onGuidesChange({ ...guides, vSegments: segs });
    }
  }

  function dragHEndpoint(index: number, which: 'start' | 'end', e: KonvaEventObject<DragEvent>) {
    const segs = [...(guides.hSegments ?? [])];
    const cur = segs[index];
    if (!cur) return;
    const raw = clamp(toSource(e.target.x()), 0, source!.width);
    const snapped = clamp(snap(raw, source!.width, [0, source!.width, ...guides.xs]), 0, source!.width);
    const nextStart = which === 'start' ? Math.min(snapped, cur.end - 4) : cur.start;
    const nextEnd = which === 'end' ? Math.max(snapped, cur.start + 4) : cur.end;
    if (nextStart <= 0 && nextEnd >= source!.width) {
      segs.splice(index, 1);
      const ys = Array.from(new Set([...guides.ys, cur.pos])).sort((a, b) => a - b);
      onGuidesChange({ ...guides, ys, hSegments: segs.length > 0 ? segs : undefined });
    } else {
      segs[index] = { ...cur, start: nextStart, end: nextEnd };
      onGuidesChange({ ...guides, hSegments: segs });
    }
  }

  function deleteVSegment(i: number, e: KonvaEventObject<MouseEvent>) {
    e.cancelBubble = true;
    const next = (guides.vSegments ?? []).filter((_, idx) => idx !== i);
    onGuidesChange({ ...guides, vSegments: next.length > 0 ? next : undefined });
  }

  function deleteHSegment(i: number, e: KonvaEventObject<MouseEvent>) {
    e.cancelBubble = true;
    const next = (guides.hSegments ?? []).filter((_, idx) => idx !== i);
    onGuidesChange({ ...guides, hSegments: next.length > 0 ? next : undefined });
  }

  function moveVertical(index: number, delta: number) {
    const x = clamp(guides.xs[index] + delta, 1, source!.width - 1);
    const xs = Array.from(new Set([...guides.xs.slice(0, index), x, ...guides.xs.slice(index + 1)])).sort((a, b) => a - b);
    onGuidesChange({ ...guides, xs });
  }
  function moveHorizontal(index: number, delta: number) {
    const y = clamp(guides.ys[index] + delta, 1, source!.height - 1);
    const ys = Array.from(new Set([...guides.ys.slice(0, index), y, ...guides.ys.slice(index + 1)])).sort((a, b) => a - b);
    onGuidesChange({ ...guides, ys });
  }

  function addGuidesAt(dispX: number, dispY: number) {
    if (resizeMode || mode !== 'guides' || panMode) return;
    const x = clamp(toSource(dispX), 1, source!.width - 1);
    const y = clamp(toSource(dispY), 1, source!.height - 1);
    const xs = Array.from(new Set([...guides.xs, x])).sort((a, b) => a - b);
    const ys = Array.from(new Set([...guides.ys, y])).sort((a, b) => a - b);
    onGuidesChange({ xs, ys });
  }
  function deleteVertical(i: number, e: KonvaEventObject<MouseEvent>) {
    e.cancelBubble = true;
    onGuidesChange({ ...guides, xs: guides.xs.filter((_, idx) => idx !== i) });
  }
  function deleteHorizontal(i: number, e: KonvaEventObject<MouseEvent>) {
    e.cancelBubble = true;
    onGuidesChange({ ...guides, ys: guides.ys.filter((_, idx) => idx !== i) });
  }

  function onPanDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!panMode) return;
    const el = containerRef.current;
    if (!el) return;
    panRef.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, active: true };
    el.setPointerCapture(e.pointerId);
  }
  function onPanMove(e: React.PointerEvent<HTMLDivElement>) {
    const p = panRef.current;
    if (!p.active) return;
    const el = containerRef.current;
    if (!el) return;
    el.scrollLeft = p.left - (e.clientX - p.x);
    el.scrollTop = p.top - (e.clientY - p.y);
  }
  function onPanUp() {
    panRef.current.active = false;
  }

  function onWheel(e: React.WheelEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setZoom((z) => clamp(z * factor, 0.2, 8));
    }
  }

  const selectedRect = mode === 'guides' && selectedRegionIndex != null && baseSlices[selectedRegionIndex]
    ? baseSlices[selectedRegionIndex]
    : null;

  return (
    <section className="flex h-full min-h-[420px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/70 px-3.5 py-2 dark:border-slate-800 dark:bg-slate-900/80">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">Lienzo</span>
          <span className="rounded-md bg-slate-200/70 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            Original: {source.width} × {source.height} px{source.pdfDpi ? ` · ${source.pdfDpi} DPI` : ''}
          </span>
          {resizeMode ? (
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300" aria-live="polite">
              Nuevo tamaño: {targetDimensions?.width ?? source.width} × {targetDimensions?.height ?? source.height} px
            </span>
          ) : (
            <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300" aria-live="polite">
              {slices.length} cortes previstos
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {onToggleResizeMode && (
            <button
              type="button"
              onClick={onToggleResizeMode}
              className={`${toolBtn} gap-1 ${resizeMode ? '!border-indigo-600 !bg-indigo-600 !text-white' : ''}`}
              title="Cambiar a modo Redimensionar imagen (sin cortar en partes)"
            >
              <span>⇔ Resize</span>
            </button>
          )}
          {!resizeMode && (onUndo || onRedo) && (
            <div className="mr-1 flex items-center gap-1 border-r border-slate-200 pr-2 dark:border-slate-700">
              <button type="button" className={toolBtn} disabled={!canUndo} onClick={onUndo} title="Deshacer (Ctrl+Z)" aria-label="Deshacer">
                ↶
              </button>
              <button type="button" className={toolBtn} disabled={!canRedo} onClick={onRedo} title="Rehacer (Ctrl+Y)" aria-label="Rehacer">
                ↷
              </button>
            </div>
          )}
          <button type="button" className={toolBtn} onClick={() => setZoom((z) => clamp(z / 1.25, 0.2, 8))} aria-label="Alejar" title="Alejar">−</button>
          <span className="min-w-12 text-center text-xs font-semibold text-slate-600 dark:text-slate-300">{Math.round(ds * 100)}%</span>
          <button type="button" className={toolBtn} onClick={() => setZoom((z) => clamp(z * 1.25, 0.2, 8))} aria-label="Acercar" title="Acercar">+</button>
          <button type="button" className={toolBtn} onClick={() => setZoom(1)} title="Ajustar a la pantalla">Ajustar</button>
          <button type="button" className={toolBtn} onClick={() => setZoom(clamp(1 / fit, 0.2, 8))} title="Tamaño real 100%">100%</button>
          <button
            type="button"
            className={`${toolBtn} ${panMode ? '!border-indigo-600 !bg-indigo-600 !text-white' : ''}`}
            onClick={() => setPanMode((p) => !p)}
            title="Arrastrar para desplazar el lienzo"
          >
            Mano
          </button>
          {!resizeMode && onTogglePreview && (
            <button
              type="button"
              onClick={onTogglePreview}
              className={`${toolBtn} ml-1 gap-1.5 ${previewOpen ? '!border-indigo-600 !bg-indigo-50 !text-indigo-700 dark:!border-indigo-500 dark:!bg-indigo-500/20 dark:!text-indigo-200' : ''}`}
              title="Mostrar/ocultar panel de cortes generados"
            >
              <span>Cortes</span>
              {slicesCount > 0 && (
                <span className="rounded-full bg-indigo-600 px-1.5 py-0.2 text-[10px] font-bold text-white">
                  {slicesCount}
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      <div
        ref={containerRef}
        onPointerDown={onPanDown}
        onPointerMove={onPanMove}
        onPointerUp={onPanUp}
        onPointerLeave={onPanUp}
        onWheel={onWheel}
        className={`relative flex flex-1 min-h-0 items-center justify-center overflow-auto bg-[linear-gradient(45deg,#f1f5f9_25%,transparent_25%),linear-gradient(-45deg,#f1f5f9_25%,transparent_25%),linear-gradient(45deg,transparent_75%,#f1f5f9_75%),linear-gradient(-45deg,transparent_75%,#f1f5f9_75%)] bg-[length:16px_16px] bg-[position:0_0,0_8px,8px_-8px,-8px_0] p-3 dark:bg-[linear-gradient(45deg,#0f172a_25%,transparent_25%),linear-gradient(-45deg,#0f172a_25%,transparent_25%),linear-gradient(45deg,transparent_75%,#0f172a_75%),linear-gradient(-45deg,transparent_75%,#0f172a_75%)] ${panMode ? 'cursor-grab active:cursor-grabbing' : ''}`}
      >
        {selectedRect && !resizeMode && (
          <div className="absolute left-1/2 top-2.5 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-xl border border-indigo-200 bg-white/95 px-2.5 py-1 text-[11px] shadow-md backdrop-blur-xs dark:border-indigo-500/40 dark:bg-slate-900/95">
            <span className="font-semibold text-indigo-700 dark:text-indigo-300">
              Región #{(selectedRegionIndex ?? 0) + 1} ({selectedRect.width}×{selectedRect.height})
            </span>
            <button
              type="button"
              onClick={() => onGuidesChange(splitRegionInGuides(guides, selectedRect, 'horizontal', 2, source.width, source.height))}
              className="rounded-md bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-500/20 dark:text-indigo-200"
              title="Añadir 1 corte horizontal solo dentro de esta región"
            >
              + H aquí
            </button>
            <button
              type="button"
              onClick={() => onGuidesChange(splitRegionInGuides(guides, selectedRect, 'vertical', 2, source.width, source.height))}
              className="rounded-md bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-500/20 dark:text-indigo-200"
              title="Añadir 1 corte vertical solo dentro de esta región"
            >
              + V aquí
            </button>
            <button
              type="button"
              onClick={() => onGuidesChange(splitRegionInGuides(guides, selectedRect, 'horizontal', 3, source.width, source.height))}
              className="rounded-md bg-amber-50 px-2 py-0.5 font-semibold text-amber-700 hover:bg-amber-100 dark:bg-amber-500/20 dark:text-amber-300"
              title="Dividir esta región en 3 filas horizontales"
            >
              ÷ 3 filas
            </button>
            <button
              type="button"
              onClick={() => onSelectRegion?.(null)}
              className="rounded px-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              aria-label="Deseleccionar región"
            >
              ×
            </button>
          </div>
        )}
        <div className="relative m-auto shrink-0 shadow-md ring-1 ring-slate-900/10 dark:ring-white/10" style={{ width: dw, height: dh }}>
          <canvas ref={canvasRef} className="block rounded-sm bg-white" />
          {!resizeMode && (
            <Stage
              width={dw}
              height={dh}
              className="absolute left-0 top-0"
              onDblClick={(e) => {
                const pos = e.target.getStage()?.getPointerPosition();
                if (pos) addGuidesAt(pos.x, pos.y);
              }}
            >
              <Layer>
                {slices.map((s, i) => {
                  const isSel = mode === 'guides' && selectedRegionIndex === i;
                  return (
                    <Rect
                      key={i}
                      x={toDisplay(s.x)}
                      y={toDisplay(s.y)}
                      width={Math.max(0, toDisplay(s.width))}
                      height={Math.max(0, toDisplay(s.height))}
                      fill={isSel ? 'rgba(79,70,229,0.12)' : 'transparent'}
                      stroke={isSel ? 'rgba(79,70,229,0.95)' : 'rgba(79,70,229,0.55)'}
                      strokeWidth={isSel ? 2 : 1}
                      listening={mode === 'guides' && !panMode}
                      onClick={() => onSelectRegion?.(isSel ? null : i)}
                    />
                  );
                })}
                {mode === 'grid' && gridLines.xs.map((x, i) => (
                  <Line key={`gx${i}`} points={[toDisplay(x), 0, toDisplay(x), dh]} stroke="rgba(244,63,94,0.9)" strokeWidth={1.5} dash={[6, 4]} listening={false} />
                ))}
                {mode === 'grid' && gridLines.ys.map((y, i) => (
                  <Line key={`gy${i}`} points={[0, toDisplay(y), dw, toDisplay(y)]} stroke="rgba(244,63,94,0.9)" strokeWidth={1.5} dash={[6, 4]} listening={false} />
                ))}
                {mode === 'guides' && guides.xs.map((x, i) => (
                  <Line
                    key={`vx${x}-${i}`}
                    x={toDisplay(x)}
                    y={0}
                    points={[0, 0, 0, dh]}
                    stroke="#f43f5e"
                    strokeWidth={2}
                    draggable={!panMode}
                    tabIndex={0}
                    aria-label={`Guía vertical en ${x} px. Usa flechas para mover, Supr para eliminar.`}
                    dragBoundFunc={(pos) => ({ x: clamp(pos.x, toDisplay(1), toDisplay(source.width - 1)), y: 0 })}
                    onDragEnd={(e) => dragVertical(i, e)}
                    onDblClick={(e) => deleteVertical(i, e)}
                    onKeyDown={(e: KeyboardEvent) => {
                      const step = e.shiftKey ? 10 : 1;
                      if (e.key === 'ArrowLeft') { e.preventDefault(); moveVertical(i, -step); }
                      else if (e.key === 'ArrowRight') { e.preventDefault(); moveVertical(i, step); }
                      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteVertical(i, e as unknown as KonvaEventObject<MouseEvent>); }
                    }}
                    hitStrokeWidth={16}
                  />
                ))}
                {mode === 'guides' && guides.ys.map((y, i) => (
                  <Line
                    key={`hy${y}-${i}`}
                    x={0}
                    y={toDisplay(y)}
                    points={[0, 0, dw, 0]}
                    stroke="#f43f5e"
                    strokeWidth={2}
                    draggable={!panMode}
                    tabIndex={0}
                    aria-label={`Guía horizontal en ${y} px. Usa flechas para mover, Supr para eliminar.`}
                    dragBoundFunc={(pos) => ({ x: 0, y: clamp(pos.y, toDisplay(1), toDisplay(source.height - 1)) })}
                    onDragEnd={(e) => dragHorizontal(i, e)}
                    onDblClick={(e) => deleteHorizontal(i, e)}
                    onKeyDown={(e: KeyboardEvent) => {
                      const step = e.shiftKey ? 10 : 1;
                      if (e.key === 'ArrowUp') { e.preventDefault(); moveHorizontal(i, -step); }
                      else if (e.key === 'ArrowDown') { e.preventDefault(); moveHorizontal(i, step); }
                      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteHorizontal(i, e as unknown as KonvaEventObject<MouseEvent>); }
                    }}
                    hitStrokeWidth={16}
                  />
                ))}
                {mode === 'guides' && (guides.vSegments ?? []).map((seg, i) => (
                  <Fragment key={`vs${seg.pos}-${seg.start}-${seg.end}-${i}`}>
                    <Line
                      x={toDisplay(seg.pos)}
                      y={0}
                      points={[0, toDisplay(seg.start), 0, toDisplay(seg.end)]}
                      stroke="#f59e0b"
                      strokeWidth={2.5}
                      draggable={!panMode}
                      dragBoundFunc={(pos) => ({ x: clamp(pos.x, toDisplay(1), toDisplay(source.width - 1)), y: 0 })}
                      onDragEnd={(e) => dragVSegment(i, e)}
                      onDblClick={(e) => deleteVSegment(i, e)}
                      hitStrokeWidth={16}
                    />
                    <Circle
                      x={toDisplay(seg.pos)}
                      y={toDisplay(seg.start)}
                      radius={5}
                      fill="#ffffff"
                      stroke="#f59e0b"
                      strokeWidth={2}
                      draggable={!panMode}
                      dragBoundFunc={(pos) => ({ x: toDisplay(seg.pos), y: clamp(pos.y, 0, toDisplay(seg.end - 4)) })}
                      onDragEnd={(e) => dragVEndpoint(i, 'start', e)}
                    />
                    <Circle
                      x={toDisplay(seg.pos)}
                      y={toDisplay(seg.end)}
                      radius={5}
                      fill="#ffffff"
                      stroke="#f59e0b"
                      strokeWidth={2}
                      draggable={!panMode}
                      dragBoundFunc={(pos) => ({ x: toDisplay(seg.pos), y: clamp(pos.y, toDisplay(seg.start + 4), dh) })}
                      onDragEnd={(e) => dragVEndpoint(i, 'end', e)}
                    />
                  </Fragment>
                ))}
                {mode === 'guides' && (guides.hSegments ?? []).map((seg, i) => (
                  <Fragment key={`hs${seg.pos}-${seg.start}-${seg.end}-${i}`}>
                    <Line
                      x={0}
                      y={toDisplay(seg.pos)}
                      points={[toDisplay(seg.start), 0, toDisplay(seg.end), 0]}
                      stroke="#f59e0b"
                      strokeWidth={2.5}
                      draggable={!panMode}
                      dragBoundFunc={(pos) => ({ x: 0, y: clamp(pos.y, toDisplay(1), toDisplay(source.height - 1)) })}
                      onDragEnd={(e) => dragHSegment(i, e)}
                      onDblClick={(e) => deleteHSegment(i, e)}
                      hitStrokeWidth={16}
                    />
                    <Circle
                      x={toDisplay(seg.start)}
                      y={toDisplay(seg.pos)}
                      radius={5}
                      fill="#ffffff"
                      stroke="#f59e0b"
                      strokeWidth={2}
                      draggable={!panMode}
                      dragBoundFunc={(pos) => ({ x: clamp(pos.x, 0, toDisplay(seg.end - 4)), y: toDisplay(seg.pos) })}
                      onDragEnd={(e) => dragHEndpoint(i, 'start', e)}
                    />
                    <Circle
                      x={toDisplay(seg.end)}
                      y={toDisplay(seg.pos)}
                      radius={5}
                      fill="#ffffff"
                      stroke="#f59e0b"
                      strokeWidth={2}
                      draggable={!panMode}
                      dragBoundFunc={(pos) => ({ x: clamp(pos.x, toDisplay(seg.start + 4), dw), y: toDisplay(seg.pos) })}
                      onDragEnd={(e) => dragHEndpoint(i, 'end', e)}
                    />
                  </Fragment>
                ))}
              </Layer>
            </Stage>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200/80 bg-slate-50/70 px-3.5 py-1.5 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-400">
        <span>
          {resizeMode
            ? `Modo Resize: exportará la imagen completa a ${targetDimensions?.width ?? source.width} × ${targetDimensions?.height ?? source.height} px sin dividir en partes`
            : mode === 'grid'
              ? 'Rojo = líneas de corte · Índigo = regiones'
              : 'Arrastra las líneas rojas (snap a 1/4, 1/3, 0.5, 2/3, 3/4) · Doble clic añade/elimina'}
        </span>
        <span className="hidden sm:inline">Ctrl + Rueda = Zoom · G/L = Modo</span>
      </div>
    </section>
  );
}
