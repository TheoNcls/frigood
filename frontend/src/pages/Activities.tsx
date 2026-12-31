import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Map as MapIcon, Trophy } from "lucide-react";
import { api } from "../api/client";
import { useActivityTypes } from "../api/queries";
import type { ActivityFeedItem, ActivityTotals } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import { errorText } from "../components/ActivityLaps";
import { useToast } from "../components/Toast";
import { Card, Empty, ErrorMessage, PageHeader, Segmented, Spinner } from "../components/ui";
import { activityLabel, duration, pace, sportIcon } from "../lib/activity";
import { addDays, formatShort, parseISODate } from "../lib/dates";
import { fmt } from "../lib/nutrition";

const ENDURANCE = "endurance";
const ALL = "tout";
const PAGE = 20;
const BATCH = 10;   // même limite que le serveur

/** Onglet Activité : volume par semaine, puis toutes les activités avec l'aperçu de leur parcours. */
export default function Activities() {
  const user = useCurrentUser();
  // Les sports choisis sont dans l'adresse : gardés en revenant d'une sortie. Rien : les sports d'endurance
  const [params, setParams] = useSearchParams();
  const asked = params.get("sport") ?? "";
  const picked = asked === ALL ? [] : asked.split(",").map(Number).filter((n) => n > 0);
  const mode = picked.length ? "choix" : asked === ALL ? ALL : ENDURANCE;
  const sports = mode === "choix" ? picked.join(",") : mode === ALL ? undefined : ENDURANCE;
  const year = Number(params.get("annee")) || undefined;
  const choose = (sport: string, annee?: number) =>
    setParams({ ...(sport ? { sport } : {}), ...(annee ? { annee: String(annee) } : {}) }, { replace: true });
  const toggle = (id: number) => choose((picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id]).join(","), year);

  const totals = useQuery({
    queryKey: ["activities", "totals", user.id, sports, year],
    queryFn: () => api<ActivityTotals>(`/users/${user.id}/activities/totals`, { query: { sports, annee: year } }),
    placeholderData: keepPreviousData,
  });
  const feed = useInfiniteQuery({
    queryKey: ["activities", "feed", user.id, sports, year],
    queryFn: ({ pageParam }) => api<{ total: number; activites: ActivityFeedItem[] }>(`/users/${user.id}/activities/feed`,
      { query: { sports, annee: year, offset: pageParam, limit: PAGE } }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const n = pages.reduce((s, p) => s + p.activites.length, 0);
      return last.activites.length && n < last.total ? n : undefined;
    },
  });
  const items = useMemo(() => feed.data?.pages.flatMap((p) => p.activites) ?? [], [feed.data]);

  return (
    <div className="space-y-4">
      <PageHeader title="Activité" subtitle="Tes activités en détail, avec la carte et les courbes"
        action={<Link to="/activites/records" className="btn-secondary px-3 py-1.5"><Trophy className="h-4 w-4 text-amber-500" /> Records et progression</Link>} />

      {((totals.data?.annees.length ?? 0) > 1 || year) && (
        <select className="input w-auto" aria-label="Année" value={year ?? ""} onChange={(e) => choose(asked, Number(e.target.value) || undefined)}>
          <option value="">Toutes les années</option>
          {totals.data?.annees.map((a) => <option key={a.annee} value={a.annee}>{a.annee} ({a.nombre})</option>)}
        </select>
      )}

      {totals.data && (totals.data.types.length > 1 || asked) && (
        <SportChips totals={totals.data} mode={mode === ENDURANCE && !totals.data.a_endurance ? ALL : mode} picked={picked} onMode={(m) => choose(m === ALL ? ALL : "", year)} onToggle={toggle} />
      )}

      {totals.data && totals.data.types.length > 0 && (year ? <YearTotal total={totals.data.annee} stale={totals.isPlaceholderData} />
        : <Volume totals={totals.data} stale={totals.isPlaceholderData} />)}

      {feed.isLoading ? <Spinner /> : feed.error ? <ErrorMessage error={feed.error} /> : !items.length ? (
        <Card><Empty>{totals.data?.total || year ? "Aucune activité avec ce choix." : "Aucune activité. Connecte Garmin dans le Profil, ou ajoute une activité depuis l'Agenda."}</Empty></Card>
      ) : (
        <>
          <MissingTracks items={items} connected={user.garmin_connected} />
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {items.map((a) => <li key={a.id}><FeedCard activity={a} /></li>)}
          </ul>
          {feed.hasNextPage && (
            <button type="button" className="btn-secondary w-full" disabled={feed.isFetchingNextPage} onClick={() => feed.fetchNextPage()}>
              {feed.isFetchingNextPage ? "Chargement…" : `Voir plus (${feed.data!.pages[0].total - items.length} autres)`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** Endurance, tout, ou un ou plusieurs sports au choix : chaque appui ajoute ou enlève un sport. */
function SportChips({ totals, mode, picked, onMode, onToggle }: {
  totals: ActivityTotals;
  mode: string;
  picked: number[];
  onMode: (mode: typeof ALL | typeof ENDURANCE) => void;
  onToggle: (id: number) => void;
}) {
  const endurance = totals.types.filter((t) => t.endurance).reduce((n, t) => n + t.nombre, 0);
  const chip = (on: boolean, light = false) => `shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-sm font-medium transition ${
    on ? "border-brand-600 bg-brand-600 text-white" : light ? "border-brand-500/50 bg-brand-50 text-brand-700 hover:bg-brand-100" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`;
  const count = (on: boolean, n: number) => <span className={on ? "text-white/80" : "opacity-60"}> {n}</span>;
  return (
    <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <div className="flex gap-2 pb-1 sm:flex-wrap" role="group" aria-label="Sports : un ou plusieurs">
        {totals.a_endurance && (
          <button type="button" aria-pressed={mode === ENDURANCE} className={chip(mode === ENDURANCE)} onClick={() => onMode(ENDURANCE)}>Endurance{count(mode === ENDURANCE, endurance)}</button>
        )}
        <button type="button" aria-pressed={mode === ALL} className={chip(mode === ALL)} onClick={() => onMode(ALL)}>Tout{count(mode === ALL, totals.total)}</button>
        <span className="my-1 w-px shrink-0 bg-slate-300" aria-hidden />
        {totals.types.map((t) => {
          const on = picked.includes(t.id);
          return (
            <button key={t.id} type="button" aria-pressed={on} className={chip(on, mode === ENDURANCE && t.endurance)} onClick={() => onToggle(t.id)}>
              {on && <Check className="-ml-0.5 mr-1 inline h-3.5 w-3.5" />}{t.nom}{count(on, t.nombre)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type Measure = "duree" | "distance" | "denivele";
const MEASURES: Record<Measure, { label: string; value: (t: ActivityTotals["annee"] | ActivityTotals["semaines"][number]) => number; text: (v: number) => string }> = {
  duree: { label: "Temps", value: (t) => t.duree_min, text: (v) => duration(v * 60) ?? "0 min" },
  distance: { label: "Distance", value: (t) => t.distance_km, text: (v) => `${fmt(v, v < 100 ? 1 : 0)} km` },
  denivele: { label: "Dénivelé", value: (t) => t.denivele_m, text: (v) => `${fmt(v)} m` },
};

function Volume({ totals, stale }: { totals: ActivityTotals; stale: boolean }) {
  const [measure, setMeasure] = useState<Measure>("duree");
  const [picked, setPicked] = useState<number | null>(null);
  const weeks = totals.semaines;
  const index = picked ?? weeks.length - 1;
  const week = weeks[index];
  const { value, text } = MEASURES[measure];
  const max = Math.max(...weeks.map(value), 1);
  const others = (Object.keys(MEASURES) as Measure[]).filter((m) => m !== measure);

  return (
    <Card title="12 semaines" className={`transition-opacity ${stale ? "opacity-60" : ""}`}
      action={<Segmented value={measure} onChange={setMeasure} options={(Object.keys(MEASURES) as Measure[]).map((m) => ({ value: m, label: MEASURES[m].label }))} />}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
        <div>
          <div className="text-xs text-slate-500">
            {index === weeks.length - 1 ? "Cette semaine" : `Semaine du ${formatShort(week.debut)} au ${formatShort(addDays(week.debut, 6))}`}
          </div>
          <div className="text-2xl font-bold text-slate-900">{text(value(week))}</div>
          <div className="text-xs text-slate-500">
            {week.nombre} activité{week.nombre > 1 ? "s" : ""}{others.map((m) => MEASURES[m].value(week) > 0 && ` · ${MEASURES[m].text(MEASURES[m].value(week))}`)}
          </div>
        </div>
        <div className="text-right">
          <div className="text-xs text-slate-500">Depuis janvier {totals.annee.annee}</div>
          <div className="text-lg font-semibold text-slate-900">{text(value(totals.annee))}</div>
          <div className="text-xs text-slate-500">{totals.annee.nombre} activité{totals.annee.nombre > 1 ? "s" : ""}</div>
        </div>
      </div>
      <div className="mt-3 flex h-24 items-stretch gap-0.5 border-b border-slate-300" role="group" aria-label={`${MEASURES[measure].label} par semaine`}>
        {weeks.map((w, i) => (
          <button key={w.debut} type="button" aria-pressed={i === index} onClick={() => setPicked(i)} onMouseEnter={() => setPicked(i)} onMouseLeave={() => setPicked(null)}
            aria-label={`Semaine du ${formatShort(w.debut)} : ${text(value(w))}`} className="group flex flex-1 items-end justify-center">
            <span className={`w-full max-w-[2rem] rounded-t transition-colors ${i === index ? "bg-brand-600" : "bg-brand-500/40 group-hover:bg-brand-500/70"}`}
              style={{ height: value(w) ? `${Math.max(3, (value(w) / max) * 100)}%` : 0 }} />
          </button>
        ))}
      </div>
      <div className="mt-1 flex gap-0.5 text-[11px] text-slate-500" aria-hidden>
        {weeks.map((w, i) => {
          const month = parseISODate(w.debut).toLocaleDateString("fr-FR", { month: "short" });
          const before = i ? parseISODate(weeks[i - 1].debut).getMonth() : -1;
          return <span key={w.debut} className="flex w-0 flex-1 justify-center whitespace-nowrap">{before !== parseISODate(w.debut).getMonth() ? month : ""}</span>;
        })}
      </div>
    </Card>
  );
}

/** Une année choisie : ses totaux, à la place des 12 dernières semaines. */
function YearTotal({ total, stale }: { total: ActivityTotals["annee"]; stale: boolean }) {
  return (
    <Card title={`Année ${total.annee}`} className={`transition-opacity ${stale ? "opacity-60" : ""}`}>
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        {[["Activités", fmt(total.nombre)], ...(Object.keys(MEASURES) as Measure[]).filter((m) => MEASURES[m].value(total) > 0).map((m) => [MEASURES[m].label, MEASURES[m].text(MEASURES[m].value(total))])].map(([label, text]) => (
          <div key={label}><dt className="text-xs text-slate-500">{label}</dt><dd className="text-xl font-bold text-slate-900">{text}</dd></div>
        ))}
      </dl>
    </Card>
  );
}

/** Sorties affichées dont la carte n'a pas encore été demandée à Garmin : à la demande, quelques-unes à la fois. */
function MissingTracks({ items, connected }: { items: ActivityFeedItem[]; connected: boolean }) {
  const user = useCurrentUser();
  const toast = useToast();
  const queryClient = useQueryClient();
  const missing = items.filter((a) => a.trace_gps && !a.apercu).map((a) => a.id);
  const load = useMutation({
    mutationFn: () => api<{ recuperes: number; restants: number }>(`/users/${user.id}/activities/tracks`, { method: "POST", body: { ids: missing.slice(0, 50) } }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["activities", "feed"] });
      toast(r.recuperes ? `${r.recuperes} parcours récupéré${r.recuperes > 1 ? "s" : ""}` : "Garmin n'a pas renvoyé ces parcours : réessaie plus tard", r.recuperes ? undefined : "error");
    },
    onError: (e) => toast(errorText(e), "error"),
  });
  if (!missing.length || !connected) return null;
  const n = Math.min(missing.length, BATCH);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-600">
      <span>{missing.length} activité{missing.length > 1 ? "s" : ""} affichée{missing.length > 1 ? "s" : ""} sans aperçu du parcours.</span>
      <button type="button" className="btn-secondary px-3 py-1.5" disabled={load.isPending} onClick={() => load.mutate()}>
        <MapIcon className="h-4 w-4" /> {load.isPending ? "Récupération… (30 s environ)" : n > 1 ? `Récupérer ${n} parcours` : "Récupérer le parcours"}
      </button>
    </div>
  );
}

function FeedCard({ activity: a }: { activity: ActivityFeedItem }) {
  const types = useActivityTypes();
  const key = a.activity_type?.garmin_type_key;
  const label = activityLabel(a, types.byId);
  const speed = pace(a.allure_s_km, "/km") ?? pace(a.allure_s_100m, "/100 m") ?? (a.distance_km && a.vitesse_moy_kmh ? `${fmt(a.vitesse_moy_kmh, 1)} km/h` : null);
  const stats = [
    a.distance_km ? ["Distance", `${fmt(a.distance_km, 2)} km`] : null,
    a.duree_s ? ["Temps", duration(a.duree_s)] : null,
    speed ? [a.allure_s_km || a.allure_s_100m ? "Allure" : "Vitesse", speed] : null,
    a.denivele_pos_m && a.denivele_pos_m >= 10 ? ["Dénivelé", `+${fmt(a.denivele_pos_m)} m`] : null,
    !a.distance_km && a.calories ? ["Calories", `${fmt(a.calories)} kcal`] : null,
    !a.distance_km && a.freq_cardiaque_moy ? ["FC moyenne", `${a.freq_cardiaque_moy} bpm`] : null,
  ].filter((s): s is [string, string] => !!s).slice(0, 4);
  const day = parseISODate(a.date).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

  return (
    <Link to={`/activites/${a.id}`} className="card flex h-full gap-3 !p-3 transition hover:border-brand-500 hover:shadow">
      <TrackThumb line={a.apercu} icon={sportIcon(key)} />
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold text-slate-900">{a.notes || label}</div>
        <div className="truncate text-xs text-slate-500">{sportIcon(key)} {a.notes && a.notes !== label ? `${label} · ` : ""}{day}{a.heure ? ` · ${a.heure}` : ""}</div>
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
          {stats.map(([name, value]) => (
            <div key={name}>
              <dt className="text-[11px] text-slate-500">{name}</dt>
              <dd className="text-sm font-semibold text-slate-900">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Link>
  );
}

/** Forme du parcours, dessinée ici : aucun appel à un fournisseur de cartes pour la liste. */
function TrackThumb({ line, icon }: { line: [number, number][] | null; icon: string }) {
  const path = useMemo(() => {
    if (!line || line.length < 2) return null;
    const squeeze = Math.cos((line[0][0] * Math.PI) / 180);
    const pts = line.map(([lat, lon]) => [lon * squeeze, -lat]);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
    const [w, h] = [Math.max(...xs) - x0, Math.max(...ys) - y0];
    const k = 76 / Math.max(w, h, 1e-6);
    const at = pts.map(([x, y]) => [50 + (x - x0 - w / 2) * k, 50 + (y - y0 - h / 2) * k]);
    return { d: at.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(""), start: at[0], end: at[at.length - 1] };
  }, [line]);
  return (
    <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-brand-50 text-3xl" aria-hidden>
      {path ? (
        <svg viewBox="0 0 100 100" className="h-full w-full">
          <path d={path.d} fill="none" stroke="#e5642a" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
          <circle cx={path.end[0]} cy={path.end[1]} r={4} fill="#0f172a" stroke="#fff" strokeWidth={1.5} />
          <circle cx={path.start[0]} cy={path.start[1]} r={4} fill="#059669" stroke="#fff" strokeWidth={1.5} />
        </svg>
      ) : icon}
    </div>
  );
}
