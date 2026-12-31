import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Maximize2, Minimize2 } from "lucide-react";
import { pace } from "../lib/activity";
import { fmt } from "../lib/nutrition";
import { quantile, smooth, type Cursor, type TrackPoints } from "../lib/track";

const IGN = (layer: string, format: string) =>
  `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=normal&FORMAT=image/${format}&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`;
const OSM = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';
const IGN_CREDIT = '© <a href="https://cartes.gouv.fr" target="_blank" rel="noreferrer">IGN</a>';

/** Fonds gratuits et sans clé. Ceux de l'IGN ne couvrent que la France. */
const BASES = {
  plan: { label: "Plan", url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", zoom: 19, credit: OSM, france: false },
  relief: {
    label: "Relief", url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", zoom: 17, france: false,
    credit: `${OSM}, SRTM · <a href="https://opentopomap.org" target="_blank" rel="noreferrer">OpenTopoMap</a> (CC-BY-SA)`,
  },
  ign: { label: "IGN", url: IGN("GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2", "png"), zoom: 19, credit: IGN_CREDIT, france: true },
  satellite: { label: "Satellite", url: IGN("ORTHOIMAGERY.ORTHOPHOTOS", "jpeg"), zoom: 19, credit: IGN_CREDIT, france: true },
} as const;
type Base = keyof typeof BASES;
const BASE_KEY = "frigood_carte";

// Contour simplifié de la France métropolitaine [lon, lat]
const FRANCE = [
  [2.5, 51.1], [4.2, 50.0], [5.8, 49.55], [8.2, 48.98], [7.55, 47.55], [6.1, 46.55], [6.0, 46.1], [6.8, 46.4], [7.05, 45.9], [6.65, 45.1], [7.0, 44.2],
  [7.6, 43.75], [9.7, 43.2], [9.6, 41.3], [8.5, 41.3], [6.0, 42.7], [3.2, 42.4], [1.7, 42.45], [-0.6, 42.75], [-1.9, 43.35], [-1.8, 45.5], [-5.3, 47.9],
  [-4.9, 48.8], [-1.9, 49.8], [1.4, 50.3], [1.6, 51.0],
];

function inFrance(lat: number, lon: number): boolean {
  let inside = false;
  for (let i = 0, j = FRANCE.length - 1; i < FRANCE.length; j = i++) {
    const [xi, yi] = FRANCE[i];
    const [xj, yj] = FRANCE[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

type ColorMode = "uni" | "allure" | "fc" | "altitude";
const TRACK = "#e5642a";
const HIGHLIGHT = "#1d4ed8";   // portion choisie : absente des rampes et des zones
// Du plus clair au plus foncé : la même teinte, lisible sur tous les fonds grâce au liseré
const RAMP = ["#f3935c", "#e0692a", "#bd4c17", "#8f350d", "#5a1f07"];
// Mêmes couleurs que les barres des zones cardiaques
const ZONE_COLORS = ["#94a3b8", "#38bdf8", "#22c55e", "#f59e0b", "#ef4444"];

interface Scale {
  classes: (number | null)[];
  colors: string[];
  labels: [string, string] | string[];
}

/** Carte du parcours, liée aux courbes par `cursor`. `highlight` : portion à mettre en avant (index de début et de fin). */
export default function TrackMap({ points, cursor, highlight, onFoot, mountain, zones }: {
  points: TrackPoints;
  cursor: Cursor;
  highlight: [number, number] | null;
  onFoot: boolean;
  mountain: boolean;
  zones: { zone: number; min: number }[];
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const marker = useRef<L.CircleMarker | null>(null);
  const [full, setFull] = useState(false);
  const [color, setColor] = useState<ColorMode>("uni");

  // Points placés sur la carte, avec leur index dans les courbes
  const placed = useMemo(() => (points.lat ?? []).flatMap((lat, i) => {
    const lon = points.lon?.[i];
    return lat === null || lon === null || lon === undefined ? [] : [{ i, at: L.latLng(lat, lon) }];
  }), [points]);
  const byIndex = useMemo(() => new Map(placed.map((p) => [p.i, p.at])), [placed]);

  const french = useMemo(() => placed.length > 0 && inFrance(placed[0].at.lat, placed[0].at.lng), [placed]);
  const bases = (Object.keys(BASES) as Base[]).filter((b) => french || !BASES[b].france);
  const [base, setBase] = useState<Base>(() => {
    try {
      const saved = localStorage.getItem(BASE_KEY) as Base | null;
      if (saved && saved in BASES) return saved;
    } catch { /* stockage indisponible */ }
    return mountain ? "ign" : "plan";
  });
  const shown: Base = bases.includes(base) ? base : mountain ? "relief" : "plan";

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
    return out;
  }, [points, zones, onFoot]);
  const scale = scales[color];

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
    const dot = L.circleMarker(placed[0].at, { radius: 7, color: "#fff", weight: 3, fillColor: "#0f172a", fillOpacity: 1, interactive: false });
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

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const b = BASES[shown];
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
  }, [shown, placed]);

  useEffect(() => {
    const m = map.current;
    if (!m || placed.length < 2) return;
    const group = L.layerGroup().addTo(m);
    const line = placed.map((p) => p.at);
    const style = { lineCap: "round" as const, lineJoin: "round" as const, interactive: false };
    L.polyline(line, { ...style, color: "#fff", weight: 8, opacity: 0.9 }).addTo(group);
    if (!scale) L.polyline(line, { ...style, color: TRACK, weight: 4.5 }).addTo(group);
    else {
      let start = 0;
      for (let k = 1; k <= placed.length; k++) {
        const c = scale.classes[placed[start].i];
        if (k < placed.length && scale.classes[placed[k].i] === c) continue;
        L.polyline(line.slice(start, k + 1), { ...style, color: c === null ? "#64748b" : scale.colors[c], weight: 4.5 }).addTo(group);
        start = k;
      }
    }
    if (highlight) {
      const part = placed.filter((p) => p.i >= highlight[0] && p.i <= highlight[1]).map((p) => p.at);
      if (part.length > 1) {
        L.polyline(part, { ...style, color: "#fff", weight: 11 }).addTo(group);
        L.polyline(part, { ...style, color: HIGHLIGHT, weight: 7 }).addTo(group);
      }
    }
    const end = { radius: 6, color: "#fff", weight: 2.5, fillOpacity: 1 };
    L.circleMarker(line[line.length - 1], { ...end, fillColor: "#0f172a" }).bindTooltip("Arrivée").addTo(group);
    L.circleMarker(line[0], { ...end, fillColor: "#059669" }).bindTooltip("Départ").addTo(group);
    marker.current?.bringToFront();
    return () => { group.remove(); };
  }, [placed, scale, highlight]);

  // Plein écran : la carte se déplace au doigt ; dans la page, un doigt fait défiler la page
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const touch = window.matchMedia("(pointer: coarse)").matches;
    if (full) { m.scrollWheelZoom.enable(); m.dragging.enable(); }
    else { m.scrollWheelZoom.disable(); if (touch) m.dragging.disable(); }
    m.invalidateSize();
    m.fitBounds(L.latLngBounds(placed.map((p) => p.at)), { padding: [24, 24], maxZoom: 18, animate: false });
    if (!full) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    window.addEventListener("keydown", close);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", close); document.body.style.overflow = ""; };
  }, [full, placed]);

  if (placed.length < 2) return null;
  const pickBase = (b: Base) => { setBase(b); try { localStorage.setItem(BASE_KEY, b); } catch { /* stockage indisponible */ } };
  const modes: [ColorMode, string][] = [["uni", "Uni"], ["allure", onFoot ? "Allure" : "Vitesse"], ["fc", "Fréquence cardiaque"], ["altitude", "Altitude"]];

  return (
    <div className={full ? "fixed inset-0 z-[70] !m-0 flex flex-col bg-white" : "relative isolate overflow-hidden rounded-2xl border border-slate-200"}
      style={full ? { paddingTop: "env(safe-area-inset-top, 0px)", paddingBottom: "env(safe-area-inset-bottom, 0px)" } : undefined}>
      <div className={`relative isolate w-full ${full ? "min-h-0 flex-1" : "h-80 sm:h-[26rem]"}`}>
        <div ref={box} className="h-full w-full bg-slate-100" role="application" aria-label="Carte du parcours" />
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
        <label className="flex items-center gap-1.5">
          Couleur
          <select className="rounded-lg border border-slate-300 bg-white px-2 py-1" value={color} onChange={(e) => setColor(e.target.value as ColorMode)}>
            {modes.filter(([m]) => m === "uni" || scales[m]).map(([m, label]) => <option key={m} value={m}>{label}</option>)}
          </select>
        </label>
        {scale && (
          <span className="flex items-center gap-1.5">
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
