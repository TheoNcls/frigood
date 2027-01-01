import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { api } from "../api/client";
import { useNutriments } from "../api/queries";
import type { Ingredient, IngredientInput } from "../api/types";
import { FoodBadges } from "../components/FoodBadges";
import FoodThumb from "../components/FoodThumb";
import { useToast } from "../components/Toast";
import { ConfirmButton, Field } from "../components/ui";
import { formatFull } from "../lib/dates";
import { fmt } from "../lib/nutrition";
import IngredientForm from "./IngredientForm";
import { SOURCE_LABELS, parseNum, useInvalidateCatalog } from "./catalog";
import { addedText } from "./CatalogBits";

/** Fiche d'un ingrédient, modifiable ou en lecture seule (Catalogue, administration, et un appui sur un aliment dans Repas). */
export default function IngredientSheet({ ingredient, editable, onSaved, onDeleted }: {
  ingredient: Ingredient;
  editable: boolean;
  /** Après « Enregistrer » ; sans lui, la fiche reste ouverte */
  onSaved?: () => void;
  /** Sans lui, pas de bouton « Supprimer » */
  onDeleted?: () => void;
}) {
  return editable
    ? <EditIngredient ingredient={ingredient} onSaved={onSaved} onDeleted={onDeleted} />
    : <IngredientView ingredient={ingredient} />;
}

/** Fiche en lecture seule : un ingrédient du catalogue ajouté par quelqu'un d'autre. */
function IngredientView({ ingredient: i }: { ingredient: Ingredient }) {
  const per = i.unite === "ml" ? "100 ml" : "100 g";
  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-center gap-3">
        <FoodThumb nom={i.nom} categorie={i.categorie} imageUrl={i.image_url} size="md" />
        <div className="min-w-0">
          {i.categorie && <div className="text-slate-500">{i.categorie}</div>}
          <div className="mt-1"><FoodBadges item={i} /></div>
        </div>
      </div>
      {i.description && <p className="text-slate-600">{i.description}</p>}
      <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-4">
        {([["Calories", i.calories, "kcal"], ["Protéines", i.proteines, "g"], ["Glucides", i.glucides, "g"], ["Lipides", i.lipides, "g"]] as const).map(([label, v, unit]) => (
          <div key={label}>
            <div className="text-xs text-slate-500">{label} / {per}</div>
            <div className="font-semibold text-slate-900">{v !== null ? `${fmt(v, unit === "kcal" ? 0 : 1)} ${unit}` : "—"}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-600">
        <span>Unité : {i.unite}{i.quantite_defaut ? ` · 1 unité ≈ ${fmt(i.quantite_defaut)} ${i.unite}` : ""}</span>
        {i.poids_paquet ? <span>Paquet : {fmt(i.poids_paquet)} {i.unite}</span> : null}
        {i.duree_conservation ? <span>Conservation : {i.duree_conservation} j</span> : null}
      </div>
      {i.nutriments.length > 0 && (
        <div>
          <div className="label">Nutriments (pour {per})</div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-600">
            {[...i.nutriments].sort((a, b) => a.nutriment.nom.localeCompare(b.nutriment.nom, "fr")).map((n) => (
              <span key={n.id}>{n.nutriment.nom} : <b>{fmt(n.valeur, 3)} {n.nutriment.unite}</b></span>
            ))}
          </div>
        </div>
      )}
      {i.composition && <p className="text-xs text-slate-500">Composition : {i.composition}</p>}
      <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500">
        Ingrédient du catalogue : tu peux l'utiliser, mais seuls tes propres ingrédients sont modifiables.
        {addedText(i) && <span className="mt-0.5 block">{addedText(i)}.</span>}
      </p>
    </div>
  );
}

function EditIngredient({ ingredient, onSaved, onDeleted }: { ingredient: Ingredient; onSaved?: () => void; onDeleted?: () => void }) {
  const invalidate = useInvalidateCatalog();
  const toast = useToast();

  const save = useMutation({
    mutationFn: (values: IngredientInput) => api(`/ingredients/${ingredient.id}`, { method: "PUT", body: values }),
    onSuccess: () => { invalidate(); toast("Ingrédient enregistré"); onSaved?.(); },
    onError: (e) => toast(e.message, "error"),
  });

  const remove = useMutation({
    mutationFn: () => api(`/ingredients/${ingredient.id}`, { method: "DELETE" }),
    onSuccess: () => { invalidate(); toast(`« ${ingredient.nom} » supprimé`); onDeleted?.(); },
    onError: (e) => toast(e.message, "error"),
  });

  return (
    <div className="space-y-6">
      <IngredientForm
        key={ingredient.id}
        initial={{
          nom: ingredient.nom,
          description: ingredient.description,
          categorie: ingredient.categorie,
          calories: ingredient.calories,
          proteines: ingredient.proteines,
          glucides: ingredient.glucides,
          lipides: ingredient.lipides,
          unite: ingredient.unite,
          quantite_defaut: ingredient.quantite_defaut,
          poids_paquet: ingredient.poids_paquet,
          duree_conservation: ingredient.duree_conservation,
          nutriscore: ingredient.nutriscore,
          greenscore: ingredient.greenscore,
          nova: ingredient.nova,
          regime: ingredient.regime,
          image_url: ingredient.image_url,
          composition: ingredient.composition,
        }}
        currentId={ingredient.id}
        submitLabel="Enregistrer"
        pending={save.isPending}
        onSubmit={(values) => save.mutate(values)}
      />
      <IngredientNutriments ingredient={ingredient} />
      {!ingredient.valide && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
          À valider : visible seulement par {ingredient.created_by_nom ?? "la personne qui l'a ajouté"} pour l'instant.
        </p>
      )}
      {(ingredient.sources.length > 0 || addedText(ingredient)) && (
        <div className="text-xs text-slate-500">
          {addedText(ingredient) && <span className="mr-2">{addedText(ingredient)}.</span>}
          {ingredient.sources.length > 0 && "Source : "}
          {ingredient.sources.map((s) => (
            <span key={s.id} className="mr-2">
              {SOURCE_LABELS[s.source_type] ?? s.source_type}
              {s.code_barre ? ` (code ${s.code_barre})` : ""}
              {s.created_at ? `, le ${formatFull(s.created_at)}` : ""}
            </span>
          ))}
        </div>
      )}
      {onDeleted && (
        <div className="border-t border-slate-200 pt-4">
          <ConfirmButton label="Supprimer l'ingrédient" disabled={remove.isPending} onConfirm={() => remove.mutate()} />
        </div>
      )}
    </div>
  );
}

function IngredientNutriments({ ingredient }: { ingredient: Ingredient }) {
  const nutriments = useNutriments();
  const invalidate = useInvalidateCatalog();
  const toast = useToast();
  const [nutrimentId, setNutrimentId] = useState("");
  const [valeur, setValeur] = useState("");
  const [notes, setNotes] = useState("");

  const add = useMutation({
    mutationFn: () => api(`/ingredients/${ingredient.id}/nutriments/`, {
      method: "POST",
      body: { nutriment_id: Number(nutrimentId), valeur: parseNum(valeur), notes: notes.trim() || null },
    }),
    onSuccess: () => { invalidate(); setValeur(""); setNotes(""); },
    onError: (e) => toast(e.message, "error"),
  });

  const remove = useMutation({
    mutationFn: (nid: number) => api(`/ingredients/${ingredient.id}/nutriments/${nid}`, { method: "DELETE" }),
    onSuccess: invalidate,
    onError: (e) => toast(e.message, "error"),
  });

  const selected = nutriments.list.find((n) => String(n.id) === nutrimentId);

  return (
    <div>
      <div className="label">Nutriments supplémentaires (pour 100 g)</div>
      {ingredient.nutriments.length ? (
        <ul className="mb-3 divide-y divide-slate-100 rounded-xl border border-slate-200">
          {[...ingredient.nutriments].sort((a, b) => a.nutriment.nom.localeCompare(b.nutriment.nom, "fr")).map((n) => (
            <li key={n.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="flex-1">
                {n.nutriment.nom}
                {n.notes && <span className="block text-xs text-slate-500">{n.notes}</span>}
              </span>
              <span className="font-medium">{fmt(n.valeur, 3)} {n.nutriment.unite}</span>
              <button className="btn-ghost" aria-label={`Retirer ${n.nutriment.nom}`} disabled={remove.isPending} onClick={() => remove.mutate(n.nutriment_id)}>
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-sm text-slate-500">Aucun nutriment supplémentaire.</p>
      )}

      <form
        className="grid grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_2fr_auto] sm:items-end"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (!nutrimentId || parseNum(valeur) === null) return toast("Choisis un nutriment et une valeur", "error");
          add.mutate();
        }}
      >
        <Field label="Nutriment">
          <select className="input" value={nutrimentId} onChange={(e) => setNutrimentId(e.target.value)}>
            <option value="">Choisir…</option>
            {[...nutriments.list].sort((a, b) => a.nom.localeCompare(b.nom, "fr")).map((n) => (
              <option key={n.id} value={n.id}>{n.nom} ({n.unite})</option>
            ))}
          </select>
        </Field>
        <Field label={`Valeur${selected ? ` (${selected.unite})` : ""}`}>
          <input className="input" type="number" min={0} step="any" value={valeur} onChange={(e) => setValeur(e.target.value)} />
        </Field>
        <Field label="Note (optionnel)">
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <button type="submit" className="btn-secondary col-span-2 sm:col-span-1" disabled={add.isPending}>
          <Plus className="h-4 w-4" /> Ajouter
        </button>
      </form>
      <p className="mt-1 text-xs text-slate-500">Si le nutriment est déjà associé, sa valeur est mise à jour.</p>
    </div>
  );
}
