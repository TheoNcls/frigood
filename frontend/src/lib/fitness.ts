import { addDays, daysBetween } from "./dates";

export interface FitnessPoint { date: string; forme: number; fatigue: number }
export interface FitnessData {
  points: FitnessPoint[];
  /** Pas encore assez de semaines : le jour où ce sera prêt */
  pret_le?: string;
  maintenant?: FitnessPoint;
  /** Forme il y a 4 semaines */
  avant?: number | null;
  meilleure?: FitnessPoint;
  /** Charge moyenne par jour, sur 4 semaines */
  habitude?: number;
  /** Fin du plan du coach */
  objectif?: string;
}

// Mêmes durées que le serveur (app/wellness.py)
const SLOW = 1 - Math.exp(-1 / 42);
const FAST = 1 - Math.exp(-1 / 7);
export const TAPER_DAYS = 14;

/**
 * Forme et fatigue jour après jour jusqu'à la veille de l'objectif, en gardant la charge habituelle.
 * `taper` : sauf les deux dernières semaines, de plus en plus légères, moitié moins en tout.
 */
export function project(now: FitnessPoint, usual: number, goal: string, taper: boolean): FitnessPoint[] {
  const days = daysBetween(now.date, goal) - 1;
  let { forme, fatigue } = now;
  const out: FitnessPoint[] = [];
  for (let i = 1; i <= days; i++) {
    const left = days - i;   // jours restants après celui-ci
    const load = usual * (taper && left < TAPER_DAYS ? 0.25 + (0.5 * left) / (TAPER_DAYS - 1) : 1);
    forme += (load - forme) * SLOW;
    fatigue += (load - fatigue) * FAST;
    out.push({ date: addDays(now.date, i), forme, fatigue });
  }
  return out;
}

export interface Freshness { label: string; text: string; tone: string }

/** Fraîcheur, en part de la forme : les mêmes points ne veulent pas dire la même chose pour tout le monde. */
export function freshness({ forme, fatigue }: { forme: number; fatigue: number }): Freshness {
  const share = forme > 0 ? (forme - fatigue) / forme : 0;
  if (share > 0.25) return { label: "Très frais", text: "Parfait le jour d'une course. Si ça dure plusieurs semaines, ta forme baisse.", tone: "bg-sky-100 text-sky-800" };
  if (share > 0.05) return { label: "Frais", text: "Bon moment pour une course, un test ou une grosse sortie.", tone: "bg-emerald-100 text-emerald-800" };
  if (share >= -0.1) return { label: "En équilibre", text: "Tu t'entraînes comme d'habitude : ta forme se maintient.", tone: "bg-slate-100 text-slate-700" };
  if (share >= -0.3) return { label: "En construction", text: "Tu en fais plus que d'habitude : c'est comme ça que la forme monte, si tu dors et manges bien.", tone: "bg-amber-100 text-amber-800" };
  return { label: "Grosse fatigue", text: "Beaucoup plus que d'habitude : garde quelques jours légers.", tone: "bg-red-100 text-red-800" };
}
