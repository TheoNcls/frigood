import { useEffect, useMemo, useRef, useState } from "react";
import { LngLatBounds, Map as Map3D, Marker, NavigationControl, ScaleControl, setWorkerUrl, type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { END, HIGHLIGHT, START, TERRAIN, type MapBase, type MapLines, type PlacedPoint } from "../lib/mapBases";
import type { Cursor } from "../lib/track";

setWorkerUrl(workerUrl);

const TEXTS = {
  "NavigationControl.ResetBearing": "Remettre le nord en haut",
  "NavigationControl.ZoomIn": "Zoomer",
  "NavigationControl.ZoomOut": "Dézoomer",
  "CooperativeGesturesHandler.WindowsHelpText": "Ctrl + molette pour zoomer",
  "CooperativeGesturesHandler.MacHelpText": "⌘ + molette pour zoomer",
  "CooperativeGesturesHandler.MobileHelpText": "Deux doigts pour déplacer la carte",
};
const EMPTY: StyleSpecification = {
  version: 8, sources: {}, layers: [{ id: "vide", type: "background", paint: { "background-color": "#e2e8f0" } }],
  sky: { "sky-color": "#9cc9f2", "horizon-color": "#e8f1fa", "fog-color": "#e8f1fa", "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.85 },
};
const LAYERS: { id: keyof MapLines | "highlight-outline"; source: keyof MapLines; color: string | null; width: number; dash?: number[] }[] = [
  { id: "removed", source: "removed", color: "#475569", width: 3, dash: [1, 1.5] },
  { id: "outline", source: "outline", color: "#fff", width: 8 },
  { id: "track", source: "track", color: null, width: 4.5 },
  { id: "highlight-outline", source: "highlight", color: "#fff", width: 11 },
  { id: "highlight", source: "highlight", color: HIGHLIGHT, width: 7 },
];

const flip = ([lat, lon]: [number, number]): [number, number] => [lon, lat];
const collection = (lines: { color?: string; line: [number, number][] }[]) => ({
  type: "FeatureCollection" as const,
  features: lines.map((l) => ({ type: "Feature" as const, properties: { color: l.color ?? "" }, geometry: { type: "LineString" as const, coordinates: l.line.map(flip) } })),
});

function pin(color: string, size: number, title?: string) {
  const el = document.createElement("div");
  el.style.cssText = `width:${size}px;height:${size}px;border-radius:50%;background:${color};border:3px solid #fff;box-shadow:0 1px 4px rgb(0 0 0 / .4);box-sizing:content-box`;
  if (title) el.title = title;
  return new Marker({ element: el });
}

/** D'où regarder pour que le relief cache le moins le parcours : en montagne, une crête suffit à le masquer. */
function bestView(map: Map3D, points: [number, number][], radius: number): { bearing: number; pitch: number } {
  const every = Math.max(1, Math.floor(points.length / 14));
  const sample = points.filter((_, i) => i % every === 0).map((at) => ({ at, height: map.queryTerrainElevation(at) ?? 0 }));
  let best = { bearing: -20, pitch: 60, hidden: Infinity, score: Infinity };
  for (const pitch of [60, 45, 30]) {
    const rise = Math.tan(((90 - pitch) * Math.PI) / 180);   // pente de la ligne de vue
    for (let bearing = -180; bearing < 180; bearing += 20) {
      const east = Math.sin((bearing * Math.PI) / 180);
      const north = Math.cos((bearing * Math.PI) / 180);
      let hidden = 0;
      let steep = 0;
      for (const { at, height } of sample) {
        const metre = 1 / 111_320;
        let blocked = false;
        for (let k = 1; k <= 12; k++) {
          const s = (radius * k) / 5;   // en reculant vers la caméra
          const above = (map.queryTerrainElevation([at[0] - (east * s * metre) / Math.cos((at[1] * Math.PI) / 180), at[1] - north * s * metre]) ?? 0) - height;
          if (above > s * rise) blocked = true;
          steep += Math.max(0, above / s) / 12;
        }
        if (blocked) hidden++;
      }
      // À égalité : le côté le plus bas, puis le nord vers le haut
      const score = hidden * 10 + steep / sample.length + Math.abs(bearing + 20) / 2000;
      if (score < best.score) best = { bearing, pitch, hidden, score };
    }
    if (best.hidden <= sample.length * 0.1) break;   // sinon, de plus haut
  }
  return best;
}

// Cartes fermées : React nettoie les effets suivants après la fermeture, ils n'ont plus rien à enlever
const closed = new WeakSet<Map3D>();

/** Le parcours posé sur le relief. Chargé à la demande (WebGL 2 nécessaire : sinon `onFail`). */
export default function TrackMap3D({ placed, base, lines, cursor, french, full, onFail }: {
  placed: PlacedPoint[];
  base: MapBase;
  lines: MapLines;
  cursor: Cursor;
  french: boolean;
  full: boolean;
  onFail: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<Map3D | null>(null);
  const fail = useRef(onFail);
  fail.current = onFail;
  const byIndex = useMemo(() => new Map(placed.map((p) => [p.i, flip(p.at)])), [placed]);

  useEffect(() => {
    if (!box.current) return;
    const bounds = new LngLatBounds();
    placed.forEach((p) => bounds.extend(flip(p.at)));
    let m: Map3D;
    try {
      m = new Map3D({
        container: box.current, style: EMPTY, bounds, fitBoundsOptions: { padding: 40, maxZoom: 15 }, maxPitch: 80, maxZoom: 18,
        attributionControl: { compact: true }, cooperativeGestures: true, locale: TEXTS,
      });
    } catch {
      fail.current();
      return;
    }
    m.addControl(new NavigationControl({ visualizePitch: true }), "top-left");
    m.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
    // Un carreau manquant laisse voir le précédent, moins précis : rien d'autre à faire
    m.on("error", () => {});
    m.jumpTo({ zoom: m.getZoom() - 1 });   // vue du dessus, assez large pour connaître le relief autour
    let touched = false;
    m.on("movestart", (e) => { if (e.originalEvent) touched = true; });
    const tilt = () => {
      if (closed.has(m) || touched) return;
      const [sw, ne] = [bounds.getSouthWest(), bounds.getNorthEast()];
      const { bearing, pitch } = bestView(m, placed.map((p) => flip(p.at)), Math.max(300, sw.distanceTo(ne) / 2));
      m.fitBounds(bounds, { padding: 40, maxZoom: 15.5, bearing, pitch, duration: 1800 });
    };
    m.on("load", () => {
      // En France, le relief est connu à 5 m près ; ailleurs à 30 m, inutile de demander plus fin
      m.addSource("relief", { type: "raster-dem", tiles: [TERRAIN.url], encoding: "terrarium", tileSize: 512, maxzoom: french ? 14 : 12, attribution: TERRAIN.credit });
      m.setTerrain({ source: "relief", exaggeration: 1.3 });
      m.once("idle", tilt);
      setMap(m);
    });
    return () => { closed.add(m); setMap(null); m.remove(); };
  }, [placed, french]);

  useEffect(() => {
    if (!map) return;
    map.addSource("fond", { type: "raster", tiles: [base.url], tileSize: 256, maxzoom: base.zoom, attribution: base.credit });
    map.addLayer({ id: "fond", type: "raster", source: "fond" }, map.getLayer("removed") ? "removed" : undefined);
    return () => {
      if (closed.has(map)) return;
      map.removeLayer("fond");
      map.removeSource("fond");
    };
  }, [map, base]);

  useEffect(() => {
    if (!map) return;
    const data = {
      track: collection(lines.track), outline: collection(lines.outline.map((line) => ({ line }))),
      removed: collection(lines.removed.map((line) => ({ line }))), highlight: collection(lines.highlight.map((line) => ({ line }))),
    };
    for (const key of Object.keys(data) as (keyof MapLines)[]) {
      const source = map.getSource<GeoJSONSource>(key);
      if (source) source.setData(data[key]);
      else map.addSource(key, { type: "geojson", data: data[key] });
    }
    for (const l of LAYERS) {
      if (map.getLayer(l.id)) continue;
      map.addLayer({
        id: l.id, type: "line", source: l.source, layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": l.color ?? ["get", "color"], "line-width": l.width, ...(l.dash ? { "line-dasharray": l.dash } : {}) },
      });
    }
    if (!lines.outline.length) return;
    const last = lines.outline[lines.outline.length - 1];
    const ends = [pin(END, 9, "Arrivée").setLngLat(flip(last[last.length - 1])).addTo(map), pin(START, 9, "Départ").setLngLat(flip(lines.outline[0][0])).addTo(map)];
    return () => ends.forEach((e) => e.remove());
  }, [map, lines]);

  // Même repère que sur les courbes, dans les deux sens
  useEffect(() => {
    if (!map) return;
    const dot = pin(END, 11);
    const move = () => {
      const i = cursor.get();
      const at = i === null ? undefined : byIndex.get(i);
      if (at) dot.setLngLat(at).addTo(map);
      else dot.remove();
    };
    move();
    const stop = cursor.subscribe(move);
    const seek = (e: { lngLat: { lng: number; lat: number } }) => {
      const squeeze = Math.cos((e.lngLat.lat * Math.PI) / 180);
      // À moins de 24 px environ, en degrés à ce zoom
      let best = ((24 * 360) / (512 * 2 ** map.getZoom())) ** 2;
      let found: number | null = null;
      for (const p of placed) {
        const gap = ((p.at[1] - e.lngLat.lng) * squeeze) ** 2 + ((p.at[0] - e.lngLat.lat)) ** 2;
        if (gap < best) { best = gap; found = p.i; }
      }
      cursor.set(found);
    };
    const leave = () => cursor.set(null);
    map.on("mousemove", seek);
    map.on("click", seek);
    map.on("mouseout", leave);
    return () => {
      stop();
      dot.remove();
      if (closed.has(map)) return;
      map.off("mousemove", seek);
      map.off("click", seek);
      map.off("mouseout", leave);
    };
  }, [map, placed, byIndex, cursor]);

  // Dans la page, la molette et un seul doigt font défiler la page ; en plein écran, tout est pour la carte
  useEffect(() => {
    if (!map) return;
    if (full) map.cooperativeGestures.disable();
    else map.cooperativeGestures.enable();
  }, [map, full]);

  return <div ref={box} className="h-full w-full" role="application" aria-label="Parcours en 3D" />;
}
