import { useState } from 'react';
import { saveAs } from 'file-saver';
import type { OptimizationLevel, OutputFormat, SourceImage } from '../types';
import { formatBytes } from '../utils/format';
import { optimizeCanvasToBlob, type OptimizeResult } from '../utils/optimizeImage';

interface Props {
  source: SourceImage;
  format: OutputFormat;
  quality: number;
  enabled: boolean;
  level: OptimizationLevel;
  onEnabledChange: (enabled: boolean) => void;
  onLevelChange: (level: OptimizationLevel) => void;
}

const label = 'text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400';
const hint = 'text-[11px] text-slate-500 dark:text-slate-400';

const LEVELS: Array<{ id: OptimizationLevel; title: string; desc: string }> = [
  { id: 'lossless', title: 'Suave', desc: 'Máxima fidelidad' },
  { id: 'balanced', title: 'TinyPNG', desc: 'Equilibrado (Rec.)' },
  { id: 'aggressive', title: 'Máximo', desc: 'Menor peso' },
];

function extFor(format: OutputFormat): string {
  if (format === 'image/jpeg') return 'jpg';
  if (format === 'image/webp') return 'webp';
  return 'png';
}

export function OptimizePanel({
  source,
  format,
  quality,
  enabled,
  level,
  onEnabledChange,
  onLevelChange,
}: Props) {
  const [running, setRunning] = useState(false);
  const [resultEntry, setResultEntry] = useState<{ key: string; data: OptimizeResult } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const currentKey = `${source.name}:${source.width}x${source.height}:${format}:${quality}:${level}`;
  const result = resultEntry?.key === currentKey ? resultEntry.data : null;

  async function runOptimize() {
    setRunning(true);
    setErr(null);
    try {
      const r = await optimizeCanvasToBlob(source.canvas, format, quality, level);
      setResultEntry({ key: currentKey, data: r });
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No se pudo optimizar la imagen.');
    } finally {
      setRunning(false);
    }
  }

  function downloadOptimized() {
    if (!result) return;
    const base = source.name.replace(/\.[^.]+$/, '') || 'imagen';
    saveAs(result.blob, `${base}-optimizada.${extFor(format)}`);
  }

  return (
    <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-2.5 dark:border-emerald-900/60 dark:bg-emerald-500/10">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <span className={label}>Optimizar imagen (tipo TinyPNG)</span>
          <p className={`${hint} mt-0.5`}>Reduce peso sin pérdida visual apreciable.</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          onClick={() => onEnabledChange(!enabled)}
          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-400 ${
            enabled ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'
          }`}
          title="Aplicar optimización automática a todos los cortes y exportaciones"
        >
          <span
            className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition ${
              enabled ? 'translate-x-4' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

      <div className="mt-2 grid grid-cols-3 gap-1">
        {LEVELS.map((l) => (
          <button
            key={l.id}
            type="button"
            onClick={() => onLevelChange(l.id)}
            className={`rounded-lg border px-1.5 py-1 text-center text-[11px] transition ${
              level === l.id
                ? 'border-emerald-600 bg-emerald-600 font-semibold text-white'
                : 'border-slate-300 bg-white text-slate-700 hover:border-emerald-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            <span className="block leading-tight">{l.title}</span>
            <span className={`block text-[9px] ${level === l.id ? 'text-emerald-100' : 'text-slate-400'}`}>{l.desc}</span>
          </button>
        ))}
      </div>

      <div className="mt-2 flex items-center gap-1.5">
        <button
          type="button"
          onClick={runOptimize}
          disabled={running}
          className="inline-flex flex-1 items-center justify-center rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-50 disabled:opacity-50 dark:border-emerald-700 dark:bg-slate-800 dark:text-emerald-300 dark:hover:bg-slate-700"
        >
          {running ? 'Optimizando…' : 'Optimizar imagen ahora'}
        </button>
        {result && (
          <button
            type="button"
            onClick={downloadOptimized}
            className="inline-flex items-center justify-center rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-500"
          >
            Descargar
          </button>
        )}
      </div>

      {err && <p className="mt-1.5 text-[11px] text-red-600 dark:text-red-400">{err}</p>}

      {result && (
        <div className="mt-2 flex items-center justify-between rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-[11px] dark:border-emerald-800 dark:bg-slate-900">
          <span className="text-slate-600 dark:text-slate-300">
            {formatBytes(result.originalBytes)} → <strong className="text-slate-900 dark:text-slate-100">{formatBytes(result.optimizedBytes)}</strong>
          </span>
          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
            -{result.savedPercent}%
          </span>
        </div>
      )}
    </div>
  );
}
