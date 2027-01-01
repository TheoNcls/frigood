import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CarFront, Flag, Scissors } from "lucide-react";
import { ApiError, api } from "../api/client";
import { useActivityTypes } from "../api/queries";
import type { Activity, RoutePassage } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import { ActivityContent, RemoveActivity, keyFigures, useActivityDetails } from "../components/ActivityDetail";
import { ActivityGear } from "../components/ActivityGear";
import { errorText } from "../components/ActivityLaps";
import { CrossedSegments, KeepSegmentModal, useActivitySegments } from "../components/ActivitySegments";
import { ByTerrain, Climbs, Hold } from "../components/Relief";
import { RecordBadges, SameRoute, useActivityMarks } from "../components/SameRoute";
import TrackCharts from "../components/TrackCharts";
import TrackCrop from "../components/TrackCrop";
import TrackMap from "../components/TrackMap";
import { Card, ErrorMessage, Segmented, Spinner } from "../components/ui";
import { activityLabel, clock, duration, onFoot as isOnFoot, pace, sportIcon } from "../lib/activity";
import { formatLong } from "../lib/dates";
import { fmt } from "../lib/nutrition";
import { axis, createCursor, nearestIndex, runsBetween, vehicle, type Relief, type Run, type Split, type SplitTable, type TrackPoints, type TrackResponse } from "../lib/track";

/** Une sortie en détail : carte, courbes liées à la carte, kilomètres, puis tous les chiffres Garmin. */
export default function ActivityPage() {
  const id = Number(useParams().id);
  const user = useCurrentUser();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const types = useActivityTypes();
  const activity = useQuery({ queryKey: ["activities", "une", id], queryFn: () => api<Activity>(`/activities/${id}`), enabled: id > 0 });
  const a = activity.data;
  const details = useActivityDetails(a);
  const track = useQuery({
    queryKey: ["activity_track", id],
    queryFn: async () => {
      const r = await api<TrackResponse>(`/activities/${id}/track`);
      if (r.statut !== "a_recuperer") return r;
      const fetched = await api<TrackResponse>(`/activities/${id}/track`, { method: "POST" });
      queryClient.invalidateQueries({ queryKey: ["activities", "feed"] });   // l'aperçu existe maintenant
      return fetched;
    },
    enabled: a?.source === "garmin",
    staleTime: Infinity,
    retry: false,
  });
  const marks = useActivityMarks(id, !!a && !track.isLoading);
  const [cropping, setCropping] = useState(false);
  // Arrivée depuis le milieu de la liste : la page commence en haut
  // (accolades nécessaires : scrollTo renvoie une promesse dans les navigateurs récents, que React prendrait pour un nettoyage)
  useEffect(() => { window.scrollTo(0, 0); setCropping(false); }, [id]);

  const back = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/activites"));
  const backButton = <button type="button" className="btn-ghost -ml-2" onClick={back}><ArrowLeft className="h-4 w-4" /> Retour</button>;

  if (activity.isLoading) return <Spinner />;
  if (!a) {
    return (
      <div className="space-y-3">
        {backButton}
        <ErrorMessage error={activity.error instanceof ApiError && [403, 404].includes(activity.error.status) ? new Error("Activité introuvable") : activity.error ?? new Error("Activité introuvable")} />
      </div>
    );
  }

  const key = a.activity_type?.garmin_type_key;
  const label = activityLabel(a, types.byId);
  const d = details.data;
  const points = track.data?.points;
  const ratio = track.data?.relief?.rapport;

  return (
    <div className="space-y-4">
      <div>
        {backButton}
        <div className="mt-1 flex items-start justify-between gap-3">
          <h1 className="min-w-0 break-words text-2xl font-bold text-slate-900">{a.notes || label}</h1>
          {points?.t && !cropping && (
            <button type="button" className="btn-secondary shrink-0 px-3 py-1.5" onClick={() => setCropping(true)}><Scissors className="h-4 w-4" /> Réduire</button>
          )}
        </div>
        <p className="text-sm text-slate-500">
          {sportIcon(key)} {a.notes && a.notes !== label ? `${label} · ` : ""}{formatLong(a.date)}{d?.debut ? ` · ${d.debut.slice(11, 16)}` : ""}{d?.lieu ? ` · ${d.lieu}` : ""}
        </p>
      </div>

      {d?.reduite && !cropping && (
        <p className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-600">
          <span>
            Activité réduite : {[d.reduite.distance_m ? `${fmt(d.reduite.distance_m / 1000, 2)} km` : null, duration(d.reduite.duree_s)].filter(Boolean).join(" et ")} enlevés.
            {" "}Calories estimées ; effet d'entraînement et charge comptés par Garmin sur l'activité entière.
          </span>
          <button type="button" className="btn-ghost text-xs" onClick={() => setCropping(true)}>Modifier</button>
        </p>
      )}
      {marks.data && !cropping && <RecordBadges records={marks.data.records} />}
      {d?.disponible && (
        <Card className="!py-3">
          <dl className="grid grid-cols-3 gap-x-3 gap-y-2.5 sm:flex sm:flex-wrap sm:gap-x-8">
            {keyFigures(d, ratio && d.allure_s_km ? d.allure_s_km / ratio : null).map((f) => (
              <div key={f.label}>
                <dt className="text-xs text-slate-500">{f.label}</dt>
                <dd className="text-base font-bold text-slate-900 sm:text-lg">{f.value}</dd>
                {f.hint && <dd className="text-[11px] text-slate-500">{f.hint}</dd>}
              </div>
            ))}
          </dl>
        </Card>
      )}

      {!cropping && <ActivityGear activityId={a.id} />}

      {track.isLoading && a.source === "garmin" && <Card><Spinner label="Récupération du parcours sur Garmin…" /></Card>}
      {track.error && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-600">
          <span>Parcours non récupéré : {errorText(track.error)}</span>
          <button type="button" className="btn-ghost text-xs" onClick={() => track.refetch()}>Réessayer</button>
        </div>
      )}
      {track.data?.statut === "indisponible" && a.source === "garmin" && (
        <p className="rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-600">
          La carte et les courbes viennent de Garmin : {user.garmin_connected ? "cette activité n'en a pas." : "connecte Garmin dans le Profil pour les récupérer."}
        </p>
      )}
      {points && Object.keys(points).length > 0 && (cropping
        ? <TrackCrop activityId={a.id} typeKey={key ?? ""} onFoot={isOnFoot(key)} onClose={() => setCropping(false)} />
        : <TrackView key={a.id} activityId={a.id} points={points} breaks={track.data?.coupures ?? NO_BREAKS} splits={track.data?.kilometres ?? null} relief={track.data?.relief ?? null}
            typeKey={key ?? ""} zones={user.zones_fc?.zones ?? NO_ZONES} passages={marks.data?.passages ?? NO_PASSAGES} onCrop={() => setCropping(true)} />
      )}
      {track.data?.statut === "ok" && !Object.keys(points ?? {}).length && (
        <p className="rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-600">Garmin n'a ni parcours ni courbe pour cette activité.</p>
      )}

      <Card>
        <ActivityContent activity={a} details={details} laps={!track.isLoading} kmShown={!!track.data?.kilometres} figures={false} />
        <RemoveActivity activity={a} onDone={() => navigate("/activites", { replace: true })} />
      </Card>
    </div>
  );
}

const MIN_SEGMENT_M = 300;   // même limite que le serveur
const NO_ZONES: { zone: number; min: number }[] = [];
const NO_BREAKS: number[] = [];
const NO_PASSAGES: RoutePassage[] = [];

// Longueur de tranche préférée, retenue sur cet appareil : pas la même à pied et à vélo
const stepKey = (foot: boolean) => (foot ? "frigood_tranche_pied" : "frigood_tranche_velo");
const NOT_CAR = "frigood_pas_voiture";   // activités où la personne a répondu « Non »
function stored(key: string): string {
  try { return localStorage.getItem(key) ?? ""; } catch { return ""; }
}
function store(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* stockage indisponible */ }
}

function TrackView({ activityId, points, breaks, splits, relief, typeKey, zones, passages, onCrop }: {
  activityId: number;
  points: TrackPoints;
  breaks: number[];
  splits: TrackResponse["kilometres"] | null;
  relief: Relief | null;
  typeKey: string;
  zones: { zone: number; min: number }[];
  passages: RoutePassage[];
  onCrop: () => void;
}) {
  const cursor = useMemo(createCursor, []);
  const [picked, setPicked] = useState<number | null>(null);
  const [climb, setClimb] = useState<number | null>(null);   // une tranche, une montée ou un segment : jamais deux à la fois
  const [passage, setPassage] = useState<number | null>(null);
  const pick = (what: { slice?: number | null; climb?: number | null; passage?: number | null }) => {
    setPicked(what.slice ?? null);
    setClimb(what.climb ?? null);
    setPassage(what.passage ?? null);
  };
  const segments = useActivitySegments(activityId).data;
  const [keeping, setKeeping] = useState<{ run: Run; name: string } | null>(null);
  const [zoom, setZoom] = useState<Run | null>(null);   // partie des courbes affichée, montrée aussi sur la carte
  const foot = isOnFoot(typeKey);
  const mountain = ["trail", "hiking", "ski", "mountain"].some((k) => typeKey.includes(k));
  const distance = useMemo(() => axis(points.d), [points]);
  const [step, setStep] = useState(() => Number(stored(stepKey(foot))) || 0);
  const table = splits?.choix?.find((c) => c.pas_m === step) ?? splits;
  const runs = useMemo(() => (breaks.length ? runsBetween(breaks, points.t?.length ?? 0) : undefined), [breaks, points]);
  const car = useMemo(() => vehicle(points, typeKey), [points, typeKey]);
  const [refused, setRefused] = useState(() => stored(NOT_CAR).split(",").includes(String(activityId)));
  // Sur du plat, la VAP répète l'allure : ni deuxième courbe, ni colonne
  const vap = !!splits?.tranches.some((s) => s.vap_s_km && s.a - s.de >= 500 && Math.abs(s.vap_s_km - (s.duree_s / (s.a - s.de)) * 1000) >= 5);
  const crossed = segments?.segments.find((s) => s.passage.id === passage)?.passage;
  const highlight = useMemo<Run | null>(() => {
    if (crossed) return [crossed.de, crossed.a];
    const s = climb !== null ? relief?.montees[climb] : picked === null ? null : table?.tranches[picked];
    return s && distance ? [nearestIndex(distance, s.de), nearestIndex(distance, s.a)] : null;
  }, [crossed, climb, relief, picked, table, distance]);

  /** Garder cette partie comme segment ; si c'en est déjà un, l'ouvrir. */
  function keep(run: Run | null, name: string) {
    if (!run || !distance || !points.lat || !segments?.possible || distance[run[1]] - distance[run[0]] < MIN_SEGMENT_M) return null;
    const near = (i: number, j: number) => Math.abs(distance[i] - distance[j]) < 60;
    const known = segments.segments.find((s) => near(s.passage.de, run[0]) && near(s.passage.a, run[1]));
    return known ? <Link to={`/activites/segments/${known.id}`} className="btn-secondary gap-1.5 px-2.5 py-1 text-xs"><Flag className="h-3.5 w-3.5 text-emerald-600" /> Voir le segment</Link>
      : <button type="button" className="btn-secondary gap-1.5 px-2.5 py-1 text-xs" onClick={() => setKeeping({ run, name })}><Flag className="h-3.5 w-3.5 text-emerald-600" /> Garder comme segment</button>;
  }
  const km = (i: number) => fmt(distance![i] / 1000, 1);
  const climbed = climb === null ? null : relief?.montees[climb];
  const portion = (run: Run | null) => (run && distance ? `Du km ${km(run[0])} au km ${km(run[1])}` : "");
  const chosenName = climbed ? `Montée de ${fmt(climbed.d_plus)} m` : portion(highlight);

  return (
    <>
      {car && !refused && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span className="flex items-center gap-2"><CarFront className="h-4 w-4 shrink-0" /> On dirait qu'une partie a été faite en voiture. L'enlever ?</span>
          <span className="flex gap-1">
            <button type="button" className="btn-secondary px-3 py-1.5" onClick={onCrop}>Voir</button>
            <button type="button" className="btn-ghost" onClick={() => { store(NOT_CAR, [...stored(NOT_CAR).split(",").filter(Boolean).slice(-50), activityId].join(",")); setRefused(true); }}>Non</button>
          </span>
        </div>
      )}
      <TrackMap points={points} cursor={cursor} highlight={highlight ?? zoom} runs={runs} onFoot={foot} mountain={mountain} zones={zones} />
      <Card title="Courbes"><TrackCharts points={points} cursor={cursor} highlight={highlight} onFoot={foot} vap={vap} onZoom={setZoom} action={keep(zoom ?? highlight, zoom ? portion(zoom) : chosenName)} /></Card>
      {segments && <CrossedSegments segments={segments.segments} picked={passage} onPick={(id) => pick({ passage: id })} />}
      {keeping && distance && (
        <KeepSegmentModal activityId={activityId} run={keeping.run} name={keeping.name} facts={`${portion(keeping.run)}, soit ${fmt((distance[keeping.run[1]] - distance[keeping.run[0]]) / 1000, 2)} km`} onClose={() => setKeeping(null)} />
      )}
      {splits && table && splits.tranches.length > 1 && (
        <Splits splits={table} choices={splits.choix ?? []} onFoot={foot} vap={vap} picked={picked} onPick={(i) => pick({ slice: i })} action={picked !== null && keep(highlight, chosenName)}
          onStep={(s) => { setStep(s); setPicked(null); store(stepKey(foot), String(s)); }} />
      )}
      {relief && (
        <>
          <div className="grid items-start gap-4 empty:hidden lg:grid-cols-2 lg:[&>*:only-child]:col-span-2">
            <Climbs relief={relief} picked={climb} onPick={(i) => pick({ climb: i })} action={climb !== null && keep(highlight, chosenName)} />
            <ByTerrain relief={relief} />
          </div>
          <Hold activityId={activityId} relief={relief} />
        </>
      )}
      {passages.length > 1 && <SameRoute id={activityId} passages={passages} points={points} cursor={cursor} onFoot={foot} />}
    </>
  );
}

function Splits({ splits, choices, onStep, onFoot, vap, picked, onPick, action }: {
  splits: SplitTable;
  choices: SplitTable[];
  onStep: (pas_m: number) => void;
  onFoot: boolean;
  vap: boolean;
  picked: number | null;
  onPick: (i: number | null) => void;
  action: ReactNode;
}) {
  const speed = (s: Split) => (s.duree_s ? (s.a - s.de) / s.duree_s : 0);
  const rows = splits.tranches;
  const whole = rows.filter((s) => s.a - s.de >= splits.pas_m * 0.9);
  const max = Math.max(...whole.map(speed), 0.1);
  const best = whole.length > 1 ? whole.reduce((a, b) => (speed(b) > speed(a) ? b : a)) : null;
  const hardest = vap && whole.length > 1 ? whole.reduce((a, b) => ((b.vap_s_km ?? Infinity) < (a.vap_s_km ?? Infinity) ? b : a)) : null;
  const hasFc = rows.some((s) => s.fc);
  const hasClimb = rows.some((s) => (s.d_plus ?? 0) >= 3);
  const until = (s: Split) => (s.a % splits.pas_m === 0 ? fmt(s.a / 1000) : fmt(s.a / 1000, 1));
  const text = (s: Split) => (onFoot ? pace(1000 / Math.max(speed(s), 0.05)) : fmt(speed(s) * 3.6, 1));

  return (
    <Card title={choices.length > 1 ? "Tranches" : "Kilomètre par kilomètre"} action={choices.length > 1 && (
      <Segmented value={String(splits.pas_m)} onChange={(v) => onStep(Number(v))} options={choices.map((c) => ({ value: String(c.pas_m), label: `${c.pas_m / 1000} km` }))} />
    )}>
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-slate-500">
          <tr>
            <th className={`${vap ? "w-9" : "w-14"} py-1 font-medium`}>Km</th>
            <th className="w-16 py-1 font-medium">{onFoot ? "Allure" : "km/h"}</th>
            {vap && <th className="w-16 py-1 font-medium">VAP</th>}
            <th className="py-1 font-medium"><span className="sr-only">Comparaison</span></th>
            {hasClimb && <th className={`${vap ? "w-[5.25rem]" : "w-14"} py-1 text-right font-medium`}>{vap ? "D+ / D−" : "D+"}</th>}
            {hasFc && <th className={`${vap ? "w-9" : "w-12"} py-1 text-right font-medium`}>FC</th>}
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((s, i) => (
            <tr key={s.de} className={`cursor-pointer ${picked === i ? "bg-slate-100" : "hover:bg-slate-50"}`} onClick={() => onPick(picked === i ? null : i)}>
              <td className="py-1">
                <button type="button" className="text-slate-600" aria-pressed={picked === i} title={`${clock(s.duree_s)} : voir sur la carte`}>
                  {until(s)}
                </button>
              </td>
              <td className="whitespace-nowrap py-1 font-semibold text-slate-900">{text(s)}</td>
              {vap && <td className="whitespace-nowrap py-1 text-slate-700">{pace(s.vap_s_km)}</td>}
              <td className="py-1 pr-2">
                <span className="block h-3 rounded-r" style={{ width: `${Math.min(100, (speed(s) / max) * 100)}%`, background: "#257de0", opacity: s === best ? 1 : 0.45 }} />
              </td>
              {hasClimb && <td className="whitespace-nowrap py-1 text-right text-slate-600">{vap ? [s.d_plus && `+${s.d_plus}`, s.d_moins && `−${s.d_moins}`].filter(Boolean).join(" ") || 0 : s.d_plus ? `+${s.d_plus}` : s.d_plus ?? ""}</td>}
              {hasFc && <td className="py-1 text-right text-slate-600">{s.fc ?? ""}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {action && <div className="mt-2">{action}</div>}
      <p className="mt-2 text-xs text-slate-500">{best && "En foncé : la portion la plus rapide. "}{hardest?.vap_s_km && hardest !== best && `En tenant compte de la pente : ${splits.pas_m === 1000 ? `le km ${until(hardest)}` : `du km ${hardest.de / 1000} au km ${until(hardest)}`} (VAP ${pace(hardest.vap_s_km)}). `}Touche une ligne pour la voir sur la carte et sur les courbes.</p>
    </Card>
  );
}
