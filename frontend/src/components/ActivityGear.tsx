import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { GEAR_ICONS, useGear, type ActivityGearChoice } from "../lib/gear";
import { fmt } from "../lib/nutrition";
import { useToast } from "./Toast";

/** Chaussures ou vélo comptés pour cette sortie : un appui pour corriger. Rien tant qu'aucun matériel n'est suivi. */
export function ActivityGear({ activityId }: { activityId: number }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const queryKey = ["materiel", "sortie", activityId];
  const choices = useQuery({ queryKey, queryFn: () => api<ActivityGearChoice[]>(`/activities/${activityId}/materiel`) });
  const choose = useMutation({
    mutationFn: (g: ActivityGearChoice) => api<ActivityGearChoice[]>(`/activities/${activityId}/materiel`, { method: "PUT", body: { gear_id: g.id, utilise: !g.utilise } }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["materiel"] });
      queryClient.setQueryData(queryKey, r);
    },
    onError: (e) => toast(e.message, "error"),
  });
  if (!choices.data?.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="Matériel de cette sortie">
      <Link to="/activites/materiel" className="text-slate-500 hover:underline">Matériel</Link>
      {choices.data.map((g) => (
        <button key={g.id} type="button" aria-pressed={g.utilise} disabled={choose.isPending} onClick={() => choose.mutate(g)}
          className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 font-medium transition ${g.utilise ? "border-brand-600 bg-brand-50 text-brand-700" : "border-slate-300 bg-white text-slate-500 hover:bg-slate-50"}`}>
          {g.utilise && <Check className="h-3.5 w-3.5" />}{GEAR_ICONS[g.genre]} {g.nom}
        </button>
      ))}
    </div>
  );
}

/** Ce qui arrive à sa limite, en haut de l'onglet Activité. */
export function GearAlerts() {
  const gear = useGear();
  const due = (gear.data?.objets ?? []).filter((g) => g.etat === "a_changer" || g.etat === "bientot").sort((a, b) => b.km / b.limite_km! - a.km / a.limite_km!);
  if (!due.length) return null;
  return (
    <Link to="/activites/materiel" className="flex items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 hover:bg-amber-100">
      <span>
        {due.slice(0, 2).map((g) => (
          <span key={g.id} className="block">{GEAR_ICONS[g.genre]} <b className="font-semibold">{g.nom}</b> : {fmt(g.km)} km{g.etat === "a_changer" ? `, limite de ${fmt(g.limite_km!)} km passée` : ` sur ${fmt(g.limite_km!)}`}</span>
        ))}
        {due.length > 2 && <span className="block">et {due.length - 2} autre{due.length > 3 ? "s" : ""}</span>}
      </span>
      <ChevronRight className="h-4 w-4 shrink-0" />
    </Link>
  );
}
