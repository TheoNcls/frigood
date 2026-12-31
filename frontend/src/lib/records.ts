import type { SportRecord } from "../api/types";
import { clock, duration } from "./activity";
import { fmt } from "./nutrition";

/** Valeur d'un record. `timed` : temps sur une distance (22:35) ; sinon une durée (2 h 10). */
export function recordValue(unite: SportRecord["unite"], v: number, timed: boolean): string {
  if (unite === "m") return `${fmt(v / 1000, 2)} km`;
  if (unite === "m+") return `+${fmt(v)} m`;
  return timed ? clock(v) : duration(v) ?? "0 s";
}
