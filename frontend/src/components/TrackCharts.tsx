import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ZoomIn, ZoomOut } from "lucide-react";
import { clock, pace } from "../lib/activity";
import { fmt } from "../lib/nutrition";
import { axis, nearestIndex, quantile, smooth, useCursor, zoomTo, type Cursor, type Run, type TrackPoints } from "../lib/track";
import { Segmented } from "./ui";

interface Measure {
  key: string;
  label: string;
  color: string;
  values: (number | null)[];
  format: (v: number) => string;
  /** Bornes de l'échelle : parts des valeurs laissées dehors, et écart minimal */
  from: number;
  to: number;
  span: number;
  area: boolean;
  /** Deuxième courbe, sur la même échelle */
  other?: { label: string; color: string; values: (number | null)[] };
}

/** Une mesure, avec l'échelle de la partie affichée. */
interface Panel extends Measure {
  low: number;
  high: number;
}

const HEIGHT = 84;

/** `calm` : secondes de lissage de la vitesse, trop hachée sans ça ; `vap` : avec l'allure ajustée à la pente. */
function measures(p: TrackPoints, onFoot: boolean, calm: number, vap: boolean): Measure[] {
  const out: Measure[] = [];
  const add = (key: string, label: string, color: string, values: (number | null)[] | undefined, format: (v: number) => string,
    { from = 0, to = 1, span = 1, area = false } = {}) => {
    if (values?.some((v) => v !== null)) out.push({ key, label, color, values, format, from, to, span, area });
  };
  add("alt", "Altitude", "#64748b", p.alt, (v) => `${fmt(v)} m`, { span: 20, area: true });
  // Tracée en vitesse (plus haut = plus rapide) ; les arrêts et les sauts du GPS n'écrasent pas la courbe
  add("v", onFoot ? "Allure" : "Vitesse", "#257de0", p.v && smooth(p.v, p.t, calm), (v) => (onFoot ? (v > 0.4 ? `${pace(1000 / v)}/km` : "à l'arrêt") : `${fmt(v * 3.6, 1)} km/h`),
    { from: 0.03, to: 0.99, span: 0.5 });
  const speed = out.find((m) => m.key === "v");
  if (speed && vap && p.vap) speed.other = { label: "VAP", color: "#e5642a", values: smooth(p.vap, p.t, calm) };
  add("fc", "Fréquence cardiaque", "#ec4647", p.fc, (v) => `${fmt(v)} bpm`, { span: 20 });
  add("cad", "Cadence", "#6a4ce2", p.cad && smooth(p.cad, p.t, Math.min(8, calm)), (v) => `${fmt(v)} ${onFoot ? "pas/min" : "tr/min"}`, { from: 0.05, span: 10 });
  add("w", "Puissance", "#00836a", p.w && smooth(p.w, p.t, Math.min(8, calm)), (v) => `${fmt(v)} W`, { to: 0.99, span: 40 });
  return out;
}

/** Échelle ajustée à la partie affichée : en zoomant, les petites variations se voient. */
function scaled(m: Measure, [a, b]: Run): Panel {
  const shown = [...m.values.slice(a, b + 1), ...(m.other?.values.slice(a, b + 1) ?? [])];
  let low = quantile(shown, m.from);
  let high = quantile(shown, m.to);
  if (high - low < m.span) { const mid = (high + low) / 2; low = mid - m.span / 2; high = mid + m.span / 2; }
  const margin = (high - low) * 0.08;
  return { ...m, low: low - margin, high: high + margin };
}

const STEPS = { distance: [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].map((k) => k * 1000), temps: [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400] };
const MIN_SPAN = { distance: 100, temps: 30 };
const DRAG_PX = 8;   // en dessous, la souris a juste cliqué

/**
 * Courbes de la sortie, une par mesure et sur le même axe : le curseur est commun, et suit la carte.
 * Zoom : tirer à la souris, écarter deux doigts, pincer le pavé tactile, ou les boutons ; `onZoom` reçoit la partie affichée.
 */
export default function TrackCharts({ points, cursor, highlight, onFoot, vap = false, onZoom, action }: {
  points: TrackPoints;
  cursor: Cursor;
  highlight: Run | null;
  onFoot: boolean;
  vap?: boolean;
  onZoom?: (part: Run | null) => void;
  /** Bouton à côté de la portion choisie ou affichée */
  action?: ReactNode;
}) {
  const axes = useMemo(() => ({ distance: axis(points.d), temps: axis(points.t) }), [points]);
  const [wanted, setWanted] = useState<"distance" | "temps">("distance");
  const mode = axes[wanted] ? wanted : axes.distance ? "distance" : "temps";
  const xs = axes[mode];
  const [zoom, setZoom] = useState<Run | null>(null);
  // Bornes exactes, entre deux points : sans elles, les petits déplacements se perdraient en zoomant fort
  const exact = useRef<[number, number] | null>(null);
  // Un arrêt ne fait aucune distance : zoomé dessus en temps, il n'a pas de largeur en distance
  const part = zoom && xs && xs[zoom[1]] > xs[zoom[0]] ? zoom : null;
  const [first, last] = part ?? [0, (xs?.length ?? 1) - 1];
  // Plus on zoome, moins la vitesse est lissée : le détail apparaît
  const shownS = axes.temps ? axes.temps[last] - axes.temps[first] : Infinity;
  const calm = shownS < 300 ? 5 : shownS < 1200 ? 8 : 15;
  const all = useMemo(() => measures(points, onFoot, calm, vap), [points, onFoot, calm, vap]);
  const panels = useMemo(() => all.map((m) => scaled(m, [first, last])), [all, first, last]);
  const box = useRef<HTMLDivElement>(null);
  const [select, setSelect] = useState<[number, number] | null>(null);   // tirée à la souris, en parts de la largeur
  const fingers = useRef(new Map<number, number>());
  const pinch = useRef<{ a: number; b: number } | null>(null);   // valeurs de l'axe sous les deux doigts
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (!box.current) return;
    const o = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    o.observe(box.current);
    return () => o.disconnect();
  }, [xs, all.length]);

  // La carte suit une fois le geste fini : la redessiner à chaque mouvement saccaderait
  useEffect(() => {
    if (!onZoom) return;
    const t = window.setTimeout(() => onZoom(part), 200);
    return () => window.clearTimeout(t);
  }, [first, last, !part]);

  const low = xs?.[first] ?? 0;
  const high = xs?.[last] ?? 0;
  const bounds = (): [number, number] => exact.current ?? [low, high];
  function show(from: number, to: number) {
    const z = xs && zoomTo(xs, from, to, MIN_SPAN[mode]);
    exact.current = z ? [z.low, z.high] : null;
    setZoom(z ? z.part : null);
  }
  const reset = () => { exact.current = null; setZoom(null); };
  /** Agrandit (moins de 1) ou réduit autour d'une valeur de l'axe, qui ne bouge pas à l'écran. */
  function scaleBy(factor: number, around: number) {
    const [a, b] = bounds();
    const size = Math.max((b - a) * factor, MIN_SPAN[mode]);
    const from = around - ((around - a) / (b - a)) * size;
    show(from, from + size);
  }
  /** Avance ou recule, en parts de la largeur affichée. */
  function shift(share: number) {
    const [a, b] = bounds();
    show(a + share * (b - a), b + share * (b - a));
  }

  // Écouteurs posés à la main : React ne permet pas d'empêcher la page de zoomer ou de défiler à la place des courbes
  const wheel = useRef<(e: WheelEvent) => void>(() => undefined);
  wheel.current = (e) => {
    if (!box.current) return;
    const r = box.current.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {   // pavé tactile pincé, ou Ctrl + molette
      e.preventDefault();
      scaleBy(Math.exp(Math.max(-40, Math.min(40, e.deltaY)) * 0.01), low + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (high - low));
    } else if (part && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      shift(e.deltaX / r.width);
    }
  };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => wheel.current(e);
    const onTouch = (e: TouchEvent) => { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("touchstart", onTouch, { passive: false });
    el.addEventListener("touchmove", onTouch, { passive: false });
    return () => { el.removeEventListener("wheel", onWheel); el.removeEventListener("touchstart", onTouch); el.removeEventListener("touchmove", onTouch); };
  }, [xs, all.length]);

  if (!xs || !panels.length) return null;
  const total = xs[xs.length - 1];
  const size = high - low;
  const step = STEPS[mode].find((s) => size / s <= (width < 500 ? 5 : 9)) ?? size;
  const ticks = Array.from({ length: Math.floor(high / step) - Math.ceil(low / step) + 1 }, (_, i) => (Math.ceil(low / step) + i) * step);
  const tickLabel = (v: number) => (mode === "distance" ? `${fmt(v / 1000, step < 100 ? 2 : step < 1000 ? 1 : 0)} km` : v ? clock(v) : "0");
  const share = (e: { clientX: number }) => {
    const r = box.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  };
  const seek = (f: number) => cursor.set(nearestIndex(xs, low + f * size));

  function onDown(e: PointerEvent<HTMLDivElement>) {
    const f = share(e);
    if (e.pointerType === "mouse") {
      if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); setSelect([f, f]); }
    } else {
      fingers.current.set(e.pointerId, f);
      const [a, b] = [...fingers.current.values()];
      if (b !== undefined) { pinch.current = { a: low + a * size, b: low + b * size }; cursor.set(null); return; }
    }
    seek(f);
  }
  function onMove(e: PointerEvent<HTMLDivElement>) {
    const f = share(e);
    if (fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, f);
    const [a, b] = [...fingers.current.values()];
    if (pinch.current && b !== undefined) {
      // Ce qui était sous chaque doigt y reste
      if (Math.abs(b - a) < 0.04) return;
      const wide = Math.max((pinch.current.b - pinch.current.a) / (b - a), 0);
      if (wide) { const from = pinch.current.a - a * wide; show(from, from + wide); }
      return;
    }
    if (pinch.current) return;   // un doigt encore posé après avoir zoomé
    if (select) setSelect([select[0], f]);
    seek(f);
  }
  function onUp(e: PointerEvent<HTMLDivElement>) {
    fingers.current.delete(e.pointerId);
    if (!fingers.current.size) pinch.current = null;
    if (!select) return;
    const [a, b] = [Math.min(...select), Math.max(...select)];
    if (e.type === "pointerup" && (b - a) * width >= DRAG_PX) show(low + a * size, low + b * size);
    setSelect(null);
  }

  /** Le point lu, s'il est visible ; sinon le milieu. */
  function middle() {
    const i = cursor.get();
    return i !== null && i >= first && i <= last ? xs![i] : (low + high) / 2;
  }

  function onKey(e: KeyboardEvent) {
    const i = cursor.get();
    const jump = { ArrowRight: 1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
    if (e.ctrlKey || e.metaKey) return;   // le zoom de la page
    if (e.key === "+" || e.key === "=") scaleBy(0.5, middle());
    else if (e.key === "-") scaleBy(2, middle());
    else if (e.key === "Escape" && part) reset();
    else if (jump) {
      const next = Math.min(last, Math.max(first, (i ?? first) + jump * Math.max(1, Math.round((last - first) / 100))));
      cursor.set(next);
      // Au bord, la partie affichée avance
      if (part && next === i) shift(jump > 0 ? 0.25 : -0.25);
    } else return;
    e.preventDefault();
  }
  const far = (i: number, v: number) => Math.abs(xs[i] - v) > size * 0.02;
  // Tranche déjà affichée en entier : rien à marquer, ni à proposer
  const aim = highlight && (far(highlight[0], low) || far(highlight[1], high)) ? highlight : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Readout points={points} cursor={cursor} panels={panels} />
        <div className="flex items-center gap-2">
          <div className="flex rounded-xl border border-slate-300 bg-white" role="group" aria-label="Zoom des courbes">
            <button type="button" className="p-2 text-slate-700 disabled:opacity-35" aria-label="Zoomer" onClick={() => scaleBy(0.5, middle())}><ZoomIn className="h-4 w-4" /></button>
            <button type="button" className="border-l border-slate-200 p-2 text-slate-700 disabled:opacity-35" aria-label="Dézoomer" disabled={!part} onClick={() => scaleBy(2, middle())}><ZoomOut className="h-4 w-4" /></button>
          </div>
          {axes.distance && axes.temps && (
            <Segmented value={mode} onChange={(m) => { exact.current = null; setWanted(m); }} options={[{ value: "distance", label: "Distance" }, { value: "temps", label: "Temps" }]} />
          )}
        </div>
      </div>
      <div ref={box} className="relative touch-pan-y select-none rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-brand-100"
        tabIndex={0} role="group" aria-label="Courbes de la sortie : flèches gauche et droite pour se déplacer"
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onDoubleClick={reset}
        onPointerLeave={(e) => e.pointerType === "mouse" && cursor.set(null)} onKeyDown={onKey}>
        {width > 0 && panels.map((p) => <PanelPlot key={p.key} panel={p} xs={xs} first={first} last={last} width={width} step={step} highlight={aim} />)}
        <div className="relative h-4 text-[11px] text-slate-500">
          {ticks.map((v) => (
            <span key={v} className="absolute whitespace-nowrap" style={{ left: `${((v - low) / size) * 100}%`, transform: (v - low) / size < 0.04 ? "none" : (v - low) / size > 0.95 ? "translateX(-100%)" : "translateX(-50%)" }}>
              {tickLabel(v)}
            </span>
          ))}
        </div>
        <CursorLine cursor={cursor} xs={xs} first={first} last={last} />
        {select && Math.abs(select[1] - select[0]) * width >= DRAG_PX && (
          <div className="pointer-events-none absolute bottom-4 top-0 border-x border-brand-600 bg-brand-500/15"
            style={{ left: `${Math.min(...select) * 100}%`, width: `${Math.abs(select[1] - select[0]) * 100}%` }} />
        )}
      </div>
      {part && <Overview measure={all.find((m) => m.key === "alt") ?? all[0]} xs={xs} low={low} high={high} total={total} width={width} onMove={(from) => { const [a, b] = bounds(); show(from, from + b - a); }} />}
      {/* Sous les courbes : en apparaissant pendant le geste, rien ne se décale sous les doigts */}
      {(part || aim) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-100 px-3 py-1.5 text-xs text-slate-700">
          {part ? <PartSummary points={points} part={part} onFoot={onFoot} vap={vap} /> : <span>Une portion est choisie.</span>}
          <span className="flex flex-wrap gap-1">
            {action}
            {aim && <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => show(xs[aim[0]], xs[aim[1]])}>Zoomer sur la portion</button>}
            {part && <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={reset}>Tout voir</button>}
          </span>
        </div>
      )}
    </div>
  );
}

const signed = (v: number) => `${v > 0 ? "+" : ""}${fmt(v)}`;

/** « 143 à 175 bpm » : l'unité une seule fois. */
function range(a: string, b: string): string {
  const unit = /(\s\D+|\/km)$/;
  return `${unit.exec(a)?.[0] === unit.exec(b)?.[0] ? a.replace(unit, "") : a} à ${b}`;
}

const y = (p: Panel, v: number) => HEIGHT - ((Math.min(p.high, Math.max(p.low, v)) - p.low) / (p.high - p.low)) * HEIGHT;

const PanelPlot = memo(function PanelPlot({ panel: p, xs, first, last: end, width, step, highlight }: {
  panel: Panel; xs: number[]; first: number; last: number; width: number; step: number; highlight: Run | null;
}) {
  const low = xs[first];
  const size = xs[end] - low;
  const zoomed = first > 0 || end < xs.length - 1;
  const x = (v: number) => ((v - low) / size) * width;
  const ticks = Array.from({ length: Math.floor(xs[end] / step) - Math.ceil(low / step) + 1 }, (_, i) => (Math.ceil(low / step) + i) * step);
  const { line, area, other } = useMemo(() => {
    const draw = (values: (number | null)[]) => {
      let line = "";
      let start: number | null = null;
      let last = 0;
      for (let i = first; i <= end; i++) {
        const v = values[i];
        if (v === null) continue;
        const px = ((xs[i] - low) / size) * width;
        line += `${start === null ? "M" : "L"}${px.toFixed(1)} ${y(p, v).toFixed(1)}`;
        start ??= px;
        last = px;
      }
      return { line, area: p.area && start !== null ? `${line}L${last.toFixed(1)} ${HEIGHT}L${(start as number).toFixed(1)} ${HEIGHT}Z` : "" };
    };
    return { ...draw(p.values), other: p.other && draw(p.other.values).line };
  }, [p, xs, first, end, low, size, width]);
  const known = p.values.slice(first, end + 1).filter((v): v is number => v !== null);
  const marked = highlight && highlight[1] > first && highlight[0] < end ? [Math.max(highlight[0], first), Math.min(highlight[1], end)] : null;
  const top = known.reduce((a, b) => Math.max(a, b), -Infinity);
  const bottom = known.reduce((a, b) => Math.min(a, b), Infinity);

  return (
    <div className="mb-2">
      <div className="mb-0.5 flex items-baseline justify-between text-xs">
        <span className="flex items-center gap-1.5 font-medium text-slate-700"><span className="h-0.5 w-3 rounded" style={{ background: p.color }} />{p.label}
          {p.other && <><span className="ml-2 h-0.5 w-3 rounded" style={{ background: p.other.color }} />{p.other.label}</>}
        </span>
        <span className="text-slate-500">
          {/* Les moyennes officielles sont en haut de la page : ici, seulement l'étendue de la courbe */}
          {!known.length ? "" : p.key === "alt" || zoomed ? range(p.format(bottom), p.format(top)) : `max ${p.format(top)}`}
        </span>
      </div>
      <svg width={width} height={HEIGHT} className="block max-w-full overflow-visible" aria-hidden>
        {marked && <rect x={x(xs[marked[0]])} width={Math.max(2, x(xs[marked[1]]) - x(xs[marked[0]]))} height={HEIGHT} fill="#0f172a" opacity={0.08} />}
        {ticks.map((v) => <line key={v} x1={x(v)} x2={x(v)} y1={0} y2={HEIGHT} stroke="#e7e7e7" />)}
        <line x1={0} x2={width} y1={HEIGHT} y2={HEIGHT} stroke="#c2c2c2" />
        {p.area && <path d={area} fill={p.color} opacity={0.22} />}
        {other && <path d={other} fill="none" stroke={p.other!.color} strokeWidth={1.75} strokeLinejoin="round" />}
        <path d={line} fill="none" stroke={p.color} strokeWidth={p.area ? 1.5 : 1.75} strokeLinejoin="round" />
      </svg>
    </div>
  );
});

/** Toute la sortie en petit, avec la partie affichée : la faire glisser pour avancer ou reculer. */
function Overview({ measure, xs, low, high, total, width, onMove }: {
  measure: Measure; xs: number[]; low: number; high: number; total: number; width: number; onMove: (from: number) => void;
}) {
  const grab = useRef<number | null>(null);   // écart entre le doigt et le début de la partie affichée
  const line = useMemo(() => {
    const p = scaled(measure, [0, xs.length - 1]);
    const every = Math.max(1, Math.floor(xs.length / 300));
    return p.values.flatMap((v, i) => (v === null || i % every ? [] : [`${((xs[i] / total) * width).toFixed(1)} ${(3 + (y(p, v) / HEIGHT) * 26).toFixed(1)}`])).join("L");
  }, [measure, xs, total, width]);
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return ((e.clientX - r.left) / r.width) * total;
  };
  return (
    <div className="relative h-8 cursor-grab touch-none select-none overflow-hidden rounded-lg bg-slate-100 active:cursor-grabbing" role="group" aria-label="Partie affichée, dans toute la sortie : à faire glisser"
      onPointerDown={(e) => {
        const v = at(e);
        e.currentTarget.setPointerCapture(e.pointerId);
        grab.current = v >= low && v <= high ? v - low : (high - low) / 2;
        onMove(v - grab.current);
      }}
      onPointerMove={(e) => { if (grab.current !== null) onMove(at(e) - grab.current); }}
      onPointerUp={() => { grab.current = null; }} onPointerCancel={() => { grab.current = null; }}>
      <svg width={width} height={32} className="block max-w-full" aria-hidden>{line && <path d={`M${line}`} fill="none" stroke="#94a3b8" strokeWidth={1.25} />}</svg>
      <div className="absolute inset-y-0 min-w-[10px] rounded-md border-2 border-brand-600 bg-brand-500/20" style={{ left: `${(low / total) * 100}%`, width: `${((high - low) / total) * 100}%` }} />
    </div>
  );
}

/** Chiffres de la partie affichée. */
function PartSummary({ points, part: [a, b], onFoot, vap }: { points: TrackPoints; part: Run; onFoot: boolean; vap: boolean }) {
  const text = useMemo(() => {
    const [d, t] = [axis(points.d), axis(points.t)];
    const metres = d ? d[b] - d[a] : 0;
    const seconds = t ? t[b] - t[a] : 0;
    let beats = 0;
    let time = 0;
    if (points.fc) for (let i = a + 1; i <= b; i++) {
      const fc = points.fc[i];
      const s = t ? t[i] - t[i - 1] : 1;
      if (fc !== null) { beats += fc * s; time += s; }
    }
    const speed = seconds ? metres / seconds : 0;
    // Même rapport que celui des deux courbes, appliqué à l'allure de la partie
    let run = 0;
    let adjusted = 0;
    if (vap && points.v && points.vap) for (let i = a + 1; i <= b; i++) {
      const s = t ? t[i] - t[i - 1] : 1;
      run += (points.v[i] ?? 0) * s;
      adjusted += (points.vap[i] ?? 0) * s;
    }
    const known = points.alt?.slice(a, b + 1).filter((v): v is number => v !== null) ?? [];
    const slope = points.pente && metres > 0 && known.length > 1 ? ((known[known.length - 1] - known[0]) / metres) * 100 : 0;
    return [
      metres > 0 && `${fmt(metres / 1000, 2)} km`, seconds > 0 && clock(seconds),
      speed > 0.2 && (onFoot ? `${pace(1 / speed * 1000)}/km` : `${fmt(speed * 3.6, 1)} km/h`), speed > 0.2 && run > 0 && `VAP ${pace((1000 / speed) * (run / adjusted))}/km`,
      Math.abs(slope) >= 1 && `pente ${signed(slope)} %`, time > 0 && `${fmt(beats / time)} bpm en moyenne`,
    ].filter(Boolean).join(" · ");
  }, [points, a, b, onFoot, vap]);
  return <span><b className="text-slate-900">Partie affichée</b> : {text}</span>;
}

function CursorLine({ cursor, xs, first, last }: { cursor: Cursor; xs: number[]; first: number; last: number }) {
  const i = useCursor(cursor);
  if (i === null || i < first || i > last) return null;
  return (
    <div className="pointer-events-none absolute bottom-4 top-0 w-px bg-slate-800/70" style={{ left: `${((xs[i] - xs[first]) / (xs[last] - xs[first])) * 100}%` }}
/>
  );
}

const TOUCH = () => window.matchMedia("(pointer: coarse)").matches;

/** Valeurs au point survolé ; sans survol, ce qu'il faut faire pour les voir. */
function Readout({ points, cursor, panels }: { points: TrackPoints; cursor: Cursor; panels: Panel[] }) {
  const i = useCursor(cursor);
  // Sur téléphone : autant de lignes avec ou sans valeurs, pour que les courbes ne bougent pas sous le doigt
  const room = panels.some((p) => p.other) ? "min-h-[3rem]" : "min-h-[2.5rem]";
  if (i === null) return <p className={`${room} text-xs text-slate-500 sm:min-h-0`}>{TOUCH() ? "Glisse un doigt pour lire les courbes, écarte deux doigts pour zoomer." : "Passe la souris sur les courbes pour les lire, tire pour zoomer sur une partie."}</p>;
  const d = points.d?.[i];
  const t = points.t?.[i];
  const temp = points.temp?.[i];
  const slope = points.pente?.[i];
  return (
    <p className={`flex ${room} flex-wrap content-start gap-x-3 text-xs text-slate-600 sm:min-h-0`} aria-live="polite">
      {d !== null && d !== undefined && <b className="text-slate-900">{fmt(d / 1000, 2)} km</b>}
      {t !== null && t !== undefined && <b className="text-slate-900">{clock(t)}</b>}
      {panels.map((p) => {
        const v = p.values[i];
        const o = p.other?.values[i];
        return v === null || v === undefined ? null : (
          <span key={p.key} className="inline-flex items-center gap-1">
            <span className="h-0.5 w-2.5 rounded" style={{ background: p.color }} />{p.format(v)}
            {p.key === "alt" && slope !== null && slope !== undefined && <span>({signed(slope)} %)</span>}
            {o !== null && o !== undefined && o > 0.4 && <><span className="ml-2 h-0.5 w-2.5 rounded" style={{ background: p.other!.color }} />{p.other!.label} {p.format(o)}</>}
          </span>
        );
      })}
      {temp !== null && temp !== undefined && <span>{fmt(temp)} °C</span>}
    </p>
  );
}
