import type { ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Map as MapIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { useActivityTypes } from "../api/queries";
import { useCurrentUser } from "../auth/AuthContext";
import type { Activity } from "../api/types";
import { activityLabel, clock, duration, pace } from "../lib/activity";
import { formatLong } from "../lib/dates";
import { fmt } from "../lib/nutrition";
import ActivityLaps from "./ActivityLaps";
import { useInvalidateSport } from "./Garmin";
import Modal from "./Modal";
import { useToast } from "./Toast";
import { ConfirmButton, Spinner } from "./ui";

export interface Details {
  disponible: boolean;
  type_key?: string | null;
  lieu?: string | null;
  debut?: string | null;
  description?: string | null;
  duree_s?: number | null;
  duree_mouvement_s?: number | null;
  distance_km?: number | null;
  vitesse_moy_kmh?: number | null;
  vitesse_max_kmh?: number | null;
  allure_s_km?: number | null;
  allure_s_100m?: number | null;
  allure_ajustee_s_km?: number | null;
  meilleurs_temps?: { distance_m: number; secondes: number }[];
  denivele_pos_m?: number | null;
  denivele_neg_m?: number | null;
  altitude_min_m?: number | null;
  altitude_max_m?: number | null;
  calories?: number | null;
  fc_moy?: number | null;
  fc_max?: number | null;
  zones_fc?: { zone: number; secondes: number }[];
  effet_aerobie?: number | null;
  effet_anaerobie?: number | null;
  effet_libelle?: string | null;
  charge?: number | null;
  vo2max?: number | null;
  cadence_course?: number | null;
  cadence_velo?: number | null;
  foulee_m?: number | null;
  contact_sol_ms?: number | null;
  oscillation_cm?: number | null;
  ratio_vertical?: number | null;
  equilibre_gauche?: number | null;
  respiration_moy?: number | null;
  respiration_max?: number | null;
  effort_percu?: number | null;
  ressenti?: string | null;
  endurance_debut?: number | null;
  endurance_fin?: number | null;
  endurance_min?: number | null;
  zones_puissance?: { zone: number; secondes: number }[];
  pas?: number | null;
  puissance_moy_w?: number | null;
  puissance_norm_w?: number | null;
  puissance_max_w?: number | null;
  longueurs?: number | null;
  mouvements?: number | null;
  piscine_m?: number | null;
  swolf?: number | null;
  tours?: number | null;
  temperature_min?: number | null;
  temperature_max?: number | null;
  minutes_moderees?: number | null;
  minutes_intenses?: number | null;
  sueur_ml?: number | null;
  body_battery?: number | null;
  reduite?: { distance_m: number; duree_s: number } | null;
}

const ZONE_COLORS = ["#94a3b8", "#38bdf8", "#22c55e", "#f59e0b", "#ef4444"];
const ZONE_LABELS = ["Échauffement", "Facile", "Aérobie", "Seuil", "Maximum"];
const SPLIT_LABELS: Record<number, string> = { 1000: "1 km", 5000: "5 km", 10000: "10 km", 21098: "Semi", 42195: "Marathon" };

/** Temps passé dans chaque zone (cardiaque ou de puissance), en barres. */
function ZoneBars({ zones, labels }: { zones: { zone: number; secondes: number }[]; labels?: string[] }) {
  const total = zones.reduce((s, z) => s + z.secondes, 0);
  return (
    <div className="space-y-1.5">
      {[1, 2, 3, 4, 5].map((z) => {
        const s = zones.find((x) => x.zone === z)?.secondes ?? 0;
        const pct = total ? (s / total) * 100 : 0;
        return (
          <div key={z} className="flex items-center gap-2 text-xs">
            <span className="w-24 shrink-0 text-slate-600">Z{z}{labels ? ` · ${labels[z - 1]}` : ""}</span>
            <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full" style={{ width: `${pct}%`, background: ZONE_COLORS[z - 1] }} />
            </div>
            <span className="w-24 shrink-0 text-right text-slate-700">{duration(s) ?? "—"} · {fmt(pct)} %</span>
          </div>
        );
      })}
    </div>
  );
}

function Metric({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="rounded-xl bg-slate-50 px-3 py-2">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-base font-semibold text-slate-900">{value}</div>
      {hint && <div className="text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-2 text-sm font-semibold text-slate-700">{title}</div>
      {children}
    </div>
  );
}

function EffectBar({ label, value }: { label: string; value: number | null | undefined }) {
  if (value === null || value === undefined) return null;
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-sm">
        <span className="text-slate-600">{label}</span>
        <span className="font-semibold">{fmt(value, 1)} / 5</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full bg-orange-500" style={{ width: `${Math.min(value / 5, 1) * 100}%` }} />
      </div>
    </div>
  );
}

const has = (...values: unknown[]) => values.some((v) => v !== null && v !== undefined && v !== 0);

/** Chiffres principaux d'une activité Garmin, sans ceux que la montre ne donne pas. `vap` : calculée sur le parcours, quand on l'a. */
export function keyFigures(d: Details, vap?: number | null): { label: string; value: string; hint?: string }[] {
  const moving = d.duree_mouvement_s || d.duree_s;
  const garmin = d.allure_ajustee_s_km !== d.allure_s_km ? d.allure_ajustee_s_km : null;
  const effort = d.allure_s_km && d.distance_km && (d.denivele_pos_m ?? 0) >= Math.max(100, d.distance_km * 15) ? d.distance_km + d.denivele_pos_m! / 100 : null;
  const stopped = d.duree_mouvement_s && d.duree_s && d.duree_s - d.duree_mouvement_s > 60;
  const all: [string, string | null | undefined, string?][] = [
    ["Durée", duration(moving), stopped ? `${duration(d.duree_s)} au total` : undefined],
    ["Distance", d.distance_km ? `${fmt(d.distance_km, 2)} km` : null],
    ["Allure moyenne", pace(d.allure_s_km, "/km") ?? pace(d.allure_s_100m, "/100 m")],
    ["VAP", pace(vap ?? garmin, "/km"), vap && garmin && Math.abs(vap - garmin) >= 3 ? `ajustée à la pente (Garmin : ${pace(garmin)})` : "allure ajustée à la pente"],
    ["Vitesse moyenne", !d.allure_s_km && !d.allure_s_100m && d.vitesse_moy_kmh ? `${fmt(d.vitesse_moy_kmh, 1)} km/h` : null, d.vitesse_max_kmh ? `max ${fmt(d.vitesse_max_kmh, 1)} km/h` : undefined],
    ["Dénivelé", d.denivele_pos_m ? `+${fmt(d.denivele_pos_m)} m` : null, d.denivele_neg_m ? `−${fmt(d.denivele_neg_m)} m` : undefined],
    ["Km-effort", effort ? fmt(effort, 1) : null, "km + D+ ÷ 100"],
    ["Calories", d.calories ? `${fmt(d.calories)} kcal` : null],
    ["FC moyenne", d.fc_moy ? `${d.fc_moy} bpm` : null, d.fc_max ? `max ${d.fc_max} bpm` : undefined],
    ["Body battery", d.body_battery ? `${d.body_battery > 0 ? "+" : ""}${d.body_battery}` : null],
  ];
  return all.flatMap(([label, value, hint]) => (value ? [{ label, value, hint }] : []));
}

/** Résumé Garmin déjà enregistré (aucun appel à Garmin). */
export function useActivityDetails(activity: Activity | undefined) {
  return useQuery({
    queryKey: ["activity_details", activity?.id],
    queryFn: () => api<Details>(`/activities/${activity!.id}/details`),
    enabled: activity?.source === "garmin",
    staleTime: Infinity,
  });
}

export default function ActivityDetail({ activity, onClose }: { activity: Activity; onClose: () => void }) {
  const user = useCurrentUser();
  const types = useActivityTypes();
  const details = useActivityDetails(activity);
  const d = details.data;
  const heure = d?.debut?.slice(11, 16);

  return (
    <Modal title={`${activity.source === "garmin" ? "⌚" : "✏️"} ${activityLabel(activity, types.byId)}`} onClose={onClose} wide>
      <p className="-mt-2 mb-4 text-sm text-slate-500">
        {formatLong(activity.date)}{heure ? ` · ${heure}` : ""}{d?.lieu ? ` · ${d.lieu}` : ""}
      </p>
      {user.activites_active && activity.source === "garmin" && (
        <Link to={`/activites/${activity.id}`} className="btn-secondary mb-4 w-full sm:w-auto">
          <MapIcon className="h-4 w-4" /> {activity.trace_gps ? "Voir la carte et les courbes" : "Voir les courbes"}
        </Link>
      )}
      <ActivityContent activity={activity} details={details} />
      <RemoveActivity activity={activity} onDone={onClose} />
    </Modal>
  );
}

export function RemoveActivity({ activity, onDone }: { activity: Activity; onDone: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateSport();
  const remove = useMutation({
    mutationFn: () => api(`/activities/${activity.id}`, { method: "DELETE" }),
    onSuccess: () => { invalidate(); toast("Activité supprimée"); onDone(); },
    onError: (e) => toast(e.message, "error"),
  });
  return (
    <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
      <span className="text-xs text-slate-500">
        {activity.source === "garmin" ? "Supprimée ici, elle ne sera plus réimportée (elle reste dans Garmin Connect)." : ""}
      </span>
      <ConfirmButton label="Supprimer l'activité" disabled={remove.isPending} onConfirm={() => remove.mutate()} />
    </div>
  );
}

/**
 * Chiffres, segments, zones, technique… : dans la fenêtre (Agenda, Historique) et dans la page de l'onglet Activité.
 * `laps` à false : les segments attendent (un seul appel à Garmin à la fois) ; `kmShown` : la page montre déjà chaque kilomètre ;
 * `figures` à false : elle montre déjà les chiffres principaux.
 */
export function ActivityContent({ activity, details, laps = true, kmShown = false, figures = true }: {
  activity: Activity;
  details: { data?: Details; isLoading: boolean };
  laps?: boolean;
  kmShown?: boolean;
  figures?: boolean;
}) {
  const d = details.data;
  const zones = d?.zones_fc ?? [];
  const powerZones = d?.zones_puissance ?? [];
  const bestTimes = d?.meilleurs_temps ?? [];
  return (
    <>
      {activity.source !== "garmin" ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Metric label="Durée" value={activity.duree_min ? `${activity.duree_min} min` : null} />
            <Metric label="Distance" value={activity.distance_km ? `${fmt(activity.distance_km, 2)} km` : null} />
            <Metric label="Calories" value={activity.calories ? `${fmt(activity.calories)} kcal` : null} />
            <Metric label="FC moyenne" value={activity.freq_cardiaque_moy ? `${activity.freq_cardiaque_moy} bpm` : null} />
          </div>
          {activity.notes && <p className="text-sm text-slate-600">{activity.notes}</p>}
          <p className="text-xs text-slate-500">Activité saisie à la main : le détail (allure, zones, effet d'entraînement…) n'existe que pour les activités Garmin.</p>
        </div>
      ) : details.isLoading ? (
        <Spinner />
      ) : !d?.disponible ? (
        <p className="rounded-xl bg-slate-50 px-3 py-3 text-sm text-slate-600">
          Le détail de cette activité n'est pas encore enregistré. Il le sera à la prochaine synchronisation Garmin
          (ou avec « Récupérer l'historique » pour une activité ancienne).
        </p>
      ) : (
        <div className="space-y-5">
          {figures && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {keyFigures(d).map((f) => <Metric key={f.label} {...f} />)}
            </div>
          )}

          {bestTimes.length > 0 && (
            <Section title="Meilleurs temps dans la sortie">
              <div className="flex flex-wrap gap-2">
                {bestTimes.map((b) => (
                  <div key={b.distance_m} className="rounded-xl bg-slate-50 px-3 py-1.5 text-sm">
                    <span className="text-slate-500">{SPLIT_LABELS[b.distance_m] ?? `${fmt(b.distance_m / 1000, 1)} km`} </span>
                    <b className="text-slate-900">{b.distance_m === 1000 ? pace(b.secondes) : clock(b.secondes)}</b>
                    {b.distance_m > 1000 && <span className="text-xs text-slate-500"> · {pace((b.secondes / b.distance_m) * 1000, "/km")}</span>}
                  </div>
                ))}
              </div>
            </Section>
          )}

          {d.type_key && !d.type_key.includes("swim") && (d.tours === null || d.tours === undefined || d.tours >= 2) && (
            laps && <ActivityLaps activityId={activity.id} hideKilometres={kmShown} />
          )}

          {zones.length > 0 && (
            <Section title="Zones cardiaques">
              <ZoneBars zones={zones} labels={ZONE_LABELS} />
            </Section>
          )}

          {powerZones.length > 0 && (
            <Section title="Zones de puissance">
              <ZoneBars zones={powerZones} />
            </Section>
          )}

          {has(d.effort_percu, d.endurance_debut) || d.ressenti ? (
            <Section title="Ressenti">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Metric label="Effort perçu" value={d.effort_percu ? `${d.effort_percu}/10` : null} hint="noté sur la montre" />
                <Metric label="Ressenti" value={d.ressenti} />
                <Metric
                  label="Endurance"
                  value={d.endurance_debut !== null && d.endurance_debut !== undefined && d.endurance_fin !== null && d.endurance_fin !== undefined
                    ? `${fmt(d.endurance_debut)} → ${fmt(d.endurance_fin)} %` : null}
                  hint={d.endurance_min !== null && d.endurance_min !== undefined ? `au plus bas ${fmt(d.endurance_min)} %` : undefined}
                />
              </div>
            </Section>
          ) : null}

          {has(d.effet_aerobie, d.effet_anaerobie, d.charge) && (
            <Section title={`Effet d'entraînement${d.effet_libelle ? ` · ${d.effet_libelle}` : ""}`}>
              <div className="grid gap-3 sm:grid-cols-2">
                <EffectBar label="Aérobie" value={d.effet_aerobie} />
                <EffectBar label="Anaérobie" value={d.effet_anaerobie} />
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4 text-xs text-slate-600">
                {d.charge ? <span>Charge d'entraînement : <b>{fmt(d.charge)}</b></span> : null}
                {d.vo2max ? <span>VO2 max : <b>{d.vo2max}</b></span> : null}
                {has(d.minutes_moderees, d.minutes_intenses) && (
                  <span>Minutes d'intensité : <b>{fmt((d.minutes_moderees ?? 0) + 2 * (d.minutes_intenses ?? 0))}</b> (modérées + 2 × intenses)</span>
                )}
              </div>
            </Section>
          )}

          {has(d.cadence_course, d.foulee_m, d.pas, d.cadence_velo, d.puissance_moy_w, d.longueurs, d.swolf, d.contact_sol_ms, d.oscillation_cm, d.respiration_moy) && (
            <Section title="Technique">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Metric label="Cadence" value={d.cadence_course ? `${d.cadence_course} pas/min` : d.cadence_velo ? `${d.cadence_velo} tr/min` : null} />
                <Metric label="Foulée" value={d.foulee_m ? `${fmt(d.foulee_m, 2)} m` : null} />
                <Metric
                  label="Contact au sol"
                  value={d.contact_sol_ms ? `${fmt(d.contact_sol_ms)} ms` : null}
                  hint={d.equilibre_gauche ? `G ${fmt(d.equilibre_gauche, 1)} % / D ${fmt(100 - d.equilibre_gauche, 1)} %` : undefined}
                />
                <Metric label="Oscillation verticale" value={d.oscillation_cm ? `${fmt(d.oscillation_cm, 1)} cm` : null} />
                <Metric label="Ratio vertical" value={d.ratio_vertical ? `${fmt(d.ratio_vertical, 1)} %` : null} hint="plus bas = plus efficace" />
                <Metric label="Respiration" value={d.respiration_moy ? `${d.respiration_moy} /min` : null} hint={d.respiration_max ? `max ${d.respiration_max} /min` : undefined} />
                <Metric label="Pas" value={d.pas ? fmt(d.pas) : null} />
                <Metric label="Puissance" value={d.puissance_moy_w ? `${d.puissance_moy_w} W` : null} hint={d.puissance_norm_w ? `normalisée ${d.puissance_norm_w} W` : undefined} />
                <Metric label="Longueurs" value={d.longueurs ? `${d.longueurs}${d.piscine_m ? ` × ${d.piscine_m} m` : ""}` : null} />
                <Metric label="SWOLF" value={d.swolf || null} />
                <Metric label="Mouvements" value={d.mouvements ? fmt(d.mouvements) : null} />
              </div>
            </Section>
          )}

          {has(d.temperature_max, d.altitude_max_m, d.sueur_ml, d.tours) && (
            <Section title="Conditions">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Metric label="Température" value={d.temperature_max !== null && d.temperature_max !== undefined ? `${d.temperature_min ?? d.temperature_max}–${d.temperature_max} °C` : null} />
                <Metric label="Altitude" value={d.altitude_max_m ? `${fmt(d.altitude_min_m ?? 0)}–${fmt(d.altitude_max_m)} m` : null} />
                <Metric label="Sueur estimée" value={d.sueur_ml ? `${fmt(d.sueur_ml)} ml` : null} hint="à compenser en eau" />
                <Metric label="Tours" value={d.tours || null} />
              </div>
            </Section>
          )}

          {d.description && <p className="text-sm text-slate-600">{d.description}</p>}
        </div>
      )}
    </>
  );
}
