import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Map as MapIcon } from "lucide-react";
import { api } from "../api/client";
import { useCurrentUser } from "../auth/AuthContext";
import type { MissingTracks } from "../lib/segments";
import { errorText } from "./ActivityLaps";
import { useToast } from "./Toast";

const ROUNDS = 5;   // par appui : 50 sorties au plus, pour que Garmin ne bloque pas

/** Sorties dont le parcours n'est pas encore là : les demander à Garmin, par petits lots, tant que la page reste ouverte. */
export default function FetchTracks({ missing, why }: { missing: MissingTracks; why: string }) {
  const user = useCurrentUser();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [done, setDone] = useState<number | null>(null);   // en cours : combien de récupérés
  const stop = useRef(false);
  const latest = useRef(missing);
  latest.current = missing;
  useEffect(() => () => { stop.current = true; }, []);
  const total = useRef(0);

  async function run() {
    stop.current = false;
    total.current = Math.min(missing.nombre, ROUNDS * 10);
    let got = 0;
    setDone(0);
    try {
      for (let round = 0; round < ROUNDS && !stop.current && latest.current.ids.length; round++) {
        const r = await api<{ recuperes: number; restants: number }>(`/users/${user.id}/activities/tracks`, { method: "POST", body: { ids: latest.current.ids } });
        got += r.recuperes;
        if (stop.current && !r.recuperes) break;
        setDone(got);
        // La page relit la liste : les prochaines sorties à demander arrivent avec elle
        await queryClient.invalidateQueries({ queryKey: ["activities"] });
        if (!r.recuperes) break;
        await new Promise((ok) => window.setTimeout(ok, 50));
      }
      toast(got ? `${got} parcours récupéré${got > 1 ? "s" : ""}` : "Garmin n'a pas renvoyé ces parcours : réessaie plus tard", got ? undefined : "error");
    } catch (e) {
      toast(errorText(e as Error), "error");
    }
    setDone(null);
  }

  if (!missing.nombre && done === null) return null;
  const n = Math.min(missing.nombre, ROUNDS * 10);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-600">
      <span className="min-w-0 flex-1 basis-60">
        {done === null ? <>{missing.nombre} sortie{missing.nombre > 1 ? "s n'ont" : " n'a"} pas encore {missing.nombre > 1 ? "leur" : "son"} parcours ici : {why}</>
          : <>Récupération des parcours : {done} sur {total.current}. Garde cette page ouverte.</>}
      </span>
      {user.garmin_connected && (done === null ? (
        <button type="button" className="btn-secondary px-3 py-1.5" onClick={run}><MapIcon className="h-4 w-4" /> {n > 1 ? `En récupérer ${n}` : "Le récupérer"}</button>
      ) : (
        <button type="button" className="btn-secondary px-3 py-1.5" onClick={() => { stop.current = true; }}>Arrêter</button>
      ))}
    </div>
  );
}
