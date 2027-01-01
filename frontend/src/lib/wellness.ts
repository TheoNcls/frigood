import { pace } from "./activity";
import type { FitnessData } from "./fitness";
import { fmt } from "./nutrition";

/** Mesures suivies : mêmes clés que le serveur (app/wellness.py). */
export type MeasureKey = "sport" | "allure" | "vo2max" | "repos" | "vfc" | "sommeil" | "score" | "coucher" | "stress" | "batterie" | "pas" | "poids" | "kcal" | "proteines" | "poids_semaine";
export type Theme = "sport" | "sommeil" | "coeur" | "repas";

export interface CurvePoint { date: string; valeur: number; jours: number; en_cours?: boolean }
export interface Curve {
  cle: MeasureKey;
  points: CurvePoint[];
  /** Moyenne des 4 dernières semaines, des 12 d'avant, et des mêmes 4 semaines il y a un an */
  maintenant: number | null;
  avant: number | null;
  an_dernier: number | null;
  tendance: "mieux" | "moins_bien" | "change" | "stable" | null;
}

export interface LinkGroup { n: number; valeur: number; /** Moitié des jours entre ces deux valeurs */ bas: number; haut: number }
export interface LinkMeasure {
  cle: MeasureKey;
  assez: true;
  a: LinkGroup;
  b: LinkGroup;
  ecart: number;
  force: "net" | "leger" | "rien";
  /** 1 : favorable, -1 : défavorable, 0 : ni l'un ni l'autre */
  sens: -1 | 0 | 1;
}
interface TooFew { cle: MeasureKey; assez: false; a: number; b: number }
export interface HealthLink {
  cle: string;
  theme: Theme;
  question: string;
  groupes: [string, string] | null;
  mesures: (LinkMeasure | TooFew)[];
  minimum: number;
  semaines?: boolean;
}

export interface WellnessData {
  depuis: string;
  par_mois: boolean;
  fc_allure: number | null;
  objectifs: { kcal?: number | null; proteines?: number | null };
  courbes: Curve[];
  charge: { points: { date: string; semaine: number; habitude: number }[] } | null;
  forme: FitnessData | null;
  semaine_type: { cle: MeasureKey; jours: number[] }[];
  liens: HealthLink[];
  manque: HealthLink[];
}

export const enough = (m: LinkMeasure | TooFew): m is LinkMeasure => m.assez;

// Espaces insécables : « 7 h 30 » ne se coupe ni dans une phrase ni sur un axe
const minutes = (m: number) => {
  const t = Math.round(m);
  return t < 60 ? `${t}\u00a0min` : `${Math.floor(t / 60)}\u00a0h${t % 60 ? `\u00a0${String(t % 60).padStart(2, "0")}` : ""}`;
};
/** Minutes après 18 h -> heure */
const clock = (after: number) => {
  const t = (Math.round(after) + 18 * 60) % 1440;
  return `${Math.floor(t / 60)}\u00a0h${t % 60 ? `\u00a0${String(t % 60).padStart(2, "0")}` : ""}`;
};
const points = (v: number) => `${fmt(v)} point${Math.round(v) > 1 ? "s" : ""}`;

interface Measure {
  titre: string;
  /** Valeur écrite */
  value: (v: number) => string;
  /** Écart, toujours positif */
  gap: (v: number) => string;
  /** Dans une phrase : « ton cœur au repos est 2 bpm plus haut » */
  subject: string;
  more: string;
  less: string;
}
const more = { more: "de plus", less: "de moins" };

export const MEASURES: Record<MeasureKey, Measure> = {
  sport: { titre: "Temps de sport par semaine", value: minutes, gap: minutes, subject: "tu fais", ...more },
  allure: { titre: "Allure à même cœur", value: (v) => `${pace(v)}\u00a0/km`, gap: (v) => `${fmt(v)} s/km`, subject: "tu cours", more: "moins vite", less: "plus vite" },
  vo2max: { titre: "VO2max", value: (v) => fmt(v, 1), gap: (v) => fmt(v, 1), subject: "ta VO2max est", more: "plus haute", less: "plus basse" },
  repos: { titre: "Cœur au repos", value: (v) => `${fmt(v, 1)} bpm`, gap: (v) => `${fmt(v, 1)} bpm`, subject: "ton cœur au repos est", more: "plus haut", less: "plus bas" },
  vfc: { titre: "Variabilité du cœur (VFC)", value: (v) => `${fmt(v)} ms`, gap: (v) => `${fmt(v)} ms`, subject: "ta variabilité du cœur est", more: "plus haute", less: "plus basse" },
  sommeil: { titre: "Durée de sommeil", value: (v) => minutes(v * 60), gap: (v) => minutes(v * 60), subject: "tu dors", ...more },
  score: { titre: "Score de sommeil", value: (v) => `${fmt(v)}/100`, gap: points, subject: "ton score de sommeil est", more: "plus haut", less: "plus bas" },
  coucher: { titre: "Heure du coucher", value: clock, gap: minutes, subject: "tu te couches", more: "plus tard", less: "plus tôt" },
  stress: { titre: "Stress de la journée", value: (v) => `${fmt(v)}/100`, gap: points, subject: "ton stress est", more: "plus haut", less: "plus bas" },
  batterie: { titre: "Body Battery", value: (v) => `${fmt(v)}/100`, gap: points, subject: "ta Body Battery monte", more: "plus haut", less: "moins haut" },
  pas: { titre: "Pas par jour", value: (v) => fmt(v), gap: (v) => `${fmt(v)} pas`, subject: "tu fais", ...more },
  poids: { titre: "Poids", value: (v) => `${fmt(v, 1)} kg`, gap: (v) => `${fmt(v, 1)} kg`, subject: "tu pèses", ...more },
  kcal: { titre: "Calories par jour", value: (v) => `${fmt(v)} kcal`, gap: (v) => `${fmt(v)} kcal`, subject: "tu manges", ...more },
  proteines: { titre: "Protéines par jour", value: (v) => `${fmt(v)} g`, gap: (v) => `${fmt(v)} g de protéines`, subject: "tu manges", ...more },
  poids_semaine: { titre: "Poids, d'une semaine à la suivante", value: (v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmt(Math.abs(v), 2)} kg`, gap: (v) => `${fmt(v, 2)} kg`, subject: "ton poids évolue de", ...more },
};

/** « ton cœur au repos est 2,6 bpm plus haut » */
export function gapText(key: MeasureKey, gap: number, { subject = true } = {}): string {
  const m = MEASURES[key];
  return `${subject ? `${m.subject} ` : ""}${m.gap(Math.abs(gap))} ${gap > 0 ? m.more : m.less}`;
}

/** Ce que mesure chaque courbe, et comment la lire. Repères généraux, sans avis médical. */
export const ABOUT: Record<string, string> = {
  sport: "Tous les sports comptent. La régularité d'une semaine à l'autre fait plus progresser qu'une grosse semaine isolée.",
  charge: "Le temps de sport multiplié par l'effort du cœur : une heure dure pèse plus qu'une heure tranquille. Quand ta semaine passe bien au-dessus de ton habitude, garde des jours plus légers. C'est un repère : aucun calcul de ce genre ne prédit une blessure.",
  allure: "Tes courses ramenées au même effort du cœur. Plus vite avec le même cœur : ta forme monte. La chaleur, la fatigue ou un sol difficile la font baisser.",
  vo2max: "L'oxygène que ton corps peut utiliser à l'effort, estimé par ta montre. Elle bouge lentement : regarde-la sur plusieurs mois.",
  repos: "Tes battements par minute au calme. Il baisse souvent quand l'endurance progresse. Il peut monter quelques jours avec la fatigue, la chaleur, l'alcool ou un début de maladie.",
  vfc: "De petites différences de temps entre deux battements, mesurées la nuit. Chacun a son niveau : compare-toi à toi-même. Une baisse de plusieurs jours peut venir de la fatigue.",
  sommeil: "Les sociétés savantes du sommeil conseillent au moins 7 h par nuit aux adultes (trait gris). Les besoins varient d'une personne à l'autre.",
  score: "La note de ta montre : durée, sommeil profond, réveils. Regarde la tendance plutôt qu'une nuit.",
  coucher: "L'heure où tu t'endors. Des horaires réguliers aident à bien dormir.",
  stress: "Estimé par ta montre d'après le cœur. Une grosse séance, un repas lourd ou la fatigue le font monter, pas seulement les soucis.",
  pas: "Bouger tout au long de la journée compte aussi, en plus des séances.",
  poids: "D'un jour à l'autre, il varie surtout avec l'eau : seule la tendance compte.",
  kcal: "Seulement les jours où tu as noté ton déjeuner et ton dîner.",
  proteines: "Seulement les jours où tu as noté ton déjeuner et ton dîner.",
};

/** Début de phrase de chaque lien, et comment la comparaison est faite. */
export const LINK_TEXT: Record<string, { start: string; how: string }> = {
  sommeil_allure: { start: "Après une longue nuit,", how: "Allure ramenée au même effort du cœur, comparée à tes courses des semaines autour : tes progrès ne faussent pas le résultat." },
  nuit_journee: { start: "Après une longue nuit,", how: "Mesures du jour qui suit la nuit." },
  coucher: { start: "Quand tu te couches tôt,", how: "Mesures de la nuit même. Une soirée tardive vient souvent avec autre chose (sortie, repas, écrans) : l'heure n'explique pas tout." },
  sport_sommeil: { start: "La nuit après du sport,", how: "Nuit qui suit la journée." },
  soir: { start: "Après une séance finie tard,", how: "Nuit qui suit la séance." },
  charge: { start: "Le lendemain d'une grosse séance,", how: "Grosse séance : le tiers de tes jours de sport les plus durs (temps et effort du cœur). Un cœur un peu plus haut le lendemain est normal ; il redescend en récupérant." },
  semaine: { start: "Dans une grosse semaine,", how: "Semaines entières comparées à celles d'à côté." },
  diner: { start: "Après un gros dîner,", how: "Nuit qui suit le dîner noté." },
  glucides_allure: { start: "Le lendemain d'une journée riche en glucides,", how: "Journées entièrement notées, la veille d'une course. Allure ramenée au même effort du cœur." },
  sport_repas: { start: "Les jours de sport,", how: "Journées où le déjeuner et le dîner sont notés." },
  repas_poids: { start: "Les semaines où tu manges plus,", how: "Différence entre ton poids moyen de la semaine et celui de la suivante." },
};

export const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** Ce que dit un lien, en une phrase. */
export function linkSentence(link: HealthLink, measures: LinkMeasure[]): string {
  const { start } = LINK_TEXT[link.cle] ?? { start: "" };
  const seen = measures.filter((m) => m.force !== "rien");
  if (!seen.length) return "Pas de différence visible entre ces deux groupes.";
  const parts = seen.map((m, i) => (m.cle === "poids_semaine"
    ? `ton poids évolue de ${MEASURES.poids_semaine.value(m.a.valeur)}, contre ${MEASURES.poids_semaine.value(m.b.valeur)} les autres`
    // « tu manges 400 kcal de plus et 18 g de protéines de plus » : le même début ne se répète pas
    : gapText(m.cle, m.ecart, { subject: !i || MEASURES[seen[i - 1].cle].subject !== MEASURES[m.cle].subject })));
  return `${start} ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} et ${parts[parts.length - 1]}` : parts[0]}.`;
}

/** Repères ronds, 6 au plus. Les durées vont de 15 en 15 min plutôt que de 20 en 20. */
export function niceTicks(values: number[], steps?: number[]): number[] {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = Math.max(high - low, 1e-6);
  const unit = 10 ** Math.floor(Math.log10(span / 5));
  const step = steps?.find((s) => span / s <= 5) ?? [1, 2, 5, 10].map((k) => k * unit).find((s) => span / s <= 5)!;
  const first = Math.floor(low / step);
  const last = Math.ceil(high / step);
  return Array.from({ length: Math.max(2, last - first + 1) }, (_, i) => Number(((first + i) * step).toFixed(6)));
}
