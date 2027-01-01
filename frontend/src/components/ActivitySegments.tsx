import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Flag, Trophy } from "lucide-react";
import { api } from "../api/client";
import { clock } from "../lib/activity";
import { formatFull } from "../lib/dates";
import { climbSpeed, gapTime, ordinal, segmentFacts, segmentSpeed, type CrossedSegment } from "../lib/segments";
import type { Run } from "../lib/track";
import Modal from "./Modal";
import { Card, ErrorMessage } from "./ui";

export interface ActivitySegmentsData { possible: boolean; segments: CrossedSegment[]; en_attente: number }

export function useActivitySegments(activityId: number) {
  return useQuery({
    queryKey: ["activities", "segments", "sortie", activityId],
    queryFn: () => api<ActivitySegmentsData>(`/activities/${activityId}/segments`),
    refetchInterval: (q) => (q.state.data?.en_attente ? 1500 : false),
  });
}

/** Segments empruntés pendant la sortie. Un segment touché se voit sur la carte et sur les courbes. */
export function CrossedSegments({ segments, picked, onPick }: { segments: CrossedSegment[]; picked: number | null; onPick: (effort: number | null) => void }) {
  if (!segments.length) return null;
  return (
    <Card title={segments.length > 1 ? "Tes segments" : "Ton segment"}>
      <ul className="-mx-2 divide-y divide-slate-100">
        {segments.map((s) => {
          const { passage: p, reference: r } = s;
          const on = picked === p.id;
          const gap = r ? p.secondes - r.secondes : 0;
          return (
            <li key={p.id} className={`flex items-stretch rounded-lg ${on ? "bg-slate-100" : "hover:bg-slate-50"}`}>
              <button type="button" aria-pressed={on} onClick={() => onPick(on ? null : p.id)} className="flex min-w-0 flex-1 items-center gap-3 px-2 py-2 text-left text-sm tabular-nums">
                {p.rang === 1 && r ? <Trophy className="h-4 w-4 shrink-0 text-amber-500" aria-label="Meilleur temps" /> : <Flag className="h-4 w-4 shrink-0 text-slate-400" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-slate-900">{s.nom}</span>
                  <span className="block text-xs text-slate-500">{segmentFacts(s)}</span>
                  <span className="block text-xs text-slate-600">
                    {!r ? "Premier passage" : p.rang === 1 ? <b className="font-semibold text-emerald-700">Meilleur temps, {gapTime(gap)} de mieux que l'ancien</b>
                      : <>{ordinal(p.rang)} temps sur {s.nombre}, à {gapTime(gap)} du meilleur ({formatFull(r.date)})</>}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block font-semibold text-slate-900">{clock(p.secondes)}</span>
                  <span className="block text-xs text-slate-500">{climbSpeed(s, p.secondes) ?? segmentSpeed(s, p.secondes)}</span>
                </span>
              </button>
              <Link to={`/activites/segments/${s.id}`} className="flex items-center rounded-lg px-2 text-slate-400 hover:bg-slate-200 hover:text-slate-700" aria-label={`Tous les passages sur ${s.nom}`}><ChevronRight className="h-5 w-5" /></Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Nommer un bout de parcours, et le garder. */
export function KeepSegmentModal({ activityId, run, name, facts, onClose }: { activityId: number; run: Run; name: string; facts: string; onClose: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [nom, setNom] = useState(name);
  const save = useMutation({
    mutationFn: () => api<{ id: number }>(`/activities/${activityId}/segments`, { method: "POST", body: { nom, de: run[0], a: run[1] } }),
    onSuccess: ({ id }) => {
      queryClient.invalidateQueries({ queryKey: ["activities", "segments"] });
      onClose();
      navigate(`/activites/segments/${id}`);
    },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (nom.trim()) save.mutate(); };
  return (
    <Modal title="Garder ce segment" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <p className="text-sm text-slate-600">{facts}. L'appli cherche tous tes passages au même endroit et dans le même sens, dans tes autres sorties de ce sport, puis compare tes temps.</p>
        <label className="block"><span className="label">Nom</span>
          <input className="input" value={nom} maxLength={80} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setNom(e.target.value)} />
        </label>
        <ErrorMessage error={save.error} />
        <button type="submit" className="btn-primary w-full" disabled={!nom.trim() || save.isPending}>{save.isPending ? "Recherche de tes passages…" : "Garder"}</button>
      </form>
    </Modal>
  );
}
