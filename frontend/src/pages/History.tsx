import { useMemo, useState, type ReactNode } from "react";
import { BodyTrendCard, FitnessTodayCard, FitnessTrendCard } from "../components/Body";
import { Link, useSearchParams } from "react-router-dom";
import { ChevronLeft, ChevronRight, Flame, HeartPulse, Moon, PartyPopper } from "lucide-react";
import {
  Bar, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import {
  useActivities, useActivityTypes, useDailyStat, useDailyStatsRange, useDayTargets, useIngredients, useMealLogs, useRecipes,
} from "../api/queries";
import type { Activity, DailyStat } from "../api/types";
import ActivityDetail from "../components/ActivityDetail";
import { useCurrentUser } from "../auth/AuthContext";
import DayNutritionTiles from "../components/DayNutrition";
import { Card, Empty, PageHeader, ProgressBar, Spinner } from "../components/ui";
import { activityDetails, activityLabel } from "../lib/activity";
import { addDays, formatLong, formatShort, todayISO } from "../lib/dates";
import { MOMENTS, MOMENT_LABELS, describeLog, fmt, logMacros } from "../lib/nutrition";

export default function History() {
  const user = useCurrentUser();
  const today = todayISO();
  // La date est dans l'adresse (?date=AAAA-MM-JJ) : lien depuis le calendrier, bouton retour, rechargement
  const [params, setParams] = useSearchParams();
  const fromUrl = params.get("date");
  const date = fromUrl && /^\d{4}-\d{2}-\d{2}$/.test(fromUrl) && fromUrl <= today ? fromUrl : today;
  const setDate = (d: string) => setParams({ date: d > today ? today : d }, { replace: true });

  return (
    <div className="space-y-4">
      <PageHeader title="Historique" action={
        <div className="flex flex-wrap gap-2">
          <Link to="/forme" className="btn-secondary px-3 py-1.5"><HeartPulse className="h-4 w-4 text-rose-500" /> Forme et santé</Link>
          <Link to="/annee" className="btn-secondary px-3 py-1.5"><PartyPopper className="h-4 w-4 text-brand-600" /> Ton année</Link>
        </div>
      } />

      <div className="flex items-center gap-2">
        <button className="btn-secondary px-3" aria-label="Jour précédent" onClick={() => setDate(addDays(date, -1))}>
          <ChevronLeft className="h-4 w-4" />
        </button>
        <input type="date" className="input max-w-[12rem]" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <button className="btn-secondary px-3" aria-label="Jour suivant" disabled={date >= today} onClick={() => setDate(addDays(date, 1))}>
          <ChevronRight className="h-4 w-4" />
        </button>
        <span className="ml-2 hidden text-sm font-medium text-slate-700 sm:inline">{formatLong(date)}</span>
      </div>

      {user.nutrition_active && <DayNutrition date={date} />}
      <DayActivities date={date} />
      <FitnessTodayCard date={date} />
      <SleepCard endDate={date} />
      <DayHealth date={date} />
      <Trend endDate={date} />
      <BodyTrendCard />
      <FitnessTrendCard />
    </div>
  );
}

function DayNutrition({ date }: { date: string }) {
  const meals = useMealLogs({ date });
  const ingredients = useIngredients();
  const recipes = useRecipes();
  const today = date === todayISO();

  const logs = [...(meals.data ?? [])].sort((a, b) => MOMENTS.indexOf(a.moment) - MOMENTS.indexOf(b.moment));

  return (
    <Card title="Nutrition">
      {meals.isLoading ? <Spinner /> : !logs.length ? <Empty>Aucun repas enregistré.</Empty> : (
        <>
          <div className="mb-4">
            {/* Le reste « à manger » n'a de sens qu'aujourd'hui ; les autres jours : valeur, objectif et barre */}
            <DayNutritionTiles date={date} logs={logs} showRemaining={today} dateLabel={today ? "Aujourd'hui" : formatLong(date)} />
          </div>
          <ul className="divide-y divide-slate-100 border-t border-slate-100 text-sm">
            {logs.map((log) => {
              const m = logMacros(log, ingredients.byId, recipes.byId);
              return (
                <li key={log.id} className="flex flex-wrap items-baseline gap-x-3 py-2">
                  <span className="w-14 font-medium text-slate-700">{MOMENT_LABELS[log.moment] ?? log.moment}</span>
                  <span className="min-w-0 flex-1">{log.recipe_id ? "🍽️ " : "🥗 "}{describeLog(log, ingredients.byId, recipes.byId)}</span>
                  <span className="basis-full pl-[4.25rem] text-xs text-slate-500 sm:basis-auto sm:pl-0">
                    {fmt(m.cal)} kcal · P {fmt(m.prot, 1)} · G {fmt(m.gluc, 1)} · L {fmt(m.lip, 1)}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Card>
  );
}

function DayActivities({ date }: { date: string }) {
  const recent = useActivities({ date_from: addDays(date, -90), date_to: date });
  const types = useActivityTypes();
  const list = (recent.data ?? []).filter((a) => a.date === date);
  const acts = recent;
  // Régularité à cette date : jours actifs sur 7 jours et série de jours consécutifs
  const { activeDays, streak } = useMemo(() => {
    const dates = new Set((recent.data ?? []).map((a) => a.date));
    let active = 0;
    for (let i = 0; i < 7; i++) if (dates.has(addDays(date, -i))) active++;
    let s = 0;
    let d = dates.has(date) ? date : addDays(date, -1);
    while (dates.has(d)) { s++; d = addDays(d, -1); }
    return { activeDays: active, streak: s };
  }, [recent.data, date]);
  const totalCal = list.reduce((s, a) => s + (a.calories ?? 0), 0);
  const [opened, setOpened] = useState<Activity | null>(null);

  return (
    <Card title="Activités sportives" action={totalCal > 0 && <span className="text-sm text-slate-500">{fmt(totalCal)} kcal brûlées</span>}>
      {opened && <ActivityDetail activity={opened} onClose={() => setOpened(null)} />}
      {acts.isLoading ? <Spinner /> : !list.length ? <Empty>Aucune activité enregistrée.</Empty> : (
        <ul className="space-y-1 text-sm">
          {list.map((a) => (
            <li key={a.id}>
              <button type="button" className="-mx-2 w-full rounded-xl px-2 py-1 text-left hover:bg-slate-50" onClick={() => setOpened(a)}>
                {a.source === "garmin" ? "⌚" : "✏️"} <span className="font-medium">{activityLabel(a, types.byId)}</span>
                <span className="text-slate-500"> — {activityDetails(a) || "—"}</span>
                <span className="ml-1 text-brand-700">›</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 grid grid-cols-2 gap-4 border-t border-slate-100 pt-3">
        <div className="space-y-1.5">
          <div className="text-xs text-slate-500">Jours actifs sur 7 jours</div>
          <div className="text-lg font-semibold">{activeDays}/7</div>
          <ProgressBar value={activeDays} max={7} />
        </div>
        <div className="space-y-1.5">
          <div className="text-xs text-slate-500">Série</div>
          <div className="flex items-center gap-1 text-lg font-semibold">
            {streak} jour{streak > 1 ? "s" : ""}
            {streak > 0 && <Flame className="h-5 w-5 text-orange-500" />}
          </div>
        </div>
      </div>
    </Card>
  );
}

/** Les 3 dernières nuits jusqu'à cette date (Garmin rattache une nuit au jour du réveil). */
function SleepCard({ endDate }: { endDate: string }) {
  const sleep = useDailyStatsRange(addDays(endDate, -3), endDate);
  const rows = [...(sleep.data ?? [])]
    .filter((r) => r.sommeil_total_h || r.sommeil_score !== null)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 3);
  if (!rows.length) return null;
  const latest = rows[0].date === endDate ? rows[0] : null;
  const scores = rows.map((r) => r.sommeil_score).filter((s): s is number => s !== null);
  const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  const nightLabel = (d: string) => (d === endDate ? (endDate === todayISO() ? "Cette nuit" : "Cette nuit-là") : formatShort(d));

  return (
    <Card title={<span className="inline-flex items-center gap-1.5"><Moon className="h-4 w-4" /> Sommeil — 3 dernières nuits</span>}>
      {latest ? (
        <div className="mb-3">
          <span className="text-sm text-slate-500">{nightLabel(latest.date)} : </span>
          {latest.sommeil_score !== null && (
            <><span className="text-3xl font-bold text-slate-900">{latest.sommeil_score}</span><span className="text-sm text-slate-500"> /100</span></>
          )}
          {latest.sommeil_total_h ? (
            <span className={latest.sommeil_score !== null ? "text-sm text-slate-500" : "text-3xl font-bold text-slate-900"}>
              {latest.sommeil_score !== null ? " · " : ""}{fmt(latest.sommeil_total_h, 1)} h
            </span>
          ) : null}
          {avg !== null && rows.length > 1 && <div className="text-xs text-slate-500">Moyenne {rows.length} nuits : {fmt(avg)}/100</div>}
        </div>
      ) : avg !== null && (
        <div className="mb-3">
          <span className="text-3xl font-bold text-slate-900">{fmt(avg)}</span>
          <span className="text-sm text-slate-500"> /100 en moyenne</span>
        </div>
      )}
      <div className="grid grid-cols-3 gap-3 text-sm">
        {rows.map((r) => (
          <div key={r.date} className="rounded-xl bg-slate-50 p-2">
            <div className="font-medium">{nightLabel(r.date)}</div>
            {r.sommeil_score !== null && <div className="text-slate-500">Score : {r.sommeil_score}</div>}
            <div className="text-slate-500">{r.sommeil_total_h ? `${fmt(r.sommeil_total_h, 1)} h` : "—"}</div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function scoreColor(score: number) {
  if (score >= 80) return "text-emerald-600";
  if (score >= 60) return "text-amber-600";
  return "text-red-600";
}

function Line2({ label, value }: { label: string; value: ReactNode }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="flex justify-between gap-2 text-sm">
      <span className="text-slate-500">{label}</span>
      <span className="font-medium text-slate-800">{value}</span>
    </div>
  );
}

const h = (v: number | null) => (v ? `${fmt(v, 1)} h` : null);
const n = (v: number | null, suffix = "") => (v !== null && v !== undefined ? `${fmt(v)}${suffix}` : null);

function DayHealth({ date }: { date: string }) {
  const stat = useDailyStat(date);
  const ds: DailyStat | null | undefined = stat.data;

  return (
    <Card title="Santé Garmin">
      {stat.isLoading ? <Spinner /> : !ds ? (
        <Empty>Pas de données Garmin pour cette date. Synchronise-le depuis le Profil.</Empty>
      ) : (
        <div className="grid gap-6 md:grid-cols-3">
          <div className="space-y-1.5">
            <div className="text-sm font-semibold text-slate-700">Sommeil</div>
            {ds.sommeil_score !== null && (
              <div className={`text-3xl font-bold ${scoreColor(ds.sommeil_score)}`}>
                {ds.sommeil_score}<span className="text-base font-normal text-slate-500">/100</span>
              </div>
            )}
            <Line2 label="Durée totale" value={h(ds.sommeil_total_h)} />
            <Line2 label="Profond" value={h(ds.sommeil_profond_h)} />
            <Line2 label="Léger" value={h(ds.sommeil_leger_h)} />
            <Line2 label="REM" value={h(ds.sommeil_rem_h)} />
            <Line2 label="Éveillé" value={h(ds.sommeil_eveil_h)} />
            <Line2 label="Coucher" value={ds.heure_coucher} />
            <Line2 label="Réveil" value={ds.heure_reveil} />
          </div>
          <div className="space-y-1.5">
            <div className="text-sm font-semibold text-slate-700">Cœur & énergie</div>
            <Line2 label="BPM repos" value={n(ds.bpm_repos)} />
            <Line2 label="BPM moyen" value={n(ds.bpm_moy)} />
            <Line2 label="BPM min / max" value={ds.bpm_min && ds.bpm_max ? `${ds.bpm_min} / ${ds.bpm_max}` : null} />
            <Line2 label="Stress moyen" value={n(ds.stress_moy, "/100")} />
            <Line2 label="Stress max" value={n(ds.stress_max, "/100")} />
            <Line2 label="Body battery max" value={n(ds.body_battery_max, "/100")} />
            <Line2 label="Body battery min" value={n(ds.body_battery_min, "/100")} />
          </div>
          <div className="space-y-1.5">
            <div className="text-sm font-semibold text-slate-700">Activité & santé</div>
            <Line2 label="Pas" value={ds.steps ? `${fmt(ds.steps)}${ds.steps_goal ? ` / ${fmt(ds.steps_goal)}` : ""}` : null} />
            <Line2 label="Étages" value={n(ds.etages)} />
            <Line2 label="Respiration" value={ds.respiration_moy ? `${fmt(ds.respiration_moy, 1)} /min` : null} />
            <Line2 label="SpO2" value={n(ds.spo2_moy, " %")} />
            <Line2 label="HRV" value={n(ds.hrv_moy, " ms")} />
          </div>
        </div>
      )}
    </Card>
  );
}

function Trend({ endDate }: { endDate: string }) {
  const user = useCurrentUser();
  const from = addDays(endDate, -13);
  const meals = useMealLogs({ date_from: from, date_to: endDate });
  const stats = useDailyStatsRange(from, endDate);
  const ingredients = useIngredients();
  const recipes = useRecipes();
  // Objectif de chaque jour : il change avec le sport si la personne l'a choisi
  const varies = user.nutrition_active && !!user.sport_kcal_pct && !!user.calories_cible;
  const targets = useDayTargets(from, endDate, varies);

  const data = useMemo(() => {
    const cal = new Map<string, number>();
    for (const log of meals.data ?? []) {
      cal.set(log.date, (cal.get(log.date) ?? 0) + logMacros(log, ingredients.byId, recipes.byId).cal);
    }
    const sleep = new Map((stats.data ?? []).map((s) => [s.date, s.sommeil_score]));
    const target = new Map((varies ? targets.data?.jours ?? [] : []).map((t) => [t.date, t.calories]));
    return Array.from({ length: 14 }, (_, i) => {
      const d = addDays(from, i);
      return { date: formatShort(d), calories: Math.round(cal.get(d) ?? 0), sommeil: sleep.get(d) ?? null, objectif: target.get(d) ?? null };
    });
    // Sans la partie Nutrition : seulement le sommeil
  }, [meals.data, stats.data, targets.data, varies, ingredients.byId, recipes.byId, from]);

  return (
    <Card title={user.nutrition_active ? "Tendance sur 14 jours" : "Sommeil sur 14 jours"}>
      <div className="h-64 w-full">
        <ResponsiveContainer>
          <ComposedChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
            <XAxis dataKey="date" tick={{ fontSize: 11, fill: "#64748b" }} tickLine={false} axisLine={false} />
            <YAxis
              yAxisId="cal"
              hide={!user.nutrition_active}
              domain={[0, (max: number) => Math.ceil(Math.max(max, user.calories_cible ?? 0) * 1.1 / 100) * 100]}
              tick={{ fontSize: 11, fill: "#64748b" }}
              tickLine={false}
              axisLine={false}
            />
            <YAxis yAxisId="sleep" orientation="right" domain={[0, 100]} tick={{ fontSize: 11, fill: "#64748b" }} tickLine={false} axisLine={false} />
            <Tooltip contentStyle={{ borderRadius: 12, border: "1px solid #e2e8f0", fontSize: 12 }} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            {user.nutrition_active && <Bar yAxisId="cal" dataKey="calories" name="Calories (kcal)" fill="#10b981" radius={[4, 4, 0, 0]} />}
            <Line yAxisId="sleep" dataKey="sommeil" name="Score sommeil" stroke="#6366f1" strokeWidth={2} dot={{ r: 3 }} connectNulls />
            {varies && <Line yAxisId="cal" type="step" dataKey="objectif" name="Objectif (kcal)" stroke="#64748b" strokeWidth={1.5} strokeDasharray="4 4" dot={false} legendType="plainline" />}
            {user.nutrition_active && user.calories_cible && !varies ? (
              <ReferenceLine yAxisId="cal" y={user.calories_cible} stroke="#94a3b8" strokeDasharray="4 4" label={{ value: "objectif", fontSize: 10, fill: "#64748b", position: "insideTopLeft" }} />
            ) : null}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}
