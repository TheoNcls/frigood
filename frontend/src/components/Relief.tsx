import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { TrendingUp } from "lucide-react";
import { clock, duration, pace } from "../lib/activity";
import { fmt } from "../lib/nutrition";
import { TERRAINS, type Climb, type Relief, type Terrain } from "../lib/track";
import type { LapsResponse } from "./ActivityLaps";
import { Card } from "./ui";

const km = (m: number) => fmt(m / 1000, 1);

/** Montées de la sortie, avec la vitesse ascensionnelle. Une montée touchée se voit sur la carte et sur les courbes. */
export function Climbs({ relief, picked, onPick, action }: { relief: Relief; picked: number | null; onPick: (i: number | null) => void; action?: ReactNode }) {
  const climbs = relief.montees;
  if (!climbs.length) return null;
  const best = climbs.length > 1 ? climbs.reduce((a, b) => ((b.vam ?? 0) > (a.vam ?? 0) ? b : a)) : null;
  const facts = (c: Climb) => [clock(c.duree_s), c.vap_s_km && `VAP ${pace(c.vap_s_km)}/km`, c.fc && `${c.fc} bpm`].filter(Boolean).join(" · ");
  return (
    <Card title={climbs.length > 1 ? `${climbs.length} montées` : "La montée"}>
      <ul className="-mx-2 divide-y divide-slate-100">
        {climbs.map((c, i) => (
          <li key={c.de}>
            <button type="button" aria-pressed={picked === i} onClick={() => onPick(picked === i ? null : i)}
              className={`flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm tabular-nums ${picked === i ? "bg-slate-100" : "hover:bg-slate-50"}`}>
              <span className="flex w-20 shrink-0 items-center gap-1 whitespace-nowrap font-semibold text-slate-900"><TrendingUp className="h-4 w-4 shrink-0 text-slate-400" />+{fmt(c.d_plus)} m</span>
              <span className="min-w-0 flex-1">
                <span className="block text-slate-700">km {km(c.de)} à {km(c.a)} · {fmt(c.pente, c.pente < 10 ? 1 : 0)} %</span>
                <span className="block text-xs text-slate-500">{facts(c)}</span>
              </span>
              {c.vam && (
                <span className="shrink-0 text-right">
                  <span className={`block text-slate-900 ${c === best ? "font-bold" : ""}`}>{fmt(c.vam)} m/h</span>
                  {c === best && <span className="block text-xs text-slate-500">la plus rapide</span>}
                </span>
              )}
            </button>
            {picked === i && action && <div className="px-2 pb-2">{action}</div>}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-slate-500">
        {relief.montees_en_plus > 0 && `Les ${climbs.length} plus grosses, sur ${climbs.length + relief.montees_en_plus}. `}
        m/h : mètres de dénivelé gagnés par heure (VAM). Touche une montée pour la voir sur la carte et sur les courbes.
      </p>
    </Card>
  );
}

const sum = (rows: Terrain[], f: (t: Terrain) => number) => rows.reduce((s, t) => s + f(t), 0);
/** VAP de plusieurs terrains ensemble. */
const together = (rows: Terrain[]) => {
  const worth = sum(rows, (t) => (t.vap_s_km ? t.duree_s / t.vap_s_km : 0));
  return worth && sum(rows, (t) => t.duree_s) >= 180 ? sum(rows, (t) => t.duree_s) / worth : null;
};

/** Course seulement : allure et VAP selon la pente, et part de marche. */
export function ByTerrain({ relief }: { relief: Relief }) {
  const rows = relief.terrains ?? [];
  if (rows.length < 2) return null;
  const total = sum(rows, (t) => t.duree_s);
  const up = together(rows.filter((t) => t.cle.startsWith("montee")));
  const down = together(rows.filter((t) => t.cle.startsWith("descente")));
  const walked = relief.marche_s ?? 0;
  const hasFc = rows.some((t) => t.fc);
  return (
    <Card title="Ton allure selon la pente">
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-slate-500">
          <tr>
            <th className="py-1 font-medium">Terrain</th>
            <th className="w-12 py-1 text-right font-medium">Temps</th>
            <th className="w-[3.75rem] py-1 text-right font-medium">Allure</th>
            <th className="w-[3.75rem] py-1 text-right font-medium">VAP</th>
            {hasFc && <th className="w-9 py-1 text-right font-medium">FC</th>}
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {TERRAINS.map((kind) => ({ kind, t: rows.find((r) => r.cle === kind.key) })).reverse().map(({ kind, t }) => t && (
            <tr key={kind.key}>
              <td className="whitespace-nowrap py-1.5 pr-1">
                <span className="flex items-center gap-2 text-slate-900"><span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: kind.color }} />{kind.label}</span>
                <span className="block pl-[1.125rem] text-xs text-slate-500">{kind.range}</span>
              </td>
              <td className="py-1.5 text-right text-slate-600">{fmt((t.duree_s / total) * 100)} %</td>
              <td className="py-1.5 text-right text-slate-600">{pace(t.allure_s_km)}</td>
              <td className="py-1.5 text-right font-semibold text-slate-900">{pace(t.vap_s_km)}</td>
              {hasFc && <td className="py-1.5 text-right text-slate-600">{t.fc ?? ""}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 space-y-1 text-sm text-slate-700">
        {up && down && Math.abs(up / down - 1) >= 0.05 && (
          <p>{up < down ? "Tu as poussé plus fort en montée qu'en descente" : "Tu as poussé plus fort en descente qu'en montée"} : VAP {pace(up)} en montée, {pace(down)} en descente.</p>
        )}
        {walked >= 60 && (
          <p>
            Marche : {duration(walked)}, soit {fmt((walked / (relief.mouvement_s || walked)) * 100)} % du temps
            {(relief.marche_montee_s ?? 0) >= walked * 0.6 ? ", surtout en montée" : ""} <span className="text-slate-500">(d'après la cadence)</span>.
          </p>
        )}
      </div>
      <details className="mt-2 text-xs text-slate-500">
        <summary className="cursor-pointer font-medium text-slate-600">C'est quoi la VAP ?</summary>
        <p className="mt-1">
          La vitesse ajustée à la pente : l'allure que tu aurais tenue sur du plat avec le même effort. En montée, elle est plus rapide que ton allure ; en descente douce, plus lente ;
          en descente très raide, de nouveau plus rapide, parce qu'il faut freiner. Le calcul suit les valeurs de Strava : il peut s'écarter un peu de celui de Garmin.
          Les cailloux, la boue ou les marches ne sont pas comptés.
        </p>
      </details>
    </Card>
  );
}

/** Course de 45 min ou plus : la VAP par battement de cœur, entre les deux moitiés. */
export function Hold({ activityId, relief }: { activityId: number; relief: Relief }) {
  // Lu dans ce que la page a déjà chargé : sur du fractionné, comparer les deux moitiés n'aurait pas de sens
  const laps = useQuery<LapsResponse>({ queryKey: ["activity_laps", activityId], enabled: false });
  const hold = relief.tenue;
  if (!hold || laps.data?.tours.some((t) => t.type === "recuperation")) return null;
  const drift = hold.derive_pct;
  const verdict = drift >= 10 ? "Grosse baisse en deuxième moitié : départ trop rapide, chaleur, ou pas assez bu et mangé."
    : drift >= 5 ? "Ton cœur a dû travailler plus pour la même allure : normal sur une sortie longue ou par temps chaud."
      : drift > -3 ? "Effort bien tenu : ton cœur n'a presque pas dérivé." : "Mieux à la fin qu'au début.";
  return (
    <Card title="Tenue de l'effort">
      <dl className="grid grid-cols-3 gap-3 tabular-nums">
        {([["1re moitié", hold.debut], ["2e moitié", hold.fin]] as const).map(([label, h]) => (
          <div key={label}>
            <dt className="text-xs text-slate-500">{label}</dt>
            <dd className="font-semibold text-slate-900">{pace(h.vap_s_km)}/km</dd>
            <dd className="text-xs text-slate-600">{h.fc} bpm</dd>
          </div>
        ))}
        <div>
          <dt className="text-xs text-slate-500">Dérive du cœur</dt>
          <dd className="font-semibold text-slate-900">{drift > 0 ? "+" : ""}{fmt(drift, 1)} %</dd>
        </div>
      </dl>
      <p className="mt-2 text-sm text-slate-700">{verdict}</p>
      <p className="mt-1 text-xs text-slate-500">VAP et fréquence cardiaque, sans les 10 premières minutes ni les arrêts. Sous 5 %, l'endurance est bonne. À lire sur une sortie à effort régulier.</p>
    </Card>
  );
}
