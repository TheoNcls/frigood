import { useMemo, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Barcode, Bot, Plus, Search, Sparkles } from "lucide-react";
import { ApiError, api } from "../api/client";
import { useIngredients, useNutriments } from "../api/queries";
import type { Ingredient, IngredientInput, IngredientSuggestion, NutrimentSuggestion } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import { FoodBadges } from "../components/FoodBadges";
import FoodThumb from "../components/FoodThumb";
import Modal from "../components/Modal";
import { useToast } from "../components/Toast";
import { Card, Empty, ErrorMessage, Segmented, Spinner } from "../components/ui";
import { fmt } from "../lib/nutrition";
import { searchKey } from "../lib/text";
import BarcodeScanner from "../components/BarcodeScanner";
import AiImport from "./AiImport";
import IngredientForm from "./IngredientForm";
import IngredientSheet from "./IngredientSheet";
import { SOURCE_LABELS, createIngredient, useInvalidateCatalog, type SourceType } from "./catalog";
import { OwnerBadges, ScopeFilter, canEditItem, inScope, type CatalogMode, type CatalogScope } from "./CatalogBits";

export default function IngredientsAdmin({ mode = "admin" }: { mode?: CatalogMode }) {
  const me = useCurrentUser();
  const ingredients = useIngredients({ tous: mode === "admin" });
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<CatalogScope>("miens");

  const rows = useMemo(() => {
    const s = searchKey(search);
    return ingredients.list
      .filter((i) => inScope(i, scope, me.id))
      .filter((i) => !s || searchKey(i.nom).includes(s) || searchKey(i.categorie ?? "").includes(s))
      .sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
  }, [ingredients.list, search, scope, me.id]);

  const editing = editingId ? ingredients.byId.get(editingId) : undefined;
  const emptyText = search ? "Aucun ingrédient ne correspond."
    : scope === "miens" ? "Tu n'as encore ajouté aucun ingrédient : « Nouvel ingrédient » pour commencer."
      : scope === "a_valider" ? "Aucun ingrédient en attente de validation."
        : "Aucun ingrédient pour l'instant.";

  return (
    <div className="space-y-4">
      <ScopeFilter mode={mode} value={scope} onChange={setScope} mine="Mes ingrédients" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[14rem] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input className="input pl-9" placeholder="Rechercher un ingrédient…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <button className="btn-primary" onClick={() => setAdding(true)}>
          <Plus className="h-4 w-4" /> Nouvel ingrédient
        </button>
      </div>

      <Card className="overflow-x-auto p-0 sm:p-0">
        {ingredients.isLoading ? <div className="px-4"><Spinner /></div> : ingredients.error ? <div className="p-4"><ErrorMessage error={ingredients.error} /></div> : !rows.length ? (
          <div className="px-4"><Empty>{emptyText}</Empty></div>
        ) : (
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Nom ({rows.length})</th>
                <th className="px-3 py-3 text-right">kcal</th>
                <th className="px-3 py-3 text-right">Prot.</th>
                <th className="px-3 py-3 text-right">Gluc.</th>
                <th className="px-3 py-3 text-right">Lip.</th>
                <th className="px-3 py-3">Unité</th>
                <th className="px-3 py-3 text-right">Conserv.</th>
                <th className="px-3 py-3">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((i) => (
                <tr key={i.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setEditingId(i.id)}>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-3">
                      <FoodThumb nom={i.nom} categorie={i.categorie} imageUrl={i.image_url} />
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900">{i.nom}</div>
                        <div className="text-xs text-slate-500">
                          {[i.categorie, i.nutriments.length ? `${i.nutriments.length} nutriment(s)` : null].filter(Boolean).join(" · ")}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1"><OwnerBadges item={i} mode={mode} meId={me.id} /><FoodBadges item={i} compact /></div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right">{i.calories !== null ? fmt(i.calories) : "—"}</td>
                  <td className="px-3 py-2.5 text-right">{i.proteines !== null ? fmt(i.proteines, 1) : "—"}</td>
                  <td className="px-3 py-2.5 text-right">{i.glucides !== null ? fmt(i.glucides, 1) : "—"}</td>
                  <td className="px-3 py-2.5 text-right">{i.lipides !== null ? fmt(i.lipides, 1) : "—"}</td>
                  <td className="px-3 py-2.5 text-slate-600">{i.unite}{i.quantite_defaut ? ` · ${fmt(i.quantite_defaut)} /u` : ""}</td>
                  <td className="px-3 py-2.5 text-right text-slate-600">{i.duree_conservation ? `${i.duree_conservation} j` : "—"}</td>
                  <td className="px-3 py-2.5">
                    {i.sources.map((s) => (
                      <span key={s.id} className="badge mr-1 bg-slate-100 text-slate-600">{SOURCE_LABELS[s.source_type] ?? s.source_type}</span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {adding && (
        <Modal title="Nouvel ingrédient" onClose={() => setAdding(false)} wide>
          <AddIngredient allowClaude={mode === "admin"} onDone={(id) => { setAdding(false); if (id) setEditingId(id); }} />
        </Modal>
      )}
      {editing && (
        <Modal title={editing.nom} onClose={() => setEditingId(null)} wide>
          <IngredientSheet ingredient={editing} editable={canEditItem(editing, mode, me.id)} onDeleted={() => setEditingId(null)} />
        </Modal>
      )}
    </div>
  );
}

type Mode = "claude" | "ia" | "barcode" | "manual";

/**
 * Ajout d'un ingrédient au catalogue, dans une fenêtre : par Claude, une autre IA, le code-barre ou à la main.
 * Créateur de recettes : nom pré-rempli, valeurs proposées par l'IA de la recette à vérifier (mode manuel).
 */
export function NewIngredientModal({ allowClaude, initialName, initialValues, onClose, onCreated, onExisting }: {
  allowClaude: boolean;
  initialName?: string;
  initialValues?: IngredientSuggestion;
  onClose: () => void;
  onCreated: (ingredient: Ingredient) => void;
  /** Code-barre d'un produit déjà au catalogue : c'est lui qu'on prend */
  onExisting: (id: number) => void;
}) {
  return (
    <Modal title={initialName ? `Créer « ${initialName} »` : "Nouvel ingrédient"} onClose={onClose} wide>
      <AddIngredient
        allowClaude={allowClaude}
        initialName={initialName}
        initialValues={initialValues}
        initialMode={initialValues ? "manual" : allowClaude ? "claude" : "ia"}
        onCreated={onCreated}
        onDone={(id) => { if (id) onExisting(id); onClose(); }}
      />
    </Modal>
  );
}

function AddIngredient({ onDone, allowClaude, initialName, initialValues, initialMode, onCreated }: {
  onDone: (createdId?: number) => void;
  allowClaude: boolean;
  initialName?: string;
  initialValues?: IngredientSuggestion;
  initialMode?: Mode;
  onCreated?: (ingredient: Ingredient) => void;
}) {
  // La recherche par Claude (payante) reste réservée à l'administration
  const [mode, setMode] = useState<Mode>(initialMode ?? (allowClaude ? "claude" : "barcode"));
  const [suggestion, setSuggestion] = useState<IngredientSuggestion | null>(null);
  const nutriments = useNutriments();
  const invalidate = useInvalidateCatalog();
  const toast = useToast();

  const save = useMutation({
    mutationFn: ({ values, nuts }: { values: IngredientInput; nuts: NutrimentSuggestion[] }) => {
      const type: SourceType = mode === "claude" ? "claude" : mode === "ia" ? "ia" : mode === "barcode" ? "openfoodfacts" : "manual";
      return createIngredient(values, nuts, { type, codeBarre: suggestion?.code_barre, rawData: suggestion?.raw_data }, nutriments.list);
    },
    onSuccess: ({ ingredient, added }) => {
      invalidate();
      toast(`« ${ingredient.nom} » créé${added ? ` avec ${added} nutriment(s)` : ""} !`);
      onCreated?.(ingredient);
      onDone();
    },
    onError: (e) => { invalidate(); toast(e.message, "error"); },
  });

  function changeMode(m: Mode) {
    setMode(m);
    setSuggestion(null);
  }

  return (
    <div className="space-y-4">
      <Segmented
        full
        value={mode}
        onChange={changeMode}
        options={[
          ...(allowClaude ? [{ value: "claude" as Mode, label: <span className="inline-flex items-center gap-1.5"><Sparkles className="h-4 w-4" /> Claude</span> }] : []),
          { value: "ia", label: <span className="inline-flex items-center gap-1.5"><Bot className="h-4 w-4" /> IA</span> },
          { value: "barcode", label: <span className="inline-flex items-center gap-1.5"><Barcode className="h-4 w-4" /> Code-barre</span> },
          { value: "manual", label: "Manuel" },
        ]}
      />

      {!suggestion && mode === "claude" && <ClaudeLookup initialName={initialName} onFound={setSuggestion} />}
      {!suggestion && mode === "barcode" && <BarcodeLookup onFound={setSuggestion} onExisting={(id) => onDone(id)} />}
      {/* Reste monté pendant la vérification : en annulant, on retrouve la réponse collée */}
      {mode === "ia" && <div className={suggestion ? "hidden" : ""}><AiImport initialNames={initialName} onSingle={setSuggestion} onDone={() => onDone()} /></div>}

      {(suggestion || mode === "manual") && (
        <>
          {suggestion && (
            <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              ✅ Données trouvées{suggestion.code_barre ? ` pour le code ${suggestion.code_barre}` : ""} : vérifie et corrige si besoin avant de créer.
            </p>
          )}
          {!suggestion && initialValues && (
            <p className="rounded-xl bg-violet-50 px-3 py-2 text-sm text-violet-800">
              Valeurs proposées par l'IA de la recette : vérifie-les (étiquette, CIQUAL…) et corrige si besoin avant de créer.
            </p>
          )}
          <IngredientForm
            key={suggestion?.raw_data ?? mode}
            initial={suggestion ?? initialValues ?? (initialName ? { nom: initialName } : {})}
            submitLabel="Créer l'ingrédient"
            pending={save.isPending}
            onSubmit={(values, nuts) => save.mutate({ values, nuts })}
            onCancel={suggestion ? () => setSuggestion(null) : () => onDone()}
          />
        </>
      )}
    </div>
  );
}

function ClaudeLookup({ onFound, initialName }: { onFound: (s: IngredientSuggestion) => void; initialName?: string }) {
  const [nom, setNom] = useState(initialName ?? "");
  const lookup = useMutation({
    mutationFn: (n: string) => api<IngredientSuggestion>("/ingredients/from_claude", { query: { nom: n } }),
    onSuccess: onFound,
  });

  return (
    <form className="space-y-3" onSubmit={(e: FormEvent) => { e.preventDefault(); if (nom.trim()) lookup.mutate(nom.trim()); }}>
      <p className="text-sm text-slate-500">Tape un aliment : Claude cherche ses valeurs nutritionnelles (tables CIQUAL / USDA).</p>
      <div className="flex gap-2">
        <input className="input" autoFocus placeholder="ex. citron, quinoa, yaourt grec…" value={nom} onChange={(e) => setNom(e.target.value)} />
        <button type="submit" className="btn-primary shrink-0" disabled={lookup.isPending || !nom.trim()}>
          {lookup.isPending ? "Recherche…" : "Rechercher"}
        </button>
      </div>
      {lookup.isPending && <Spinner label={`Claude recherche « ${nom} »…`} />}
      <ErrorMessage error={lookup.error} />
    </form>
  );
}

function BarcodeLookup({ onFound, onExisting }: {
  onFound: (s: IngredientSuggestion) => void;
  onExisting: (id: number) => void;
}) {
  const [how, setHow] = useState<"scan" | "type">("scan");
  const [code, setCode] = useState("");
  const [scanKey, setScanKey] = useState(0);
  const [existing, setExisting] = useState<Ingredient | null>(null);
  const lookup = useMutation({
    mutationFn: async (c: string): Promise<{ existing?: Ingredient; suggestion?: IngredientSuggestion }> => {
      // Déjà scanné : inutile d'interroger OpenFoodFacts pour finir sur « existe déjà »
      try {
        return { existing: await api<Ingredient>(`/ingredients/by_barcode/${encodeURIComponent(c)}`) };
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e;
      }
      return { suggestion: await api<IngredientSuggestion>("/ingredients/from_barcode", { query: { code: c } }) };
    },
    onSuccess: (r) => (r.existing ? setExisting(r.existing) : onFound(r.suggestion!)),
  });

  function search(c: string) {
    const clean = c.replace(/\s/g, "");
    setCode(clean);
    setExisting(null);
    if (clean) lookup.mutate(clean);
  }

  function scanAgain() {
    lookup.reset();
    setExisting(null);
    setCode("");
    setScanKey((k) => k + 1);
  }

  if (existing) {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-3 rounded-xl bg-sky-50 px-3 py-3 text-sm text-sky-900">
          <FoodThumb nom={existing.nom} categorie={existing.categorie} imageUrl={existing.image_url} size="md" />
          <div>
            <div className="font-medium">Déjà dans le catalogue : {existing.nom}</div>
            <div className="mt-0.5 text-xs text-sky-800">
              Code {code}
              {existing.calories !== null ? ` · ${fmt(existing.calories)} kcal / 100 ${existing.unite === "ml" ? "ml" : "g"}` : ""}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" onClick={() => onExisting(existing.id)}>Ouvrir la fiche</button>
          <button className="btn-secondary" onClick={scanAgain}>Scanner un autre produit</button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <Segmented
        value={how}
        onChange={(v) => { setHow(v); lookup.reset(); }}
        options={[{ value: "scan", label: "Scanner" }, { value: "type", label: "Saisir le code" }]}
      />
      {how === "scan" ? (
        lookup.isPending || lookup.isError ? null : <BarcodeScanner key={scanKey} onDetected={search} />
      ) : (
        <form className="flex gap-2" onSubmit={(e: FormEvent) => { e.preventDefault(); search(code); }}>
          <input className="input" inputMode="numeric" autoFocus placeholder="ex. 3017624010701" value={code} onChange={(e) => setCode(e.target.value)} />
          <button type="submit" className="btn-primary shrink-0" disabled={lookup.isPending || !code.trim()}>Rechercher</button>
        </form>
      )}
      {lookup.isPending && <Spinner label={`Recherche du produit ${code} sur OpenFoodFacts…`} />}
      {lookup.isError && (
        <div className="space-y-2">
          <ErrorMessage error={lookup.error} />
          {how === "scan" && (
            <button className="btn-secondary" onClick={scanAgain}>Scanner un autre produit</button>
          )}
        </div>
      )}
    </div>
  );
}
