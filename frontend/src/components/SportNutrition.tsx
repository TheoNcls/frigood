import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Flame, Utensils } from "lucide-react";
import { useDayTargets, useFridge, useIngredients, useRecipes } from "../api/queries";
import type { DayTarget } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import { duration } from "../lib/activity";
import { todayISO } from "../lib/dates";
import { fmt } from "../lib/nutrition";
import { AFTER_HOURS, carbsBefore, carbsDuring, proteinAfter, suggest, type Suggestion } from "../lib/sportFood";

/** Objectif d'un jour, avec la part du sport si la personne l'a choisi ; en attendant la réponse, l'objectif de base. */
export function useTargets(date: string): DayTarget {
  const user = useCurrentUser();
  const day = useDayTargets(date, date, user.nutrition_active).data?.jours[0];
  return day ?? {
    date, sport_kcal: 0, ajout_kcal: 0,
    calories: user.calories_cible, proteines: user.proteines_cible, glucides: user.glucides_cible, lipides: user.lipides_cible,
  };
}

/** D'où vient l'objectif du jour. `suggest` : propose le réglage à qui ne l'a jamais vu. */
export function TargetNote({ date, suggest: propose = false }: { date: string; suggest?: boolean }) {
  const user = useCurrentUser();
  const t = useTargets(date);
  if (!user.calories_cible || t.sport_kcal < 50) return null;
  let text: ReactNode;
  if (user.sport_kcal_pct) {
    text = t.ajout_kcal > 0
      ? <>Objectif : {fmt(user.calories_cible)} <b className="text-slate-900">+ {fmt(t.ajout_kcal)} kcal</b> pour ton sport ({fmt(t.sport_kcal)} dépensées)</>
      : <>{fmt(t.sport_kcal)} kcal de sport, déjà comptées dans ton objectif</>;
  } else if (propose && user.sport_kcal_pct === null) {
    text = <>{fmt(t.sport_kcal)} kcal de sport aujourd'hui. <Link to="/profil#sport-calories" className="font-medium text-brand-700">En tenir compte dans l'objectif →</Link></>;
  } else return null;
  return <p className="mb-4 flex items-start gap-2 rounded-xl bg-orange-50 px-3 py-2 text-sm text-slate-700"><Flame className="mt-0.5 h-4 w-4 shrink-0 text-orange-600" /><span>{text}</span></p>;
}

/** Aujourd'hui : quoi manger avant les séances prévues et juste après une activité, avec ce qu'il y a au frigo. */
export function AroundSport() {
  const user = useCurrentUser();
  const today = todayISO();
  const on = user.nutrition_active && !!user.sport_kcal_pct;
  const data = useDayTargets(today, today, on).data;
  const fridge = useFridge();
  const ingredients = useIngredients();
  const recipes = useRecipes();
  if (!on || !data) return null;

  const weight = data.poids_kg;
  const ideas = (kind: "gluc" | "prot", need: number) => suggest(kind, need, fridge.data ?? [], ingredients.byId, recipes.byId);
  const now = Date.now();
  // Juste finie : la plus récente seulement
  const last = [...data.faites].sort((a, b) => b.fin.localeCompare(a.fin))[0];
  const ended = last ? now - new Date(last.fin).getTime() : NaN;
  const after = last && ended > -60_000 && ended < AFTER_HOURS * 3600_000 && (last.duree_min ?? 0) >= 30 ? last : null;
  if (!after && !data.prevu.length) return null;

  return (
    <div className="mt-5 space-y-3 border-t border-slate-100 pt-4 text-sm">
      <h3 className="flex items-center gap-1.5 font-semibold text-slate-700"><Utensils className="h-4 w-4" /> Manger autour du sport</h3>
      {after && (
        <Advice title={`Après : ${after.nom ?? "ton activité"}`}>
          {weight
            ? <>Dans les 2 h, environ <b>{proteinAfter(weight)} g de protéines</b>, avec des glucides pour refaire tes réserves.</>
            : <>Dans les 2 h, 15 à 25 g de protéines, avec des glucides pour refaire tes réserves.</>}
          <Ideas list={ideas("prot", weight ? proteinAfter(weight) : 20)} unit="g de protéines" />
        </Advice>
      )}
      {data.prevu.map((p) => {
        const min = p.duree_min;
        const need = min && weight ? carbsBefore(min, weight) : 0;
        const during = min ? carbsDuring(min) : null;
        return (
          <Advice key={p.task_id} title={`Avant : ${p.titre}`} hint={[p.heure, min ? `environ ${duration(min * 60)}` : null].filter(Boolean).join(" · ")}>
            {!min ? <>Au-delà d'une heure d'effort, mange des glucides 1 à 4 h avant.</>
              : min <= 60 ? <>Moins d'une heure : rien de plus à manger, ton repas habituel suffit.</>
              : need ? <>Environ <b>{need} g de glucides</b>, 1 à 4 h avant, avec peu de gras et de fibres.</>
              : <>Des glucides 1 à 4 h avant, avec peu de gras et de fibres. Ajoute ton poids dans le Profil pour avoir la quantité.</>}
            {need > 0 && <Ideas list={ideas("gluc", need)} unit="g de glucides" />}
            {during && <span className="block">Pendant : {during}.</span>}
            {p.ajout_kcal > 0 && <span className="block text-slate-500">Une fois faite, ton objectif montera d'environ {fmt(p.ajout_kcal)} kcal.</span>}
          </Advice>
        );
      })}
    </div>
  );
}

function Advice({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="rounded-xl bg-slate-50 px-3 py-2 text-slate-700">
      <div className="font-medium text-slate-900">{title}{hint && <span className="font-normal text-slate-500"> · {hint}</span>}</div>
      <div>{children}</div>
    </div>
  );
}

function Ideas({ list, unit }: { list: Suggestion[]; unit: string }) {
  if (!list.length) return null;
  return (
    <span className="block">
      Au frigo : {list.map((s, i) => <span key={s.key}>{i > 0 && ", "}{s.nom} {s.quantite} <span className="text-slate-500">({s.grammes} {i ? "g" : unit})</span></span>)}
    </span>
  );
}
