import { useSyncExternalStore } from "react";

/** Colonnes de même longueur ; une mesure que la montre ne donne pas est absente. */
export interface TrackPoints {
  t?: (number | null)[];
  d?: (number | null)[];
  lat?: (number | null)[];
  lon?: (number | null)[];
  alt?: (number | null)[];
  fc?: (number | null)[];
  v?: (number | null)[];
  cad?: (number | null)[];
  w?: (number | null)[];
  temp?: (number | null)[];
  /** Calculées par le serveur : pente (%), et vitesse ajustée à la pente (m/s, course seulement). */
  pente?: (number | null)[];
  vap?: (number | null)[];
}

export interface Split {
  de: number;
  a: number;
  duree_s: number;
  fc: number | null;
  d_plus: number | null;
  d_moins: number | null;
  vap_s_km: number | null;
}

export interface Climb {
  de: number;
  a: number;
  d_plus: number;
  pente: number;
  duree_s: number;
  /** Mètres de dénivelé par heure */
  vam: number | null;
  vap_s_km: number | null;
  fc: number | null;
}

export interface Terrain {
  cle: string;
  duree_s: number;
  distance_m: number;
  allure_s_km: number | null;
  vap_s_km: number | null;
  fc: number | null;
}

/** Montées ; et, en course à pied, ce que la pente change. */
export interface Relief {
  montees: Climb[];
  montees_en_plus: number;
  /** Distance équivalente à plat, pour un mètre parcouru */
  rapport?: number | null;
  terrains?: Terrain[];
  marche_s?: number;
  marche_montee_s?: number;
  mouvement_s?: number;
  tenue?: { debut: { vap_s_km: number; fc: number }; fin: { vap_s_km: number; fc: number }; derive_pct: number } | null;
}

/** Du plus raide en descente au plus raide en montée. `from` : pente (%) où commence chaque terrain, comme sur le serveur. */
export const TERRAINS = [
  { key: "descente_raide", label: "Descente raide", range: "plus de 12 %", from: -Infinity, color: "#1757ac" },
  { key: "descente", label: "Descente", range: "3 à 12 %", from: -12, color: "#6aabf1" },
  { key: "plat", label: "Plat", range: "moins de 3 %", from: -3, color: "#a3a3a3" },
  { key: "montee", label: "Montée", range: "3 à 12 %", from: 3, color: "#f0898a" },
  { key: "montee_raide", label: "Montée raide", range: "plus de 12 %", from: 12, color: "#b52a2c" },
];

export interface TrackResponse {
  statut: "ok" | "a_recuperer" | "indisponible";
  points?: TrackPoints;
  /** `choix` : les mêmes, pour chaque longueur de tranche possible. */
  kilometres?: (SplitTable & { choix?: SplitTable[] }) | null;
  /** Portions retirées, dans l'activité entière ; et points (recollés) où le tracé s'interrompt. */
  coupes?: Run[];
  coupures?: number[];
  relief?: Relief | null;
}

export interface SplitTable {
  pas_m: number;
  tranches: Split[];
}

/** Premier et dernier point, compris. */
export type Run = [number, number];

/** Morceaux gardés quand on retire ces portions (rangées dans l'ordre). */
export function keptRuns(cuts: Run[], n: number): Run[] {
  const out: Run[] = [];
  let start = 0;
  for (const [a, b] of cuts) {
    out.push([start, a - 1]);
    start = b + 1;
  }
  out.push([start, n - 1]);
  return out.filter(([a, b]) => b > a);
}

/** Morceaux d'une activité déjà réduite. */
export const runsBetween = (breaks: number[], n: number): Run[] => [0, ...breaks].map((a, i) => [a, (breaks[i] ?? n) - 1]);

/** Position lue sur la carte ou sur une courbe, partagée sans redessiner toute la page à chaque mouvement. */
export interface Cursor {
  get: () => number | null;
  set: (index: number | null) => void;
  subscribe: (f: () => void) => () => void;
}

export function createCursor(): Cursor {
  let value: number | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (index) => {
      if (index === value) return;
      value = index;
      listeners.forEach((f) => f());
    },
    subscribe: (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
  };
}

export const useCursor = (cursor: Cursor) => useSyncExternalStore(cursor.subscribe, cursor.get);

/** Moyenne glissante sur `seconds` autour de chaque point : la vitesse GPS brute saute trop pour être lue. */
export function smooth(values: (number | null)[], t: (number | null)[] | undefined, seconds = 15): (number | null)[] {
  const time = values.map((_, i) => t?.[i] ?? i);
  let from = 0;
  let to = 0;
  let sum = 0;
  let n = 0;
  return values.map((v, i) => {
    while (to < values.length && time[to] <= time[i] + seconds) {
      const x = values[to++];
      if (x !== null) { sum += x; n++; }
    }
    while (from < i && time[from] < time[i] - seconds) {
      const x = values[from++];
      if (x !== null) { sum -= x; n--; }
    }
    return v === null || !n ? null : sum / n;
  });
}

export function quantile(values: (number | null)[], q: number): number {
  const sorted = values.filter((v): v is number => v !== null).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))] : 0;
}

/** Point le plus proche d'une valeur dans une colonne croissante. */
export function nearestIndex(xs: number[], x: number): number {
  let a = 0;
  let b = xs.length - 1;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (xs[m] < x) a = m;
    else b = m;
  }
  return x - xs[a] <= xs[b] - x ? a : b;
}

/** Colonne sans trou ni retour en arrière, pour servir d'axe horizontal. */
export function axis(values: (number | null)[] | undefined): number[] | null {
  if (!values || values.length < 2) return null;
  let last = 0;
  const out = values.map((v) => (last = Math.max(last, v ?? last)));
  return out[out.length - 1] > 0 ? out : null;
}

const ZOOM_POINTS = 12;

/** Partie d'un axe entre deux valeurs : ses points, et ses bornes exactes. `span` : largeur minimale. null : tout l'axe. */
export function zoomTo(xs: number[], from: number, to: number, span: number): { part: Run; low: number; high: number } | null {
  const total = xs[xs.length - 1];
  const size = Math.max(to - from, Math.min(span, total));
  if (size >= total * 0.98) return null;
  // Au bord, la partie glisse sans rétrécir
  const low = Math.min(Math.max(0, (from + to - size) / 2), total - size);
  let a = nearestIndex(xs, low);
  let b = nearestIndex(xs, low + size);
  while (b - a < ZOOM_POINTS && (a > 0 || b < xs.length - 1)) { a = Math.max(0, a - 1); b = Math.min(xs.length - 1, b + 1); }
  return a === 0 && b === xs.length - 1 ? null : { part: [a, b], low, high: low + size };
}

// Vitesse impossible à tenir dans ces sports. Les autres (ski, bateau…) ne sont pas vérifiés
const TOO_FAST: [number, string[]][] = [
  [75, ["cycling", "biking", "ride", "bike"]],
  [25, ["running", "walking", "hiking", "trail", "track", "tennis", "padel", "badminton", "soccer", "basketball", "golf", "strength", "climb", "boulder", "cardio", "yoga"]],
];

/** Partie sans doute faite en voiture (montre pas arrêtée) : la plus longue, ou rien. Les feux rouges ne la coupent pas. */
export function vehicle(points: TrackPoints, typeKey: string): Run | null {
  const limit = ((typeKey.includes("motor") ? undefined : TOO_FAST.find(([, keys]) => keys.some((k) => typeKey.includes(k)))?.[0]) ?? Infinity) / 3.6;
  const t = axis(points.t);
  if (!t || !points.v || limit === Infinity) return null;
  const v = smooth(points.v, points.t, 20);
  const last = v.length - 1;
  let best: Run | null = null;
  let bestFast = 90;   // au moins une minute et demie au-dessus
  let from = -1;
  let to = -1;
  let fast = 0;
  const close = () => {
    if (from >= 0 && fast > bestFast) { best = [from, to]; bestFast = fast; }
    fast = 0;
    from = -1;
  };
  v.forEach((x, i) => {
    if (x === null || x <= limit) return;
    if (from >= 0 && t[i] - t[to] > 300) close();
    if (from < 0) from = i;
    fast += i ? t[i] - t[i - 1] : 0;
    to = i;
  });
  close();
  if (!best) return null;
  // Jusqu'au démarrage et à l'arrêt de la voiture ; jusqu'au bout s'il ne reste que quelques minutes
  let [a, b]: Run = best;
  const moving = (i: number) => (v[i] ?? 0) > limit * 0.6;
  const [startAt, endAt] = [t[a], t[b]];
  while (a > 0 && moving(a - 1) && startAt - t[a - 1] < 120) a--;
  while (b < last && moving(b + 1) && t[b + 1] - endAt < 120) b++;
  if (t[last] - t[b] < 300) b = last;
  if (t[a] - t[0] < 120) a = 0;
  return a === 0 && b === last ? null : [a, b];
}
