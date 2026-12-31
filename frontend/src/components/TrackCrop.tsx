import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Scissors, Undo2 } from "lucide-react";
import { api } from "../api/client";
import { clock, duration } from "../lib/activity";
import { fmt } from "../lib/nutrition";
import { axis, createCursor, keptRuns, quantile, smooth, vehicle, type Run, type TrackPoints, type TrackResponse } from "../lib/track";
import { useInvalidateSport } from "./Garmin";
import { useToast } from "./Toast";
import TrackMap from "./TrackMap";
import { Card, ErrorMessage, Spinner } from "./ui";

const HEIGHT = 96;

/** Enlever une partie de l'activité (trajet en voiture, montre oubliée…). Toujours réversible. */
export default function TrackCrop({ activityId, typeKey, onFoot, onClose }: { activityId: number; typeKey: string; onFoot: boolean; onClose: () => void }) {
  const whole = useQuery({
    queryKey: ["activity_track", activityId, "entier"],
    queryFn: () => api<TrackResponse>(`/activities/${activityId}/track`, { query: { entier: true } }),
  });
  if (whole.isLoading) return <Card><Spinner /></Card>;
  if (!whole.data?.points) return <Card><ErrorMessage error={whole.error ?? new Error("Parcours introuvable")} /></Card>;
  return <Editor key={JSON.stringify(whole.data.coupes)} activityId={activityId} points={whole.data.points} cuts={whole.data.coupes ?? []} typeKey={typeKey} onFoot={onFoot} onClose={onClose} />;
}

function Editor({ activityId, points, cuts, typeKey, onFoot, onClose }: {
  activityId: number;
  points: TrackPoints;
  cuts: Run[];
  typeKey: string;
  onFoot: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const invalidate = useInvalidateSport();
  const cursor = useMemo(createCursor, []);
  const t = useMemo(() => axis(points.t), [points]);
  const d = useMemo(() => axis(points.d), [points]);
  const n = points.t?.length ?? 0;
  const runs = useMemo(() => keptRuns(cuts, n), [cuts, n]);
  // Déjà placée sur la partie en voiture si on en trouve une (hors de ce qui est déjà enlevé), sinon sur la fin
  const found = useMemo(() => {
    const left = points.v?.map((v, i) => (cuts.some(([a, b]) => i >= a && i <= b) ? null : v));
    return vehicle({ ...points, v: left }, typeKey);
  }, [points, typeKey, cuts]);
  const [[from, to], setPart] = useState<Run>(() => {
    const [a, b] = runs[runs.length - 1] ?? [0, n - 1];
    return found ?? [Math.round(b - (b - a) * 0.1), b];
  });
  const highlight = useMemo<Run>(() => [from, to], [from, to]);

  const save = useMutation({
    mutationFn: (coupes: Run[]) => api<TrackResponse>(`/activities/${activityId}/coupes`, { method: "PUT", body: { coupes } }),
    onSuccess: (r, coupes) => {
      queryClient.setQueryData(["activity_track", activityId], r);
      queryClient.invalidateQueries({ queryKey: ["activity_track", activityId, "entier"] });
      queryClient.invalidateQueries({ queryKey: ["activity_details", activityId] });
      queryClient.invalidateQueries({ queryKey: ["activity_laps", activityId] });
      invalidate();
      toast(coupes.length > cuts.length ? "Partie enlevée, chiffres recalculés" : coupes.length ? "Partie remise, chiffres recalculés" : "Activité remise en entier");
      onClose();
    },
    onError: (e) => toast(e.message, "error"),
  });

  if (!t) return <Card><p className="text-sm text-slate-600">Cette activité n'a pas de courbe : rien à découper.</p></Card>;
  const size = (a: number, b: number) => ({ s: t[b] - t[a], m: d ? d[b] - d[a] : 0 });
  const text = ({ s, m }: { s: number; m: number }) => [m ? `${fmt(m / 1000, 2)} km` : null, duration(s) ?? "0 s"].filter(Boolean).join(" · ");
  const part = size(from, to);
  const after = keptRuns(merged([...cuts, [from, to]]), n).map(([a, b]) => size(a, b)).reduce((x, y) => ({ s: x.s + y.s, m: x.m + y.m }), { s: 0, m: 0 });
  const set = (a: number, b: number) => setPart([Math.max(0, Math.min(a, n - 1)), Math.max(0, Math.min(b, n - 1))]);
  const moveFrom = (i: number) => set(i, Math.max(i, to));
  const moveTo = (i: number) => set(Math.min(i, from), i);

  return (
    <>
      <TrackMap points={points} cursor={cursor} highlight={highlight} runs={runs} removed={cuts} onFoot={onFoot} mountain={false} zones={NO_ZONES} />
      <Card title="Réduire l'activité" action={<button type="button" className="btn-ghost text-sm" onClick={onClose}>Fermer</button>}>
        <p className="text-sm text-slate-600">
          {found ? <b className="text-slate-900">On dirait une partie en voiture : elle est déjà choisie, vérifie-la. </b> : "Choisis la partie à enlever, en bleu. "}
          Les chiffres sont recalculés dans Frigood, rien ne change dans Garmin Connect, et tu peux tout remettre plus tard.
        </p>
        <SpeedStrip points={points} part={highlight} cuts={cuts} />
        <Handle label="Début" value={from} max={n - 1} onChange={moveFrom} text={place(from, t, d)} edge={["Départ", "Depuis le départ"]} onEdge={() => moveFrom(0)} />
        <Handle label="Fin" value={to} max={n - 1} onChange={moveTo} text={place(to, t, d)} edge={["Arrivée", "Jusqu'à l'arrivée"]} onEdge={() => moveTo(n - 1)} />
        <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-xl bg-slate-50 px-3 py-2">
            <dt className="text-xs text-slate-500">Partie choisie</dt>
            <dd className="font-semibold text-slate-900">{text(part)}</dd>
            {part.m > 0 && part.s > 0 && <dd className="text-xs text-slate-500">{fmt((part.m / part.s) * 3.6, 1)} km/h en moyenne</dd>}
          </div>
          <div className="rounded-xl bg-slate-50 px-3 py-2">
            <dt className="text-xs text-slate-500">Il restera</dt>
            <dd className="font-semibold text-slate-900">{text(after)}</dd>
          </div>
        </dl>
        <button type="button" className="btn-primary mt-3 w-full sm:w-auto" disabled={save.isPending || to <= from} onClick={() => save.mutate([...cuts, [from, to]])}>
          <Scissors className="h-4 w-4" /> {save.isPending ? "Calcul…" : "Enlever cette partie"}
        </button>
        {cuts.length > 0 && (
          <div className="mt-4 border-t border-slate-100 pt-3">
            <div className="mb-1 text-sm font-semibold text-slate-700">Déjà enlevé (en gris sur la carte)</div>
            <ul className="space-y-1">
              {cuts.map((c) => (
                <li key={c[0]} className="flex items-center justify-between gap-2 text-sm text-slate-600">
                  <span>{text(size(c[0], c[1]))}</span>
                  <button type="button" className="btn-ghost" disabled={save.isPending} onClick={() => save.mutate(cuts.filter((x) => x !== c))}><Undo2 className="h-4 w-4" /> Remettre</button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </>
  );
}

const NO_ZONES: { zone: number; min: number }[] = [];

/** Portions dans l'ordre et sans chevauchement, comme le fait le serveur. */
function merged(cuts: Run[]): Run[] {
  const out: Run[] = [];
  for (const [a, b] of [...cuts].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

const place = (i: number, t: number[], d: number[] | null) => `${d ? `${fmt(d[i] / 1000, 2)} km · ` : ""}${clock(t[i])}`;

function Handle({ label, value, max, onChange, text, edge, onEdge }: {
  label: string; value: number; max: number; onChange: (i: number) => void; text: string; edge: [string, string]; onEdge: () => void;
}) {
  return (
    <div className="mt-2">
      <input type="range" min={0} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={`${label} de la partie à enlever`} aria-valuetext={text}
        className="range-plain" />
      <div className="flex flex-wrap items-center gap-x-1 text-sm">
        <span className="w-12 text-slate-500">{label}</span>
        <button type="button" className="btn-ghost px-1.5" aria-label={`${label} : un peu avant`} onClick={() => onChange(value - 1)}><ChevronLeft className="h-4 w-4" /></button>
        <b className="min-w-[8.5rem] text-center tabular-nums text-slate-900">{text}</b>
        <button type="button" className="btn-ghost px-1.5" aria-label={`${label} : un peu après`} onClick={() => onChange(value + 1)}><ChevronRight className="h-4 w-4" /></button>
        <button type="button" className="btn-ghost ml-auto text-xs" aria-label={edge[1]} title={edge[1]} onClick={onEdge}>{edge[0]}</button>
      </div>
    </div>
  );
}

/** Vitesse (ou cœur) de toute l'activité, à la même échelle que les curseurs : la voiture s'y voit tout de suite. */
function SpeedStrip({ points, part: [from, to], cuts }: { points: TrackPoints; part: Run; cuts: Run[] }) {
  const { path, n, label } = useMemo(() => {
    const speed = points.v && smooth(points.v, points.t);
    const values = speed ?? points.fc ?? points.alt ?? [];
    const low = speed ? 0 : quantile(values, 0);
    const high = Math.max(quantile(values, 0.995), low + 1);
    const n = Math.max(values.length, 2);
    let path = "";
    values.forEach((v, i) => {
      if (v === null) return;
      path += `${path ? "L" : "M"}${((i / (n - 1)) * 1000).toFixed(1)} ${(HEIGHT - 4 - ((Math.min(v, high) - low) / (high - low)) * (HEIGHT - 10)).toFixed(1)}`;
    });
    const unit = speed ? `Vitesse (max ${fmt(high * 3.6)} km/h)` : points.fc ? `Fréquence cardiaque (max ${fmt(high)} bpm)` : "Altitude";
    return { path, n, label: unit };
  }, [points]);
  const x = (i: number) => (i / (n - 1)) * 1000;
  return (
    <div className="mt-3">
      <div className="mb-1 text-xs font-medium text-slate-700">{label}</div>
      {/* Marges : la largeur du bouton des curseurs, pour rester aligné avec eux */}
      <svg viewBox={`0 0 1000 ${HEIGHT}`} preserveAspectRatio="none" className="mx-[11px] block h-24 w-[calc(100%-22px)]" aria-hidden>
        {cuts.map(([a, b]) => <rect key={a} x={x(a)} width={Math.max(2, x(b) - x(a))} height={HEIGHT} fill="#64748b" opacity={0.25} />)}
        <rect x={x(from)} width={Math.max(2, x(to) - x(from))} height={HEIGHT} fill="#1d4ed8" opacity={0.16} />
        <line x1={0} x2={1000} y1={HEIGHT - 0.5} y2={HEIGHT - 0.5} stroke="#c2c2c2" vectorEffect="non-scaling-stroke" />
        <path d={path} fill="none" stroke="#257de0" strokeWidth={1.75} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {[from, to].map((i, k) => <line key={k} x1={x(i)} x2={x(i)} y1={0} y2={HEIGHT} stroke="#1d4ed8" strokeWidth={2} vectorEffect="non-scaling-stroke" />)}
      </svg>
    </div>
  );
}
