import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { ArrowLeft, Maximize2, Minimize2 } from "lucide-react";
import { api } from "../api/client";
import type { ActivityTotals } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import FetchTracks from "../components/FetchTracks";
import SportChips, { YearSelect } from "../components/SportChips";
import { Card, ErrorMessage, PageHeader, Spinner } from "../components/ui";
import { formatFull } from "../lib/dates";
import { baseLayer } from "../lib/leafletBase";
import { BASES, HIGHLIGHT, inFrance, type BaseKey } from "../lib/mapBases";
import { fmt } from "../lib/nutrition";
import type { MissingTracks } from "../lib/segments";
import { useSportFilter } from "../lib/useSportFilter";

/** [numéro, date, type, km, nom, morceaux du tracé] ; chaque morceau : premier point en cent-millièmes de degré, puis les écarts. */
type Raw = [number, string, number | null, number | null, string, number[][]];
interface Outing { id: number; date: string; km: number | null; nom: string; lines: [number, number][][]; box: L.LatLngBounds }

const LINE = "#d9480f";
const NEAR_PX = 12;
const SHOWN = 30;
const AROUND_KM = 40;
const BASE_KEY = "frigood_carte_sorties";

function decode(raw: Raw): Outing {
  const lines = raw[5].map((flat) => {
    let lat = 0;
    let lon = 0;
    const line: [number, number][] = [];
    for (let i = 0; i < flat.length; i += 2) {
      lat += flat[i];
      lon += flat[i + 1];
      line.push([lat / 1e5, lon / 1e5]);
    }
    return line;
  });
  return { id: raw[0], date: raw[1], km: raw[3], nom: raw[4], lines, box: L.latLngBounds(lines.flat()) };
}

/** Coin où l'on sort le plus : les sorties parties à moins de 40 km de l'endroit le plus fréquenté. */
function homeOf(outings: Outing[]): Outing[] {
  const start = (o: Outing) => o.lines[0][0];
  const cells = new Map<string, Outing[]>();
  outings.forEach((o) => { const [a, b] = start(o); const k = `${Math.round(a * 4)},${Math.round(b * 4)}`; cells.set(k, [...(cells.get(k) ?? []), o]); });
  const busiest = [...cells.values()].reduce((a, b) => (b.length > a.length ? b : a), []);
  if (!busiest.length) return [];
  const middle = L.latLng(start(busiest[busiest.length >> 1]));
  return outings.filter((o) => middle.distanceTo(start(o)) < AROUND_KM * 1000);
}
const around = (outings: Outing[]) => outings.reduce((b, o) => b.extend(o.box), L.latLngBounds([]));

/** Toutes les sorties sur une seule carte : plus un chemin est pris souvent, plus il est foncé. */
export default function ActivityMap() {
  const user = useCurrentUser();
  const navigate = useNavigate();
  const filter = useSportFilter();
  const { sports, year, asked } = filter;
  const totals = useQuery({
    queryKey: ["activities", "totals", user.id, sports, year],
    queryFn: () => api<ActivityTotals>(`/users/${user.id}/activities/totals`, { query: { sports, annee: year } }),
    placeholderData: keepPreviousData,
  });
  const { data, isLoading, error, isPlaceholderData } = useQuery({
    queryKey: ["activities", "map", user.id, sports, year],
    queryFn: () => api<{ sorties: Raw[]; en_attente: number; sans_parcours: MissingTracks }>(`/users/${user.id}/activities/map`, { query: { sports, annee: year } }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.en_attente ? 2000 : false),
  });
  const outings = useMemo(() => data?.sorties.map(decode) ?? [], [data]);
  const km = outings.reduce((s, o) => s + (o.km ?? 0), 0);

  return (
    <div className="space-y-4">
      <button type="button" className="btn-ghost -ml-2" onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/activites"))}><ArrowLeft className="h-4 w-4" /> Retour</button>
      <PageHeader title="Ta carte" subtitle="Toutes tes sorties ensemble. Plus un chemin est foncé, plus tu y es passé" />
      <YearSelect totals={totals.data} filter={filter} />
      {totals.data && (totals.data.types.length > 1 || asked) && <SportChips totals={totals.data} filter={filter} />}
      {isLoading ? <Spinner /> : error ? <ErrorMessage error={error} /> : data && (
        <>
          {outings.length > 0 ? (
            <div className={`transition-opacity ${isPlaceholderData ? "opacity-60" : ""}`}><Everywhere outings={outings} /></div>
          ) : (
            <Card><p className="text-sm text-slate-600">{data.en_attente ? "Lecture de tes parcours…" : "Aucun parcours avec ce choix. Ils viennent de Garmin : ouvre une sortie, ou récupère-les ci-dessous."}</p></Card>
          )}
          {outings.length > 0 && <p className="text-sm text-slate-600">{fmt(outings.length)} sortie{outings.length > 1 ? "s" : ""} sur la carte{km >= 1 && `, ${fmt(km)} km`}.{data.en_attente > 0 && ` Encore ${data.en_attente} à lire…`}</p>}
          <FetchTracks missing={data.sans_parcours} why={data.sans_parcours.nombre > 1 ? "elles manquent sur la carte." : "elle manque sur la carte."} />
        </>
      )}
    </div>
  );
}

function Everywhere({ outings }: { outings: Outing[] }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const [full, setFull] = useState(false);
  const [found, setFound] = useState<number[] | null>(null);
  const [shown, setShown] = useState<number | null>(null);   // sortie mise en avant
  const home = useMemo(() => homeOf(outings), [outings]);
  const french = home.length > 0 && inFrance(...home[0].lines[0][0]);
  const bases = (Object.keys(BASES) as BaseKey[]).filter((b) => french || !BASES[b].france);
  const [picked, setPicked] = useState<BaseKey | null>(() => { try { return localStorage.getItem(BASE_KEY) as BaseKey | null; } catch { return null; } });
  const base = picked && bases.includes(picked) ? picked : "plan";
  const latest = useRef(outings);
  latest.current = outings;

  useEffect(() => {
    if (!box.current) return;
    const touch = window.matchMedia("(pointer: coarse)").matches;
    const m = L.map(box.current, { preferCanvas: true, zoomControl: !touch, zoomSnap: 0.5 });
    m.attributionControl.setPrefix(false);
    L.control.scale({ imperial: false }).addTo(m);
    map.current = m;
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(box.current);
    // Toucher un chemin : les sorties qui y passent, à quelques pixels près
    m.on("click", (e: L.LeafletMouseEvent) => {
      const at = e.containerPoint;
      const pad = L.latLngBounds(m.containerPointToLatLng(at.subtract([NEAR_PX, NEAR_PX])), m.containerPointToLatLng(at.add([NEAR_PX, NEAR_PX])));
      const near = latest.current.filter((o) => o.box.intersects(pad) && o.lines.some((line) => {
        let last: L.Point | null = null;
        return line.some((p) => {
          const q = m.latLngToContainerPoint(p);
          const hit = last !== null && L.LineUtil.pointToSegmentDistance(at, last, q) <= NEAR_PX;
          last = q;
          return hit;
        });
      }));
      setFound(near.map((o) => o.id).reverse());
      setShown(null);
    });
    return () => { resize.disconnect(); m.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    if (!map.current) return;
    const layer = baseLayer(BASES[base]).addTo(map.current);
    return () => { layer.remove(); };
  }, [base]);

  // Vue de départ : le coin où l'on sort le plus. Elle ne bouge plus si seules de nouvelles sorties arrivent
  const framed = useRef("");
  const frame = (list: Outing[], animate = true) => { const b = around(list); if (b.isValid()) map.current?.fitBounds(b, { padding: [20, 20], maxZoom: 15, animate }); };
  useEffect(() => {
    const where = home.length ? home[0].lines[0][0].map((v) => Math.round(v)).join() : "";
    if (!where || framed.current === where) return;
    framed.current = where;
    frame(home, false);
  }, [home]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    // Traits transparents : ils foncent en se superposant. Moins marqués quand il y en a beaucoup
    const opacity = outings.length < 40 ? 0.6 : outings.length < 200 ? 0.38 : outings.length < 800 ? 0.26 : 0.18;
    const group = L.layerGroup(outings.map((o) => L.polyline(o.lines, { color: LINE, weight: 3, opacity, lineCap: "round", lineJoin: "round", interactive: false, smoothFactor: 1 }))).addTo(m);
    return () => { group.remove(); };
  }, [outings]);

  const listed = useMemo(() => (found ?? []).flatMap((id) => outings.filter((o) => o.id === id)), [found, outings]);
  const one = outings.find((o) => o.id === shown);
  useEffect(() => {
    const m = map.current;
    if (!m || !one) return;
    const style = { lineCap: "round" as const, lineJoin: "round" as const, interactive: false };
    const group = L.layerGroup([L.polyline(one.lines, { ...style, color: "#fff", weight: 8 }), L.polyline(one.lines, { ...style, color: HIGHLIGHT, weight: 5 })]).addTo(m);
    return () => { group.remove(); };
  }, [one]);

  useEffect(() => {
    map.current?.invalidateSize();
    if (!full) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    window.addEventListener("keydown", close);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", close); document.body.style.overflow = ""; };
  }, [full]);

  const pickBase = (b: BaseKey) => {
    setPicked(b);
    try { localStorage.setItem(BASE_KEY, b); } catch { /* stockage indisponible */ }
  };

  return (
    <div className={full ? "fixed inset-0 z-[70] !m-0 flex flex-col bg-white" : "relative isolate overflow-hidden rounded-2xl border border-slate-200"}
      style={full ? { paddingTop: "env(safe-area-inset-top, 0px)", paddingBottom: "env(safe-area-inset-bottom, 0px)" } : undefined}>
      <div className={`relative isolate w-full ${full ? "min-h-0 flex-1" : "h-[60vh] min-h-[20rem]"}`}>
        <div className="h-full w-full"><div ref={box} className="h-full w-full bg-slate-100 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500" role="application" aria-label="Carte de toutes tes sorties" /></div>
        <button type="button" onClick={() => setFull(!full)} aria-label={full ? "Quitter le plein écran" : "Carte en plein écran"}
          className="absolute right-2.5 top-2.5 z-[1000] rounded-lg border border-slate-300 bg-white p-2 text-slate-700 shadow-sm hover:bg-slate-50">
          {full ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
        </button>
      </div>
      <div className="space-y-2 border-t border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-2">
          <div className="segmented" role="group" aria-label="Fond de carte">
            {bases.map((b) => <button key={b} type="button" aria-pressed={b === base} className="!px-2.5 !py-1 !text-xs" onClick={() => pickBase(b)}>{BASES[b].label}</button>)}
          </div>
          {home.length < outings.length && <>
            <button type="button" className="btn-secondary px-2.5 py-1 text-xs" onClick={() => frame(home)}>Là où tu sors le plus</button>
            <button type="button" className="btn-secondary px-2.5 py-1 text-xs" onClick={() => frame(outings)}>Tout voir</button>
          </>}
        </div>
        {found === null ? <p>Touche un chemin pour voir les sorties qui y passent.</p> : !listed.length ? <p>Aucune sortie à cet endroit : touche plus près d'un trait.</p> : (
          <div>
            <p className="font-medium text-slate-800">{listed.length} sortie{listed.length > 1 ? "s passent" : " passe"} ici</p>
            <ul className={`mt-1 divide-y divide-slate-100 overflow-y-auto text-sm ${full ? "max-h-36" : "max-h-56"}`}>
              {listed.slice(0, SHOWN).map((o) => (
                <li key={o.id} className={`flex items-center gap-2 rounded-lg ${shown === o.id ? "bg-slate-100" : ""}`}>
                  <button type="button" aria-pressed={shown === o.id} className="min-w-0 flex-1 truncate px-1 py-1.5 text-left text-slate-700" onClick={() => setShown(shown === o.id ? null : o.id)}>
                    {formatFull(o.date)} · {o.nom}{o.km ? ` · ${fmt(o.km, 1)} km` : ""}
                  </button>
                  <Link to={`/activites/${o.id}`} className="btn-ghost shrink-0 px-2 py-1 text-xs">Ouvrir</Link>
                </li>
              ))}
            </ul>
            {listed.length > SHOWN && <p className="mt-1">Les {SHOWN} plus récentes.</p>}
          </div>
        )}
      </div>
    </div>
  );
}
