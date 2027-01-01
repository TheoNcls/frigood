import { useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Pencil } from "lucide-react";
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis } from "recharts";
import { ApiError, api } from "../api/client";
import FetchTracks from "../components/FetchTracks";
import { useToast } from "../components/Toast";
import TrackCharts from "../components/TrackCharts";
import TrackMap from "../components/TrackMap";
import { Card, ConfirmButton, ErrorMessage, Segmented, Spinner } from "../components/ui";
import { clock } from "../lib/activity";
import { formatFull, parseISODate } from "../lib/dates";
import { fmt } from "../lib/nutrition";
import { ON_FOOT, climbSpeed, gapTime, ordinal, segmentFacts, segmentSpeed, type SegmentDetail, type SegmentPassage } from "../lib/segments";
import { createCursor, type TrackPoints } from "../lib/track";
import { niceTicks } from "../lib/wellness";

const DOT = "#257de0";
const BEST = "#e5642a";
const SHOWN = 15;
const NO_ZONES: { zone: number; min: number }[] = [];

/** Un segment : où il est, le record, la progression, et tous les passages. */
export default function SegmentPage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { data: s, isLoading, error } = useQuery({
    queryKey: ["activities", "segments", "un", id],
    queryFn: () => api<SegmentDetail>(`/segments/${id}`),
    enabled: id > 0,
    refetchInterval: (q) => (q.state.data?.en_attente ? 1500 : false),
    retry: (n, e) => !(e instanceof ApiError && [403, 404].includes(e.status)) && n < 2,
  });
  const back = <button type="button" className="btn-ghost -ml-2" onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/activites/segments"))}><ArrowLeft className="h-4 w-4" /> Retour</button>;
  if (isLoading) return <Spinner />;
  if (!s) return <div className="space-y-3">{back}<ErrorMessage error={error instanceof ApiError && ![403, 404].includes(error.status) ? error : new Error("Segment introuvable")} /></div>;
  return (
    <div className="space-y-4">
      <div>{back}<Title segment={s} /></div>
      <Summary segment={s} />
      <Where line={s.ligne} onFoot={ON_FOOT.includes(s.sport)} />
      {s.passages.length > 1 && <Evolution segment={s} />}
      <Passages segment={s} />
      {s.en_attente > 0 && <p className="text-sm text-slate-500">Recherche de tes passages… encore {s.en_attente} sorties à lire.</p>}
      <FetchTracks missing={s.sans_parcours} why="leurs passages ne comptent pas encore." />
      <Remove id={s.id} />
    </div>
  );
}

function Title({ segment: s }: { segment: SegmentDetail }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (nom: string) => api(`/segments/${s.id}`, { method: "PUT", body: { nom } }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["activities", "segments"] }); setName(null); },
    onError: (e) => toast(e.message, "error"),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (name?.trim()) save.mutate(name); };
  return (
    <>
      {name === null ? (
        <h1 className="mt-1 flex items-center gap-1 text-2xl font-bold text-slate-900">
          <span className="min-w-0 break-words">{s.nom}</span>
          <button type="button" className="btn-ghost shrink-0 px-2" aria-label="Renommer" onClick={() => setName(s.nom)}><Pencil className="h-4 w-4" /></button>
        </h1>
      ) : (
        <form onSubmit={submit} className="mt-1 flex flex-wrap gap-2">
          <input className="input min-w-0 flex-1 basis-48" aria-label="Nom du segment" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="btn-primary" disabled={!name.trim() || save.isPending}>Enregistrer</button>
          <button type="button" className="btn-ghost" onClick={() => setName(null)}>Annuler</button>
        </form>
      )}
      <p className="text-sm text-slate-500">{s.sport_nom} · {segmentFacts(s)}</p>
    </>
  );
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const details = (s: SegmentDetail, p: SegmentPassage) => [segmentSpeed(s, p.secondes), climbSpeed(s, p.secondes), p.watts && `${fmt(p.watts)} W`, p.fc && `${p.fc} bpm`].filter(Boolean).join(" · ");

/** Record, dernier passage, et la tendance : les trois derniers face aux trois d'avant. */
function Summary({ segment: s }: { segment: SegmentDetail }) {
  const all = s.passages;
  if (!all.length) return <Card><p className="text-sm text-slate-600">{s.en_attente ? "Recherche de tes passages…" : "Aucun passage trouvé : l'activité d'où vient ce segment a peut-être été réduite ou supprimée."}</p></Card>;
  const best = all.find((p) => p.rang === 1)!;
  const last = all[all.length - 1];
  const [recent, before] = [all.slice(-3), all.slice(-6, -3)];
  const gap = before.length === 3 ? mean(before.map((p) => p.secondes)) - mean(recent.map((p) => p.secondes)) : null;
  const hearts = gap !== null && [...recent, ...before].every((p) => p.fc) ? Math.round(mean(recent.map((p) => p.fc!)) - mean(before.map((p) => p.fc!))) : 0;
  const level = gap !== null && Math.abs(gap) < Math.max(2, best.secondes * 0.005);   // moins que l'imprécision du GPS
  const tile = (title: string, p: SegmentPassage, note: string) => (
    <Link to={`/activites/${p.activity_id}`} className="min-w-0 rounded-xl bg-slate-50 px-3 py-2 hover:bg-slate-100">
      <div className="text-xs text-slate-500">{title}</div>
      <div className="text-2xl font-bold text-slate-900">{clock(p.secondes)}</div>
      <div className="text-xs text-slate-600">{details(s, p)}</div>
      <div className="text-xs text-slate-500">{note}</div>
    </Link>
  );
  return (
    <Card>
      <div className="grid gap-3 sm:grid-cols-2">
        {tile("Meilleur temps", best, `${formatFull(best.date)} · ${best.nom}`)}
        {last.id !== best.id && tile("Dernier passage", last, `${formatFull(last.date)} · ${ordinal(last.rang)} sur ${all.length}, à ${gapTime(last.secondes - best.secondes)} du meilleur`)}
      </div>
      {last.id === best.id && all.length > 1 && <p className="mt-2 text-sm font-medium text-emerald-700">Ton dernier passage est ton meilleur.</p>}
      {gap !== null && (
        <p className="mt-2 text-sm text-slate-700">
          Tes 3 derniers passages : {level ? "le même temps que" : <><b className={`font-semibold ${gap > 0 ? "text-emerald-700" : "text-slate-900"}`}>{gapTime(gap)} de {gap > 0 ? "mieux" : "plus"}</b> en moyenne que</>} les 3 d'avant
          {Math.abs(hearts) >= 2 && <>, avec un cœur {Math.abs(hearts)} bpm plus {hearts > 0 ? "haut" : "bas"}</>}.
        </p>
      )}
    </Card>
  );
}

/** Carte et profil, liés comme dans une activité. */
function Where({ line, onFoot }: { line: SegmentDetail["ligne"]; onFoot: boolean }) {
  const cursor = useMemo(createCursor, []);
  const points = useMemo<TrackPoints>(() => {
    const d = [0];
    for (let i = 1; i < line.length; i++) {
      const [[a, b], [c, e]] = [line[i - 1], line[i]];
      d.push(d[i - 1] + Math.hypot((c - a) * 111320, (e - b) * 111320 * Math.cos((a * Math.PI) / 180)));
    }
    return { d, lat: line.map((p) => p[0]), lon: line.map((p) => p[1]), ...(line.some((p) => p[2] !== null) ? { alt: line.map((p) => p[2]) } : {}) };
  }, [line]);
  return (
    <>
      <TrackMap points={points} cursor={cursor} highlight={null} onFoot={onFoot} mountain={false} zones={NO_ZONES} />
      {points.alt && <Card title="Profil"><TrackCharts points={points} cursor={cursor} highlight={null} onFoot={onFoot} /></Card>}
    </>
  );
}

type Shown = "secondes" | "fc" | "watts";

/** Chaque passage au fil du temps ; pour les temps, la marche d'escalier suit le record. */
function Evolution({ segment: s }: { segment: SegmentDetail }) {
  const navigate = useNavigate();
  const [shown, setShown] = useState<Shown>("secondes");
  const choices = [{ value: "secondes" as Shown, label: "Temps" }, ...(s.passages.some((p) => p.fc) ? [{ value: "fc" as Shown, label: "Cœur" }] : []), ...(s.passages.some((p) => p.watts) ? [{ value: "watts" as Shown, label: "Puissance" }] : [])];
  const rows = useMemo(() => s.passages.filter((p) => p[shown]).map((p) => ({ ...p, x: parseISODate(p.date).getTime(), y: p[shown]! })), [s.passages, shown]);
  const records = useMemo(() => {
    let best = Infinity;
    const out = rows.map((r) => ({ x: r.x, record: (best = Math.min(best, r.y)) }));
    return out;
  }, [rows]);
  const timed = shown === "secondes";
  const text = (v: number) => (timed ? clock(v) : `${fmt(v)} ${shown === "fc" ? "bpm" : "W"}`);
  const ticks = niceTicks(rows.map((r) => r.y), timed ? [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800] : undefined);
  const axis = { tick: { fontSize: 11, fill: "#64748b" }, tickLine: false, axisLine: false } as const;
  return (
    <Card title="Ta progression" action={choices.length > 1 && <Segmented value={shown} onChange={setShown} options={choices} />}>
      <div className="h-56 w-full">
        <ResponsiveContainer>
          <ComposedChart margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#e7e7e7" vertical={false} />
            <XAxis dataKey="x" type="number" scale="time" domain={["dataMin", "dataMax"]} minTickGap={36} tickFormatter={(x: number) => new Date(x).toLocaleDateString("fr-FR", { month: "short", year: "2-digit" })} {...axis} />
            <YAxis type="number" reversed={timed} domain={[ticks[0], ticks[ticks.length - 1]]} ticks={ticks} interval={0} width={48} tickFormatter={(v: number) => (timed ? clock(v) : fmt(v))} {...axis} />
            <Tooltip cursor={false} content={({ active, payload }) => {
              const p = active ? payload?.map((x) => x.payload as Partial<(typeof rows)[number]>).find((x) => x.id) : undefined;
              return p ? <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 shadow"><b className="text-slate-900">{clock(p.secondes!)}</b> · {ordinal(p.rang!)} temps<br />{details(s, p as SegmentPassage)}<br />{p.nom} · {formatFull(p.date!)}</div> : null;
            }} />
            {timed && <Line data={records} dataKey="record" type="stepAfter" stroke={BEST} strokeWidth={2} dot={false} activeDot={false} isAnimationActive={false} />}
            <Scatter data={rows} dataKey="y" fill={DOT} fillOpacity={0.75} isAnimationActive={false} className="cursor-pointer" onClick={(p: { activity_id?: number; payload?: { activity_id: number } }) => { const to = p.payload?.activity_id ?? p.activity_id; if (to) navigate(`/activites/${to}`); }} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-slate-600">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: DOT }} /> un passage</span>
        {timed && <><span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: BEST }} /> ton record au fil du temps</span><span>plus haut = plus rapide ({text(ticks[0])} en haut)</span></>}
      </div>
    </Card>
  );
}

function Passages({ segment: s }: { segment: SegmentDetail }) {
  const [order, setOrder] = useState<"recents" | "meilleurs">("meilleurs");
  const [all, setAll] = useState(false);
  const rows = order === "recents" ? [...s.passages].reverse() : [...s.passages].sort((a, b) => a.rang - b.rang);
  if (!rows.length) return null;
  const best = s.passages.find((p) => p.rang === 1)!;
  return (
    <Card title={`${rows.length} passage${rows.length > 1 ? "s" : ""}`} action={rows.length > 2 && <Segmented value={order} onChange={setOrder} options={[{ value: "meilleurs", label: "Meilleurs" }, { value: "recents", label: "Récents" }]} />}>
      <ol className="-mx-2 divide-y divide-slate-100">
        {(all ? rows : rows.slice(0, SHOWN)).map((p) => (
          <li key={p.id}>
            <Link to={`/activites/${p.activity_id}`} className="flex items-center gap-3 rounded-lg px-2 py-2 text-sm tabular-nums hover:bg-slate-50">
              <span className={`w-8 shrink-0 text-center ${p.rang <= 3 ? "font-bold text-amber-600" : "text-slate-500"}`}>{ordinal(p.rang)}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-slate-800">{formatFull(p.date)} <span className="text-slate-500">· {p.nom}</span></span>
                <span className="block text-xs text-slate-500">{details(s, p)}</span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block font-semibold text-slate-900">{clock(p.secondes)}</span>
                {p.id !== best.id && <span className="block text-xs text-slate-500">+{gapTime(p.secondes - best.secondes)}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ol>
      {!all && rows.length > SHOWN && <button type="button" className="btn-secondary mt-2 w-full" onClick={() => setAll(true)}>Tout voir ({rows.length - SHOWN} autres)</button>}
      <p className="mt-2 text-xs text-slate-500">Temps lus dans ta trace GPS, à quelques secondes près. Si ta montre s'arrête toute seule pendant une pause, cette pause n'est pas comptée.</p>
    </Card>
  );
}

function Remove({ id }: { id: number }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: () => api(`/segments/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      navigate("/activites/segments", { replace: true });
      queryClient.removeQueries({ queryKey: ["activities", "segments", "un", id] });
      queryClient.invalidateQueries({ queryKey: ["activities", "segments"] });
      toast("Segment supprimé");
    },
    onError: (e) => toast(e.message, "error"),
  });
  return <ConfirmButton label="Supprimer ce segment" disabled={remove.isPending} onConfirm={() => remove.mutate()} />;
}
