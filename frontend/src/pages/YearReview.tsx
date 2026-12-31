import { useMemo, useState, type PointerEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, CarFront, Trophy } from "lucide-react";
import { api } from "../api/client";
import type { YearHighlight, YearRecord, YearReviewData, YearTotal } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import TrackThumb, { trackPath } from "../components/TrackThumb";
import { Card, Empty, ErrorMessage, Segmented, Spinner, Stat } from "../components/ui";
import { clock, duration, onFoot, pace, sportIcon } from "../lib/activity";
import { addDays, daysBetween, formatFull, parseISODate, toISODate } from "../lib/dates";
import { fmt } from "../lib/nutrition";

type Measure = "duree" | "distance" | "denivele";
const hours = (min: number) => (min >= 600 ? `${fmt(min / 60)} h` : duration(min * 60) ?? "0 h");
const MEASURES: Record<Measure, { label: string; value: (t: YearTotal) => number; text: (v: number) => string }> = {
  duree: { label: "Temps", value: (t) => t.duree_min, text: hours },
  distance: { label: "Distance", value: (t) => t.distance_km, text: (v) => `${fmt(v, v < 100 ? 1 : 0)} km` },
  denivele: { label: "Dénivelé", value: (t) => t.denivele_m, text: (v) => `${fmt(v)} m` },
};
const WEEKDAYS = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];
const s = (n: number) => (n > 1 ? "s" : "");
/** « 1er février », « mardi 14 juillet » */
function dayText(iso: string, weekday = false): string {
  const d = parseISODate(iso);
  const month = d.toLocaleDateString("fr-FR", { month: "long" });
  return `${weekday ? `${WEEKDAYS[(d.getDay() + 6) % 7]} ` : ""}${d.getDate() === 1 ? "1er" : d.getDate()} ${month}`;
}

/** « Ton année » : le sport d'abord, puis les repas, la santé et les habitudes. */
export default function YearReview() {
  const user = useCurrentUser();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const asked = Number(params.get("annee")) || undefined;
  const { data, isLoading, error, isPlaceholderData } = useQuery({
    // Sous « activities » : refait après une synchro Garmin
    queryKey: ["activities", "annee", user.id, asked],
    queryFn: () => api<YearReviewData>(`/users/${user.id}/annee`, { query: { annee: asked } }),
    placeholderData: keepPreviousData,
    // Meilleurs temps à vélo : le serveur lit les parcours par petits lots
    refetchInterval: (q) => (q.state.data?.en_attente ? 1500 : false),
  });
  const choose = (year: number) => { setParams({ annee: String(year) }, { replace: true }); window.scrollTo({ top: 0 }); };
  const sport = !!data?.total.nombre;
  const empty = data && !sport && !data.repas && !Object.keys(data.sante).length && !data.habitudes.length;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="btn-ghost -ml-2" onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/"))}><ArrowLeft className="h-4 w-4" /> Retour</button>
        {data && data.annees.length > 1 && (
          <select className="input w-auto" aria-label="Année" value={data.annee} onChange={(e) => choose(Number(e.target.value))}>
            {data.annees.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        )}
      </div>
      {isLoading ? <Spinner label="On relit ton année…" /> : error ? <ErrorMessage error={error} /> : !data ? null : (
        <div className={`space-y-4 transition-opacity ${isPlaceholderData ? "opacity-60" : ""}`}>
          <Poster data={data} links={user.activites_active} />
          {empty && <Card><Empty>Rien de noté en {data.annee}. Tes sorties Garmin et tes repas viendront se ranger ici.</Empty></Card>}
          {sport && (
            <>
              <ToCheck list={data.a_verifier} links={user.activites_active} />
              <Highlights list={data.temps_forts} links={user.activites_active} />
              <Totals data={data} onYear={choose} />
              <Rhythm key={data.annee} data={data} />
              <div className="grid gap-4 lg:grid-cols-2">
                <Sports list={data.sports} />
                {data.records.length > 0 && <Records list={data.records} links={user.activites_active} />}
              </div>
            </>
          )}
          {data.repas && <Food data={data.repas} />}
          <Health data={data.sante} year={data.annee} />
          {data.habitudes.length > 0 && <Habits list={data.habitudes} />}
        </div>
      )}
    </div>
  );
}

/** Lien vers une sortie, si l'onglet Activité est affiché. */
function To({ id, links, className, children, label }: { id: number; links: boolean; className?: string; children: ReactNode; label?: string }) {
  return links ? <Link to={`/activites/${id}`} className={className} aria-label={label}>{children}</Link> : <div className={className}>{children}</div>;
}

/** « +12 % sur 2025 » */
function change(now: number, before: number | undefined, year: number): string | null {
  if (!before) return null;
  const pct = Math.round((now / before - 1) * 100);
  if (!pct) return `comme en ${year}`;
  return pct >= 200 ? `${fmt(now / before, 1)} fois ${year}` : `${pct > 0 ? "+" : "−"}${fmt(Math.abs(pct))} % sur ${year}`;
}

/** De quoi se représenter le total : seulement quand le chiffre le vaut. */
function scale(t: YearTotal): string | null {
  const up = t.denivele_m >= 8849 ? `monter ${fmt(t.denivele_m / 8849, 1)} fois l'Everest` : t.denivele_m >= 4806 ? `monter ${fmt(t.denivele_m / 4806, 1)} fois le mont Blanc` : null;
  const far = t.distance_km >= 40_075 ? `faire ${fmt(t.distance_km / 40_075, 1)} fois le tour de la Terre` : t.distance_km >= 1000 ? `traverser ${fmt(t.distance_km / 1000, 1)} fois la France du nord au sud` : null;
  const parts = [up, far].filter(Boolean);
  return parts.length ? `De quoi ${parts.join(" et ")}.` : null;
}

const FEW = 48;   // parcours montrés d'abord sur téléphone

/** L'affiche de l'année : les grands chiffres, et la forme de tous les parcours. */
function Poster({ data: d, links }: { data: YearReviewData; links: boolean }) {
  const [all, setAll] = useState(false);
  const { total: t, avant } = d;
  const figures = [
    { label: "de sport", value: hours(t.duree_min), diff: change(t.duree_min, avant?.duree_min, d.annee - 1) },
    t.distance_km > 0 && { label: "parcourus", value: `${fmt(t.distance_km)} km`, diff: change(t.distance_km, avant?.distance_km, d.annee - 1) },
    t.denivele_m > 0 && { label: "de dénivelé", value: `${fmt(t.denivele_m)} m`, diff: change(t.denivele_m, avant?.denivele_m, d.annee - 1) },
    { label: `activité${s(t.nombre)}`, value: fmt(t.nombre), diff: change(t.nombre, avant?.nombre, d.annee - 1) },
  ].filter((f): f is { label: string; value: string; diff: string | null } => !!f);
  const shapes = useMemo(() => d.parcours.lignes.map((l) => ({ id: l.id, d: trackPath(l.ligne, 8)?.d })).filter((l) => l.d), [d.parcours]);
  const comparison = scale(t);
  const counted = d.sports.filter((x) => x.endurance && (x.distance_km > 0 || x.denivele_m > 0)).map((x) => x.nom.toLowerCase());

  return (
    <section className="overflow-hidden rounded-2xl bg-[#064e3b] p-5 text-white sm:p-7">
      <h1>
        <span className="block text-sm font-medium text-emerald-200">Ton année{!d.terminee && `, jusqu'au ${dayText(d.jusqua)}`}</span>
        <span className="block text-7xl font-black leading-none tracking-tighter sm:text-8xl">{d.annee}</span>
      </h1>
      {t.nombre > 0 && (
        <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
          {figures.map((f) => (
            <div key={f.label} className="flex flex-col">
              <dt className="order-2 text-sm text-emerald-100">{f.label}</dt>
              <dd className="order-1 text-2xl font-bold tabular-nums sm:text-3xl">{f.value}</dd>
              {f.diff && <dd className="order-3 text-xs text-emerald-300">{f.diff}</dd>}
            </div>
          ))}
        </dl>
      )}
      {comparison && <p className="mt-5 text-sm text-emerald-50">{comparison}</p>}
      {shapes.length >= 6 && (
        <div className="mt-5 border-t border-white/15 pt-4">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(2.1rem,1fr))] gap-1.5 sm:grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))]">
            {shapes.map((l, i) => (
              <To key={l.id} id={l.id} links={links} label={`Parcours ${i + 1}`} className={`aspect-square rounded-md text-emerald-300 transition ${links ? "hover:bg-white/10 hover:text-white" : ""} ${i >= FEW && !all ? "hidden sm:block" : ""}`}>
                <svg viewBox="0 0 100 100" className="h-full w-full" aria-hidden><path d={l.d} fill="none" stroke="currentColor" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" /></svg>
              </To>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-200">
            <span>{d.parcours.total > shapes.length ? `Tes ${shapes.length} plus longs parcours sur ${d.parcours.total}` : `Tes ${shapes.length} parcours récupérés`}, dans l'ordre de l'année</span>
            {shapes.length > FEW && !all && <button type="button" className="font-medium text-white underline sm:hidden" onClick={() => setAll(true)}>Voir les {shapes.length}</button>}
          </div>
        </div>
      )}
      {t.nombre > 0 && (
        <p className="mt-4 text-xs text-emerald-200/80">
          Distance et dénivelé : {counted.length ? `seulement ${counted.join(", ")}` : "sports d'endurance seulement"}. Le temps compte tous les sports.{avant && ` Comparé à ${d.annee - 1}${d.terminee ? "" : " à la même date"}.`}
        </p>
      )}
    </section>
  );
}

function ToCheck({ list, links }: { list: YearReviewData["a_verifier"]; links: boolean }) {
  if (!list.length) return null;
  return (
    <div className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <CarFront className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        Une partie semble faite en voiture, et compte dans tes totaux : {list.slice(0, 5).map((a, i) => (
          <span key={a.id}>{i > 0 && ", "}{links ? <Link className="font-medium underline" to={`/activites/${a.id}`}>{a.nom} ({formatFull(a.date)})</Link> : `${a.nom} (${formatFull(a.date)})`}</span>
        ))}{list.length > 5 && ` et ${list.length - 5} autre${s(list.length - 5)}`}.{links && " Ouvre-la et choisis « Réduire » pour corriger."}
      </span>
    </div>
  );
}

function outing(a: YearHighlight): string[] {
  const perKm = a.km ? (a.min * 60) / a.km : 0;
  return [
    a.km > 0 && `${fmt(a.km, 1)} km`, a.min > 0 && duration(a.min * 60), a.d_plus >= 10 && `+${fmt(a.d_plus)} m`,
    a.km > 0 && a.min > 0 && (onFoot(a.cle) ? `${pace(perKm)} /km` : `${fmt(3600 / perKm, 1)} km/h`),
  ].filter((x): x is string => !!x);
}

function Titles({ of }: { of: YearHighlight }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {of.titres.map((t) => (
        <span key={t.titre} className="badge gap-1 bg-brand-50 text-brand-700">
          {t.record && <Trophy className="h-3 w-3 text-amber-600" />}{t.titre}{t.record && " (record)"}
        </span>
      ))}
    </div>
  );
}

/** La plus grosse sortie en grand, les autres à côté. */
function Highlights({ list, links }: { list: YearHighlight[]; links: boolean }) {
  if (!list.length) return null;
  const [first, ...others] = list;
  const extra = first.titres.slice(1);
  const hover = links ? "transition hover:border-brand-500 hover:shadow" : "";
  return (
    <div className="space-y-4">
      <To id={first.id} links={links} className={`card flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-6 ${hover}`}>
        <TrackThumb line={first.apercu} icon={sportIcon(first.cle)} className="h-44 w-full text-6xl sm:w-60" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="text-sm font-medium text-brand-700">{first.titres[0].titre}</div>
          <h2 className="text-xl font-bold leading-snug text-slate-900 sm:text-2xl">{first.nom}</h2>
          <div className="text-sm text-slate-500">{sportIcon(first.cle)} {first.type} · {dayText(first.date, true)}</div>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-lg font-semibold text-slate-900">{outing(first).map((x) => <span key={x}>{x}</span>)}</div>
          {extra.length > 0 && <Titles of={{ ...first, titres: extra }} />}
        </div>
      </To>
      {others.length > 0 && (
        <div className={`grid gap-3 sm:grid-cols-2 ${others.length % 3 ? "" : "lg:grid-cols-3"}`}>
          {others.map((a) => (
            <To key={a.id} id={a.id} links={links} className={`card flex gap-3 !p-3 ${hover}`}>
              <TrackThumb line={a.apercu} icon={sportIcon(a.cle)} className="h-20 w-20 text-3xl" />
              <div className="min-w-0 flex-1 space-y-1">
                <Titles of={a} />
                <div className="truncate font-semibold text-slate-900">{a.nom}</div>
                <div className="text-xs text-slate-500">{dayText(a.date)} · {outing(a).join(" · ")}</div>
              </div>
            </To>
          ))}
        </div>
      )}
    </div>
  );
}

/** Mois par mois, puis d'une année à l'autre, sur la même mesure. */
function Totals({ data: d, onYear }: { data: YearReviewData; onYear: (y: number) => void }) {
  const [wanted, setMeasure] = useState<Measure>("duree");
  const [picked, setPicked] = useState<number | null>(null);
  const choices = (Object.keys(MEASURES) as Measure[]).filter((m) => m === "duree" || MEASURES[m].value(d.total) > 0);
  const measure = choices.includes(wanted) ? wanted : "duree";
  const { value, text } = MEASURES[measure];
  const max = Math.max(...d.mois.map(value), 1);
  const best = d.mois.reduce((b, m, i) => (value(m) > value(d.mois[b]) ? i : b), 0);
  const shown = picked ?? best;
  const month = (i: number, style: "long" | "short") => new Date(d.annee, i, 1).toLocaleDateString("fr-FR", { month: style });
  const years = [...d.par_annee].reverse();
  const top = Math.max(...years.map(value), 1);

  return (
    <Card title="Mois par mois" action={choices.length > 1 && <Segmented value={measure} onChange={setMeasure} options={choices.map((m) => ({ value: m, label: MEASURES[m].label }))} />}>
      <div>
        <div className="text-xs text-slate-500">{shown === best ? `Ton plus gros mois : ${month(best, "long")}` : <span className="first-letter:uppercase">{month(shown, "long")}</span>}</div>
        <div className="text-2xl font-bold text-slate-900">{text(value(d.mois[shown]))}</div>
        <div className="text-xs text-slate-500">{d.mois[shown].nombre} activité{s(d.mois[shown].nombre)} · {d.mois[shown].jours} jour{s(d.mois[shown].jours)} de sport</div>
      </div>
      <div className="mt-3 flex h-32 items-stretch gap-1 border-b border-slate-300" role="group" aria-label={`${MEASURES[measure].label} par mois`}>
        {d.mois.map((m, i) => (
          <button key={i} type="button" aria-pressed={i === shown} onClick={() => setPicked(i)} onMouseEnter={() => setPicked(i)} onMouseLeave={() => setPicked(null)}
            aria-label={`${month(i, "long")} : ${text(value(m))}`} className="group flex flex-1 items-end justify-center">
            <span className={`w-full max-w-[2.75rem] rounded-t transition-colors ${i === shown ? "bg-brand-600" : "bg-brand-500/40 group-hover:bg-brand-500/70"}`}
              style={{ height: value(m) ? `${Math.max(2, (value(m) / max) * 100)}%` : 0 }} />
          </button>
        ))}
      </div>
      <div className="mt-1 flex gap-1 text-center text-[11px] text-slate-500" aria-hidden>
        {d.mois.map((_, i) => <span key={i} className="w-0 flex-1"><span className="sm:hidden">{month(i, "short")[0].toUpperCase()}</span><span className="hidden sm:inline">{month(i, "short")}</span></span>)}
      </div>
      {years.length > 1 && (
        <div className="mt-6 border-t border-slate-100 pt-4">
          <h3 className="card-title">D'une année à l'autre</h3>
          <ul className="space-y-1">
            {years.map((y) => (
              <li key={y.annee}>
                <button type="button" onClick={() => onYear(y.annee)} aria-current={y.annee === d.annee ? "true" : undefined} title={`Voir ${y.annee}`}
                  className="group flex w-full items-center gap-3 rounded-lg py-0.5 text-left text-sm">
                  <span className={`w-10 shrink-0 tabular-nums ${y.annee === d.annee ? "font-bold text-slate-900" : "text-slate-600 group-hover:text-brand-700"}`}>{y.annee}</span>
                  <span className="h-4 min-w-0 flex-1">
                    <span className={`block h-full rounded-r ${y.annee === d.annee ? "bg-brand-600" : "bg-brand-500/40 group-hover:bg-brand-500/70"}`} style={{ width: `${(value(y) / top) * 100}%` }} />
                  </span>
                  <span className={`w-20 shrink-0 text-right tabular-nums ${y.annee === d.annee ? "font-bold text-slate-900" : "text-slate-600"}`}>{text(value(y))}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

// Une seule teinte, du clair au foncé : plus foncé = plus de sport
const LEVELS = [{ from: 0, color: "#a7f3d0", label: "moins de 45 min" }, { from: 45, color: "#34d399", label: "45 min à 1 h 30" }, { from: 90, color: "#059669", label: "1 h 30 à 3 h" }, { from: 180, color: "#064e3b", label: "plus de 3 h" }];
const REST = "#e8edf3";
const CELL = 10;

/** Un carré par jour, une colonne par semaine. */
function Rhythm({ data: d }: { data: YearReviewData }) {
  const navigate = useNavigate();
  const [day, setDay] = useState<string | null>(null);
  // Souris : survoler lit, cliquer ouvre. Doigt : toucher lit, puis un lien ouvre
  const [mouse, setMouse] = useState(() => !window.matchMedia("(pointer: coarse)").matches);
  const { minutes, serie, semaine, jour_prefere } = d.rythme;
  const first = `${d.annee}-01-01`;
  const offset = (parseISODate(first).getDay() + 6) % 7;
  const count = daysBetween(first, `${d.annee}-12-31`) + 1;
  const columns = Math.ceil((offset + count) / 7);
  const days = useMemo(() => Array.from({ length: count }, (_, i) => {
    const iso = toISODate(new Date(d.annee, 0, 1 + i));
    const at = offset + i;
    return { iso, x: Math.floor(at / 7), y: at % 7, min: iso in minutes ? minutes[iso] : null };
  }), [d]);
  const color = (min: number | null) => (min === null ? REST : [...LEVELS].reverse().find((l) => min >= l.from)!.color);
  const cells = useMemo(() => days.map((c) => (
    <rect key={c.iso} x={c.x * CELL + 0.75} y={c.y * CELL + 0.75} width={CELL - 1.5} height={CELL - 1.5} rx={2} fill={c.iso > d.jusqua ? "none" : color(c.min)} stroke={c.iso > d.jusqua ? REST : "none"} />
  )), [days, d.jusqua]);
  const seen = days.find((c) => c.iso === day);

  function point(e: PointerEvent<SVGSVGElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const [x, y] = [Math.floor(((e.clientX - r.left) / r.width) * columns), Math.floor(((e.clientY - r.top) / r.height) * 7)];
    const hit = days[x * 7 + y - offset];
    setMouse(e.pointerType === "mouse");
    setDay(hit && hit.iso <= d.jusqua ? hit.iso : null);
  }

  return (
    <Card title="Ton année, jour par jour">
      <div className="mb-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <Stat label="Jours de sport" value={`${fmt(d.total.jours)} sur ${daysBetween(first, d.jusqua) + 1}`} />
        {serie && serie.jours > 1 && <Stat label="Plus longue série" value={`${serie.jours} jours d'affilée`} hint={`du ${dayText(serie.debut)} au ${dayText(serie.fin)}`} />}
        {semaine && semaine.duree_min > 0 && <Stat label="Plus grosse semaine" value={duration(semaine.duree_min * 60)} hint={`du ${dayText(semaine.debut)} au ${dayText(addDays(semaine.debut, 6))}`} />}
        {jour_prefere !== null && <Stat label="Ton jour de sport" value={<span className="inline-block first-letter:uppercase">{WEEKDAYS[jour_prefere]}</span>} hint="celui où tu en fais le plus" />}
      </div>
      <div className="relative h-4 text-[11px] text-slate-500" aria-hidden>
        {Array.from({ length: 12 }, (_, m) => {
          const at = Math.floor((offset + daysBetween(first, toISODate(new Date(d.annee, m, 1)))) / 7);
          const name = new Date(d.annee, m, 1).toLocaleDateString("fr-FR", { month: "short" });
          return <span key={m} className="absolute" style={{ left: `${(at / columns) * 100}%` }}><span className="sm:hidden">{name[0].toUpperCase()}</span><span className="hidden sm:inline">{name}</span></span>;
        })}
      </div>
      <svg viewBox={`0 0 ${columns * CELL} ${7 * CELL}`} className={`block w-full touch-pan-y ${seen ? "cursor-pointer" : ""}`} role="img" aria-label={`${d.total.jours} jours de sport en ${d.annee}, un carré par jour`}
        onPointerDown={point} onPointerMove={point} onPointerLeave={(e) => e.pointerType === "mouse" && setDay(null)}
        onClick={() => mouse && day && navigate(`/historique?date=${day}`)}>
        {cells}
        {seen && <rect x={seen.x * CELL + 0.75} y={seen.y * CELL + 0.75} width={CELL - 1.5} height={CELL - 1.5} rx={2} fill="none" stroke="#0f172a" strokeWidth={1.5} />}
      </svg>
      <div className="mt-2 flex min-h-[1.25rem] flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-slate-600">
        <span aria-live="polite">
          {seen ? <><b className="text-slate-900">{dayText(seen.iso, true)}</b> : {seen.min === null ? "repos" : duration(seen.min * 60) ?? "activité sans durée"} {!mouse && <Link to={`/historique?date=${seen.iso}`} className="ml-1 font-medium text-brand-700 underline">Voir ce jour</Link>}</>
            : mouse ? "Passe la souris sur un jour pour le lire, clique pour l'ouvrir." : "Touche un jour pour le lire."}
        </span>
        <span className="flex flex-wrap gap-x-3 gap-y-0.5">
          {[{ color: REST, label: "repos" }, ...LEVELS].map((l) => <span key={l.label} className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: l.color }} />{l.label}</span>)}
        </span>
      </div>
    </Card>
  );
}

const SHOWN_SPORTS = 6;

function Sports({ list }: { list: YearReviewData["sports"] }) {
  const max = Math.max(...list.map((x) => x.duree_min), 1);
  const rest = list.slice(SHOWN_SPORTS);
  return (
    <Card title="Tes sports">
      <ul className="space-y-3">
        {list.slice(0, SHOWN_SPORTS).map((x) => (
          <li key={x.nom}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate font-medium text-slate-900">{sportIcon(x.cle)} {x.nom}</span>
              <span className="shrink-0 font-semibold tabular-nums text-slate-900">{hours(x.duree_min)}</span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-slate-100"><div className="h-full rounded-full bg-brand-600" style={{ width: `${Math.max(1, (x.duree_min / max) * 100)}%` }} /></div>
            <div className="mt-0.5 text-xs text-slate-500">
              {[`${x.nombre} fois`, x.distance_km > 0 && `${fmt(x.distance_km)} km`, x.denivele_m >= 50 && `+${fmt(x.denivele_m)} m`, !x.endurance && "compté en temps seulement"].filter(Boolean).join(" · ")}
            </div>
          </li>
        ))}
      </ul>
      {rest.length > 0 && <p className="mt-3 text-xs text-slate-500">Et aussi : {rest.map((x) => `${x.nom} (${hours(x.duree_min)})`).join(", ")}.</p>}
    </Card>
  );
}

function Records({ list, links }: { list: YearRecord[]; links: boolean }) {
  const several = new Set(list.map((r) => r.sport)).size > 1;
  return (
    <Card title={`${list.length} record${s(list.length)} battu${s(list.length)}`} action={links && <Link to="/activites/records" className="text-sm font-medium text-brand-700">Tous →</Link>}>
      <ul className="divide-y divide-slate-100">
        {list.map((r) => (
          <li key={`${r.sport}${r.metres}`}>
            <To id={r.id} links={links} className="group flex items-center justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-sm font-medium text-slate-900 group-hover:text-brand-700"><Trophy className="h-4 w-4 shrink-0 text-amber-500" /> {r.libelle}{several && <span className="font-normal text-slate-500">{r.sport.toLowerCase()}</span>}</span>
                <span className="block text-xs text-slate-500">le {dayText(r.date)} · avant : {clock(r.avant.valeur)}, en {r.avant.date.slice(0, 4)}</span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-lg font-bold tabular-nums text-slate-900">{clock(r.valeur)}</span>
                <span className="block text-xs text-slate-500">{r.velo ? `${fmt((r.metres / r.valeur) * 3.6, 1)} km/h` : `${pace((r.valeur / r.metres) * 1000)} /km`}</span>
              </span>
            </To>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Ranking({ title, list }: { title: string; list: { nom: string; fois: number }[] }) {
  if (!list.length) return null;
  return (
    <div>
      <h3 className="mb-1 text-sm font-medium text-slate-600">{title}</h3>
      <ol className="divide-y divide-slate-100">
        {list.map((x, i) => (
          <li key={x.nom} className="flex items-baseline gap-3 py-1.5 text-sm">
            <span className="w-4 shrink-0 tabular-nums text-slate-400">{i + 1}</span>
            <span className={`min-w-0 flex-1 text-slate-900 ${i ? "" : "text-base font-bold"}`}>{x.nom}</span>
            <span className="shrink-0 tabular-nums text-slate-500">{x.fois} fois</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Food({ data: f }: { data: NonNullable<YearReviewData["repas"]> }) {
  return (
    <Card title="Dans ton assiette">
      <div className="mb-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <Stat label="Repas notés" value={fmt(f.repas)} hint={`sur ${f.jours} jour${s(f.jours)}`} />
        <Stat label="Aliments différents" value={fmt(f.differents)} hint="plats compris" />
        {f.cuisines > 0 && <Stat label="Plats cuisinés" value={fmt(f.cuisines)} />}
        {f.moyenne && <Stat label="En moyenne par jour" value={`${fmt(f.moyenne.kcal)} kcal`} hint={`${fmt(f.moyenne.proteines_g)} g de protéines, sur les ${f.moyenne.jours} jours avec midi et soir notés`} />}
      </div>
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        <Ranking title="Tes plats les plus mangés" list={f.plats} />
        <Ranking title="Tes aliments les plus mangés seuls" list={f.aliments} />
      </div>
    </Card>
  );
}

function Health({ data: h, year }: { data: YearReviewData["sante"]; year: number }) {
  const before = (text: string | false) => (text ? `${text} en ${year - 1}` : undefined);
  const tiles = [
    h.pas && <Stat key="pas" label="Pas" value={h.pas.total >= 1e6 ? `${fmt(h.pas.total / 1e6, 2)} millions` : fmt(h.pas.total)}
      hint={<>{fmt(h.pas.moyenne)} par jour{h.pas.avant ? `, ${fmt(h.pas.avant)} en ${year - 1}` : ""}<br />record : {fmt(h.pas.record.pas)} le {dayText(h.pas.record.date)}</>} />,
    h.sommeil_h && <Stat key="nuit" label="Sommeil" value={`${duration(Math.round(h.sommeil_h.moyenne * 60) * 60)} par nuit`} hint={before(!!h.sommeil_h.avant && duration(Math.round(h.sommeil_h.avant * 60) * 60)!)} />,
    h.bpm_repos && <Stat key="bpm" label="Cœur au repos" value={`${fmt(h.bpm_repos.moyenne)} bpm`} hint={before(!!h.bpm_repos.avant && `${fmt(h.bpm_repos.avant)} bpm`)} />,
    h.vo2max && <Stat key="vo2" label="VO2max" value={fmt(h.vo2max.fin.valeur)} hint={h.vo2max.debut.date !== h.vo2max.fin.date ? `${fmt(h.vo2max.debut.valeur)} le ${dayText(h.vo2max.debut.date)}` : undefined} />,
  ].filter(Boolean);
  if (!tiles.length) return null;
  return <Card title="Ton corps"><div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">{tiles}</div></Card>;
}

function Habits({ list }: { list: YearReviewData["habitudes"] }) {
  return (
    <Card title="Tes habitudes">
      <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        {list.map((h) => <Stat key={h.nom} label={`${h.emoji ? `${h.emoji} ` : ""}${h.nom}`} value={`${fmt(h.fois)} fois`} />)}
      </div>
    </Card>
  );
}
