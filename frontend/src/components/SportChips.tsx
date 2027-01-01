import { Check } from "lucide-react";
import type { ActivityTotals } from "../api/types";
import { ALL, ENDURANCE, type useSportFilter } from "../lib/useSportFilter";

const chip = (on: boolean, light = false) => `shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-sm font-medium transition ${
  on ? "border-brand-600 bg-brand-600 text-white" : light ? "border-brand-500/50 bg-brand-50 text-brand-700 hover:bg-brand-100" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`;
const count = (on: boolean, n: number) => <span className={on ? "text-white/80" : "opacity-60"}> {n}</span>;

/** Endurance, tout, ou un ou plusieurs sports au choix : chaque appui ajoute ou enlève un sport. */
export default function SportChips({ totals, filter }: { totals: ActivityTotals; filter: ReturnType<typeof useSportFilter> }) {
  const { picked, year, choose, toggle } = filter;
  const mode = filter.mode === ENDURANCE && !totals.a_endurance ? ALL : filter.mode;
  const endurance = totals.types.filter((t) => t.endurance).reduce((n, t) => n + t.nombre, 0);
  return (
    <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <div className="flex gap-2 pb-1 sm:flex-wrap" role="group" aria-label="Sports : un ou plusieurs">
        {totals.a_endurance && (
          <button type="button" aria-pressed={mode === ENDURANCE} className={chip(mode === ENDURANCE)} onClick={() => choose("", year)}>Endurance{count(mode === ENDURANCE, endurance)}</button>
        )}
        <button type="button" aria-pressed={mode === ALL} className={chip(mode === ALL)} onClick={() => choose(ALL, year)}>Tout{count(mode === ALL, totals.total)}</button>
        <span className="my-1 w-px shrink-0 bg-slate-300" aria-hidden />
        {totals.types.map((t) => {
          const on = picked.includes(t.id);
          return (
            <button key={t.id} type="button" aria-pressed={on} className={chip(on, mode === ENDURANCE && t.endurance)} onClick={() => toggle(t.id)}>
              {on && <Check className="-ml-0.5 mr-1 inline h-3.5 w-3.5" />}{t.nom}{count(on, t.nombre)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Une année, ou toutes. */
export function YearSelect({ totals, filter: { year, asked, choose } }: { totals: ActivityTotals | undefined; filter: ReturnType<typeof useSportFilter> }) {
  if ((totals?.annees.length ?? 0) <= 1 && !year) return null;
  return (
    <select className="input w-auto" aria-label="Année" value={year ?? ""} onChange={(e) => choose(asked, Number(e.target.value) || undefined)}>
      <option value="">Toutes les années</option>
      {totals?.annees.map((a) => <option key={a.annee} value={a.annee}>{a.annee} ({a.nombre})</option>)}
    </select>
  );
}
