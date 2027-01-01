import { pace } from "./activity";
import { fmt } from "./nutrition";

/** Sorties dont le parcours n'a pas encore été demandé à Garmin : combien, et les premières à demander */
export interface MissingTracks { nombre: number; ids: number[] }

export interface SegmentFacts {
  id: number;
  nom: string;
  /** course, velo, marche, natation ; sinon le type Garmin */
  sport: string;
  sport_nom: string;
  distance_m: number;
  d_plus_m: number | null;
  /** Pente moyenne, en % */
  pente: number | null;
  /** Assez raide pour que la vitesse de montée ait un sens */
  montee: boolean;
}

export interface SegmentPassage {
  id: number;
  activity_id: number;
  date: string;
  nom: string;
  secondes: number;
  fc: number | null;
  watts: number | null;
  /** Premier et dernier point, dans les courbes de l'activité */
  de: number;
  a: number;
  rang: number;
}

export interface SegmentItem extends SegmentFacts {
  apercu: [number, number][];
  passages: number;
  meilleur: SegmentPassage | null;
  dernier: SegmentPassage | null;
}

export interface SegmentDetail extends SegmentFacts {
  /** [latitude, longitude, altitude] à pas régulier */
  ligne: [number, number, number | null][];
  /** Du plus ancien au plus récent */
  passages: SegmentPassage[];
  en_attente: number;
  sans_parcours: MissingTracks;
}

/** Un passage dans une activité ; `reference` : le meilleur de tous les autres */
export interface CrossedSegment extends SegmentFacts {
  passage: SegmentPassage;
  nombre: number;
  reference: SegmentPassage | null;
}

export const ON_FOOT = ["course", "marche"];

/** « 2,6 km · +310 m · 12 % » */
export function segmentFacts(s: SegmentFacts): string {
  return [
    s.distance_m < 1000 ? `${fmt(s.distance_m)} m` : `${fmt(s.distance_m / 1000, 2)} km`,
    s.d_plus_m && s.d_plus_m >= 5 && `+${fmt(s.d_plus_m)} m`,
    s.pente !== null && Math.abs(s.pente) >= 1 && `${s.pente < 0 ? "−" : ""}${fmt(Math.abs(s.pente), Math.abs(s.pente) < 10 ? 1 : 0)} %`,
  ].filter(Boolean).join(" · ");
}

/** Allure ou vitesse pour ce temps. */
export function segmentSpeed(s: SegmentFacts, seconds: number): string {
  if (ON_FOOT.includes(s.sport)) return `${pace((seconds / s.distance_m) * 1000)}/km`;
  if (s.sport === "natation") return `${pace((seconds / s.distance_m) * 100)}/100 m`;
  return `${fmt((s.distance_m / seconds) * 3.6, 1)} km/h`;
}

/** Mètres de dénivelé par heure, dans une vraie montée. */
export const climbSpeed = (s: SegmentFacts, seconds: number) => (s.montee && s.d_plus_m ? `${fmt((s.d_plus_m / seconds) * 3600)} m/h` : null);

/** « 12 s », « 1 min 05 » : écart de temps, sans signe. */
export function gapTime(seconds: number): string {
  const t = Math.round(Math.abs(seconds));
  if (t < 60) return `${t} s`;
  return t < 3600 ? `${Math.floor(t / 60)} min${t % 60 ? ` ${String(t % 60).padStart(2, "0")}` : ""}` : `${Math.floor(t / 3600)} h ${String(Math.round((t % 3600) / 60)).padStart(2, "0")}`;
}

export const ordinal = (n: number) => (n === 1 ? "1er" : `${n}e`);
