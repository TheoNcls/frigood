import { useMemo, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, CarFront, Trophy } from "lucide-react";
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api/client";
import type { RecordEntry, SportRecord, SportRecords } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import BestCurve from "../components/BestCurve";
import FetchTracks from "../components/FetchTracks";
import { Card, Empty, ErrorMessage, PageHeader, Segmented, Spinner } from "../components/ui";
import { pace } from "../lib/activity";
import { daysBetween, formatFull, parseISODate } from "../lib/dates";
import { fmt } from "../lib/nutrition";
import { recordValue } from "../lib/records";

/** Records par sport, et progression de l'allure à même fréquence cardiaque. */
export default function Records() {
  const user = useCurrentUser();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const sport = params.get("sport") ?? undefined;
  const { data, isLoading, error, isPlaceholderData } = useQuery({
    queryKey: ["activities", "records", user.id, sport],
    queryFn: () => api<SportRecords>(`/users/${user.id}/activities/records`, { query: { sport } }),
    placeholderData: keepPreviousData,
    // Premier passage : le serveur lit les parcours par petits lots
    refetchInterval: (q) => (q.state.data?.en_attente ? 1500 : false),
  });

  return (
    <div className="space-y-4">
      <button type="button" className="btn-ghost -ml-2" onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/activites"))}><ArrowLeft className="h-4 w-4" /> Retour</button>
      <PageHeader title="Records et progression" subtitle="Tes meilleurs temps, tes plus grosses sorties et ton évolution" />
      {isLoading ? <Spinner /> : error ? <ErrorMessage error={error} /> : !data?.sport ? (
        <Card><Empty>Pas encore de course, de vélo, de marche ni de natation en extérieur.</Empty></Card>
      ) : (
        <div className={`space-y-4 transition-opacity ${isPlaceholderData ? "opacity-60" : ""}`}>
          {data.sports.length > 1 && (
            <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
              <Segmented value={data.sport} onChange={(s) => setParams({ sport: s }, { replace: true })} options={data.sports.map((s) => ({ value: s.cle, label: <span className="whitespace-nowrap">{s.nom}</span> }))} />
            </div>
          )}
          {data.a_verifier.length > 0 && (
            <div className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <span className="flex items-start gap-2"><CarFront className="mt-0.5 h-4 w-4 shrink-0" /> <span>
                Mis de côté, une partie semble faite en voiture : {data.a_verifier.slice(0, 5).map((a, i) => (
                  <span key={a.id}>{i > 0 && ", "}<Link className="font-medium underline" to={`/activites/${a.id}`}>{a.nom} ({formatFull(a.date)})</Link></span>
                ))}{data.a_verifier.length > 5 && ` et ${data.a_verifier.length - 5} autres`}. Ouvre-la et choisis « Réduire » pour qu'elle compte.
              </span></span>
            </div>
          )}
          {data.en_attente > 0 && <p className="text-sm text-slate-500">Lecture de tes parcours… encore {data.en_attente}.</p>}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.records.map((r) => <RecordCard key={r.cle} record={r} sport={data.sport!} />)}
          </div>
          {data.tenues && <BestCurve key={data.sport} data={data.tenues} sport={data.sport} />}
          <FetchTracks missing={data.sans_parcours} why={data.sport === "velo" ? "elles ne comptent ni dans les meilleurs temps, ni dans les vitesses tenues." : "elles ne comptent pas encore dans les allures tenues."} />
          {data.progression && <Progress data={data.progression} />}
          <p className="text-xs text-slate-500">
            Le tapis, le vélo d'intérieur et le vélo électrique ne comptent pas : leurs distances ou leurs vitesses ne se comparent pas à l'extérieur.
          </p>
        </div>
      )}
    </div>
  );
}

function RecordCard({ record: r, sport }: { record: SportRecord; sport: string }) {
  const [first, ...others] = r.meilleurs;
  const metres = r.cle.startsWith("temps_") ? Number(r.cle.slice(6)) : null;
  const speed = metres && (sport === "velo" ? `${fmt((metres / first.valeur) * 3.6, 1)} km/h` : `${pace((first.valeur / metres) * 1000)} /km`);
  const recent = Date.now() - parseISODate(first.date).getTime() < 30 * 86_400_000;
  return (
    <section className="card !p-4">
      <div className="flex items-center justify-between gap-2 text-sm font-medium text-slate-600">
        <span className="flex items-center gap-1.5"><Trophy className="h-4 w-4 text-amber-500" /> {r.libelle}</span>
        {recent && r.precedent && <span className="badge bg-emerald-100 text-emerald-800">nouveau</span>}
      </div>
      <Entry entry={first}>
        <span className="text-2xl font-bold text-slate-900">{recordValue(r.unite, first.valeur, !!metres)}</span>
        {speed && <span className="ml-2 text-sm text-slate-500">{speed}</span>}
      </Entry>
      {r.precedent && <p className="text-xs text-slate-500">Avant : {recordValue(r.unite, r.precedent.valeur, !!metres)}, le {formatFull(r.precedent.date)}</p>}
      {others.length > 0 && (
        <ol className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-sm">
          {others.map((e, i) => (
            <li key={e.id}><Link to={`/activites/${e.id}`} className="flex justify-between gap-2 rounded-lg text-slate-600 hover:text-brand-700">
              <span>{i + 2}<sup>e</sup> <b className="font-semibold text-slate-800">{recordValue(r.unite, e.valeur, !!metres)}</b></span>
              <span className="text-slate-500">{formatFull(e.date)}</span>
            </Link></li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Entry({ entry, children }: { entry: RecordEntry; children: ReactNode }) {
  return (
    <Link to={`/activites/${entry.id}`} className="mt-1 block hover:underline">
      <div>{children}</div>
      <div className="truncate text-sm text-slate-600">{entry.nom} · {formatFull(entry.date)}</div>
    </Link>
  );
}

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const DOT = "#257de0";
const TREND = "#0f172a";

const LONG_DAYS = 730;     // au-delà de 2 ans : une médiane par trimestre
const MANY_RUNS = 150;     // points plus petits et plus clairs

/** Chaque point est une course, ramenée à la même fréquence cardiaque ; la ligne suit la médiane du mois (ou du trimestre). */
function Progress({ data }: { data: NonNullable<SportRecords["progression"]> }) {
  const navigate = useNavigate();
  const runs = useMemo(() => data.sorties.map((s) => ({ ...s, x: parseISODate(s.date).getTime() })), [data]);
  const quarterly = runs.length > 1 && daysBetween(runs[0].date, runs[runs.length - 1].date) > LONG_DAYS;
  const many = runs.length > MANY_RUNS;
  const months = useMemo(() => {
    const by = new Map<string, typeof runs>();
    const period = (d: string) => (quarterly ? `${d.slice(0, 4)}-${Math.ceil(Number(d.slice(5, 7)) / 3)}` : d.slice(0, 7));
    runs.forEach((r) => by.set(period(r.date), [...(by.get(period(r.date)) ?? []), r]));
    return [...by].map(([mois, l]) => ({ mois, n: l.length, x: median(l.map((r) => r.x)), mediane: median(l.map((r) => r.allure_s_km)) }));
  }, [runs, quarterly]);
  const named = (m: (typeof months)[number]) => (quarterly ? `${m.mois.slice(5) === "1" ? "1er" : `${m.mois.slice(5)}e`} trim. ${m.mois.slice(0, 4)}` : month(m.x));
  const change = data.recent !== null && data.avant !== null ? data.avant - data.recent : null;
  const all = runs.map((r) => r.allure_s_km);
  // Repères ronds, 7 au plus, avec une allure écrite sur chaque trait
  const step = [10, 15, 20, 30, 60, 120, 300].find((s) => (Math.max(...all) - Math.min(...all)) / s <= 5) ?? 600;
  const low = Math.floor((Math.min(...all) - 1) / step) * step;
  const ticks = Array.from({ length: Math.ceil((Math.max(...all) + 1 - low) / step) + 1 }, (_, i) => low + i * step);
  const month = (x: number) => new Date(x).toLocaleDateString("fr-FR", { month: "short", year: "2-digit" });

  return (
    <Card title={`Allure à ${data.fc} bpm`}>
      <p className="text-sm text-slate-700">
        {change === null ? <>Avec au moins 3 courses régulières sur les 6 dernières semaines et 3 sur les 3 mois d'avant, tu verras ici si tu progresses.</>
          : Math.abs(change) < 3 ? <>Stable : <b>{pace(data.recent)} /km</b> à {data.fc} bpm ces 6 dernières semaines, comme les 3 mois d'avant.</>
          : <>À {data.fc} bpm, tu cours <b className={change > 0 ? "text-emerald-700" : "text-slate-900"}>{fmt(Math.abs(change))} s/km {change > 0 ? "plus vite" : "moins vite"}</b> que les 3 mois d'avant : {pace(data.recent)} contre {pace(data.avant)}, sur les 6 dernières semaines.</>}
      </p>
      <p className="mt-1 text-xs text-slate-500">
        Courir plus vite avec le même cœur veut dire que ta forme monte. C'est une estimation : la chaleur, la fatigue ou un sol difficile la font baisser.
        Seules comptent les courses de plus de 20 min, assez plates ou avec l'allure ajustée à la pente de Garmin.
      </p>
      {runs.length > 1 && (
        <div className="mt-3 h-64 w-full">
          <ResponsiveContainer>
            <ComposedChart margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
              <CartesianGrid stroke="#e7e7e7" vertical={false} />
              <XAxis dataKey="x" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={month} tick={{ fontSize: 11, fill: "#64748b" }} tickLine={false} axisLine={false} minTickGap={32} />
              <YAxis type="number" reversed domain={[low, ticks[ticks.length - 1]]} ticks={ticks} interval={0} tickFormatter={(v: number) => pace(v) ?? ""} tick={{ fontSize: 11, fill: "#64748b" }} tickLine={false} axisLine={false} />
              <Tooltip cursor={false} content={({ active, payload }) => {
                const p = active ? payload?.[0]?.payload as Partial<(typeof runs)[number] & (typeof months)[number]> | undefined : undefined;
                if (!p) return null;
                return (
                  <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 shadow">
                    {p.allure_s_km ? <><b className="text-slate-900">{pace(p.allure_s_km)} /km</b> à {data.fc} bpm<br />{p.nom} · {formatFull(p.date!)}<br />cœur moyen {p.fc} bpm</>
                      : <><b className="text-slate-900">{pace(p.mediane)} /km</b><br />médiane : {named(p as (typeof months)[number])} ({p.n} course{p.n! > 1 ? "s" : ""})</>}
                  </div>
                );
              }} />
              <Scatter data={runs} dataKey="allure_s_km" name="Course" fill={DOT} fillOpacity={many ? 0.25 : 0.55} isAnimationActive={false}
                shape={many ? (d: { cx?: number; cy?: number; fill?: string; fillOpacity?: number }) => <circle cx={d.cx} cy={d.cy} r={2.5} fill={d.fill} fillOpacity={d.fillOpacity} /> : undefined}
                className="cursor-pointer" onClick={(p: { id?: number; payload?: { id: number } }) => { const id = p.payload?.id ?? p.id; if (id) navigate(`/activites/${id}`); }} />
              {months.length > 1 && <Line data={months} dataKey="mediane" name="Médiane" stroke={TREND} strokeWidth={2} dot={{ r: 3, fill: TREND, stroke: "#fff", strokeWidth: 1.5 }} isAnimationActive={false} />}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
      <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-slate-600">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: DOT }} /> une course</span>
        {months.length > 1 && <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: TREND }} /> médiane du {quarterly ? "trimestre" : "mois"}</span>}
        <span>plus haut = plus rapide</span>
      </div>
      {months.length > 1 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-xs text-slate-500">Voir en tableau</summary>
          <div className="max-h-72 overflow-y-auto"><table className="mt-1 w-full max-w-sm text-left text-sm">
            <thead className="text-xs text-slate-500"><tr><th className="py-1 font-medium">{quarterly ? "Trimestre" : "Mois"}</th><th className="font-medium">Courses</th><th className="font-medium">Allure à {data.fc} bpm</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{[...months].reverse().map((m) => <tr key={m.mois}><td className="py-1">{named(m)}</td><td>{m.n}</td><td className="font-medium text-slate-900">{pace(m.mediane)} /km</td></tr>)}</tbody>
          </table></div>
        </details>
      )}
    </Card>
  );
}
