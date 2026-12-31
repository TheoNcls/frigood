import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { ApiError, api } from "../api/client";
import { useActivityTypes } from "../api/queries";
import type { Activity } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import { ActivityContent, RemoveActivity, keyFigures, useActivityDetails } from "../components/ActivityDetail";
import { errorText } from "../components/ActivityLaps";
import TrackCharts from "../components/TrackCharts";
import TrackMap from "../components/TrackMap";
import { Card, ErrorMessage, Spinner } from "../components/ui";
import { activityLabel, clock, onFoot as isOnFoot, pace, sportIcon } from "../lib/activity";
import { formatLong } from "../lib/dates";
import { fmt } from "../lib/nutrition";
import { axis, createCursor, nearestIndex, type Split, type TrackPoints, type TrackResponse } from "../lib/track";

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
  // Arrivée depuis le milieu de la liste : la page commence en haut
  // (accolades nécessaires : scrollTo renvoie une promesse dans les navigateurs récents, que React prendrait pour un nettoyage)
  useEffect(() => { window.scrollTo(0, 0); }, [id]);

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

  return (
    <div className="space-y-4">
      <div>
        {backButton}
        <h1 className="mt-1 text-2xl font-bold text-slate-900">{a.notes || label}</h1>
        <p className="text-sm text-slate-500">
          {sportIcon(key)} {a.notes && a.notes !== label ? `${label} · ` : ""}{formatLong(a.date)}{d?.debut ? ` · ${d.debut.slice(11, 16)}` : ""}{d?.lieu ? ` · ${d.lieu}` : ""}
        </p>
      </div>

      {d?.disponible && (
        <Card className="!py-3">
          <dl className="grid grid-cols-3 gap-x-3 gap-y-2.5 sm:flex sm:flex-wrap sm:gap-x-8">
            {keyFigures(d).map((f) => (
              <div key={f.label}>
                <dt className="text-xs text-slate-500">{f.label}</dt>
                <dd className="text-base font-bold text-slate-900 sm:text-lg">{f.value}</dd>
                {f.hint && <dd className="text-[11px] text-slate-500">{f.hint}</dd>}
              </div>
            ))}
          </dl>
        </Card>
      )}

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
      {points && Object.keys(points).length > 0 && (
        <TrackView key={a.id} points={points} splits={track.data?.kilometres ?? null} typeKey={key ?? ""} zones={user.zones_fc?.zones ?? NO_ZONES} />
      )}
      {track.data?.statut === "ok" && !Object.keys(points ?? {}).length && (
        <p className="rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-600">Garmin n'a ni parcours ni courbe pour cette activité.</p>
      )}

      <Card>
        <ActivityContent activity={a} details={details} laps={!track.isLoading} kmShown={track.data?.kilometres?.pas_m === 1000} figures={false} />
        <RemoveActivity activity={a} onDone={() => navigate("/activites", { replace: true })} />
      </Card>
    </div>
  );
}

const NO_ZONES: { zone: number; min: number }[] = [];

function TrackView({ points, splits, typeKey, zones }: {
  points: TrackPoints;
  splits: TrackResponse["kilometres"] | null;
  typeKey: string;
  zones: { zone: number; min: number }[];
}) {
  const cursor = useMemo(createCursor, []);
  const [picked, setPicked] = useState<number | null>(null);
  const foot = isOnFoot(typeKey);
  const mountain = ["trail", "hiking", "ski", "mountain"].some((k) => typeKey.includes(k));
  const distance = useMemo(() => axis(points.d), [points]);
  const highlight = useMemo<[number, number] | null>(() => {
    const s = picked === null ? null : splits?.tranches[picked];
    return s && distance ? [nearestIndex(distance, s.de), nearestIndex(distance, s.a)] : null;
  }, [picked, splits, distance]);

  return (
    <>
      <TrackMap points={points} cursor={cursor} highlight={highlight} onFoot={foot} mountain={mountain} zones={zones} />
      <Card title="Courbes"><TrackCharts points={points} cursor={cursor} highlight={highlight} onFoot={foot} /></Card>
      {splits && splits.tranches.length > 1 && <Splits splits={splits} onFoot={foot} picked={picked} onPick={setPicked} />}
    </>
  );
}

function Splits({ splits, onFoot, picked, onPick }: {
  splits: { pas_m: number; tranches: Split[] };
  onFoot: boolean;
  picked: number | null;
  onPick: (i: number | null) => void;
}) {
  const speed = (s: Split) => (s.duree_s ? (s.a - s.de) / s.duree_s : 0);
  const rows = splits.tranches;
  const whole = rows.filter((s) => s.a - s.de >= splits.pas_m * 0.9);
  const max = Math.max(...whole.map(speed), 0.1);
  const best = whole.length > 1 ? whole.reduce((a, b) => (speed(b) > speed(a) ? b : a)) : null;
  const hasFc = rows.some((s) => s.fc);
  const hasClimb = rows.some((s) => (s.d_plus ?? 0) >= 3);
  const one = splits.pas_m === 1000;
  const text = (s: Split) => (onFoot ? pace(1000 / Math.max(speed(s), 0.05)) : fmt(speed(s) * 3.6, 1));

  return (
    <Card title={one ? "Kilomètre par kilomètre" : `Par tranche de ${splits.pas_m / 1000} km`}>
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-slate-500">
          <tr>
            <th className="w-14 py-1 font-medium">Km</th>
            <th className="w-16 py-1 font-medium">{onFoot ? "Allure" : "km/h"}</th>
            <th className="py-1 font-medium"><span className="sr-only">Comparaison</span></th>
            {hasClimb && <th className="w-14 py-1 text-right font-medium">D+</th>}
            {hasFc && <th className="w-12 py-1 text-right font-medium">FC</th>}
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((s, i) => (
            <tr key={s.de} className={`cursor-pointer ${picked === i ? "bg-slate-100" : "hover:bg-slate-50"}`} onClick={() => onPick(picked === i ? null : i)}>
              <td className="py-1">
                <button type="button" className="text-slate-600" aria-pressed={picked === i} title={`${clock(s.duree_s)} : voir sur la carte`}>
                  {s.a % splits.pas_m === 0 ? fmt(s.a / 1000) : fmt(s.a / 1000, 1)}
                </button>
              </td>
              <td className="whitespace-nowrap py-1 font-semibold text-slate-900">{text(s)}</td>
              <td className="py-1 pr-2">
                <span className="block h-3 rounded-r" style={{ width: `${Math.min(100, (speed(s) / max) * 100)}%`, background: "#257de0", opacity: s === best ? 1 : 0.45 }} />
              </td>
              {hasClimb && <td className="py-1 text-right text-slate-600">{s.d_plus ? `+${s.d_plus}` : s.d_plus ?? ""}</td>}
              {hasFc && <td className="py-1 text-right text-slate-600">{s.fc ?? ""}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-slate-500">{best && "En foncé : la portion la plus rapide. "}Touche une ligne pour la voir sur la carte et sur les courbes.</p>
    </Card>
  );
}
