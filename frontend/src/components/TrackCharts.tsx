import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clock, pace } from "../lib/activity";
import { fmt } from "../lib/nutrition";
import { axis, nearestIndex, quantile, smooth, useCursor, type Cursor, type TrackPoints } from "../lib/track";
import { Segmented } from "./ui";

interface Panel {
  key: string;
  label: string;
  color: string;
  values: (number | null)[];
  low: number;
  high: number;
  format: (v: number) => string;
  area?: boolean;
}

const HEIGHT = 84;

function buildPanels(p: TrackPoints, onFoot: boolean): Panel[] {
  const out: Panel[] = [];
  const add = (key: string, label: string, color: string, values: (number | null)[] | undefined, format: (v: number) => string,
    { from = 0, to = 1, span = 1, area = false } = {}) => {
    if (!values?.some((v) => v !== null)) return;
    let low = quantile(values, from);
    let high = quantile(values, to);
    if (high - low < span) { const mid = (high + low) / 2; low = mid - span / 2; high = mid + span / 2; }
    const margin = (high - low) * 0.08;
    out.push({ key, label, color, values, low: low - margin, high: high + margin, format, area });
  };
  add("alt", "Altitude", "#64748b", p.alt, (v) => `${fmt(v)} m`, { span: 20, area: true });
  // Tracée en vitesse (plus haut = plus rapide) ; les arrêts et les sauts du GPS n'écrasent pas la courbe
  add("v", onFoot ? "Allure" : "Vitesse", "#257de0", p.v && smooth(p.v, p.t), (v) => (onFoot ? (v > 0.4 ? `${pace(1000 / v)}/km` : "à l'arrêt") : `${fmt(v * 3.6, 1)} km/h`),
    { from: 0.03, to: 0.99, span: 0.5 });
  add("fc", "Fréquence cardiaque", "#ec4647", p.fc, (v) => `${fmt(v)} bpm`, { span: 20 });
  add("cad", "Cadence", "#6a4ce2", p.cad && smooth(p.cad, p.t, 8), (v) => `${fmt(v)} ${onFoot ? "pas/min" : "tr/min"}`, { from: 0.05, span: 10 });
  add("w", "Puissance", "#00836a", p.w && smooth(p.w, p.t, 8), (v) => `${fmt(v)} W`, { to: 0.99, span: 40 });
  return out;
}

const STEPS = { distance: [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].map((k) => k * 1000), temps: [60, 120, 300, 600, 900, 1800, 3600, 7200, 14400] };

/** Courbes de la sortie, une par mesure et sur le même axe : le curseur est commun, et suit la carte. */
export default function TrackCharts({ points, cursor, highlight, onFoot }: {
  points: TrackPoints;
  cursor: Cursor;
  highlight: [number, number] | null;
  onFoot: boolean;
}) {
  const axes = useMemo(() => ({ distance: axis(points.d), temps: axis(points.t) }), [points]);
  const [wanted, setWanted] = useState<"distance" | "temps">("distance");
  const mode = axes[wanted] ? wanted : axes.distance ? "distance" : "temps";
  const xs = axes[mode];
  const panels = useMemo(() => buildPanels(points, onFoot), [points, onFoot]);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (!box.current) return;
    const o = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    o.observe(box.current);
    return () => o.disconnect();
  }, [xs, panels.length]);

  const seek = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (!xs || !box.current) return;
    const r = box.current.getBoundingClientRect();
    cursor.set(nearestIndex(xs, (Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))) * xs[xs.length - 1]));
  }, [xs, cursor]);

  if (!xs || !panels.length) return null;
  const total = xs[xs.length - 1];
  const step = STEPS[mode].find((s) => total / s <= (width < 500 ? 5 : 9)) ?? total;
  const ticks = Array.from({ length: Math.floor(total / step) + 1 }, (_, i) => i * step);
  const tickLabel = (v: number) => (mode === "distance" ? `${fmt(v / 1000, step < 1000 ? 1 : 0)} km` : v ? clock(v) : "0");

  function onKey(e: KeyboardEvent) {
    const jump = { ArrowRight: 1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
    if (!jump) return;
    e.preventDefault();
    const size = Math.max(1, Math.round(xs!.length / 100));
    cursor.set(Math.min(xs!.length - 1, Math.max(0, (cursor.get() ?? 0) + jump * size)));
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Readout points={points} cursor={cursor} panels={panels} />
        {axes.distance && axes.temps && (
          <Segmented value={mode} onChange={setWanted} options={[{ value: "distance", label: "Distance" }, { value: "temps", label: "Temps" }]} />
        )}
      </div>
      <div ref={box} className="relative touch-pan-y select-none rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-brand-100"
        tabIndex={0} role="group" aria-label="Courbes de la sortie : flèches gauche et droite pour se déplacer"
        onPointerMove={seek} onPointerDown={seek} onPointerLeave={(e) => e.pointerType === "mouse" && cursor.set(null)} onKeyDown={onKey}>
        {width > 0 && panels.map((p) => <PanelPlot key={p.key} panel={p} xs={xs} width={width} ticks={ticks} highlight={highlight} />)}
        <div className="relative h-4 text-[11px] text-slate-500">
          {ticks.map((v) => (
            <span key={v} className="absolute whitespace-nowrap" style={{ left: `${(v / total) * 100}%`, transform: v === 0 ? "none" : v / total > 0.95 ? "translateX(-100%)" : "translateX(-50%)" }}>
              {tickLabel(v)}
            </span>
          ))}
        </div>
        <CursorLine cursor={cursor} xs={xs} />
      </div>
    </div>
  );
}

const y = (p: Panel, v: number) => HEIGHT - ((Math.min(p.high, Math.max(p.low, v)) - p.low) / (p.high - p.low)) * HEIGHT;

const PanelPlot = memo(function PanelPlot({ panel: p, xs, width, ticks, highlight }: {
  panel: Panel; xs: number[]; width: number; ticks: number[]; highlight: [number, number] | null;
}) {
  const total = xs[xs.length - 1];
  const x = (v: number) => (v / total) * width;
  const { line, area } = useMemo(() => {
    let line = "";
    let area = "";
    let start: number | null = null;
    let last = 0;
    p.values.forEach((v, i) => {
      if (v === null) return;
      const px = (xs[i] / total) * width;
      line += `${start === null ? "M" : "L"}${px.toFixed(1)} ${y(p, v).toFixed(1)}`;
      start ??= px;
      last = px;
    });
    if (p.area && start !== null) area = `${line}L${last.toFixed(1)} ${HEIGHT}L${(start as number).toFixed(1)} ${HEIGHT}Z`;
    return { line, area };
  }, [p, xs, width, total]);
  const known = p.values.filter((v): v is number => v !== null);
  const top = known.reduce((a, b) => Math.max(a, b), -Infinity);
  const bottom = known.reduce((a, b) => Math.min(a, b), Infinity);

  return (
    <div className="mb-2">
      <div className="mb-0.5 flex items-baseline justify-between text-xs">
        <span className="flex items-center gap-1.5 font-medium text-slate-700"><span className="h-0.5 w-3 rounded" style={{ background: p.color }} />{p.label}</span>
        <span className="text-slate-500">
          {/* Les moyennes officielles sont en haut de la page : ici, seulement l'étendue de la courbe */}
          {p.key === "alt" ? `${p.format(bottom)} à ${p.format(top)}` : `max ${p.format(top)}`}
        </span>
      </div>
      <svg width={width} height={HEIGHT} className="block overflow-visible" aria-hidden>
        {highlight && <rect x={x(xs[highlight[0]])} width={Math.max(2, x(xs[highlight[1]]) - x(xs[highlight[0]]))} height={HEIGHT} fill="#0f172a" opacity={0.08} />}
        {ticks.map((v) => <line key={v} x1={x(v)} x2={x(v)} y1={0} y2={HEIGHT} stroke="#e7e7e7" />)}
        <line x1={0} x2={width} y1={HEIGHT} y2={HEIGHT} stroke="#c2c2c2" />
        {p.area && <path d={area} fill={p.color} opacity={0.22} />}
        <path d={line} fill="none" stroke={p.color} strokeWidth={p.area ? 1.5 : 1.75} strokeLinejoin="round" />
      </svg>
    </div>
  );
});

function CursorLine({ cursor, xs }: { cursor: Cursor; xs: number[] }) {
  const i = useCursor(cursor);
  if (i === null || i >= xs.length) return null;
  return (
    <div className="pointer-events-none absolute bottom-4 top-0 w-px bg-slate-800/70" style={{ left: `${(xs[i] / xs[xs.length - 1]) * 100}%` }}
/>
  );
}

/** Valeurs au point survolé ; sans survol, ce qu'il faut faire pour les voir. */
function Readout({ points, cursor, panels }: { points: TrackPoints; cursor: Cursor; panels: Panel[] }) {
  const i = useCursor(cursor);
  if (i === null) return <p className="min-h-[2.5rem] text-xs text-slate-500 sm:min-h-0">Glisse sur les courbes{points.lat ? " ou sur la carte" : ""} pour lire chaque point.</p>;
  const d = points.d?.[i];
  const t = points.t?.[i];
  const temp = points.temp?.[i];
  return (
    <p className="flex min-h-[2.5rem] flex-wrap gap-x-3 text-xs text-slate-600 sm:min-h-0" aria-live="polite">
      {d !== null && d !== undefined && <b className="text-slate-900">{fmt(d / 1000, 2)} km</b>}
      {t !== null && t !== undefined && <b className="text-slate-900">{clock(t)}</b>}
      {panels.map((p) => {
        const v = p.values[i];
        return v === null || v === undefined ? null : (
          <span key={p.key} className="inline-flex items-center gap-1"><span className="h-0.5 w-2.5 rounded" style={{ background: p.color }} />{p.format(v)}</span>
        );
      })}
      {temp !== null && temp !== undefined && <span>{fmt(temp)} °C</span>}
    </p>
  );
}
