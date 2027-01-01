import { useSearchParams } from "react-router-dom";

export const ENDURANCE = "endurance";
export const ALL = "tout";

/** Sports et année choisis, gardés dans l'adresse (donc retrouvés en revenant d'une sortie). Rien : les sports d'endurance. */
export function useSportFilter() {
  const [params, setParams] = useSearchParams();
  const asked = params.get("sport") ?? "";
  const picked = asked === ALL ? [] : asked.split(",").map(Number).filter((n) => n > 0);
  const mode = picked.length ? "choix" : asked === ALL ? ALL : ENDURANCE;
  const year = Number(params.get("annee")) || undefined;
  const choose = (sport: string, annee?: number) =>
    setParams({ ...(sport ? { sport } : {}), ...(annee ? { annee: String(annee) } : {}) }, { replace: true });
  return {
    asked, picked, mode, year, choose,
    /** Ce que le serveur attend */
    sports: mode === "choix" ? picked.join(",") : mode === ALL ? undefined : ENDURANCE,
    toggle: (id: number) => choose((picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id]).join(","), year),
  };
}
