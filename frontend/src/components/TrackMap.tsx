import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Maximize2, Minimize2, Mountain } from "lucide-react";
import { pace } from "../lib/activity";
import { BASES, END, HIGHLIGHT, START, inFrance, type BaseKey, type MapLines, type PlacedPoint } from "../lib/mapBases";
import { fmt } from "../lib/nutrition";
import { TERRAINS, quantile, smooth, type Cursor, type Run, type TrackPoints } from "../lib/track";
import { useToast } from "./Toast";
import { Spinner } from "./ui";

// Un mégaoctet : chargé seulement quand on demande la 3D
const TrackMap3D = lazy(() => import("./TrackMap3D").catch(() => ({ default: NotLoaded })));
function NotLoaded({ onFail }: { onFail: () => void }) {
  useEffect(onFail, [onFail]);
  return <></>;
}

// Fond choisi, retenu sur cet appareil : pas le même à plat et en 3D
const BASE_KEYS = { flat: "frigood_carte", relief: "frigood_carte_3d" };
const savedBase = (view: keyof typeof BASE_KEYS): BaseKey | null => {
  try {
    const saved = localStorage.getItem(BASE_KEYS[view]);
    return saved && saved in BASES ? (saved as BaseKey) : null;
  } catch {
    return null;   // stockage indisponible
  }
};

type ColorMode = "uni" | "allure" | "fc" | "altitude" | "pente";
const TRACK = "#e5642a";
// Du plus clair au plus foncé : la même teinte, lisible sur tous les fonds grâce au liseré
const RAMP = ["#f3935c", "#e0692a", "#bd4c17", "#8f350d", "#5a1f07"];
// Mêmes couleurs que les barres des zones cardiaques
const ZONE_COLORS = ["#94a3b8", "#38bdf8", "#22c55e", "#f59e0b", "#ef4444"];

interface Scale {
  classes: (number | null)[];
  colors: string[];
  labels: [string, string] | string[];
}

/**
 * Carte du parcours, à plat ou en 3D, liée aux courbes par `cursor`. `highlight` : portion à mettre en avant ;
 * `runs` : morceaux du tracé (tout, par défaut) ; `removed` : portions retirées, montrées en gris.
 */
export default function TrackMap({ points, cursor, highlight, onFoot, mountain, zones, runs, removed }: {
  points: TrackPoints;
  cursor: Cursor;
  highlight: Run | null;
  onFoot: boolean;
  mountain: boolean;
  zones: { zone: number; min: number }[];
  runs?: Run[];
  removed?: Run[];
}) {
  const toast = useToast();
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const marker = useRef<L.CircleMarker | null>(null);
  const [full, setFull] = useState(false);
  const [color, setColor] = useState<ColorMode>("uni");
  const [three, setThree] = useState(false);

  // Points placés sur la carte, avec leur index dans les courbes
  const placed = useMemo<PlacedPoint[]>(() => (points.lat ?? []).flatMap((lat, i) => {
    const lon = points.lon?.[i];
    return lat === null || lon === null || lon === undefined ? [] : [{ i, at: [lat, lon] }];
  }), [points]);
  const byIndex = useMemo(() => new Map(placed.map((p) => [p.i, p.at])), [placed]);

  const french = useMemo(() => placed.length > 0 && inFrance(...placed[0].at), [placed]);
  const bases = (Object.keys(BASES) as BaseKey[]).filter((b) => french || !BASES[b].france);
  const [picked, setPicked] = useState({ flat: savedBase("flat"), relief: savedBase("relief") });
  const view = three ? "relief" : "flat";
  const wanted = picked[view];
  const usual: BaseKey = three && french ? "satellite" : mountain || three ? (french ? "ign" : "relief") : "plan";
  const shown = wanted && bases.includes(wanted) ? wanted : usual;

  const scales = useMemo(() => {
    const out: Partial<Record<ColorMode, Scale>> = {};
    const ramp = (values: (number | null)[], label: (v: number) => string) => {
      const low = quantile(values, 0.05);
      const high = quantile(values, 0.95);
      if (high <= low) return undefined;
      return {
        classes: values.map((v) => (v === null ? null : Math.min(4, Math.max(0, Math.floor(((v - low) / (high - low)) * 5))))),
        colors: RAMP, labels: [label(low), label(high)],
      } satisfies Scale;
    };
    if (points.v) out.allure = ramp(smooth(points.v, points.t), (v) => (onFoot ? `${pace(1000 / Math.max(v, 0.4))}/km` : `${fmt(v * 3.6)} km/h`));
    if (points.fc) {
      out.fc = zones.length === 5
        ? { classes: points.fc.map((v) => (v === null ? null : Math.max(0, zones.filter((z) => v >= z.min).length - 1))), colors: ZONE_COLORS, labels: ["Z1", "Z2", "Z3", "Z4", "Z5"] }
        : ramp(points.fc, (v) => `${fmt(v)} bpm`);
    }
    if (points.alt) out.altitude = ramp(points.alt, (v) => `${fmt(v)} m`);
    if (points.pente) {
      out.pente = {
        classes: points.pente.map((v) => (v === null ? null : TERRAINS.filter((t) => v >= t.from).length - 1)),
        colors: TERRAINS.map((t) => t.color), labels: ["< −12 %", "−12 à −3", "plat", "3 à 12", "> 12 %"],
      };
    }
    return out;
  }, [points, zones, onFoot]);
  const scale = scales[color];

  const lines = useMemo<MapLines>(() => {
    const pieces = (runs ?? [[0, Infinity] as Run]).map(([a, b]) => placed.filter((p) => p.i >= a && p.i <= b)).filter((p) => p.length > 1);
    // Avec un point de chaque côté, pour rejoindre le reste du tracé
    const between = ([a, b]: Run, around = 0) => placed.filter((p) => p.i >= a - around && p.i <= b + around).map((p) => p.at);
    const track: MapLines["track"] = [];
    for (const piece of pieces) {
      if (!scale) { track.push({ color: TRACK, line: piece.map((p) => p.at) }); continue; }
      let start = 0;
      for (let k = 1; k <= piece.length; k++) {
        const c = scale.classes[piece[start].i];
        if (k < piece.length && scale.classes[piece[k].i] === c) continue;
        const line = piece.slice(start, k + 1).map((p) => p.at);
        if (line.length > 1) track.push({ color: c === null ? "#64748b" : scale.colors[c], line });
        start = k;
      }
    }
    // Une portion à cheval sur une interruption : en autant de morceaux
    const chosen = highlight ? pieces.map((piece) => piece.filter((p) => p.i >= highlight[0] && p.i <= highlight[1]).map((p) => p.at)) : [];
    return { track, outline: pieces.map((p) => p.map((q) => q.at)), removed: (removed ?? []).map((c) => between(c, 1)).filter((l) => l.length > 1), highlight: chosen.filter((l) => l.length > 1) };
  }, [placed, runs, removed, scale, highlight]);

  useEffect(() => {
    if (!box.current || placed.length < 2) return;
    const touch = window.matchMedia("(pointer: coarse)").matches;
    const m = L.map(box.current, { preferCanvas: true, zoomControl: !touch, scrollWheelZoom: false, dragging: !touch, zoomSnap: 0.5 });
    m.attributionControl.setPrefix(false);
    m.fitBounds(L.latLngBounds(placed.map((p) => p.at)), { padding: [24, 24], maxZoom: 18 });
    L.control.scale({ imperial: false }).addTo(m);
    map.current = m;
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(box.current);

    // Repère déplacé par les courbes, et survol du parcours qui déplace les courbes
    const dot = L.circleMarker(placed[0].at, { radius: 7, color: "#fff", weight: 3, fillColor: END, fillOpacity: 1, interactive: false });
    marker.current = dot;
    const move = () => {
      const i = cursor.get();
      const at = i === null ? undefined : byIndex.get(i);
      if (at) dot.setLatLng(at).addTo(m).bringToFront();
      else dot.remove();
    };
    const stop = cursor.subscribe(move);
    const seek = (e: L.LeafletMouseEvent) => {
      let best = 24 * 24;   // à moins de 24 px du parcours
      let found: number | null = null;
      for (const p of placed) {
        const q = m.latLngToContainerPoint(p.at);
        const gap = (q.x - e.containerPoint.x) ** 2 + (q.y - e.containerPoint.y) ** 2;
        if (gap < best) { best = gap; found = p.i; }
      }
      cursor.set(found);
    };
    m.on("mousemove click", seek as L.LeafletEventHandlerFn);
    m.on("mouseout", () => cursor.set(null));
    return () => { stop(); resize.disconnect(); m.remove(); map.current = null; };
  }, [placed, byIndex, cursor]);

  // En 3D, la carte à plat est cachée : elle ne change pas de fond (et ne demande rien) en attendant
  const lastFlat = useRef(shown);
  if (!three) lastFlat.current = shown;
  const flatBase = lastFlat.current;
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const b = BASES[flatBase];
    const layer = L.tileLayer(b.url, { attribution: b.credit, maxZoom: 19, maxNativeZoom: b.zoom });
    // Un carreau non reçu resterait gris : redemandé deux fois, un peu plus tard
    const tries = new WeakMap<HTMLImageElement, number>();
    layer.on("tileerror", ({ tile }: L.TileErrorEvent) => {
      const n = tries.get(tile) ?? 0;
      if (n >= 2) return;
      tries.set(tile, n + 1);
      const { src } = tile;
      window.setTimeout(() => { if (tile.isConnected) tile.src = src; }, 1500 * (n + 1));
    });
    layer.addTo(m);
    return () => { layer.remove(); };
  }, [flatBase, placed]);

  useEffect(() => {
    const m = map.current;
    if (!m || placed.length < 2) return;
    const group = L.layerGroup().addTo(m);
    const style = { lineCap: "round" as const, lineJoin: "round" as const, interactive: false };
    const draw = (line: [number, number][], color: string, weight: number, more: L.PolylineOptions = {}) => L.polyline(line, { ...style, color, weight, ...more }).addTo(group);
    lines.removed.forEach((l) => { draw(l, "#fff", 6, { opacity: 0.8 }); draw(l, "#64748b", 3, { dashArray: "2 7" }); });
    lines.outline.forEach((l) => draw(l, "#fff", 8, { opacity: 0.9 }));
    lines.track.forEach((l) => draw(l.line, l.color, 4.5));
    lines.highlight.forEach((l) => { draw(l, "#fff", 11); draw(l, HIGHLIGHT, 7); });
    const ends = lines.outline;
    const end = { radius: 6, color: "#fff", weight: 2.5, fillOpacity: 1 };
    if (ends.length) {
      const arrival = ends[ends.length - 1];
      L.circleMarker(arrival[arrival.length - 1], { ...end, fillColor: END }).bindTooltip("Arrivée").addTo(group);
      L.circleMarker(ends[0][0], { ...end, fillColor: START }).bindTooltip("Départ").addTo(group);
    }
    marker.current?.bringToFront();
    return () => { group.remove(); };
  }, [placed, lines]);

  // Plein écran : la carte se déplace au doigt ; dans la page, un doigt fait défiler la page
  useEffect(() => {
    const m = map.current;
    if (!m || three) return;   // cachée pendant la 3D : remise à la bonne taille au retour
    const touch = window.matchMedia("(pointer: coarse)").matches;
    if (full) { m.scrollWheelZoom.enable(); m.dragging.enable(); }
    else { m.scrollWheelZoom.disable(); if (touch) m.dragging.disable(); }
    m.invalidateSize();
    m.fitBounds(L.latLngBounds(placed.map((p) => p.at)), { padding: [24, 24], maxZoom: 18, animate: false });
  }, [full, placed, three]);

  useEffect(() => {
    if (!full) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    window.addEventListener("keydown", close);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", close); document.body.style.overflow = ""; };
  }, [full]);

  const no3D = useCallback(() => {
    setThree(false);
    toast("La vue 3D n'a pas pu s'ouvrir sur cet appareil", "error");
  }, [toast]);

  if (placed.length < 2) return null;
  const pickBase = (b: BaseKey) => {
    setPicked({ ...picked, [view]: b });
    try { localStorage.setItem(BASE_KEYS[view], b); } catch { /* stockage indisponible */ }
  };
  const toggle3D = () => {
    setThree(!three);
    // Au doigt, tourner et incliner demande toute la place
    if (window.matchMedia("(pointer: coarse)").matches) setFull(!three);
  };
  const modes: [ColorMode, string][] = [["uni", "Uni"], ["allure", onFoot ? "Allure" : "Vitesse"], ["fc", "Fréquence cardiaque"], ["altitude", "Altitude"], ["pente", "Pente"]];

  return (
    <div className={full ? "fixed inset-0 z-[70] !m-0 flex flex-col bg-white" : "relative isolate overflow-hidden rounded-2xl border border-slate-200"}
      style={full ? { paddingTop: "env(safe-area-inset-top, 0px)", paddingBottom: "env(safe-area-inset-bottom, 0px)" } : undefined}>
      <div className={`relative isolate w-full ${full ? "min-h-0 flex-1" : "h-80 sm:h-[26rem]"}`}>
        {/* Cachée par son parent : Leaflet ajoute ses propres classes à cet élément, que React effacerait en les changeant */}
        <div className={`h-full w-full ${three ? "invisible" : ""}`}>
          <div ref={box} className="h-full w-full bg-slate-100" role="application" aria-label="Carte du parcours" />
        </div>
        {three && (
          <div className="absolute inset-0 bg-slate-100">
            <Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner label="Chargement de la 3D…" /></div>}>
              <TrackMap3D placed={placed} base={BASES[shown]} lines={lines} cursor={cursor} french={french} full={full} onFail={no3D} />
            </Suspense>
          </div>
        )}
        <button type="button" onClick={() => setFull(!full)} aria-label={full ? "Quitter le plein écran" : "Carte en plein écran"}
          className="absolute right-2.5 top-2.5 z-[1000] rounded-lg border border-slate-300 bg-white p-2 text-slate-700 shadow-sm hover:bg-slate-50">
          {full ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
        <div className="segmented" role="group" aria-label="Fond de carte">
          {bases.map((b) => (
            <button key={b} type="button" aria-pressed={b === shown} className="!px-2.5 !py-1 !text-xs" onClick={() => pickBase(b)}>{BASES[b].label}</button>
          ))}
        </div>
        <button type="button" aria-pressed={three} onClick={toggle3D}
          className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 font-medium transition ${three ? "border-brand-600 bg-brand-600 text-white" : "border-slate-300 text-slate-700 hover:bg-slate-50"}`}>
          <Mountain className="h-4 w-4" /> 3D
        </button>
        <label className="flex items-center gap-1.5">
          Couleur
          <select className="rounded-lg border border-slate-300 bg-white px-2 py-1" value={color} onChange={(e) => setColor(e.target.value as ColorMode)}>
            {modes.filter(([m]) => m === "uni" || scales[m]).map(([m, label]) => <option key={m} value={m}>{label}</option>)}
          </select>
        </label>
        {scale && (
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            {scale.labels.length === 2 && <span>{scale.labels[0]}</span>}
            {scale.colors.map((c, k) => (
              <span key={c} className="flex items-center gap-1">
                <span className="h-2.5 w-5 rounded-sm" style={{ background: c }} />{scale.labels.length > 2 && scale.labels[k]}
              </span>
            ))}
            {scale.labels.length === 2 && <span>{scale.labels[1]}</span>}
          </span>
        )}
      </div>
    </div>
  );
}
