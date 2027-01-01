import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { useCurrentUser } from "../auth/AuthContext";

export type GearKind = "chaussures" | "velo" | "piece" | "autre";

export interface Gear {
  id: number;
  nom: string;
  genre: GearKind;
  /** Pièce : le vélo où elle est montée */
  parent_id: number | null;
  debut: string;
  /** Rangé : dernier jour d'utilisation */
  fin: string | null;
  km_depart: number;
  limite_km: number | null;
  sports: number[];
  km: number;
  sorties: number;
  duree_min: number;
  denivele_m: number;
  derniere: string | null;
  km_semaine: number;
  etat: "ok" | "bientot" | "a_changer" | null;
  /** Avant la limite, au rythme des 8 dernières semaines */
  jours_restants: number | null;
}

export interface GearSport { id: number; nom: string; nombre: number; pour: "chaussures" | "velo" | null }
export interface ActivityGearChoice { id: number; nom: string; genre: GearKind; utilise: boolean }

export const GEAR_ICONS: Record<GearKind, string> = { chaussures: "👟", velo: "🚴", piece: "🔧", autre: "🎒" };

export function useGear() {
  const user = useCurrentUser();
  return useQuery({ queryKey: ["materiel", user.id], queryFn: () => api<{ objets: Gear[]; sports: GearSport[] }>(`/users/${user.id}/materiel`) });
}
