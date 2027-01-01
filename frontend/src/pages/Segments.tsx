import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Trophy } from "lucide-react";
import { api } from "../api/client";
import { useCurrentUser } from "../auth/AuthContext";
import FetchTracks from "../components/FetchTracks";
import TrackThumb from "../components/TrackThumb";
import { Card, Empty, ErrorMessage, PageHeader, Spinner } from "../components/ui";
import { clock } from "../lib/activity";
import { formatFull } from "../lib/dates";
import { gapTime, ordinal, segmentFacts, type MissingTracks, type SegmentItem } from "../lib/segments";

/** Tous les segments gardés, le plus récemment parcouru d'abord. */
export default function Segments() {
  const user = useCurrentUser();
  const navigate = useNavigate();
  const { data, isLoading, error } = useQuery({
    queryKey: ["activities", "segments", "liste", user.id],
    queryFn: () => api<{ segments: SegmentItem[]; en_attente: number; sans_parcours: MissingTracks }>(`/users/${user.id}/segments`),
    refetchInterval: (q) => (q.state.data?.en_attente ? 1500 : false),
  });
  return (
    <div className="space-y-4">
      <button type="button" className="btn-ghost -ml-2" onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/activites"))}><ArrowLeft className="h-4 w-4" /> Retour</button>
      <PageHeader title="Tes segments" subtitle="Une montée, un tour de lac, un bout de chemin : tous tes passages comparés" />
      {isLoading ? <Spinner /> : error ? <ErrorMessage error={error} /> : data && (
        <>
          {data.segments.length > 0 ? (
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">{data.segments.map((s) => <li key={s.id}><SegmentCard segment={s} /></li>)}</ul>
          ) : <Card><Empty>Pas encore de segment.</Empty></Card>}
          <Card title="En ajouter un">
            <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
              <li>Ouvre une sortie qui passe par l'endroit voulu.</li>
              <li>Touche une montée ou une tranche dans les listes, ou zoome sur les courbes.</li>
              <li>Appuie sur « Garder comme segment ».</li>
            </ol>
            <p className="mt-2 text-xs text-slate-500">L'appli cherche ensuite tous tes passages au même endroit, dans le même sens et dans le même sport. Un segment fait au moins 300 m.</p>
            <Link to="/activites" className="btn-secondary mt-3">Choisir une sortie</Link>
          </Card>
          {data.en_attente > 0 && data.segments.length > 0 && <p className="text-sm text-slate-500">Recherche de tes passages… encore {data.en_attente} sorties à lire.</p>}
          <FetchTracks missing={data.sans_parcours} why="leurs passages ne comptent pas encore." />
        </>
      )}
    </div>
  );
}

function SegmentCard({ segment: s }: { segment: SegmentItem }) {
  const gap = s.dernier && s.meilleur ? s.dernier.secondes - s.meilleur.secondes : 0;
  return (
    <Link to={`/activites/segments/${s.id}`} className="card flex h-full gap-3 !p-3 transition hover:border-brand-500 hover:shadow">
      <TrackThumb line={s.apercu} icon="🚩" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold text-slate-900">{s.nom}</div>
        <div className="text-xs text-slate-500">{s.sport_nom} · {segmentFacts(s)}</div>
        {s.meilleur && s.dernier ? (
          <>
            <div className="mt-1.5 flex items-center gap-1.5 text-sm text-slate-700"><Trophy className="h-4 w-4 shrink-0 text-amber-500" /> <b className="font-semibold text-slate-900">{clock(s.meilleur.secondes)}</b> le {formatFull(s.meilleur.date)}</div>
            <div className="text-xs text-slate-500">
              {s.passages} passage{s.passages > 1 ? "s" : ""}{s.passages > 1 && (s.dernier.id === s.meilleur.id ? " · le dernier est le meilleur" : ` · dernier : ${clock(s.dernier.secondes)} (${ordinal(s.dernier.rang)}, à ${gapTime(gap)})`)}
            </div>
          </>
        ) : <div className="mt-1.5 text-sm text-slate-500">Aucun passage trouvé</div>}
      </div>
    </Link>
  );
}
