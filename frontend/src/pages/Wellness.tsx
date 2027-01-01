import { useMemo, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Link2, TrendingDown, TrendingUp } from "lucide-react";
import { Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api/client";
import type { User } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import FitnessCard from "../components/FitnessCard";
import { Card, Empty, ErrorMessage, PageHeader, Segmented, Spinner } from "../components/ui";
import { pace } from "../lib/activity";
import { formatFull, parseISODate } from "../lib/dates";
import {
  ABOUT, LINK_TEXT, MEASURES, capital, enough, gapText, linkSentence, niceTicks,
  type Curve, type HealthLink, type LinkMeasure, type MeasureKey, type Theme, type WellnessData,
} from "../lib/wellness";

const PERIODS = [{ value: "3", label: "3 mois" }, { value: "6", label: "6 mois" }, { value: "12", label: "1 an" }, { value: "0", label: "Tout" }];
const THEMES: { value: Theme; label: string; curves: MeasureKey[] }[] = [
  { value: "sport", label: "Sport", curves: ["sport", "allure", "vo2max", "pas"] },
  { value: "sommeil", label: "Sommeil", curves: ["sommeil", "coucher", "score"] },
  { value: "coeur", label: "Cœur", curves: ["repos", "vfc", "stress"] },
  { value: "repas", label: "Repas", curves: ["kcal", "proteines", "poids"] },
];
const BLUE = "#257de0";
const ORANGE = "#b45309";
const GREY = "#64748b";
const DAYS = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];
const themeOf = (key: MeasureKey) => THEMES.find((t) => t.curves.includes(key))?.value ?? "coeur";

/** Comment on évolue, et ce qui va ensemble : sport, sommeil, cœur et repas. */
export default function Wellness() {
  const user = useCurrentUser();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const period = PERIODS.find((p) => p.value === params.get("mois"))?.value ?? "12";
  const { data, isLoading, error, isPlaceholderData } = useQuery({
    queryKey: ["forme", user.id, period],
    queryFn: () => api<WellnessData>(`/users/${user.id}/forme`, { query: { mois: period } }),
    placeholderData: keepPreviousData,
  });
  const themes = THEMES.filter((t) => t.value !== "repas" || user.nutrition_active || data?.courbes.some((c) => c.cle === "poids"));
  const theme = themes.find((t) => t.value === params.get("theme")) ?? themes[0];
  const go = (change: { mois?: string; theme?: string }) => setParams({ mois: period, theme: theme.value, ...change }, { replace: true });

  return (
    <div className="space-y-4">
      <button type="button" className="btn-ghost -ml-2" onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/historique"))}><ArrowLeft className="h-4 w-4" /> Retour</button>
      <PageHeader title="Forme et santé" subtitle="Comment tu évolues, et ce qui va ensemble chez toi" />
      {isLoading ? <Spinner /> : error ? <ErrorMessage error={error} /> : !data ? null : !data.courbes.length ? (
        <Card>
          <Empty>
            Pas encore assez de données. Il faut au moins deux semaines de sport ou de sommeil : {user.garmin_connected
              ? "récupère un historique plus long depuis le Profil." : "connecte Garmin dans le Profil, ou note tes activités et ton poids."}
          </Empty>
          <Link to="/profil" className="btn-secondary">Ouvrir le Profil</Link>
        </Card>
      ) : (
        <div className={`space-y-4 transition-opacity ${isPlaceholderData ? "opacity-60" : ""}`}>
          <InShort data={data} onOpen={(t) => go({ theme: t })} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="max-w-full overflow-x-auto"><Segmented value={theme.value} onChange={(t) => go({ theme: t })} options={themes} /></div>
            <div className="max-w-full overflow-x-auto"><Segmented value={period} onChange={(mois) => go({ mois })} options={PERIODS} /></div>
          </div>
          <ThemeView key={theme.value} data={data} theme={theme.value} curves={theme.curves} user={user} />
          <Method since={data.depuis} />
        </div>
      )}
    </div>
  );
}

const TONE = { mieux: "text-emerald-700", moins_bien: "text-amber-700" } as const;

/** Ce qui a le plus bougé ces 4 dernières semaines, et les liens les plus nets. */
function InShort({ data, onOpen }: { data: WellnessData; onOpen: (t: Theme) => void }) {
  const moved = data.courbes.filter((c) => c.tendance && c.tendance !== "stable" && c.maintenant !== null && c.avant !== null)
    .sort((a, b) => Number(a.tendance === "change") - Number(b.tendance === "change")).slice(0, 4);
  const clear = data.liens.map((l) => ({ l, m: l.mesures.filter(enough).filter((m) => m.force === "net") })).filter((x) => x.m.length).slice(0, 2);
  const line = (key: string, icon: ReactNode, theme: Theme, text: ReactNode) => (
    <li key={key}>
      <button type="button" className="-mx-2 flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50" onClick={() => onOpen(theme)}>
        <span className="mt-0.5 shrink-0">{icon}</span><span className="min-w-0">{text}</span>
      </button>
    </li>
  );
  return (
    <Card title="En bref">
      <ul>
        {moved.map((c) => {
          // La flèche suit la courbe : une allure plus rapide monte
          const up = (c.maintenant! > c.avant!) !== (c.cle === "allure");
          const Icon = up ? TrendingUp : TrendingDown;
          return line(c.cle, <Icon className={`h-4 w-4 ${c.tendance === "change" ? "text-slate-500" : TONE[c.tendance as keyof typeof TONE]}`} />, themeOf(c.cle), (
            <><b className="font-semibold text-slate-900">{MEASURES[c.cle].titre} : {MEASURES[c.cle].value(c.maintenant!)}</b> sur 4 semaines, {gapText(c.cle, c.maintenant! - c.avant!, { subject: false })} que les 3 mois d'avant.</>
          ));
        })}
        {clear.map(({ l, m }) => line(l.cle, <Link2 className="h-4 w-4 text-blue-600" />, l.theme, linkSentence(l, m)))}
      </ul>
      {!moved.length && <p className="text-sm text-slate-600">Tes mesures des 4 dernières semaines ressemblent à celles des 3 mois d'avant.</p>}
    </Card>
  );
}

function ThemeView({ data, theme, curves, user }: { data: WellnessData; theme: Theme; curves: MeasureKey[]; user: User }) {
  const shown = curves.flatMap((k) => data.courbes.filter((c) => c.cle === k));
  // Cœur : tous les liens qui le font bouger, avec ses mesures seulement
  const mine = (l: HealthLink) => (theme === "coeur" ? l.mesures.some((m) => curves.includes(m.cle)) : l.theme === theme);
  const links = data.liens.filter(mine)
    .map((l) => ({ link: l, measures: l.mesures.filter(enough).filter((m) => theme !== "coeur" || curves.includes(m.cle)) })).filter((x) => x.measures.length);
  const seen = links.filter((x) => x.measures.some((m) => m.force !== "rien"));
  const nothing = links.filter((x) => x.measures.every((m) => m.force === "rien"));
  const missing = data.manque.filter((l) => l.theme === theme);
  const weekday = data.semaine_type.filter((w) => (theme === "sport" ? ["sport", "pas"] : theme === "sommeil" ? ["sommeil"] : theme === "repas" ? ["kcal"] : []).includes(w.cle));

  return (
    <div className="space-y-4">
      {!shown.length && !links.length && (
        <Card><Empty>{theme === "repas" ? "Note ton déjeuner et ton dîner pendant quelques semaines : tes courbes et leurs liens avec le sport et le sommeil apparaîtront ici."
          : "Pas encore de mesure : elles viennent de ta montre Garmin."}</Empty></Card>
      )}
      {theme === "sport" && data.forme && <FitnessCard data={data.forme} />}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {shown.map((c) => (
          <CurveCard key={c.cle} curve={c} monthly={data.par_mois}
            target={c.cle === "sommeil" ? { value: 7, label: "7 h" } : c.cle === "kcal" || c.cle === "proteines" ? (data.objectifs[c.cle] ? { value: data.objectifs[c.cle]!, label: "objectif" } : undefined) : undefined}
            subtitle={c.cle === "allure" && data.fc_allure ? `à ${data.fc_allure} bpm` : undefined}
            more={c.cle === "allure" && user.activites_active ? <Link to="/activites/records?sport=course" className="font-medium text-brand-700 underline">Voir chaque course</Link> : undefined} />
        ))}
        {/* Avant d'avoir assez de semaines pour la forme et la fatigue : la charge, plus simple */}
        {theme === "sport" && data.charge && !data.forme?.points.length && <LoadCard points={data.charge.points} />}
        {weekday.length > 0 && <div className="space-y-4">{weekday.map((w) => <WeekdayCard key={w.cle} measure={w.cle} values={w.jours} />)}</div>}
      </div>

      {(links.length > 0 || missing.length > 0) && (
        <h2 className="pt-2 text-lg font-semibold text-slate-900">{theme === "coeur" ? "Ce qui fait bouger ton cœur" : "Ce qui va ensemble chez toi"}</h2>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-2">{seen.map((x) => <LinkCard key={x.link.cle} {...x} />)}</div>
      {!seen.length && nothing.length > 0 && <p className="text-sm text-slate-600">Aucune différence assez nette pour l'instant.</p>}
      {nothing.length > 0 && (
        <details className="card">
          <summary className="cursor-pointer text-sm font-medium text-slate-600">Pas de différence visible ({nothing.length})</summary>
          <div className="mt-3 grid items-start gap-x-8 gap-y-5 lg:grid-cols-2">{nothing.map((x) => <LinkBody key={x.link.cle} {...x} />)}</div>
        </details>
      )}
      {missing.length > 0 && (
        <details className="card">
          <summary className="cursor-pointer text-sm font-medium text-slate-600">Pas encore assez de jours ({missing.length})</summary>
          <ul className="mt-2 space-y-2 text-sm text-slate-600">{missing.map((l) => <Missing key={l.cle} link={l} />)}</ul>
        </details>
      )}
    </div>
  );
}

// --- Courbes ---

const AXIS = { tick: { fontSize: 11, fill: GREY }, tickLine: false, axisLine: false } as const;
const monthYear = (iso: string) => parseISODate(iso).toLocaleDateString("fr-FR", { month: "short", year: "2-digit" });
const dayMonth = (iso: string) => parseISODate(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
const periodName = (iso: string, monthly: boolean) => (monthly ? capital(parseISODate(iso).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })) : `Semaine du ${formatFull(iso)}`);
const Bubble = ({ children }: { children: ReactNode }) => <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 shadow">{children}</div>;

/** Repères de l'axe, selon ce qu'on mesure. */
function ticksFor(key: MeasureKey, values: number[]): number[] {
  if (key === "sport") return niceTicks([0, ...values], [15, 30, 60, 120, 180, 240, 300, 600]);
  if (key === "sommeil") return niceTicks(values, [0.25, 0.5, 1, 2]);
  if (key === "coucher") return niceTicks(values, [15, 30, 60, 120]);
  if (key === "allure") return niceTicks(values, [5, 10, 15, 20, 30, 60, 120]);
  return niceTicks(values, key === "vfc" || key === "stress" || key === "score" ? [2, 5, 10, 20] : undefined);
}
function tickText(key: MeasureKey, v: number): string {
  if (key === "allure") return pace(v) ?? "";
  if (key === "poids" || key === "repos" || key === "vo2max") return String(Math.round(v * 10) / 10).replace(".", ",");
  if (["sport", "sommeil", "coucher"].includes(key)) return v === 0 ? "0" : MEASURES[key].value(v);
  return Math.round(v).toLocaleString("fr-FR");
}

const VERDICTS = { mieux: ["bg-emerald-100 text-emerald-800", "mieux"], moins_bien: ["bg-amber-100 text-amber-800", "moins bien"], stable: ["bg-slate-100 text-slate-600", "stable"] } as const;

function CurveCard({ curve: c, monthly, target, subtitle, more }: { curve: Curve; monthly: boolean; target?: { value: number; label: string }; subtitle?: string; more?: ReactNode }) {
  const m = MEASURES[c.cle];
  const bars = c.cle === "sport";
  const ticks = useMemo(() => ticksFor(c.cle, [...c.points.map((p) => p.valeur), ...(target ? [target.value] : [])]), [c, target?.value]);   // eslint-disable-line react-hooks/exhaustive-deps
  const verdict = c.tendance && c.tendance !== "change" ? VERDICTS[c.tendance] : null;
  const gap = c.maintenant !== null && c.avant !== null ? c.maintenant - c.avant : null;
  const last = c.points[c.points.length - 1];
  return (
    <Card title={<>{m.titre}{subtitle && <span className="normal-case"> {subtitle}</span>}</>} action={verdict && <span className={`badge shrink-0 ${verdict[0]}`}>{verdict[1]}</span>}>
      <div className="text-2xl font-bold text-slate-900">{m.value(c.maintenant ?? last.valeur)}</div>
      <p className="text-sm text-slate-600">
        {c.maintenant === null ? <>{periodName(last.date, monthly)}, dernière mesure connue.</> : (
          <>En moyenne sur 4 semaines{gap !== null && (c.tendance === "stable" ? ", comme les 3 mois d'avant" : <>, <b className="font-semibold text-slate-900">{gapText(c.cle, gap, { subject: false })}</b> que les 3 mois d'avant</>)}.
            {c.an_dernier !== null && <> Il y a un an : {m.value(c.an_dernier)}.</>}</>
        )}
      </p>
      <div className="mt-3 h-44 w-full">
        <ResponsiveContainer>
          <ComposedChart data={c.points} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#e7e7e7" vertical={false} />
            <XAxis dataKey="date" tickFormatter={c.points.length > 16 || monthly ? monthYear : dayMonth} minTickGap={34} {...AXIS} />
            <YAxis domain={[ticks[0], ticks[ticks.length - 1]]} ticks={ticks} interval={0} reversed={c.cle === "allure"} tickFormatter={(v: number) => tickText(c.cle, v)} width={52} {...AXIS} />
            <Tooltip cursor={bars ? { fill: "#f1f5f9" } : { stroke: "#94a3b8" }} content={({ active, payload }) => {
              const p = active ? (payload?.[0]?.payload as Curve["points"][number] | undefined) : undefined;
              return p ? <Bubble><b className="text-slate-900">{m.value(p.valeur)}</b>{bars && monthly && " par semaine"}<br />{periodName(p.date, monthly)}{p.en_cours && " (en cours)"}{!bars && <><br />{p.jours} mesure{p.jours > 1 ? "s" : ""}</>}</Bubble> : null;
            }} />
            {target && <ReferenceLine y={target.value} stroke="#94a3b8" strokeWidth={1.5} label={{ value: target.label, fontSize: 11, fill: GREY, position: "insideTopRight" }} />}
            {bars ? (
              <Bar dataKey="valeur" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false}>{c.points.map((p) => <Cell key={p.date} fill={BLUE} fillOpacity={p.en_cours ? 0.45 : 1} />)}</Bar>
            ) : (
              <Line dataKey="valeur" stroke={BLUE} strokeWidth={2} dot={c.points.length > 30 ? false : { r: 3, fill: BLUE, stroke: "#fff", strokeWidth: 1.5 }} activeDot={{ r: 5 }} isAnimationActive={false} />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-2 text-xs text-slate-500">{c.cle === "allure" && "Plus haut = plus rapide. "}{ABOUT[c.cle]} {more}</p>
      <Numbers head={[monthly ? "Mois" : "Semaine du", "Moyenne"]} rows={[...c.points].reverse().map((p) => [monthly ? periodName(p.date, true) : formatFull(p.date), m.value(p.valeur)])} />
    </Card>
  );
}

function Numbers({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <details className="mt-1 text-sm">
      <summary className="cursor-pointer text-xs text-slate-500">Voir en tableau</summary>
      <div className="max-h-64 overflow-y-auto">
        <table className="mt-1 w-full max-w-sm text-left">
          <thead className="text-xs text-slate-500"><tr>{head.map((h) => <th key={h} className="py-1 font-medium">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100 tabular-nums">{rows.map((r) => <tr key={r[0]}>{r.map((v, i) => <td key={i} className={`py-1 ${i ? "font-medium text-slate-900" : "text-slate-600"}`}>{v}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </details>
  );
}

/** Charge des 7 derniers jours face à l'habitude des 4 dernières semaines : même unité, même axe. */
function LoadCard({ points }: { points: NonNullable<WellnessData["charge"]>["points"] }) {
  const last = points[points.length - 1];
  const ticks = useMemo(() => niceTicks([0, ...points.flatMap((p) => [p.semaine, p.habitude])]), [points]);
  const ratio = last.habitude ? last.semaine / last.habitude : null;
  const text = ratio === null ? "Pas de sport ces 4 dernières semaines." : ratio > 1.3 ? `Ta semaine est ${Math.round((ratio - 1) * 100)} % plus chargée que ton habitude.`
    : ratio < 0.7 ? `Ta semaine est ${Math.round((1 - ratio) * 100)} % plus légère que ton habitude.` : "Ta semaine ressemble à ton habitude.";
  return (
    <Card title="Charge d'entraînement">
      <div className="text-2xl font-bold text-slate-900">{last.semaine.toLocaleString("fr-FR")}</div>
      <p className="text-sm text-slate-600">Ces 7 derniers jours, pour une habitude de {last.habitude.toLocaleString("fr-FR")}. <b className="font-semibold text-slate-900">{text}</b></p>
      <div className="mt-3 h-44 w-full">
        <ResponsiveContainer>
          <ComposedChart data={points} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#e7e7e7" vertical={false} />
            <XAxis dataKey="date" tickFormatter={points.length > 120 || points.length < 60 ? monthYear : dayMonth} minTickGap={34} {...AXIS} />
            <YAxis domain={[0, ticks[ticks.length - 1]]} ticks={ticks} interval={0} width={52} tickFormatter={(v: number) => v.toLocaleString("fr-FR")} {...AXIS} />
            <Tooltip cursor={{ stroke: "#94a3b8" }} content={({ active, payload }) => {
              const p = active ? (payload?.[0]?.payload as (typeof points)[number] | undefined) : undefined;
              return p ? <Bubble>{formatFull(p.date)}<br /><Key color={BLUE} /> 7 jours : <b className="text-slate-900">{p.semaine}</b><br /><Key color={ORANGE} /> habitude : <b className="text-slate-900">{p.habitude}</b></Bubble> : null;
            }} />
            <Line dataKey="semaine" stroke={BLUE} strokeWidth={2} dot={false} activeDot={{ r: 5 }} isAnimationActive={false} />
            <Line dataKey="habitude" stroke={ORANGE} strokeWidth={2} dot={false} activeDot={{ r: 5 }} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-slate-600">
        <span><Key color={BLUE} /> 7 derniers jours</span><span><Key color={ORANGE} /> habitude (moyenne par semaine sur 4 semaines)</span>
      </div>
      <p className="mt-2 text-xs text-slate-500">{ABOUT.charge}</p>
    </Card>
  );
}
const Key = ({ color }: { color: string }) => <span className="mr-1 inline-block h-0.5 w-4 rounded align-middle" style={{ background: color }} />;

/** Moyenne de chaque jour de la semaine : sept barres, valeurs écrites sur la plus haute et la plus basse. */
function WeekdayCard({ measure, values }: { measure: MeasureKey; values: number[] }) {
  const m = MEASURES[measure];
  const top = Math.max(...values);
  const best = values.indexOf(top);
  const least = values.indexOf(Math.min(...values));
  // Garmin range une nuit au jour du réveil
  const night = (i: number) => `${DAYS[(i + 6) % 7]} à ${DAYS[i]}`;
  const title = { sport: "Ta semaine type : sport", pas: "Ta semaine type : pas", sommeil: "Ta semaine type : sommeil", kcal: "Ta semaine type : calories" }[measure as "sport"];
  const name = (i: number) => (measure === "sommeil" ? `la nuit de ${night(i)}` : `le ${DAYS[i]}`);
  return (
    <Card title={title}>
      <p className="text-sm text-slate-600">
        Le plus {name(best)} (<b className="font-semibold text-slate-900">{m.value(values[best])}</b> en moyenne), le moins {name(least)} ({m.value(values[least])}).
      </p>
      <div className="mt-3 flex h-28 items-stretch gap-1.5" role="img" aria-label={values.map((v, i) => `${DAYS[i]} ${m.value(v)}`).join(", ")}>
        {values.map((v, i) => (
          <div key={i} className="flex min-w-0 flex-1 flex-col" title={`${capital(DAYS[i])} : ${m.value(v)}`}>
            <span className="relative mt-4 min-h-0 flex-1">
              <span className="absolute inset-x-0 bottom-0 mx-auto max-w-[1.75rem] rounded-t" style={{ background: BLUE, height: v > 0 ? `${Math.max(2, (v / top) * 100)}%` : 0 }}>
                {(i === best || i === least) && <span className="absolute bottom-full left-1/2 -translate-x-1/2 whitespace-nowrap text-[11px] tabular-nums text-slate-700">{m.value(v).replace(" kcal", "")}</span>}
              </span>
            </span>
            <span className="border-t border-slate-200 pt-1 text-center text-xs text-slate-500">{DAYS[i].charAt(0).toUpperCase()}</span>
          </div>
        ))}
      </div>
      {measure === "sommeil" && <p className="mt-1 text-xs text-slate-500">Chaque nuit est rangée au jour du réveil.</p>}
    </Card>
  );
}

// --- Liens ---

const FORCES = { net: ["bg-blue-100 text-blue-800", "écart net"], leger: ["bg-slate-100 text-slate-700", "à confirmer"], rien: ["bg-slate-100 text-slate-600", "rien de visible"] } as const;
type LinkView = { link: HealthLink; measures: LinkMeasure[] };

const LinkCard = (props: LinkView) => <section className="card"><LinkBody {...props} /></section>;

function LinkBody({ link, measures }: LinkView) {
  const force = measures.some((m) => m.force === "net") ? "net" : measures.some((m) => m.force === "leger") ? "leger" : "rien";
  const [a, b] = link.groupes!;
  return (
    <div>
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-semibold text-slate-900">{link.question}</h3>
        <span className={`badge shrink-0 ${FORCES[force][0]}`}>{FORCES[force][1]}</span>
      </div>
      {force !== "rien" && <p className="mt-1 text-sm text-slate-700">{linkSentence(link, measures)}</p>}
      <ul className="mt-3 space-y-0.5 text-xs text-slate-600">
        <li className="flex items-center gap-2"><Dot group="a" /> {a}</li>
        <li className="flex items-center gap-2"><Dot group="b" /> {b}</li>
      </ul>
      <div className="mt-2 space-y-3">{measures.map((m) => <Compare key={m.cle} m={m} weeks={!!link.semaines} />)}</div>
      <p className="mt-3 text-xs text-slate-500">{LINK_TEXT[link.cle]?.how}</p>
    </div>
  );
}

const Dot = ({ group }: { group: "a" | "b" }) => (
  <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border-2" style={group === "a" ? { background: BLUE, borderColor: BLUE } : { background: "#fff", borderColor: GREY }} />
);

/** Deux groupes sur la même échelle : le point est la moyenne, le trait couvre la moitié des jours. */
function Compare({ m, weeks }: { m: LinkMeasure; weeks: boolean }) {
  const { titre, value } = MEASURES[m.cle];
  const low = Math.min(m.a.bas, m.b.bas, m.a.valeur, m.b.valeur);
  const high = Math.max(m.a.haut, m.b.haut, m.a.valeur, m.b.valeur);
  const at = (v: number) => 4 + ((v - low) / (high - low || 1)) * 92;
  const unit = weeks ? "semaines" : m.cle === "allure" ? "courses" : "jours";
  const different = m.force !== "rien";
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
        <span className="font-medium text-slate-700">{titre}</span>
        <span className={different ? (m.sens > 0 ? "font-medium text-emerald-700" : m.sens < 0 ? "font-medium text-amber-700" : "font-medium text-slate-900") : "text-slate-500"}>
          {different ? gapText(m.cle, m.ecart, { subject: false }) : "à peu près pareil"}
        </span>
      </div>
      {(["a", "b"] as const).map((g) => (
        <div key={g} className="flex items-center gap-2" title={`${m[g].n} ${unit}. Moitié d'entre eux : de ${value(m[g].bas)} à ${value(m[g].haut)}`}>
          <div className="relative h-5 min-w-0 flex-1">
            <span className="absolute inset-x-0 top-1/2 h-px bg-slate-200" />
            <span className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full" style={{ left: `${at(m[g].bas)}%`, width: `${at(m[g].haut) - at(m[g].bas)}%`, background: g === "a" ? BLUE : GREY, opacity: 0.35 }} />
            <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2" style={{ left: `${at(m[g].valeur)}%`, background: g === "a" ? BLUE : "#fff", borderColor: g === "a" ? BLUE : GREY }} />
          </div>
          <span className="w-20 shrink-0 text-right text-sm font-semibold tabular-nums text-slate-900">{value(m[g].valeur)}</span>
        </div>
      ))}
      <p className="text-[11px] text-slate-500">{m.a.n} {unit} comparé{unit === "jours" ? "" : "e"}s à {m.b.n}</p>
    </div>
  );
}

function Missing({ link }: { link: HealthLink }) {
  const closest = link.mesures.flatMap((m) => (m.assez ? [] : [m])).sort((x, y) => Math.min(y.a, y.b) - Math.min(x.a, x.b))[0];
  const unit = link.semaines ? "semaines" : link.cle.endsWith("allure") ? "courses" : "jours";
  return (
    <li>
      <b className="font-medium text-slate-800">{link.question}</b>{" "}
      {closest ? `Il en faut ${link.minimum} de chaque côté ; tu as ${closest.a} et ${closest.b} ${unit}.` : `Pas encore assez de ${unit} pour comparer.`}
      {link.theme === "repas" && " Note ton déjeuner et ton dîner pour avancer."}
    </li>
  );
}

function Method({ since }: { since: string }) {
  return (
    <details className="card text-sm text-slate-600">
      <summary className="cursor-pointer font-medium">Comment c'est calculé ?</summary>
      <div className="mt-2 space-y-2">
        <p>Tout vient de tes données depuis le {formatFull(since)} : montre, balance, activités et repas notés. Rien n'est envoyé ailleurs, et aucune intelligence artificielle n'intervient.</p>
        <p>
          Pour chaque question, tes jours sont rangés en deux groupes et chacun est comparé aux semaines autour de lui : la saison ou tes progrès ne faussent pas le résultat.
          « Écart net » veut dire que le hasard l'expliquerait très rarement ; « à confirmer », qu'il faut encore quelques semaines.
          Sur les petits graphes, le point est la moyenne et le trait couvre la moitié des jours.
        </p>
        <p>Deux choses qui vont ensemble ne sont pas forcément cause et effet : le week-end, par exemple, change à la fois ton sommeil, tes repas et ton sport.</p>
        <p>Ce ne sont pas des avis médicaux. Si un changement t'inquiète ou dure, parles-en à un médecin.</p>
      </div>
    </details>
  );
}
