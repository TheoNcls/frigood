import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Trophy } from "lucide-react";
import { api } from "../api/client";
import type { ActivityMarks, RoutePassage } from "../api/types";
import { clock, duration, pace } from "../lib/activity";
import { formatFull } from "../lib/dates";
import { fmt } from "../lib/nutrition";
import { recordValue } from "../lib/records";
import { axis, nearestIndex, useCursor, type Cursor, type TrackPoints } from "../lib/track";
import { Card, ErrorMessage, Spinner } from "./ui";

/** Records et autres passages sur ce parcours ; `ready` : quand le parcours est là. */
export function useActivityMarks(id: number, ready: boolean) {
  return useQuery({
    queryKey: ["activities", "reperes", id],
    queryFn: () => api<ActivityMarks>(`/activities/${id}/reperes`),
    enabled: ready,
    refetchInterval: (q) => (q.state.data?.en_attente ? 1500 : false),
  });
}

/** « Ton meilleur 5 km », « 2e meilleur 10 km »… */
export function RecordBadges({ records }: { records: ActivityMarks["records"] }) {
  if (!records.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {records.map((r) => {
        const timed = r.cle.startsWith("temps_");
        return (
          <Link key={r.cle} to="/activites/records" className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm ${r.rang === 1 ? "bg-amber-100 text-amber-950" : "bg-slate-100 text-slate-700"}`}>
            <Trophy className={`h-4 w-4 shrink-0 ${r.rang === 1 ? "text-amber-600" : "text-slate-400"}`} />
            <span>
              {r.rang === 1 ? "Record" : `${r.rang}e`} · {r.libelle} <b>{recordValue(r.unite, r.valeur, timed)}</b>
              {r.precedent && <span className="text-amber-900"> (avant : {recordValue(r.unite, r.precedent.valeur, timed)})</span>}
            </span>
          </Link>
        );
      })}
    </div>
  );
}

const SHOWN = 5;
const signed = (s: number) => `${Math.abs(s) < 60 ? `${fmt(Math.abs(s))} s` : clock(Math.abs(s))}`;

/** Les autres passages sur ce parcours, et l'écart avec l'un d'eux tout le long. */
export function SameRoute({ id, passages, points, cursor, onFoot }: { id: number; passages: RoutePassage[]; points: TrackPoints; cursor: Cursor; onFoot: boolean }) {
  const mine = passages.find((p) => p.id === id)!;
  const others = passages.filter((p) => p.id !== id);
  const quick = [...passages].sort((a, b) => (a.s_km ?? Infinity) - (b.s_km ?? Infinity));
  // Par défaut : le plus rapide des autres, la comparaison la plus parlante
  const [picked, setPicked] = useState(() => quick.find((p) => p.id !== id)!.id);
  const [all, setAll] = useState(false);
  const other = others.find((p) => p.id === picked) ?? others[0];
  const rank = quick.findIndex((p) => p.id === id) + 1;
  const speed = (p: RoutePassage) => (p.s_km ? (onFoot ? `${pace(p.s_km)} /km` : `${fmt(3600 / p.s_km, 1)} km/h`) : "—");
  const shown = all ? passages : passages.filter((p, i) => i < SHOWN || p.id === id || p.id === other.id);

  return (
    <Card title="Même parcours">
      <p className="text-sm text-slate-700">
        {passages.length} passages. {rank === 1 ? <>Celui-ci est <b>le plus rapide</b>.</> : <>Celui-ci est le <b>{rank}<sup>e</sup> plus rapide</b>.</>}
        {" "}<span className="text-slate-500">Choisis une ligne pour comparer.</span>
      </p>
      <table className="mt-2 w-full text-left text-sm">
        <thead className="text-xs text-slate-500">
          <tr><th className="py-1 font-medium">Date</th><th className="font-medium">Temps</th><th className="font-medium">{onFoot ? "Allure" : "Vitesse"}</th><th className="font-medium">Cœur</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {shown.map((p) => (
            <tr key={p.id} className={p.id === id ? "font-semibold text-slate-900" : `cursor-pointer ${p.id === other.id ? "bg-blue-50 text-slate-900" : "text-slate-600 hover:bg-slate-50"}`} onClick={() => p.id !== id && setPicked(p.id)}>
              <td className="py-1.5">
                {p.id === id ? "Cette sortie" : <button type="button" aria-pressed={p.id === other.id} className="text-left">{formatFull(p.date)}</button>}
                {p.id === quick[0].id && <Trophy className="ml-1 inline h-3.5 w-3.5 text-amber-500" aria-label="Le plus rapide" />}
              </td>
              <td className="tabular-nums">{clock(p.secondes)}</td><td className="tabular-nums">{speed(p)}</td><td className="tabular-nums">{p.fc ? `${p.fc} bpm` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length < passages.length && <button type="button" className="btn-ghost mt-1 text-xs" onClick={() => setAll(true)}>Voir les {passages.length} passages</button>}
      <Gap key={other.id} id={id} mine={mine} other={other} points={points} cursor={cursor} />
    </Card>
  );
}

const HEIGHT = 110;
const AHEAD = "#257de0";
const BEHIND = "#e5642a";

function Gap({ id, mine, other, points, cursor }: { id: number; mine: RoutePassage; other: RoutePassage; points: TrackPoints; cursor: Cursor }) {
  const q = useQuery({
    queryKey: ["activities", "ecarts", id, other.id, mine.distance_m],
    queryFn: () => api<{ index: number[]; ecart_s: number[] }>(`/activities/${id}/ecarts/${other.id}`),
    staleTime: Infinity,
    retry: false,
  });
  const d = useMemo(() => axis(points.d), [points]);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!box.current) return;
    const o = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    o.observe(box.current);
    return () => o.disconnect();
  }, [q.data]);

  // Positif : devant l'autre passage
  const line = useMemo(() => (q.data && d ? q.data.index.filter((i) => i < d.length).map((i, k) => ({ i, x: d[i], lead: -q.data.ecart_s[k] })) : []), [q.data, d]);
  const total = d ? d[d.length - 1] : 0;
  const seek = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (!d || !box.current) return;
    const r = box.current.getBoundingClientRect();
    cursor.set(nearestIndex(d, Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * total));
  }, [d, cursor, total]);

  if (q.isLoading) return <Spinner label="Comparaison…" />;
  if (q.error) return <ErrorMessage error={q.error} />;
  if (!d || line.length < 2) return null;

  const most = Math.max(10, ...line.map((p) => Math.abs(p.lead)));
  const y = (s: number) => HEIGHT / 2 - (s / most) * (HEIGHT / 2 - 6);
  const x = (m: number) => (m / total) * width;
  const path = line.map((p, k) => `${k ? "L" : "M"}${x(p.x).toFixed(1)} ${y(p.lead).toFixed(1)}`).join("");
  const area = `${path}L${x(line[line.length - 1].x).toFixed(1)} ${HEIGHT / 2}L${x(line[0].x).toFixed(1)} ${HEIGHT / 2}Z`;
  const end = line[line.length - 1].lead;
  const { best, worst } = extremes(line, total);
  const where = (s: { from: number; to: number }) => `entre ${fmt(s.from / 1000, 1)} et ${fmt(s.to / 1000, 1)} km`;

  function onKey(e: KeyboardEvent) {
    const jump = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!jump || !d) return;
    e.preventDefault();
    cursor.set(Math.min(d.length - 1, Math.max(0, (cursor.get() ?? 0) + jump * Math.max(1, Math.round(d.length / 100)))));
  }

  return (
    <div className="mt-4 border-t border-slate-100 pt-3">
      <p className="text-sm text-slate-700">
        {Math.abs(end) < 3 ? <>Même temps</> : <><b>{duration(Math.abs(end))} {end > 0 ? "plus vite" : "plus lent"}</b></>} que le {formatFull(other.date)}
        {mine.fc && other.fc && Math.abs(mine.fc - other.fc) >= 3 ? `, avec un cœur ${Math.abs(mine.fc - other.fc)} bpm plus ${mine.fc < other.fc ? "bas" : "haut"}` : ""}.
        {best && <> Le plus gagné {where(best)} ({signed(best.gain)}).</>}
        {worst && <> Le plus perdu {where(worst)} ({signed(worst.gain)}).</>}
      </p>
      <div className="mt-2 flex items-center justify-between gap-2 text-xs">
        <GapReadout line={line} cursor={cursor} d={d} />
        <span className="flex shrink-0 gap-3 text-slate-600">
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: AHEAD }} /> devant</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: BEHIND }} /> derrière</span>
        </span>
      </div>
      <div ref={box} className="relative mt-1 touch-pan-y select-none rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-brand-100" tabIndex={0} role="group"
        aria-label="Écart avec l'autre passage : flèches gauche et droite pour se déplacer" onPointerMove={seek} onPointerDown={seek} onPointerLeave={(e) => e.pointerType === "mouse" && cursor.set(null)} onKeyDown={onKey}>
        {width > 0 && (
          <svg width={width} height={HEIGHT} className="block" aria-hidden>
            <defs>
              <clipPath id={`devant${other.id}`}><rect width={width} height={HEIGHT / 2} /></clipPath>
              <clipPath id={`derriere${other.id}`}><rect y={HEIGHT / 2} width={width} height={HEIGHT / 2} /></clipPath>
            </defs>
            {[[`devant${other.id}`, AHEAD], [`derriere${other.id}`, BEHIND]].map(([clip, color]) => (
              <g key={clip} clipPath={`url(#${clip})`}><path d={area} fill={color} opacity={0.2} /><path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" /></g>
            ))}
            <line x1={0} x2={width} y1={HEIGHT / 2} y2={HEIGHT / 2} stroke="#94a3b8" />
          </svg>
        )}
        <Hairline cursor={cursor} d={d} total={total} />
        <div className="flex justify-between text-[11px] text-slate-500"><span>0 km</span><span>{fmt(total / 1000, 1)} km</span></div>
      </div>
      <Link to={`/activites/${other.id}`} className="btn-ghost -ml-2 mt-1 text-xs">Ouvrir la sortie du {formatFull(other.date)} →</Link>
    </div>
  );
}

interface Part {
  from: number;
  to: number;
  gain: number;
}

/** Portion (un dixième du parcours, 500 m au moins) où l'on a le plus gagné, et le plus perdu. */
function extremes(line: { x: number; lead: number }[], total: number): { best: Part | null; worst: Part | null } {
  const size = Math.max(500, total / 10);
  let best: Part | null = null;
  let worst: Part | null = null;
  let a = 0;
  for (let b = 1; b < line.length; b++) {
    while (line[b].x - line[a + 1].x >= size) a++;
    if (line[b].x - line[a].x < size) continue;
    const part = { from: line[a].x, to: line[b].x, gain: line[b].lead - line[a].lead };
    if (part.gain > Math.max(4, (best as Part | null)?.gain ?? 0)) best = part;
    if (part.gain < Math.min(-4, (worst as Part | null)?.gain ?? 0)) worst = part;
  }
  return { best, worst };
}

function GapReadout({ line, cursor, d }: { line: { i: number; x: number; lead: number }[]; cursor: Cursor; d: number[] }) {
  const i = useCursor(cursor);
  if (i === null || i >= d.length) return <span className="text-slate-500">Glisse sur la courbe pour voir l'écart à chaque endroit.</span>;
  const at = line[nearestIndex(line.map((p) => p.i), i)];
  return <span className="text-slate-600"><b className="text-slate-900">{fmt(d[i] / 1000, 2)} km</b> · {Math.abs(at.lead) < 1 ? "au même niveau" : `${signed(at.lead)} ${at.lead > 0 ? "d'avance" : "de retard"}`}</span>;
}

function Hairline({ cursor, d, total }: { cursor: Cursor; d: number[]; total: number }) {
  const i = useCursor(cursor);
  if (i === null || i >= d.length) return null;
  return <div className="pointer-events-none absolute bottom-4 top-0 w-px bg-slate-800/70" style={{ left: `${(d[i] / total) * 100}%` }} />;
}
