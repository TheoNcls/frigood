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
}

export interface Split {
  de: number;
  a: number;
  duree_s: number;
  fc: number | null;
  d_plus: number | null;
}

export interface TrackResponse {
  statut: "ok" | "a_recuperer" | "indisponible";
  points?: TrackPoints;
  kilometres?: { pas_m: number; tranches: Split[] } | null;
}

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
