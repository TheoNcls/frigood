import { lazy, Suspense, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, History, Pencil, Trash2 } from "lucide-react";
import { api } from "../api/client";
import { useFridge, useFridgeHistory, useIngredients, useReceiptDrafts, useRecipes, useShopping } from "../api/queries";
import type { FridgeItem, TypeMesure } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import { FoodBadges } from "../components/FoodBadges";
import FoodThumb from "../components/FoodThumb";
import FoodPicker from "../components/FoodPicker";
import { PrepareRecipeForm, preparationChanges, useInvalidateFridge } from "../components/Preparation";
import { useToast } from "../components/Toast";
import { Card, Empty, ErrorMessage, Field, PageHeader, Segmented, Spinner } from "../components/ui";
import { addDays, formatFull, todayISO } from "../lib/dates";
import {
  ACTION_LABELS, EXPIRY_STYLES, expiryInfo, fridgeItemName, fridgeItemQty,
} from "../lib/fridge";
import { fmt } from "../lib/nutrition";
import { usePickerIngredients, useUsageCounts } from "../lib/usage";

const TABS = ["ajouter", "contenu", "courses", "budget", "historique"] as const;
type Tab = (typeof TABS)[number];

// Caméra et lecteur de code-barre chargés seulement au premier scan
const ScanFoodModal = lazy(() => import("../components/ScanFoodModal"));
const ReceiptImport = lazy(() => import("../components/ReceiptImport"));
const Shopping = lazy(() => import("../components/Shopping"));
const Budget = lazy(() => import("../components/Budget"));

export default function Fridge() {
  const fridge = useFridge();
  // « Ajouter » en premier : l'onglet s'ouvre dessus (sauf lien vers un autre, ex. « À consommer vite » sur l'accueil)
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((t) => t === params.get("onglet")) ?? "ajouter";
  // Dans l'adresse : revenir en arrière ou recharger la page (en magasin) garde l'onglet
  const setTab = (t: Tab) => setParams(t === "ajouter" ? {} : { onglet: t }, { replace: true });
  const [receipt, setReceipt] = useState(false);   // « Ajouter » s'ouvre sur le ticket
  const addReceipt = () => { setReceipt(true); setTab("ajouter"); };
  const count = fridge.data?.length ?? 0;
  const toBuy = (useShopping().data?.articles ?? []).filter((a) => !a.coche).length;

  return (
    <div className="space-y-4">
      <PageHeader title="🧊 Mon frigo" />
      {/* Quatre onglets tiennent sur un téléphone étroit ; l'historique s'ouvre depuis le contenu */}
      <div className="[&_button]:px-2 sm:[&_button]:px-3">
        <Segmented
          value={tab === "historique" ? "contenu" : tab}
          onChange={(t) => { setReceipt(false); setTab(t); }}
          options={[
            { value: "ajouter", label: "Ajouter" },
            { value: "contenu", label: `Contenu (${count})` },
            { value: "courses", label: toBuy ? `Courses (${toBuy})` : "Courses" },
            { value: "budget", label: "Budget" },
          ]}
        />
      </div>
      {tab === "contenu" && (
        <>
          <Contents onAdd={() => setTab("ajouter")} />
          <button type="button" className="btn-ghost -ml-2 text-brand-700" onClick={() => setTab("historique")}><History className="h-4 w-4" /> Historique du frigo</button>
        </>
      )}
      {tab === "ajouter" && <AddForm key={receipt ? "ticket" : "tout"} receipt={receipt} onDone={() => setTab("contenu")} />}
      {tab === "courses" && <Suspense fallback={<Spinner />}><Shopping onReceipt={addReceipt} /></Suspense>}
      {tab === "budget" && <Suspense fallback={<Spinner />}><Budget onReceipt={addReceipt} /></Suspense>}
      {tab === "historique" && (
        <>
          <button type="button" className="btn-ghost -ml-2" onClick={() => setTab("contenu")}><ArrowLeft className="h-4 w-4" /> Contenu du frigo</button>
          <HistoryList />
        </>
      )}
    </div>
  );
}

function Contents({ onAdd }: { onAdd: () => void }) {
  const fridge = useFridge();
  const ingredients = useIngredients();
  const recipes = useRecipes();
  const [editing, setEditing] = useState<number | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);

  if (fridge.isLoading) return <Spinner />;
  if (fridge.error) return <ErrorMessage error={fridge.error} />;
  const items = fridge.data ?? [];
  if (!items.length) {
    return (
      <Card>
        <Empty>Ton frigo est vide.</Empty>
        <button className="btn-primary" onClick={onAdd}>Ajouter un aliment</button>
      </Card>
    );
  }

  const expired = items.filter((i) => expiryInfo(i.date_peremption).level === "expired").length;
  const urgent = items.filter((i) => expiryInfo(i.date_peremption).level === "urgent").length;

  return (
    <div className="space-y-3">
      {expired > 0 && <div className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{expired} élément(s) périmé(s) ou à consommer aujourd'hui</div>}
      {urgent > 0 && <div className="rounded-xl bg-orange-50 px-4 py-2 text-sm text-orange-700">{urgent} élément(s) à consommer dans les 2 jours</div>}

      <ul className="grid gap-3 md:grid-cols-2">
        {items.map((item) => {
          const exp = expiryInfo(item.date_peremption);
          const ing = item.ingredient_id ? ingredients.byId.get(item.ingredient_id) : undefined;
          const changes = item.preparation
            ? preparationChanges(item.preparation, recipes.byId.get(item.recipe_id ?? -1), ingredients.byId)
            : [];
          return (
            <li key={item.id} className="card">
              <div className="flex items-start gap-3">
                <FoodThumb
                  nom={fridgeItemName(item, ingredients.byId, recipes.byId)}
                  categorie={ing?.categorie}
                  imageUrl={ing?.image_url}
                  recipe={!!item.recipe_id}
                  size="md"
                />
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-slate-900">
                    {fridgeItemName(item, ingredients.byId, recipes.byId)}
                    {item.preparation?.adaptee && <span className="badge ml-1.5 bg-violet-50 align-middle text-violet-700">ma version</span>}
                  </div>
                  <div className="text-sm text-slate-500">{fridgeItemQty(item, ingredients.byId)}</div>
                  {changes.length > 0 && <div className="text-xs text-violet-700">{changes.join(" · ")}</div>}
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                    <span className={`badge ${EXPIRY_STYLES[exp.level]}`}>{exp.label}</span>
                    {ing && <FoodBadges item={ing} compact />}
                    {item.date_achat && (
                      <span className="text-slate-500">{item.recipe_id ? "Préparé" : "Ajouté"} le {formatFull(item.date_achat)}</span>
                    )}
                  </div>
                </div>
                <div className="flex gap-1">
                  <button className="btn-ghost" aria-label="Modifier" onClick={() => { setEditing(editing === item.id ? null : item.id); setRemoving(null); }}>
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button className="btn-ghost" aria-label="Supprimer" onClick={() => { setRemoving(removing === item.id ? null : item.id); setEditing(null); }}>
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
              {editing === item.id && <EditPanel item={item} onClose={() => setEditing(null)} />}
              {removing === item.id && <RemovePanel item={item} onClose={() => setRemoving(null)} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function EditPanel({ item, onClose }: { item: FridgeItem; onClose: () => void }) {
  const invalidate = useInvalidateFridge();
  const toast = useToast();
  const [quantite, setQuantite] = useState(String(item.quantite));
  const [peremption, setPeremption] = useState(item.date_peremption ?? "");

  const save = useMutation({
    mutationFn: () => {
      const q = parseFloat(quantite);
      if (q <= 0) return api(`/fridge/${item.id}`, { method: "DELETE" });
      return api(`/fridge/${item.id}`, { method: "PUT", body: { quantite: q, date_peremption: peremption || null } });
    },
    onSuccess: () => { invalidate(); onClose(); },
    onError: (e) => toast(e.message, "error"),
  });

  return (
    <form
      className="mt-3 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        // Champ vidé : ce n'est pas 0, on ne supprime rien
        if (!Number.isFinite(parseFloat(quantite))) return toast("Indique une quantité", "error");
        save.mutate();
      }}
    >
      <Field label="Quantité" hint="0 = supprimer du frigo">
        <input className="input" type="number" min={0} step="any" value={quantite} onChange={(e) => setQuantite(e.target.value)} />
      </Field>
      <Field label="Péremption">
        <input className="input" type="date" value={peremption} onChange={(e) => setPeremption(e.target.value)} />
      </Field>
      <div className="col-span-2 flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onClose}>Annuler</button>
        <button type="submit" className="btn-primary" disabled={save.isPending}>Enregistrer</button>
      </div>
    </form>
  );
}

function RemovePanel({ item, onClose }: { item: FridgeItem; onClose: () => void }) {
  const invalidate = useInvalidateFridge();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: (annulerPlat: boolean) => api<{ message: string; fridge_updates: string[] }>(`/fridge/${item.id}`, {
      method: "DELETE", query: { annuler_plat: annulerPlat },
    }),
    onSuccess: (r) => {
      invalidate();
      toast(r.fridge_updates.length ? `${r.message}. 🧊 Remis au frigo : ${r.fridge_updates.join(", ")}` : r.message);
      onClose();
    },
    onError: (e) => toast(e.message, "error"),
  });
  // Plat pas encore entamé : on peut annuler sa préparation
  const annulable = !!item.preparation && item.quantite >= item.preparation.portions;

  return (
    <div className="mt-3 border-t border-slate-100 pt-3">
      <div className="mb-2 text-sm text-slate-600">
        Supprimer ce qu'il reste ? Les plats préparés et les repas déjà enregistrés ne changent pas.
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="btn-secondary" disabled={remove.isPending} onClick={() => remove.mutate(false)}>Supprimer</button>
        {annulable && (
          <button className="btn-secondary" disabled={remove.isPending} onClick={() => remove.mutate(true)}>
            Annuler le plat et remettre ses ingrédients au frigo
          </button>
        )}
        <button className="btn-ghost" onClick={onClose}>Garder</button>
      </div>
    </div>
  );
}

function AddForm({ onDone, receipt }: { onDone: () => void; receipt: boolean }) {
  const [kind, setKind] = useState<"ingredient" | "recette" | "ticket">(receipt ? "ticket" : "ingredient");
  const drafts = useReceiptDrafts().data ?? [];
  const [openDraft, setOpenDraft] = useState<number | null>(null);
  return (
    <Card>
      <div className="max-w-xl space-y-4">
        {/* Ticket commencé ici ou sur un autre appareil */}
        {kind !== "ticket" && drafts.length > 0 && (
          <button
            type="button"
            className="w-full rounded-xl bg-amber-50 px-3 py-2 text-left text-sm text-amber-900"
            onClick={() => { setOpenDraft(drafts.length === 1 ? drafts[0].id : null); setKind("ticket"); }}
          >
            🧾 {drafts.length === 1
              ? `Ticket en cours${drafts[0].enseigne && ` : ${drafts[0].enseigne}`} du ${formatFull(drafts[0].date)}.`
              : `${drafts.length} tickets en cours.`} <span className="font-semibold underline">Continuer</span>
          </button>
        )}
        <Segmented
          value={kind}
          onChange={(k) => { setOpenDraft(null); setKind(k); }}
          options={[{ value: "ingredient", label: "Ingrédient" }, { value: "recette", label: "Plat cuisiné" }, { value: "ticket", label: "🧾 Ticket" }]}
        />
        {kind === "ingredient" && <AddIngredientForm onDone={onDone} />}
        {kind === "recette" && <PrepareRecipeForm onDone={onDone} />}
        {kind === "ticket" && <Suspense fallback={<Spinner />}><ReceiptImport initialDraft={openDraft} onDone={onDone} /></Suspense>}
      </div>
    </Card>
  );
}

type MesureFrigo = TypeMesure | "paquet";

function AddIngredientForm({ onDone }: { onDone: () => void }) {
  const user = useCurrentUser();
  const ingredients = useIngredients();
  const usage = useUsageCounts();
  const invalidate = useInvalidateFridge();
  const toast = useToast();

  const [ingredientId, setIngredientId] = useState<number | null>(null);
  const [mesure, setMesure] = useState<MesureFrigo>("poids");
  const [quantite, setQuantite] = useState("100");
  const [dateAchat, setDateAchat] = useState(todayISO());
  const [peremption, setPeremption] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  // Option du profil : seulement ses ingrédients (+ celui qu'on vient de scanner)
  const picker = usePickerIngredients(ingredientId);

  // L'ingrédient scanné est passé directement : il peut venir d'être créé et ne pas encore être dans la liste
  function chooseIngredient(id: number, ing = ingredients.byId.get(id)) {
    setIngredientId(id);
    setPeremption(null);
    // Poids total connu : « 1 paquet » par défaut (ex. tofu 180 g)
    if (ing?.poids_paquet) {
      setMesure("paquet");
      setQuantite("1");
    } else {
      setMesure("poids");
      setQuantite(String(ing?.quantite_defaut ?? 100));
    }
  }

  function chooseMesure(m: MesureFrigo) {
    setMesure(m);
    setQuantite(m === "poids" ? String(ingredient?.quantite_defaut ?? ingredient?.poids_paquet ?? 100) : "1");
  }

  const ingredient = ingredientId ? ingredients.byId.get(ingredientId) : undefined;
  const duree = ingredient?.duree_conservation ?? 7;
  // Tant que l'utilisateur n'a pas choisi de date, la péremption suit la date d'achat + la durée de conservation
  const peremptionEffective = peremption ?? addDays(dateAchat, duree);

  const qNum = parseFloat(quantite) || 0;
  const baseQty = mesure === "unite" ? qNum * (ingredient?.quantite_defaut ?? 0)
    : mesure === "paquet" ? qNum * (ingredient?.poids_paquet ?? 0) : qNum;
  const mesures: { value: MesureFrigo; label: string }[] = [
    ...(ingredient?.poids_paquet ? [{ value: "paquet" as MesureFrigo, label: `Paquet (${fmt(ingredient.poids_paquet)} ${ingredient.unite})` }] : []),
    { value: "poids", label: `Poids (${ingredient?.unite ?? "g"})` },
    ...(ingredient?.quantite_defaut ? [{ value: "unite" as MesureFrigo, label: "Unité" }] : []),
  ];

  const add = useMutation({
    mutationFn: () => api(`/users/${user.id}/fridge/`, {
      method: "POST",
      body: {
        ingredient_id: ingredientId,
        quantite: baseQty,
        date_achat: dateAchat,
        date_peremption: peremptionEffective,
      },
    }),
    onSuccess: () => {
      invalidate();
      toast(`« ${ingredient?.nom} » ajouté au frigo`);
      onDone();
    },
    onError: (e) => toast(e.message, "error"),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ingredientId) return toast("Choisis un ingrédient", "error");
    if (baseQty <= 0) return toast("Indique une quantité positive", "error");
    add.mutate();
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {scanning && (
        <Suspense fallback={null}>
          <ScanFoodModal onSelect={(ing) => chooseIngredient(ing.id, ing)} onClose={() => setScanning(false)} />
        </Suspense>
      )}
      <div>
        <FoodPicker
          label="Ingrédient"
          items={picker.list}
          counts={usage.ingredients}
          value={ingredientId}
          onChange={chooseIngredient}
          onScan={() => setScanning(true)}
        />
        {picker.persoOnly && (
          <p className="mt-1 text-xs text-slate-500">
            Tes ingrédients et ceux que tu as déjà mangés ou mis au frigo. Un nouveau produit : scanne-le.
          </p>
        )}
      </div>
      {mesures.length > 1 ? <Segmented value={mesure} onChange={chooseMesure} options={mesures} /> : null}
      <Field
        label={mesure === "unite" ? "Nombre d'unités" : mesure === "paquet" ? "Nombre de paquets" : `Quantité (${ingredient?.unite ?? "g"})`}
        hint={mesure !== "poids" && ingredient ? `≈ ${fmt(baseQty)} ${ingredient.unite}` : undefined}
      >
        <input className="input" type="number" min={0} step="any" value={quantite} onChange={(e) => setQuantite(e.target.value)} />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Date d'achat">
          <input className="input" type="date" value={dateAchat} onChange={(e) => e.target.value && setDateAchat(e.target.value)} />
        </Field>
        <Field label="Péremption" hint={`Conservation par défaut : ${duree} jour(s)`}>
          <input className="input" type="date" value={peremptionEffective} onChange={(e) => setPeremption(e.target.value || null)} />
        </Field>
      </div>

      <button type="submit" className="btn-primary w-full" disabled={add.isPending}>Ajouter au frigo</button>
    </form>
  );
}

function HistoryList() {
  const history = useFridgeHistory();
  const ingredients = useIngredients();
  const recipes = useRecipes();

  if (history.isLoading) return <Spinner />;
  if (history.error) return <ErrorMessage error={history.error} />;
  const rows = history.data ?? [];
  if (!rows.length) return <Card><Empty>Aucun mouvement pour l'instant.</Empty></Card>;

  return (
    <Card className="overflow-x-auto p-0 sm:p-0">
      <table className="w-full min-w-[560px] text-sm">
        <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-4 py-3">Date</th>
            <th className="px-4 py-3">Action</th>
            <th className="px-4 py-3">Aliment</th>
            <th className="px-4 py-3 text-right">Quantité</th>
            <th className="px-4 py-3">Péremption</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((h) => (
            <tr key={h.id}>
              <td className="whitespace-nowrap px-4 py-2 text-slate-500">{h.created_at ? formatFull(h.created_at) : ""}</td>
              <td className="px-4 py-2">{ACTION_LABELS[h.action] ?? h.action}</td>
              <td className="px-4 py-2">{fridgeItemName(h, ingredients.byId, recipes.byId)}</td>
              <td className={`whitespace-nowrap px-4 py-2 text-right font-medium ${h.quantite >= 0 ? "text-emerald-700" : "text-red-600"}`}>
                {fridgeItemQty(h, ingredients.byId, true)}
              </td>
              <td className="whitespace-nowrap px-4 py-2 text-slate-500">{h.date_peremption ? formatFull(h.date_peremption) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
