import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChefHat, ChevronDown, ChevronRight, Lightbulb, ShoppingCart, Utensils } from "lucide-react";
import { api } from "../api/client";
import { useMealIdeas, useMealLogs } from "../api/queries";
import type { MealIdea, MealIdeas as Ideas, Moment } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import { todayISO } from "../lib/dates";
import { EXPIRY_STYLES, type ExpiryLevel } from "../lib/fridge";
import { euros } from "../lib/money";
import { fmt } from "../lib/nutrition";
import FoodThumb from "./FoodThumb";
import { PrepareRecipeModal, type InitialRecipe } from "./Preparation";
import { useAddMeals } from "./QuickMeals";
import { useToast } from "./Toast";
import { Card, ErrorMessage, Spinner } from "./ui";

const SHOWN = 3;
const QUESTION: Record<Moment, string> = {
  matin: "Je mange quoi ce matin ?", midi: "Je mange quoi ce midi ?", soir: "Je mange quoi ce soir ?", snack: "Une idée de snack ?",
};

const before = (days: number) => (days <= 0 ? "aujourd'hui" : days === 1 ? "demain" : `dans ${days} jours`);
const level = (days: number): ExpiryLevel => (days <= 0 ? "expired" : days <= 2 ? "urgent" : "soon");
const list = (names: string[]) => names.join(", ");

/** Pourquoi cette idée : ce qu'elle finit, ce qu'on a déjà. */
function why(idea: MealIdea): string {
  if (idea.type === "plat") return `Déjà prêt au frigo, il reste ${fmt(idea.reste, 1)} portion${idea.reste > 1 ? "s" : ""}`;
  if (idea.type === "assiette") return idea.aliments.map((a) => `${a.nom} ${fmt(a.quantite)} ${a.unite}`).join(" + ");
  if (idea.a_finir.length) return `Utilise ${idea.a_finir.map((a, i) => `${a.nom} (${i ? "" : "périme "}${before(a.jours)})`).join(", ")}`;
  return idea.manque.length ? "Presque tout est au frigo" : "Tout est au frigo";
}

function Remaining({ data }: { data: Ideas }) {
  const r = data.restant;
  if (!r) return null;
  if (r.calories <= 0) return <p className="text-sm text-slate-600">Ton objectif de calories est atteint pour aujourd'hui.</p>;
  return (
    <p className="text-sm text-slate-600">
      Il te reste <b className="text-slate-900">{fmt(r.calories)} kcal</b>
      {r.proteines !== null && r.proteines > 0 && <> et <b className="text-slate-900">{fmt(r.proteines)} g de protéines</b></>} pour aujourd'hui.
    </p>
  );
}

/** Repas : idées pour ce moment d'aujourd'hui, avec le bouton qui va avec. Repliées d'office : noter un repas reste à portée de main. */
export default function MealIdeas({ moment }: { moment: Moment }) {
  const user = useCurrentUser();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { data, isLoading, error } = useMealIdeas(moment);
  const [params] = useSearchParams();
  const [open, setOpen] = useState(params.has("idees"));   // depuis l'accueil : déjà ouvertes
  const [all, setAll] = useState(false);
  const [cooking, setCooking] = useState<InitialRecipe | null>(null);
  const addMeals = useAddMeals();
  const date = todayISO();

  const shop = useMutation({
    mutationFn: (i: { recipe_id: number; portions: number }) => api<{ a_acheter: string[] }>(`/users/${user.id}/courses/recette`, { method: "POST", body: i }),
    onSuccess: (r) => toast(r.a_acheter.length ? `🛒 Dans ta liste de courses : ${list(r.a_acheter)}` : "Il ne manque rien au frigo"),
    onError: (e) => toast(e.message, "error"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["fridge", "courses"] }),
  });

  const ideas = data?.idees ?? [];
  const eaten = data?.deja_mange ?? [];
  const shown = all ? ideas : ideas.slice(0, SHOWN);
  const busy = addMeals.isPending;
  const base = { date, moment, recipe_id: null, ingredient_id: null, type_mesure: "poids" as const, notes: null };

  return (
    <Card>
      <button type="button" className="flex w-full items-center justify-between gap-3 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="min-w-0">
          <span className="card-title mb-0 flex items-center gap-1.5"><Lightbulb className="h-4 w-4 shrink-0 text-amber-500" /> {QUESTION[moment]}</span>
          {!open && ideas.length > 0 && <span className="mt-1 block truncate text-sm text-slate-600">{list(ideas.slice(0, SHOWN).map((i) => i.nom))}</span>}
        </span>
        <ChevronDown className={`h-5 w-5 shrink-0 text-slate-400 transition ${open ? "rotate-180" : ""}`} />
      </button>
      {cooking && <PrepareRecipeModal eatNow={{ date, moment }} initial={cooking} onClose={() => setCooking(null)} onDone={() => undefined} />}
      {!open ? null : isLoading ? <Spinner label="On regarde dans ton frigo…" /> : error ? <ErrorMessage error={error} /> : !data ? null : !ideas.length ? (
        <p className="mt-3 text-sm text-slate-500">
          {data.frigo_vide
            ? <>Ton frigo est vide. <Link to="/frigo" className="font-medium text-brand-700">Ajoute ce que tu as →</Link></>
            : eaten.length
              ? `Rien à proposer sans reprendre ce que tu as déjà mangé aujourd'hui : ${list(eaten)}.`
              : "Rien à proposer pour ce repas avec ce qu'il y a au frigo."}
        </p>
      ) : (
        <div className="mt-3 space-y-2">
          <Remaining data={data} />
          <ul className="divide-y divide-slate-100">
            {shown.map((idea) => (
              <li key={`${idea.type}${idea.type === "assiette" ? "" : idea.recipe_id}`} className="flex flex-wrap items-start gap-3 py-3 sm:flex-nowrap">
                <FoodThumb nom={idea.nom} recipe={idea.type !== "assiette"} />
                <div className="min-w-0 flex-1 basis-48">
                  <div className="text-sm font-medium text-slate-900">
                    {idea.nom}
                    {idea.jours !== null && <span className={`badge ml-1.5 align-middle ${EXPIRY_STYLES[level(idea.jours)]}`}>à finir {before(idea.jours)}</span>}
                  </div>
                  <div className="text-sm text-slate-600">{why(idea)}</div>
                  {idea.type === "recette" && idea.manque.length > 0 && (
                    <div className="text-sm text-amber-800">Il manque : {idea.manque.map((m) => `${m.nom} (${fmt(m.quantite)} ${m.unite})`).join(", ")}</div>
                  )}
                  <div className="text-xs text-slate-500">
                    {[
                      `${fmt(idea.calories)} kcal et ${fmt(idea.proteines)} g de protéines${idea.type === "recette" ? " par portion" : ""}`,
                      idea.type === "recette" && idea.temps_preparation ? `${idea.temps_preparation} min` : null,
                      idea.type === "recette" && idea.cout !== null ? `environ ${euros(idea.cout)} la portion` : null,
                    ].filter(Boolean).join(" · ")}
                  </div>
                  {idea.type === "recette" && idea.a_verifier.length > 0 && <div className="text-xs text-slate-500">À vérifier chez toi : {list(idea.a_verifier)}</div>}
                </div>
                <div className="flex w-full shrink-0 flex-wrap gap-2 pl-12 sm:w-44 sm:flex-col sm:pl-0">
                  {idea.type === "plat" && (
                    <button type="button" className="btn-primary px-3 py-1.5" disabled={busy}
                      onClick={() => addMeals.mutate([{ ...base, recipe_id: idea.recipe_id, fridge_item_id: idea.fridge_item_id, quantite: idea.portions }])}>
                      <Utensils className="h-4 w-4" /> Manger {fmt(idea.portions, 1)} portion
                    </button>
                  )}
                  {idea.type === "assiette" && (
                    <button type="button" className="btn-primary px-3 py-1.5" disabled={busy}
                      onClick={() => addMeals.mutate(idea.aliments.map((a) => ({ ...base, ingredient_id: a.ingredient_id, quantite: a.quantite })))}>
                      <Utensils className="h-4 w-4" /> Noter ce repas
                    </button>
                  )}
                  {idea.type === "recette" && idea.manque.length > 0 && (
                    <button type="button" className="btn-secondary px-3 py-1.5" disabled={shop.isPending}
                      onClick={() => shop.mutate({ recipe_id: idea.recipe_id, portions: idea.portions })}>
                      <ShoppingCart className="h-4 w-4" /> Aux courses
                    </button>
                  )}
                  {idea.type === "recette" && (
                    <button type="button" className={`${idea.manque.length ? "btn-ghost" : "btn-primary"} px-3 py-1.5`}
                      onClick={() => setCooking({ recipeId: idea.recipe_id, portions: idea.portions })}>
                      <ChefHat className="h-4 w-4" /> {idea.manque.length ? "Cuisiner sans" : "Cuisiner"}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {ideas.length > SHOWN && (
            <button type="button" className="btn-ghost -ml-2 text-brand-700" onClick={() => setAll(!all)}>
              {all ? "Montrer moins d'idées" : `Voir ${ideas.length - SHOWN} autre${ideas.length - SHOWN > 1 ? "s" : ""} idée${ideas.length - SHOWN > 1 ? "s" : ""}`}
            </button>
          )}
          {eaten.length > 0 && <p className="text-xs text-slate-500">Pas reproposé, car déjà mangé aujourd'hui : {list(eaten)}.</p>}
        </div>
      )}
    </Card>
  );
}

/** Midi dès 11 h, soir dès 16 h ; en dehors, l'accueil ne propose rien. */
function nextMeal(hour = new Date().getHours()): Moment | null {
  return hour >= 11 && hour < 14 ? "midi" : hour >= 16 && hour < 22 ? "soir" : null;
}

/** Accueil : les trois premières idées, tant que ce repas n'est pas noté. */
export function HomeMealIdeas() {
  const moment = nextMeal();
  const meals = useMealLogs({ date: todayISO() });
  const open = moment !== null && !!meals.data && !meals.data.some((m) => m.moment === moment);
  const { data } = useMealIdeas(moment ?? "soir", open);
  if (!open || !data?.idees.length) return null;
  return (
    <Link to="/repas?idees=1" className="card block transition hover:border-slate-300">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="card-title mb-0 inline-flex items-center gap-1.5"><Lightbulb className="h-4 w-4 text-amber-500" /> {QUESTION[moment]}</h2>
        <ChevronRight className="h-5 w-5 text-slate-400" />
      </div>
      <ul className="space-y-1.5">
        {data.idees.slice(0, SHOWN).map((idea) => (
          <li key={`${idea.type}${idea.type === "assiette" ? "" : idea.recipe_id}`} className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0">
              <span className="font-medium text-slate-900">{idea.nom}</span>
              <span className="text-slate-500"> · {idea.type === "recette" && idea.manque.length ? `il manque ${list(idea.manque.map((m) => m.nom))}` : why(idea)}</span>
            </span>
            <span className="shrink-0 tabular-nums text-slate-500">{fmt(idea.calories)} kcal</span>
          </li>
        ))}
      </ul>
    </Link>
  );
}
