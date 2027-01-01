import { useMemo, useState, type ReactNode } from "react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { addDays, formatFull, parseISODate, todayISO } from "../lib/dates";
import { freshness, project, TAPER_DAYS, type FitnessData, type FitnessPoint } from "../lib/fitness";
import { fmt } from "../lib/nutrition";
import { niceTicks } from "../lib/wellness";
import { Card, Empty } from "./ui";

const BLUE = "#257de0";
const ORANGE = "#b45309";
const GREY = "#64748b";
const AXIS = { tick: { fontSize: 11, fill: GREY }, tickLine: false, axisLine: false } as const;
const GOAL = "frigood_jour_objectif";   // sur cet appareil ; « non » : effacé exprès, on ne reprend pas celui du plan

const signed = (v: number) => `${Math.round(v) > 0 ? "+" : Math.round(v) < 0 ? "−" : ""}${fmt(Math.abs(Math.round(v)))}`;
const time = (iso: string) => parseISODate(iso).getTime();
const Key = ({ color, dashed = false }: { color: string; dashed?: boolean }) => <span className="mr-1 inline-block w-4 border-t-2 align-middle" style={{ borderColor: color, borderStyle: dashed ? "dashed" : "solid" }} />;
const Bubble = ({ children }: { children: ReactNode }) => <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 shadow">{children}</div>;

interface Row { x: number; date: string; forme?: number; fatigue?: number; fraicheur?: number; formeP?: number; fatigueP?: number; fraicheurP?: number }

function savedGoal(plan: string | undefined): string {
  let saved = "";
  try { saved = localStorage.getItem(GOAL) ?? ""; } catch { /* stockage indisponible */ }
  return saved === "non" ? "" : saved > todayISO() ? saved : plan ?? "";
}

/** Forme, fatigue et fraîcheur, puis ce qu'elles deviendraient le jour d'un objectif. */
export default function FitnessCard({ data }: { data: FitnessData }) {
  const [goal, setGoalState] = useState(() => savedGoal(data.objectif));
  const setGoal = (day: string) => {
    setGoalState(day);
    try { localStorage.setItem(GOAL, day || "non"); } catch { /* stockage indisponible */ }
  };
  const now = data.maintenant;
  const usual = data.habitude ?? 0;
  const limit = addDays(todayISO(), 365);
  const valid = !!now && goal > addDays(now.date, 1) && goal <= limit;
  const taper = useMemo(() => (valid ? project(now, usual, goal, true) : []), [valid, now, usual, goal]);
  const steady = useMemo(() => (valid ? project(now, usual, goal, false) : []), [valid, now, usual, goal]);
  const rows = useMemo<Row[]>(() => {
    const past = data.points.map((p): Row => ({ x: time(p.date), date: p.date, forme: p.forme, fatigue: p.fatigue, fraicheur: p.forme - p.fatigue }));
    if (!taper.length || !past.length) return past;
    const join = past[past.length - 1];   // la suite en pointillé part du dernier point
    join.formeP = join.forme; join.fatigueP = join.fatigue; join.fraicheurP = join.fraicheur;
    return [...past, ...taper.map((p): Row => ({ x: time(p.date), date: p.date, formeP: p.forme, fatigueP: p.fatigue, fraicheurP: p.forme - p.fatigue }))];
  }, [data.points, taper]);

  if (!now || !data.points.length) {
    return (
      <Card title="Forme, fatigue et fraîcheur">
        <Empty>Ces courbes demandent environ deux mois de sport enregistrés{data.pret_le && <> : elles apparaîtront ici vers le {formatFull(data.pret_le)}, ou dès que tu auras récupéré un historique plus long</>}.</Empty>
      </Card>
    );
  }
  const state = freshness(now);
  const change = data.avant === null || data.avant === undefined ? null : Math.round(now.forme - data.avant);
  const top = data.meilleure && data.meilleure.forme > now.forme * 1.03 ? data.meilleure : null;
  const ticks = niceTicks([0, ...rows.flatMap((r) => [r.forme ?? r.formeP!, r.fatigue ?? r.fatigueP!])]);
  const fresh = rows.map((r) => r.fraicheur ?? r.fraicheurP!);
  const freshTicks = niceTicks([0, ...fresh]);
  const span = (rows[rows.length - 1].x - rows[0].x) / 86_400_000;
  const tick = (x: number) => new Date(x).toLocaleDateString("fr-FR", span > 200 ? { month: "short", year: "2-digit" } : { day: "numeric", month: "short" });
  const x = { dataKey: "x", type: "number" as const, scale: "time" as const, domain: ["dataMin", "dataMax"] as [string, string], minTickGap: 36 };
  const goalLine = valid && <ReferenceLine x={time(addDays(goal, -1))} stroke="#0f172a" strokeWidth={1} label={{ value: "objectif", fontSize: 11, fill: GREY, position: "insideTopRight" }} />;

  return (
    <Card title="Forme, fatigue et fraîcheur">
      <dl className="grid grid-cols-3 gap-3">
        <Figure color={BLUE} name="Forme" value={fmt(now.forme)} hint={change === null ? "" : change === 0 ? "stable depuis 4 semaines" : `${signed(change)} en 4 semaines`} />
        <Figure color={ORANGE} name="Fatigue" value={fmt(now.fatigue)} hint="cette semaine surtout" />
        <Figure color={GREY} name="Fraîcheur" value={signed(now.forme - now.fatigue)} hint={<span className={`badge ${state.tone}`}>{state.label}</span>} />
      </dl>
      <p className="mt-2 text-sm text-slate-700">
        {state.text}{change !== null && Math.abs(change) >= 3 && <> Ta forme {change > 0 ? "monte" : "baisse"} depuis un mois.</>}
        {top && <> Ta meilleure forme : {fmt(top.forme)}, le {formatFull(top.date)}.</>}
      </p>

      <div className="mt-3 h-48 w-full" role="img" aria-label="Forme et fatigue au fil des jours ; les valeurs sont dans le tableau plus bas">
        <ResponsiveContainer>
          <ComposedChart data={rows} syncId="forme" margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#e7e7e7" vertical={false} />
            <XAxis {...x} tickFormatter={tick} {...AXIS} />
            <YAxis domain={[0, ticks[ticks.length - 1]]} ticks={ticks} interval={0} width={36} {...AXIS} />
            <Tooltip cursor={{ stroke: "#94a3b8" }} content={({ active, payload }) => {
              const p = active ? (payload?.[0]?.payload as Row | undefined) : undefined;
              if (!p) return null;
              const guess = p.forme === undefined;
              return (
                <Bubble>{formatFull(p.date)}{guess && " (prévision)"}<br /><Key color={BLUE} /> forme : <b className="text-slate-900">{fmt(p.forme ?? p.formeP!)}</b><br /><Key color={ORANGE} /> fatigue : <b className="text-slate-900">{fmt(p.fatigue ?? p.fatigueP!)}</b></Bubble>
              );
            }} />
            {goalLine}
            <Line dataKey="fatigue" stroke={ORANGE} strokeWidth={1.75} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
            <Line dataKey="forme" stroke={BLUE} strokeWidth={2.5} dot={false} activeDot={{ r: 5 }} isAnimationActive={false} />
            <Line dataKey="fatigueP" stroke={ORANGE} strokeWidth={1.75} strokeDasharray="4 4" dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
            <Line dataKey="formeP" stroke={BLUE} strokeWidth={2.5} strokeDasharray="5 4" dot={false} activeDot={{ r: 5 }} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-2 text-xs font-medium text-slate-600">Fraîcheur : au-dessus de 0, tu es reposé ; en dessous, tu accumules de la fatigue</div>
      <div className="h-28 w-full" role="img" aria-label="Fraîcheur au fil des jours">
        <ResponsiveContainer>
          <ComposedChart data={rows} syncId="forme" margin={{ top: 8, right: 8, left: 0, bottom: 8 }}>
            <CartesianGrid stroke="#e7e7e7" vertical={false} />
            <XAxis {...x} hide />
            <YAxis domain={[freshTicks[0], freshTicks[freshTicks.length - 1]]} ticks={freshTicks} interval={0} width={36} tickFormatter={signed} {...AXIS} />
            <Tooltip cursor={{ stroke: "#94a3b8" }} content={({ active, payload }) => {
              const p = active ? (payload?.[0]?.payload as Row | undefined) : undefined;
              if (!p) return null;
              const v = { forme: p.forme ?? p.formeP!, fatigue: p.fatigue ?? p.fatigueP! };
              return <Bubble>fraîcheur : <b className="text-slate-900">{signed(v.forme - v.fatigue)}</b>, {freshness(v).label.toLowerCase()}</Bubble>;
            }} />
            <ReferenceLine y={0} stroke="#94a3b8" />
            {goalLine}
            <Area dataKey="fraicheur" stroke={GREY} strokeWidth={1.75} fill={GREY} fillOpacity={0.18} baseValue={0} dot={false} isAnimationActive={false} />
            <Area dataKey="fraicheurP" stroke={GREY} strokeWidth={1.75} strokeDasharray="4 4" fill={GREY} fillOpacity={0.08} baseValue={0} dot={false} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-slate-600">
        <span><Key color={BLUE} /> forme</span><span><Key color={ORANGE} /> fatigue</span><span><Key color={GREY} /> fraîcheur</span>{valid && <span><Key color={GREY} dashed /> prévision</span>}
      </div>

      <div className="mt-4 rounded-xl bg-slate-50 p-3">
        <label className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-800">
          Seras-tu frais le jour J ?
          <input type="date" className="input w-auto py-1.5" value={goal} min={addDays(now.date, 2)} max={limit} onChange={(e) => setGoal(e.target.value)} />
        </label>
        {goal && !valid && <p className="mt-1 text-xs text-slate-500">Choisis un jour entre après-demain et dans un an.</p>}
        {!goal && <p className="mt-1 text-xs text-slate-500">Mets la date d'une course ou d'une grosse sortie : tu verras l'effet de deux semaines plus légères juste avant.</p>}
        {valid && (usual < 1 ? <p className="mt-1 text-sm text-slate-600">Pas de sport ces 4 dernières semaines : rien à prévoir pour l'instant.</p>
          : <Forecast goal={goal} fromPlan={goal === data.objectif} taper={taper[taper.length - 1]} steady={steady[steady.length - 1]} short={taper.length < TAPER_DAYS} />)}
      </div>

      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-xs text-slate-500">Comment c'est calculé</summary>
        <div className="mt-1 space-y-1 text-xs text-slate-600">
          <p>Chaque séance compte pour sa durée multipliée par l'effort du cœur. La forme est la moyenne récente de ces charges sur environ 6 semaines, la fatigue sur une semaine, et la fraîcheur est la différence : c'est le modèle de Banister, utilisé par beaucoup de montres et de sites d'entraînement.</p>
          <p>La forme mesure donc l'entraînement accumulé, pas ton niveau : pour savoir si tu vas plus vite, regarde l'allure à même cœur et tes records. C'est un repère : il ne connaît ni ton sommeil, ni le stress, ni la maladie.</p>
        </div>
      </details>
      <details className="mt-1 text-sm">
        <summary className="cursor-pointer text-xs text-slate-500">Voir en tableau</summary>
        <div className="max-h-64 overflow-y-auto">
          <table className="mt-1 w-full max-w-sm text-left tabular-nums">
            <thead className="text-xs text-slate-500"><tr>{["Jour", "Forme", "Fatigue", "Fraîcheur"].map((h) => <th key={h} className="py-1 font-medium">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">{[...data.points].reverse().map((p) => (
              <tr key={p.date}><td className="py-1 text-slate-600">{formatFull(p.date)}</td><td>{fmt(p.forme)}</td><td>{fmt(p.fatigue)}</td><td>{signed(p.forme - p.fatigue)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </details>
    </Card>
  );
}

function Figure({ color, name, value, hint }: { color: string; name: string; value: string; hint: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-xs text-slate-500"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />{name}</dt>
      <dd className="text-2xl font-bold text-slate-900">{value}</dd>
      <dd className="text-xs text-slate-500">{hint}</dd>
    </div>
  );
}

function Forecast({ goal, fromPlan, taper, steady, short }: { goal: string; fromPlan: boolean; taper: FitnessPoint; steady: FitnessPoint; short: boolean }) {
  const line = (label: string, p: FitnessPoint) => {
    const f = freshness(p);
    return (
      <tr>
        <td className="py-1.5 pr-2 text-slate-700">{label}</td><td className="pr-2">{fmt(p.forme)}</td><td className="pr-2">{fmt(p.fatigue)}</td>
        <td className="whitespace-nowrap"><b className="font-semibold text-slate-900">{signed(p.forme - p.fatigue)}</b> <span className={`badge ${f.tone}`}>{f.label}</span></td>
      </tr>
    );
  };
  return (
    <>
      <p className="mt-2 text-sm text-slate-600">Le matin du {formatFull(goal)}{fromPlan && " (fin du plan du coach)"}, si tu gardes ta charge des 4 dernières semaines :</p>
      <div className="overflow-x-auto">
        <table className="mt-1 w-full text-left text-sm tabular-nums">
          <thead className="text-xs text-slate-500"><tr><th className="py-1 font-medium"><span className="sr-only">Choix</span></th><th className="pr-2 font-medium">Forme</th><th className="pr-2 font-medium">Fatigue</th><th className="font-medium">Fraîcheur</th></tr></thead>
          <tbody className="divide-y divide-slate-200">{line(short ? "En levant le pied dès maintenant" : "En levant le pied 2 semaines avant", taper)}{line("Sans rien changer", steady)}</tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        Lever le pied : environ moitié moins de sport en tout, de plus en plus léger, en gardant quelques passages rapides. C'est ce qui marche le mieux dans <a className="underline" href="https://pubmed.ncbi.nlm.nih.gov/17762369/" target="_blank" rel="noreferrer">les études sur l'endurance</a>.
      </p>
    </>
  );
}
