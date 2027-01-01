import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { BestEfforts, BestEffort } from "../api/types";
import { pace } from "../lib/activity";
import { formatFull } from "../lib/dates";
import { fmt } from "../lib/nutrition";
import { niceTicks } from "../lib/wellness";
import { Card, Segmented } from "./ui";

const NOW = "#257de0";
const BEFORE = "#e5642a";
const AXIS = { tick: { fontSize: 11, fill: "#64748b" }, tickLine: false, axisLine: false } as const;
const TILES = [60, 300, 1200, 3600];
const KINDS = { vitesse: "Vitesse", plat: "À plat (VAP)", watts: "Puissance" } as const;

const held = (s: number) => (s < 3600 ? `${s / 60} min` : s % 3600 ? `${Math.floor(s / 3600)} h ${(s % 3600) / 60}` : `${s / 3600} h`);
type Row = { s: number; now?: BestEffort; before?: BestEffort; a?: number; b?: number };

/** Meilleure allure (ou puissance) tenue pendant 1 min, 5 min, 1 h… : une période face à la précédente. */
export default function BestCurve({ data, sport }: { data: BestEfforts; sport: string }) {
  const navigate = useNavigate();
  const run = sport === "course";
  const kinds = data.mesures.map((m) => m.cle);
  const [kind, setKind] = useState<BestEfforts["mesures"][number]["cle"]>(!run && kinds.includes("watts") ? "watts" : "vitesse");
  const measure = data.mesures.find((m) => m.cle === kind) ?? data.mesures[0];
  const by = new Map(measure.periodes.map((p) => [p.cle, p]));
  // Chaque choix : une période, et celle d'avant
  const pairs = measure.periodes.filter((p) => p.cle !== "12m_avant").map((p) => ({ ...p, before: p.cle === "12m" ? by.get("12m_avant") : by.get(String(Number(p.cle) - 1)) }));
  const [picked, setPicked] = useState("");
  const pair = pairs.find((p) => p.cle === picked) ?? pairs.find((p) => p.cle === "12m") ?? pairs[0];

  const paced = run && measure.cle !== "watts";
  // Une allure se compare en secondes par km ; une vitesse, en km/h
  const plot = (v: number) => (measure.cle === "watts" ? v : paced ? 1000 / v : v * 3.6);
  const text = (v: number) => (measure.cle === "watts" ? `${fmt(v)} W` : paced ? `${pace(1000 / v)}/km` : `${fmt(v * 3.6, 1)} km/h`);
  const gap = (now: number, before: number) => {
    const d = plot(now) - plot(before);
    const size = measure.cle === "watts" ? `${fmt(Math.abs(d))} W` : paced ? `${fmt(Math.abs(d))} s/km` : `${fmt(Math.abs(d), 1)} km/h`;
    return { better: now > before, same: Number(fmt(Math.abs(d), paced || measure.cle === "watts" ? 0 : 1).replace(",", ".")) === 0, size };
  };
  const rows = useMemo<Row[]>(() => {
    const all = new Map<number, Row>();
    pair.valeurs.forEach((v) => all.set(v.duree_s, { s: v.duree_s, now: v, a: plot(v.valeur) }));
    pair.before?.valeurs.forEach((v) => all.set(v.duree_s, { ...(all.get(v.duree_s) ?? { s: v.duree_s }), before: v, b: plot(v.valeur) }));
    return [...all.values()].sort((a, b) => a.s - b.s);
  }, [pair, measure, paced]);   // eslint-disable-line react-hooks/exhaustive-deps
  const values = rows.flatMap((r) => [r.a, r.b]).filter((v): v is number => v !== undefined);
  const ticks = niceTicks(values, paced ? [5, 10, 15, 20, 30, 60, 120, 300] : undefined);
  const tiles = TILES.flatMap((s) => rows.filter((r) => r.s === s && r.now));
  const both = rows.filter((r) => r.now && r.before);
  const better = both.filter((r) => { const g = gap(r.now!.valeur, r.before!.valeur); return g.better && !g.same; }).length;
  const names = { now: pair.nom.toLowerCase(), before: pair.before?.nom.toLowerCase() };
  const title = measure.cle === "watts" ? "Meilleures puissances tenues" : run ? "Meilleures allures tenues" : "Meilleures vitesses tenues";

  return (
    <Card title={title}>
      <div className="flex flex-wrap items-center gap-2">
        {kinds.length > 1 && <Segmented value={measure.cle} onChange={setKind} options={kinds.map((k) => ({ value: k, label: k === "vitesse" && run ? "Allure" : KINDS[k] }))} />}
        {pairs.length > 1 && (
          <select className="input w-auto" aria-label="Périodes comparées" value={pair.cle} onChange={(e) => setPicked(e.target.value)}>
            {pairs.map((p) => <option key={p.cle} value={p.cle}>{p.before ? `${p.nom} et ${p.before.nom}` : p.nom}</option>)}
          </select>
        )}
      </div>
      <p className="mt-2 text-sm text-slate-700">
        {both.length > 0 ? <><b className="font-semibold text-slate-900">{better === 0 ? "Pas de mieux" : better === both.length ? "Mieux partout" : `Mieux sur ${better} durée${better > 1 ? "s" : ""} sur ${both.length}`}</b> que la période d'avant.</>
          : pair.cle === "toujours" ? "Tes meilleures valeurs, toutes années confondues." : "Pas encore de période d'avant à comparer."}
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map(({ s, now, before }) => {
          const g = before && gap(now!.valeur, before.valeur);
          return (
            <Link key={s} to={`/activites/${now!.id}`} className="rounded-xl bg-slate-50 px-3 py-2 hover:bg-slate-100" title={`${now!.nom}, le ${formatFull(now!.date)}`}>
              <dt className="text-xs text-slate-500">Pendant {held(s)}</dt>
              <dd className="text-lg font-bold text-slate-900">{text(now!.valeur)}</dd>
              {g && <dd className={`text-xs ${g.better && !g.same ? "text-emerald-700" : "text-slate-500"}`}>{g.same ? "comme avant" : `${g.size} de ${g.better ? "mieux" : "moins bien"}`}</dd>}
            </Link>
          );
        })}
      </dl>
      <div className="mt-3 h-64 w-full">
        <ResponsiveContainer>
          <ComposedChart data={rows} margin={{ top: 8, right: 12, left: 0, bottom: 0 }} className="cursor-pointer" onClick={(e: { activePayload?: { payload: Row }[] } | null) => { const r = e?.activePayload?.[0]?.payload; const id = (r?.now ?? r?.before)?.id; if (id && !window.matchMedia("(pointer: coarse)").matches) navigate(`/activites/${id}`); }}>
            <CartesianGrid stroke="#e7e7e7" vertical={false} />
            <XAxis dataKey="s" tickFormatter={held} minTickGap={12} {...AXIS} />
            <YAxis domain={[ticks[0], ticks[ticks.length - 1]]} ticks={ticks} interval={0} reversed={paced} width={44} tickFormatter={(v: number) => (paced ? pace(v) ?? "" : fmt(v))} {...AXIS} />
            <Tooltip cursor={{ stroke: "#94a3b8" }} content={({ active, payload }) => {
              const r = active ? (payload?.[0]?.payload as Row | undefined) : undefined;
              if (!r) return null;
              const line = (e: BestEffort | undefined, color: string, name: string) => e && (
                <div><span className="mr-1 inline-block h-0.5 w-4 rounded align-middle" style={{ background: color }} /><b className="text-slate-900">{text(e.valeur)}</b> {name}<br /><span className="text-slate-500">{e.nom} · {formatFull(e.date)}</span></div>
              );
              return <div className="max-w-[16rem] space-y-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 shadow"><div>Pendant {held(r.s)}</div>{line(r.now, NOW, names.now)}{line(r.before, BEFORE, names.before ?? "")}</div>;
            }} />
            {pair.before && <Line dataKey="b" stroke={BEFORE} strokeWidth={2} dot={{ r: 3, fill: BEFORE, stroke: "#fff", strokeWidth: 1.5 }} activeDot={{ r: 5 }} connectNulls isAnimationActive={false} />}
            <Line dataKey="a" stroke={NOW} strokeWidth={2.5} dot={{ r: 3.5, fill: NOW, stroke: "#fff", strokeWidth: 1.5 }} activeDot={{ r: 5 }} connectNulls isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-slate-600">
        {[[NOW, names.now], ...(names.before ? [[BEFORE, names.before]] : [])].map(([c, n]) => <span key={c}><span className="mr-1 inline-block h-0.5 w-4 rounded align-middle" style={{ background: c }} />{n}</span>)}
        {paced && <span>plus haut = plus rapide</span>}
      </div>
      <p className="mt-2 text-xs text-slate-500">
        {measure.cle === "watts" ? "La plus forte puissance moyenne tenue sans interruption pendant cette durée." : measure.cle === "plat" ? "Ton allure ramenée au plat : une côte courue fort compte autant qu'un passage rapide en plaine. C'est la plus juste si tu fais du trail."
          : run ? "Ta plus longue distance courue sans interruption pendant cette durée, prise n'importe où dans tes courses. Les descentes aident : « À plat » en tient compte." : "Les descentes comptent : sur les durées courtes, c'est surtout la pente qui parle. Regarde plutôt les longues."}
        {" "}Seules comptent les sorties dont le parcours est récupéré.
      </p>
      <details className="mt-1 text-sm">
        <summary className="cursor-pointer text-xs text-slate-500">Voir en tableau</summary>
        <table className="mt-1 w-full max-w-md text-left tabular-nums">
          <thead className="text-xs text-slate-500"><tr><th className="py-1 font-medium">Durée</th><th className="font-medium">{pair.nom}</th>{pair.before && <th className="font-medium">{pair.before.nom}</th>}</tr></thead>
          <tbody className="divide-y divide-slate-100">{rows.map((r) => (
            <tr key={r.s}><td className="py-1 text-slate-600">{held(r.s)}</td>{[r.now, ...(pair.before ? [r.before] : [])].map((e, i) => <td key={i}>{e ? <Link className="font-medium text-slate-900 hover:underline" to={`/activites/${e.id}`}>{text(e.valeur)}</Link> : "—"}</td>)}</tr>
          ))}</tbody>
        </table>
      </details>
    </Card>
  );
}
