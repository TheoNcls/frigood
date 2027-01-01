import { lazy, Suspense, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Repeat2, Trash2 } from "lucide-react";
import { api } from "../api/client";
import { useFridge, useIngredients, useMealLogs, useRecipes } from "../api/queries";
import type { Ingredient, MealLog, MealLogCreate, Moment, TypeMesure } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import FoodPicker from "../components/FoodPicker";
import { FoodName, FoodSheetModal } from "../components/FoodSheet";
import FoodThumb from "../components/FoodThumb";
import MealIdeas from "../components/MealIdeas";
import Modal from "../components/Modal";
import { DishPicker, PrepareRecipeModal } from "../components/Preparation";
import QuickMeals, { copyOf, useAddMeals } from "../components/QuickMeals";
import { useToast } from "../components/Toast";
import DayNutritionTiles from "../components/DayNutrition";
import { Card, Empty, ErrorMessage, Field, PageHeader, Segmented, Spinner } from "../components/ui";
import { formatLong, todayISO } from "../lib/dates";
import {
  MOMENTS, MOMENT_LABELS, defaultMoment, describeLog, fmt, logMacros, logParts,
} from "../lib/nutrition";
import { usePickerIngredients, useUsageCounts } from "../lib/usage";

// Caméra et lecteur de code-barre chargés seulement au premier scan
const ScanFoodModal = lazy(() => import("../components/ScanFoodModal"));

export default function Meals() {
  const user = useCurrentUser();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [date, setDate] = useState(todayISO());
  const ingredients = useIngredients();
  const recipes = useRecipes();
  const meals = useMealLogs({ date });
  const fridge = useFridge();
  const usage = useUsageCounts();

  const [moment, setMoment] = useState<Moment>(defaultMoment());
  const [kind, setKind] = useState<"recette" | "ingredient">("ingredient");
  const [dishId, setDishId] = useState<number | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [ingredientId, setIngredientId] = useState<number | null>(null);
  const [mesure, setMesure] = useState<TypeMesure>("poids");
  const [quantite, setQuantite] = useState("100");
  const [notes, setNotes] = useState("");
  const [scanning, setScanning] = useState(false);
  const [deleting, setDeleting] = useState<MealLog | null>(null);
  const [sheet, setSheet] = useState<Ingredient | null>(null);   // fiche d'aliment ouverte

  // Plat du frigo dont on prend une part (disparaît du frigo quand il est terminé)
  const dish = dishId ? (fridge.data ?? []).find((f) => f.id === dishId && f.recipe_id) : undefined;
  const ingredient = ingredientId ? ingredients.byId.get(ingredientId) : undefined;

  const fridgeIngIds = useMemo(() => new Set((fridge.data ?? []).flatMap((f) => (f.ingredient_id ? [f.ingredient_id] : []))), [fridge.data]);
  // Option du profil : seulement ses ingrédients, ceux déjà mangés ou passés par le frigo (+ celui qu'on vient de scanner)
  const { list: pickerIngredients, persoOnly } = usePickerIngredients(ingredientId);
  const fridgeRecIds = useMemo(() => new Set((fridge.data ?? []).flatMap((f) => (f.recipe_id ? [f.recipe_id] : []))), [fridge.data]);

  // L'ingrédient scanné est passé directement : il peut venir d'être créé et ne pas encore être dans la liste
  function chooseIngredient(id: number, ing = ingredients.byId.get(id)) {
    setIngredientId(id);
    setMesure("poids");
    setQuantite(String(ing?.quantite_defaut ?? 100));
  }

  function chooseMesure(m: TypeMesure) {
    setMesure(m);
    setQuantite(m === "unite" ? "1" : String(ingredient?.quantite_defaut ?? 100));
  }

  function chooseKind(k: "recette" | "ingredient") {
    setKind(k);
    setMesure("poids");
    setQuantite(k === "recette" ? "1" : String(ingredient?.quantite_defaut ?? 100));
  }

  function chooseDish(id: number) {
    setDishId(id);
    setQuantite("1");
  }

  const addMeal = useMutation({
    mutationFn: (payload: MealLogCreate) => api<MealLog>(`/users/${user.id}/meal_logs/`, { method: "POST", body: payload }),
    onSuccess: (log) => {
      queryClient.invalidateQueries({ queryKey: ["meal_logs"] });
      queryClient.invalidateQueries({ queryKey: ["fridge"] });
      queryClient.invalidateQueries({ queryKey: ["fridge_history"] });
      toast(log.fridge_updates.length ? `Repas ajouté ! 🧊 Retiré du frigo : ${log.fridge_updates.join(", ")}` : "Repas ajouté !");
      setNotes("");
    },
    onError: (e) => toast(e.message, "error"),
  });

  const addAgain = useAddMeals();

  const deleteMeal = useMutation({
    mutationFn: ({ id, annulerPlat }: { id: number; annulerPlat: boolean }) =>
      api<{ fridge_updates: string[] }>(`/meal_logs/${id}`, { method: "DELETE", query: { annuler_plat: annulerPlat } }),
    onSuccess: ({ fridge_updates }) => {
      queryClient.invalidateQueries({ queryKey: ["meal_logs"] });
      queryClient.invalidateQueries({ queryKey: ["fridge"] });
      queryClient.invalidateQueries({ queryKey: ["fridge_history"] });
      toast(fridge_updates.length ? `Repas supprimé. 🧊 Remis au frigo : ${fridge_updates.join(", ")}` : "Repas supprimé");
      setDeleting(null);
    },
    onError: (e) => toast(e.message, "error"),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const q = parseFloat(quantite);
    if (!Number.isFinite(q) || q <= 0) return toast("Indique une quantité positive", "error");
    if (kind === "recette" && !dish) return toast("Choisis un plat préparé", "error");
    if (kind === "ingredient" && !ingredientId) return toast("Choisis un ingrédient", "error");
    addMeal.mutate({
      date,
      moment,
      recipe_id: kind === "recette" ? dish!.recipe_id : null,
      fridge_item_id: kind === "recette" ? dish!.id : null,
      ingredient_id: kind === "ingredient" ? ingredientId : null,
      quantite: q,
      type_mesure: kind === "ingredient" ? mesure : "poids",
      notes: notes.trim() || null,
    });
  }

  // Ce que le repas a pris au frigo : « 100 g », « 1 portion(s) »
  const takenLabel = (log: MealLog) => log.recipe_id
    ? `${fmt(log.pris_au_frigo, 1)} portion(s)`
    : `${fmt(log.pris_au_frigo)} ${ingredients.byId.get(log.ingredient_id ?? -1)?.unite ?? "g"}`;

  const logs = [...(meals.data ?? [])].sort((a, b) => MOMENTS.indexOf(a.moment) - MOMENTS.indexOf(b.moment));
  const preview = logMacros(
    {
      recipe_id: kind === "recette" ? dish?.recipe_id ?? null : null,
      ingredient_id: kind === "ingredient" ? ingredientId : null,
      quantite: parseFloat(quantite) || 0,
      type_mesure: mesure,
      preparation: kind === "recette" ? dish?.preparation : null,
    },
    ingredients.byId, recipes.byId,
  );

  return (
    <div className="space-y-4">
      {scanning && (
        <Suspense fallback={null}>
          <ScanFoodModal onSelect={(ing) => chooseIngredient(ing.id, ing)} onClose={() => setScanning(false)} />
        </Suspense>
      )}
      {preparing && <PrepareRecipeModal eatNow={{ date, moment }} onClose={() => setPreparing(false)} onDone={() => setDishId(null)} />}
      {sheet && <FoodSheetModal ingredient={sheet} onClose={() => setSheet(null)} />}
      {deleting && (
        <Modal title="Supprimer ce repas ?" onClose={() => setDeleting(null)}>
          <p className="text-sm text-slate-600">
            {describeLog(deleting, ingredients.byId, recipes.byId)}
            <br />
            {deleting.pris_au_frigo > 0
              ? `🧊 Pris au frigo : ${takenLabel(deleting)}, qui y reviendra.`
              : "Rien n'avait été pris au frigo : rien n'y sera remis."}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button className="btn-primary" disabled={deleteMeal.isPending} onClick={() => deleteMeal.mutate({ id: deleting.id, annulerPlat: false })}>
              {deleting.recipe_id && deleting.pris_au_frigo > 0 ? "Supprimer et remettre le plat au frigo" : "Supprimer"}
            </button>
            {deleting.preparation_id && (
              <button className="btn-secondary" disabled={deleteMeal.isPending} onClick={() => deleteMeal.mutate({ id: deleting.id, annulerPlat: true })}>
                Annuler aussi le plat et remettre ses ingrédients
              </button>
            )}
            <button className="btn-ghost" onClick={() => setDeleting(null)}>Garder</button>
          </div>
        </Modal>
      )}
      <PageHeader
        title="Repas"
        subtitle={formatLong(date)}
        action={<input type="date" className="input w-auto" value={date} max={todayISO()} onChange={(e) => e.target.value && setDate(e.target.value)} />}
      />

      <Card title="Bilan du jour">
        {/* Comme à l'accueil : nutriments suivis en plus, et chaque tuile montre ce qui l'apporte */}
        <DayNutritionTiles date={date} logs={logs} showRemaining={date === todayISO()} dateLabel={date === todayISO() ? "Aujourd'hui" : formatLong(date)} />
      </Card>

      <QuickMeals date={date} moment={moment} />

      {/* Seulement pour aujourd'hui : le frigo est celui de maintenant */}
      {date === todayISO() && <MealIdeas key={moment} moment={moment} />}

      <div className="grid gap-4 lg:grid-cols-5">
        <Card title="Ajouter un repas" className="lg:col-span-2">
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-3">
              <Field label="Moment">
                <select className="input" value={moment} onChange={(e) => setMoment(e.target.value as Moment)}>
                  {MOMENTS.map((m) => <option key={m} value={m}>{MOMENT_LABELS[m]}</option>)}
                </select>
              </Field>
              <div>
                <span className="label">Type</span>
                <Segmented
                  full
                  value={kind}
                  onChange={chooseKind}
                  options={[{ value: "ingredient", label: "Ingrédient" }, { value: "recette", label: "Recette" }]}
                />
              </div>
            </div>

            {kind === "recette" ? (
              <DishPicker value={dish?.id ?? null} onChange={chooseDish} onPrepare={() => setPreparing(true)} />
            ) : (
              <div>
                <FoodPicker
                  label="Ingrédient"
                  items={pickerIngredients}
                  counts={usage.ingredients}
                  inFridge={fridgeIngIds}
                  value={ingredientId}
                  onChange={chooseIngredient}
                  onScan={() => setScanning(true)}
                />
                {persoOnly && (
                  <p className="mt-1 text-xs text-slate-500">
                    Tes ingrédients et ceux que tu as déjà mangés ou mis au frigo. Un nouveau produit : scanne-le.
                  </p>
                )}
              </div>
            )}

            {kind === "ingredient" && ingredient?.quantite_defaut ? (
              <div>
                <span className="label">Mesure</span>
                <Segmented
                  full
                  value={mesure}
                  onChange={chooseMesure}
                  options={[{ value: "poids", label: `Poids (${ingredient.unite})` }, { value: "unite", label: "Unité" }]}
                />
              </div>
            ) : null}

            <Field
              label={kind === "recette" ? "Portions consommées" : mesure === "unite" ? "Nombre d'unités" : `Quantité (${ingredient?.unite ?? "g"})`}
              hint={
                kind === "recette" && dish
                  ? `Il reste ${fmt(dish.quantite, 1)} portion(s) dans ce plat`
                  : kind === "ingredient" && mesure === "unite" && ingredient
                    ? `1 unité ≈ ${ingredient.quantite_defaut} ${ingredient.unite} · enregistré : ${fmt((parseFloat(quantite) || 0) * (ingredient.quantite_defaut ?? 0))} ${ingredient.unite}`
                    : undefined
              }
            >
              <input className="input" type="number" min={0} step="any" value={quantite} onChange={(e) => setQuantite(e.target.value)} />
            </Field>

            <Field label="Notes (optionnel)">
              <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>

            {preview.cal > 0 && (
              <p className="text-xs text-slate-500">
                ≈ {fmt(preview.cal)} kcal · P {fmt(preview.prot, 1)} g · G {fmt(preview.gluc, 1)} g · L {fmt(preview.lip, 1)} g
              </p>
            )}

            <button type="submit" className="btn-primary w-full" disabled={addMeal.isPending}>
              {addMeal.isPending ? "Ajout…" : "Ajouter"}
            </button>
          </form>
        </Card>

        <Card title="Repas de la journée" className="lg:col-span-3">
          {meals.isLoading ? <Spinner /> : meals.error ? <ErrorMessage error={meals.error} /> : !logs.length ? (
            <Empty>Aucun repas enregistré pour cette journée.</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {logs.map((log) => {
                const m = logMacros(log, ingredients.byId, recipes.byId);
                const ing = log.ingredient_id ? ingredients.byId.get(log.ingredient_id) : undefined;
                const { nom, quantite: amount } = logParts(log, ingredients.byId, recipes.byId);
                // Refaire une recette : il faut encore un plat préparé au frigo
                const noDish = !!log.recipe_id && !fridgeRecIds.has(log.recipe_id);
                return (
                  <li key={log.id} className="flex items-start gap-3 py-3">
                    <FoodThumb
                      nom={ing?.nom ?? recipes.byId.get(log.recipe_id ?? -1)?.nom ?? ""}
                      categorie={ing?.categorie}
                      imageUrl={ing?.image_url}
                      recipe={!!log.recipe_id}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-slate-900">
                        {ing ? <FoodName ingredient={ing} onOpen={setSheet} /> : nom} {amount}
                        <span className="badge ml-2 bg-slate-100 align-middle text-slate-600">{MOMENT_LABELS[log.moment] ?? log.moment}</span>
                      </div>
                      <div className="text-xs text-slate-500">
                        {fmt(m.cal)} kcal · P {fmt(m.prot, 1)} g · G {fmt(m.gluc, 1)} g · L {fmt(m.lip, 1)} g
                      </div>
                      {log.pris_au_frigo > 0 && <div className="mt-0.5 text-xs text-slate-500">🧊 Pris au frigo : {takenLabel(log)}</div>}
                      {log.notes && <div className="mt-0.5 text-xs italic text-slate-500">{log.notes}</div>}
                    </div>
                    <button
                      className="btn-ghost px-2 text-brand-700"
                      aria-label={`Refaire ce repas (${MOMENT_LABELS[moment]})`}
                      title={noDish ? "Plus de plat préparé au frigo" : `Refaire (${MOMENT_LABELS[moment]})`}
                      disabled={addAgain.isPending || noDish}
                      onClick={() => addAgain.mutate([copyOf(log, date, moment)])}
                    >
                      <Repeat2 className="h-4 w-4" />
                    </button>
                    <button
                      className="btn-ghost px-2"
                      aria-label="Supprimer"
                      disabled={deleteMeal.isPending}
                      onClick={() => setDeleting(log)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
