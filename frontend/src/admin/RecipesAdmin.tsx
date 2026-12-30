import { useMemo, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Clock, Plus, Search, Trash2, Users } from "lucide-react";
import { api } from "../api/client";
import { useIngredients, useRecipes } from "../api/queries";
import type { Recipe, RecipeInput, TypeMesure } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import FoodPicker from "../components/FoodPicker";
import Modal from "../components/Modal";
import { useToast } from "../components/Toast";
import { Card, ConfirmButton, Empty, Field, Segmented, Spinner, Stat } from "../components/ui";
import { fmt, recipeMacros } from "../lib/nutrition";
import { searchKey } from "../lib/text";
import { parseNum, useInvalidateCatalog } from "./catalog";
import { OwnerBadges, ScopeFilter, addedText, canEditItem, inScope, type CatalogMode, type CatalogScope } from "./CatalogBits";

const NO_COUNTS = new Map<number, number>();

function recipeExtras(recipe: Recipe) {
  const extras = new Map<string, { valeur: number; unite: string }>();
  for (const ri of recipe.ingredients) {
    if (!ri.par_defaut) continue;   // options : non comptées
    const grams = ri.type_mesure === "unite" ? ri.quantite * (ri.ingredient.quantite_defaut ?? 0) : ri.quantite;
    for (const n of ri.ingredient.nutriments) {
      const e = extras.get(n.nutriment.nom) ?? { valeur: 0, unite: n.nutriment.unite };
      e.valeur += (n.valeur * grams) / 100;
      extras.set(n.nutriment.nom, e);
    }
  }
  return [...extras.entries()].sort((a, b) => a[0].localeCompare(b[0], "fr"));
}

export default function RecipesAdmin({ mode = "admin" }: { mode?: CatalogMode }) {
  const me = useCurrentUser();
  const recipes = useRecipes({ tous: mode === "admin" });
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<CatalogScope>("miens");

  const rows = useMemo(() => {
    const s = searchKey(search);
    return recipes.list
      .filter((r) => inScope(r, scope, me.id))
      .filter((r) => !s || searchKey(r.nom).includes(s) || searchKey(r.categorie ?? "").includes(s))
      .sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
  }, [recipes.list, search, scope, me.id]);

  const editing = editingId ? recipes.byId.get(editingId) : undefined;
  const emptyText = search ? "Aucune recette ne correspond."
    : scope === "miens" ? "Tu n'as encore ajouté aucune recette : « Nouvelle recette » pour commencer."
      : scope === "a_valider" ? "Aucune recette en attente de validation."
        : "Aucune recette pour l'instant.";

  return (
    <div className="space-y-4">
      <ScopeFilter mode={mode} value={scope} onChange={setScope} mine="Mes recettes" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[14rem] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input className="input pl-9" placeholder="Rechercher une recette…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <button className="btn-primary" onClick={() => setCreating(true)}>
          <Plus className="h-4 w-4" /> Nouvelle recette
        </button>
      </div>

      {recipes.isLoading ? <Spinner /> : !rows.length ? (
        <Card><Empty>{emptyText}</Empty></Card>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {rows.map((r) => {
            const m = recipeMacros(r);
            const portions = r.portions || 1;
            return (
              <li key={r.id}>
                <button className="card w-full text-left transition hover:border-brand-500" onClick={() => setEditingId(r.id)}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-slate-900">{r.nom}</span>
                    <OwnerBadges item={r} mode={mode} meId={me.id} />
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500">
                    {r.categorie && <span>{r.categorie}</span>}
                    <span className="inline-flex items-center gap-1"><Users className="h-3 w-3" /> {portions} portion(s)</span>
                    {r.temps_preparation ? <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" /> {r.temps_preparation} min</span> : null}
                    <span>{r.ingredients.length} ingrédient(s)</span>
                  </div>
                  <div className="mt-2 text-sm text-slate-700">
                    {r.ingredients.length ? `${fmt(m.cal / portions)} kcal par portion · P ${fmt(m.prot / portions, 1)} g` : "Aucun ingrédient"}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {creating && (
        <Modal title="Nouvelle recette" onClose={() => setCreating(false)}>
          <CreateRecipe onCreated={(id) => { setCreating(false); setEditingId(id); }} onCancel={() => setCreating(false)} />
        </Modal>
      )}
      {editing && (
        <Modal title={editing.nom} onClose={() => setEditingId(null)} wide>
          {canEditItem(editing, mode, me.id)
            ? <EditRecipe recipe={editing} onDeleted={() => setEditingId(null)} />
            : <RecipeView recipe={editing} />}
        </Modal>
      )}
    </div>
  );
}

function RecipeForm({ initial, submitLabel, pending, onSubmit, onCancel }: {
  initial?: Partial<RecipeInput>;
  submitLabel: string;
  pending?: boolean;
  onSubmit: (v: RecipeInput) => void;
  onCancel?: () => void;
}) {
  const [f, setF] = useState({
    nom: initial?.nom ?? "",
    categorie: initial?.categorie ?? "",
    portions: String(initial?.portions ?? 1),
    temps: initial?.temps_preparation ? String(initial.temps_preparation) : "",
    description: initial?.description ?? "",
  });
  const set = (key: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [key]: e.target.value });

  function submit(e: FormEvent) {
    e.preventDefault();
    const portions = parseNum(f.portions);
    const temps = parseNum(f.temps);
    onSubmit({
      nom: f.nom.trim(),
      categorie: f.categorie.trim() || null,
      portions: portions && portions > 0 ? Math.round(portions) : 1,
      temps_preparation: temps && temps > 0 ? Math.round(temps) : null,
      description: f.description.trim() || null,
    });
  }

  return (
    <form className="space-y-3" onSubmit={submit}>
      <Field label="Nom"><input className="input" required value={f.nom} onChange={set("nom")} /></Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label="Catégorie" hint="plat, dessert…"><input className="input" value={f.categorie} onChange={set("categorie")} /></Field>
        <Field label="Portions"><input className="input" type="number" min={1} step={1} value={f.portions} onChange={set("portions")} /></Field>
        <Field label="Préparation (min)"><input className="input" type="number" min={0} step={5} value={f.temps} onChange={set("temps")} /></Field>
      </div>
      <Field label="Description / étapes"><textarea className="input min-h-[5rem]" value={f.description} onChange={set("description")} /></Field>
      <div className="flex justify-end gap-2">
        {onCancel && <button type="button" className="btn-secondary" onClick={onCancel}>Annuler</button>}
        <button type="submit" className="btn-primary" disabled={pending}>{submitLabel}</button>
      </div>
    </form>
  );
}

function CreateRecipe({ onCreated, onCancel }: { onCreated: (id: number) => void; onCancel: () => void }) {
  const invalidate = useInvalidateCatalog();
  const toast = useToast();
  const create = useMutation({
    mutationFn: (v: RecipeInput) => api<Recipe>("/recipes/", { method: "POST", body: v }),
    onSuccess: (r) => { invalidate(); toast(`Recette « ${r.nom} » créée : ajoute maintenant ses ingrédients`); onCreated(r.id); },
    onError: (e) => toast(e.message, "error"),
  });
  return <RecipeForm submitLabel="Créer" pending={create.isPending} onSubmit={(v) => create.mutate(v)} onCancel={onCancel} />;
}

/** Fiche en lecture seule : une recette du catalogue ajoutée par quelqu'un d'autre. */
function RecipeView({ recipe }: { recipe: Recipe }) {
  return (
    <div className="space-y-5 text-sm">
      <RecipeNutrition recipe={recipe} />
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-600">
        {recipe.categorie && <span>{recipe.categorie}</span>}
        <span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5" /> {recipe.portions || 1} portion(s)</span>
        {recipe.temps_preparation ? <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" /> {recipe.temps_preparation} min</span> : null}
      </div>
      <div>
        <div className="label">Ingrédients</div>
        {recipe.ingredients.length ? (
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {recipe.ingredients.map((ri) => (
              <li key={ri.id} className="flex items-center gap-3 px-3 py-2">
                <span className={`flex-1 ${ri.par_defaut ? "" : "text-slate-500"}`}>
                  {ri.ingredient.nom}
                  {!ri.par_defaut && <span className="badge ml-1.5 bg-slate-100 align-middle text-slate-500">option</span>}
                </span>
                <span className="text-slate-600">
                  {ri.type_mesure === "unite" ? `${fmt(ri.quantite, 1)} unité(s)` : `${fmt(ri.quantite, 1)} ${ri.ingredient.unite}`}
                </span>
              </li>
            ))}
          </ul>
        ) : <p className="text-slate-500">Aucun ingrédient.</p>}
      </div>
      {recipe.description && (
        <div>
          <div className="label">Description / étapes</div>
          <p className="whitespace-pre-line text-slate-700">{recipe.description}</p>
        </div>
      )}
      <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500">
        Recette du catalogue : tu peux la préparer, mais seules tes propres recettes sont modifiables.
        {addedText(recipe, true) && <span className="mt-0.5 block">{addedText(recipe, true)}.</span>}
      </p>
    </div>
  );
}

function EditRecipe({ recipe, onDeleted }: { recipe: Recipe; onDeleted: () => void }) {
  const invalidate = useInvalidateCatalog();
  const toast = useToast();

  const save = useMutation({
    mutationFn: (v: RecipeInput) => api(`/recipes/${recipe.id}`, { method: "PUT", body: v }),
    onSuccess: () => { invalidate(); toast("Recette enregistrée"); },
    onError: (e) => toast(e.message, "error"),
  });
  const remove = useMutation({
    mutationFn: () => api(`/recipes/${recipe.id}`, { method: "DELETE" }),
    onSuccess: () => { invalidate(); toast(`« ${recipe.nom} » supprimée`); onDeleted(); },
    onError: (e) => toast(e.message, "error"),
  });

  return (
    <div className="space-y-6">
      <RecipeNutrition recipe={recipe} />
      <RecipeIngredients recipe={recipe} />
      <div className="border-t border-slate-200 pt-4">
        <div className="label">Informations</div>
        <RecipeForm key={recipe.id} initial={recipe} submitLabel="Enregistrer" pending={save.isPending} onSubmit={(v) => save.mutate(v)} />
      </div>
      {!recipe.valide && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
          À valider : visible seulement par {recipe.created_by_nom ?? "la personne qui l'a ajoutée"} pour l'instant.
        </p>
      )}
      {addedText(recipe, true) && <p className="text-xs text-slate-500">{addedText(recipe, true)}.</p>}
      <div className="border-t border-slate-200 pt-4">
        <ConfirmButton label="Supprimer la recette" disabled={remove.isPending} onConfirm={() => remove.mutate()} />
      </div>
    </div>
  );
}

function RecipeNutrition({ recipe }: { recipe: Recipe }) {
  if (!recipe.ingredients.length) return null;
  const m = recipeMacros(recipe);
  const portions = recipe.portions || 1;
  const extras = recipeExtras(recipe);
  return (
    <div className="rounded-xl bg-slate-50 p-4">
      <div className="mb-3 text-xs text-slate-500">
        Recette entière ({portions} portion(s)){recipe.ingredients.some((ri) => !ri.par_defaut) && ", sans les options"}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Calories" value={`${fmt(m.cal)} kcal`} hint={portions > 1 ? `${fmt(m.cal / portions)} / portion` : undefined} />
        <Stat label="Protéines" value={`${fmt(m.prot, 1)} g`} hint={portions > 1 ? `${fmt(m.prot / portions, 1)} / portion` : undefined} />
        <Stat label="Glucides" value={`${fmt(m.gluc, 1)} g`} hint={portions > 1 ? `${fmt(m.gluc / portions, 1)} / portion` : undefined} />
        <Stat label="Lipides" value={`${fmt(m.lip, 1)} g`} hint={portions > 1 ? `${fmt(m.lip / portions, 1)} / portion` : undefined} />
      </div>
      {extras.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-200 pt-3 text-xs text-slate-600">
          {extras.map(([nom, e]) => <span key={nom}>{nom} : <b>{fmt(e.valeur, 2)} {e.unite}</b></span>)}
        </div>
      )}
    </div>
  );
}

function RecipeIngredients({ recipe }: { recipe: Recipe }) {
  const ingredients = useIngredients();
  const invalidate = useInvalidateCatalog();
  const toast = useToast();
  const [ingredientId, setIngredientId] = useState<number | null>(null);
  const [mesure, setMesure] = useState<TypeMesure>("poids");
  const [quantite, setQuantite] = useState("100");
  const [parDefaut, setParDefaut] = useState(true);
  const ing = ingredientId ? ingredients.byId.get(ingredientId) : undefined;

  const add = useMutation({
    mutationFn: () => api(`/recipes/${recipe.id}/ingredients`, {
      method: "POST",
      body: { ingredient_id: ingredientId, quantite: parseNum(quantite), type_mesure: mesure, par_defaut: parDefaut },
    }),
    onSuccess: () => { invalidate(); toast(`${ing?.nom} ajouté`); },
    onError: (e) => toast(e.message, "error"),
  });
  const remove = useMutation({
    mutationFn: (iid: number) => api(`/recipes/${recipe.id}/ingredients/${iid}`, { method: "DELETE" }),
    onSuccess: invalidate,
    onError: (e) => toast(e.message, "error"),
  });
  const toggle = useMutation({
    mutationFn: ({ iid, par_defaut }: { iid: number; par_defaut: boolean }) =>
      api(`/recipes/${recipe.id}/ingredients/${iid}`, { method: "PUT", body: { par_defaut } }),
    onSuccess: invalidate,
    onError: (e) => toast(e.message, "error"),
  });

  function choose(id: number) {
    setIngredientId(id);
    setMesure("poids");
    setQuantite(String(ingredients.byId.get(id)?.quantite_defaut ?? 100));
  }

  return (
    <div>
      <div className="label">Ingrédients</div>
      <p className="mb-2 text-xs text-slate-500">
        Décoche « par défaut » pour une option (ex. seitan ou steak végétal) : proposée à la préparation, décochée,
        et pas comptée dans la recette.
      </p>
      {recipe.ingredients.length ? (
        <ul className="mb-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
          {recipe.ingredients.map((ri) => (
            <li key={ri.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <span className={`min-w-0 flex-1 ${ri.par_defaut ? "" : "text-slate-500"}`}>
                {ri.ingredient.nom}
                {!ri.par_defaut && <span className="badge ml-1.5 bg-slate-100 align-middle text-slate-500">option</span>}
              </span>
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-brand-600"
                  checked={ri.par_defaut}
                  disabled={toggle.isPending}
                  onChange={(e) => toggle.mutate({ iid: ri.ingredient_id, par_defaut: e.target.checked })}
                />
                par défaut
              </label>
              <span className="text-slate-600">
                {ri.type_mesure === "unite" ? `${fmt(ri.quantite, 1)} unité(s)` : `${fmt(ri.quantite, 1)} ${ri.ingredient.unite}`}
              </span>
              <button className="btn-ghost" aria-label={`Retirer ${ri.ingredient.nom}`} disabled={remove.isPending} onClick={() => remove.mutate(ri.ingredient_id)}>
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 text-sm text-slate-500">Aucun ingrédient pour l'instant.</p>
      )}

      <form
        className="space-y-3 rounded-xl border border-dashed border-slate-300 p-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          const q = parseNum(quantite);
          if (!ingredientId || !q || q <= 0) return toast("Choisis un ingrédient et une quantité", "error");
          add.mutate();
        }}
      >
        <FoodPicker label="Ajouter un ingrédient" items={ingredients.list} counts={NO_COUNTS} value={ingredientId} onChange={choose} />
        <div className="flex flex-wrap items-end gap-3">
          {ing?.quantite_defaut ? (
            <Segmented
              value={mesure}
              onChange={(m) => { setMesure(m); setQuantite(m === "unite" ? "1" : String(ing.quantite_defaut ?? 100)); }}
              options={[{ value: "poids", label: `Poids (${ing.unite})` }, { value: "unite", label: "Unité" }]}
            />
          ) : null}
          <div className="w-32">
            <Field label={mesure === "unite" ? "Nombre" : `Quantité (${ing?.unite ?? "g"})`}>
              <input className="input" type="number" min={0} step="any" value={quantite} onChange={(e) => setQuantite(e.target.value)} />
            </Field>
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 pb-2.5 text-sm text-slate-700">
            <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={parDefaut} onChange={(e) => setParDefaut(e.target.checked)} />
            Coché par défaut
          </label>
          <button type="submit" className="btn-secondary" disabled={add.isPending}><Plus className="h-4 w-4" /> Ajouter</button>
        </div>
      </form>
    </div>
  );
}
