import { useMemo, useState, type ChangeEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, FileText, ListChecks, Plus, Undo2, Zap } from "lucide-react";
import { NewIngredientModal } from "../admin/IngredientsAdmin";
import { api } from "../api/client";
import { useIngredients } from "../api/queries";
import type { Ingredient, ReceiptAnalysis, ReceiptLine, ReceiptProduct } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import { addDays, formatFull, todayISO } from "../lib/dates";
import { fmt } from "../lib/nutrition";
import { useUsageCounts } from "../lib/usage";
import FoodPicker from "./FoodPicker";
import { useInvalidateFridge } from "./Preparation";
import ScanFoodModal from "./ScanFoodModal";
import { useToast } from "./Toast";
import { ConfirmButton, Empty, ErrorMessage, Field, Segmented, Spinner } from "./ui";

/** rapide : quantités et péremptions par défaut ; choix : tout se règle article par article. */
type Mode = "rapide" | "choix";
type Action = "associer" | "ajouter" | "ignorer" | "passer";

interface Row {
  line: ReceiptLine;
  action: Action;
  ingredient: Ingredient | null;
  nombre: string;
  /** Quantité d'un article, ou poids total d'un produit pesé (g / ml) */
  parArticle: string;
  /** null : date du ticket + conservation de l'aliment */
  peremption: string | null;
}

const MAX_PDF = 3 * 1024 * 1024;
const num = (s: string) => parseFloat(s.replace(",", ".")) || 0;
const euros = (n: number) => `${n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const prixLabel = (prix: number, unite: string) => `${euros(prix)}${unite === "kg" ? "/kg" : ""}`;

/** Quantité d'achat : poids du ticket, sinon ce qu'on a retenu pour ce nom, le paquet du catalogue, ou la contenance du nom.
 *  Jamais la portion par défaut : inconnue, elle est demandée (une seule fois). */
function defaultQty(line: ReceiptLine, ing: Ingredient): string {
  if (line.poids_g) return String(line.poids_g);
  if (line.quantite_apprise && line.ingredient_id === ing.id) return String(line.quantite_apprise);
  if (ing.poids_paquet) return String(ing.poids_paquet);
  return line.taille && line.taille_unite === ing.unite ? String(line.taille) : "";
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Fichier illisible"));
    reader.readAsDataURL(file);
  });
}

/** Ticket de caisse (PDF ou texte copié) -> aliments au frigo. */
export default function ReceiptImport({ onDone }: { onDone: () => void }) {
  const user = useCurrentUser();
  const toast = useToast();
  const ingredients = useIngredients();
  const [file, setFile] = useState<File | null>(null);
  const [texte, setTexte] = useState("");
  const [result, setResult] = useState<{ analysis: ReceiptAnalysis; mode: Mode } | null>(null);

  const analyse = useMutation({
    mutationFn: async (_mode: Mode) => api<ReceiptAnalysis>(`/users/${user.id}/receipts/analyse`, {
      method: "POST", body: file ? { pdf_base64: await toBase64(file) } : { texte },
    }),
    onSuccess: (analysis, mode) => setResult({ analysis, mode }),
  });

  function pickFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] ?? null;
    e.target.value = "";   // pouvoir rechoisir le même fichier
    if (f && f.size > MAX_PDF) return toast("PDF trop lourd (3 Mo maximum)", "error");
    analyse.reset();
    setFile(f);
  }

  if (result) return <Review {...result} onBack={() => setResult(null)} onDone={onDone} />;

  // Le catalogue doit être chargé pour retrouver les aliments déjà associés
  const ready = (!!file || !!texte.trim()) && !!ingredients.data;
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-500">
        Ajoute le ticket PDF de l'appli du magasin, ou copie son texte. Au premier ticket, tu indiques à quoi correspond chaque nom ; ensuite c'est retenu.
      </p>
      <label className="btn-secondary w-full cursor-pointer">
        <FileText className="h-4 w-4" /> {file ? file.name : "Choisir le ticket (PDF)"}
        <input type="file" accept="application/pdf,.pdf" className="sr-only" onChange={pickFile} />
      </label>
      {file ? (
        <button type="button" className="btn-ghost" onClick={() => setFile(null)}>Retirer le fichier</button>
      ) : (
        <Field label="Ou colle le texte du ticket">
          <textarea
            className="input min-h-32 font-mono text-xs"
            placeholder={"LA VIE SAUCISSON VEG   3,30 EUR A\nCLEMENTINE CORSE VRA\n0,682 kg X 4,99EURO/kg   3,40 EUR A"}
            value={texte}
            onChange={(e) => setTexte(e.target.value)}
          />
        </Field>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <button type="button" className="btn-primary" disabled={!ready || analyse.isPending} onClick={() => analyse.mutate("rapide")}>
          <Zap className="h-4 w-4" /> Ajout rapide
        </button>
        <button type="button" className="btn-secondary" disabled={!ready || analyse.isPending} onClick={() => analyse.mutate("choix")}>
          <ListChecks className="h-4 w-4" /> Ajout avec choix
        </button>
      </div>
      <p className="text-xs text-slate-500">Rapide : paquet entier et péremption par défaut. Avec choix : tu règles les quantités et les dates.</p>
      {analyse.isPending && <Spinner label="Lecture du ticket…" />}
      <ErrorMessage error={analyse.error} />
      <KnownProducts />
    </div>
  );
}

function Review({ analysis, mode: initialMode, onBack, onDone }: {
  analysis: ReceiptAnalysis;
  mode: Mode;
  onBack: () => void;
  onDone: () => void;
}) {
  const user = useCurrentUser();
  const ingredients = useIngredients();
  const invalidateFridge = useInvalidateFridge();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [enseigne, setEnseigne] = useState(analysis.enseigne ?? "");
  const [date, setDate] = useState(analysis.date ?? todayISO());
  const [forcer, setForcer] = useState(false);
  const [rows, setRows] = useState<Row[]>(() => analysis.articles.map((line) => {
    const ing = line.ingredient_id ? ingredients.byId.get(line.ingredient_id) ?? null : null;
    return {
      line, ingredient: ing, nombre: String(line.nombre), peremption: null,
      action: line.statut === "ignore" ? "ignorer" : ing ? "ajouter" : "associer",
      parArticle: ing ? defaultQty(line, ing) : "",
    };
  }));

  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  // Aliment supprimé de la liste, ou action annulée : on revient à l'état de départ
  const reset = (i: number) => setRow(i, rows[i].ingredient ? { action: "ajouter" } : { action: "associer" });
  const associate = (i: number, ing: Ingredient) =>
    setRow(i, { action: "ajouter", ingredient: ing, parArticle: defaultQty(rows[i].line, ing), peremption: null });

  const quantite = (r: Row) => (r.line.poids_g ? num(r.parArticle) : num(r.parArticle) * num(r.nombre));
  const peremption = (r: Row) => r.peremption ?? addDays(date, r.ingredient?.duree_conservation ?? 7);

  const withIndex = rows.map((r, i) => ({ r, i }));
  const of = (a: Action) => withIndex.filter(({ r }) => r.action === a);
  const todo = of("associer");
  const toAdd = of("ajouter");
  const ignored = of("ignorer");
  const skipped = of("passer");
  // TVA à 20 % : surtout de l'hygiène et de l'entretien (mais aussi l'alcool et des confiseries) : on propose, sans décider
  const nonFood = todo.filter(({ r }) => r.line.tva === 20 && !r.line.suggestions.length);
  const missing = toAdd.filter(({ r }) => quantite(r) <= 0);

  const save = useMutation({
    mutationFn: () => api<{ ajoutes: number; ignores: number }>(`/users/${user.id}/receipts/import`, {
      method: "POST",
      body: {
        enseigne, date, total: analysis.total, empreinte: analysis.empreinte, forcer,
        articles: [
          ...toAdd.map(({ r }) => ({
            libelle: r.line.libelle, action: "ajouter", ingredient_id: r.ingredient!.id, quantite: quantite(r),
            quantite_article: r.line.poids_g ? null : num(r.parArticle),
            prix: r.line.prix, prix_unite: r.line.prix_unite, date_peremption: peremption(r),
          })),
          ...ignored.map(({ r }) => ({ libelle: r.line.libelle, action: "ignorer" })),
        ],
      },
    }),
    onSuccess: (r) => {
      invalidateFridge();
      queryClient.invalidateQueries({ queryKey: ["receipt_products"] });
      toast(r.ajoutes ? `🧾 ${r.ajoutes} aliment(s) ajouté(s) au frigo` : "🧾 Ticket enregistré");
      if (r.ajoutes) onDone();
      else onBack();
    },
    onError: (e) => toast(e.message, "error"),
  });

  const blocked = todo.length ? `Encore ${todo.length} produit(s) à associer ou à ignorer`
    : missing.length ? `Indique la quantité de ${missing.length} produit(s)`
    : analysis.deja_ajoute_le && !forcer ? "Ce ticket est déjà au frigo" : null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="btn-ghost -ml-2" onClick={onBack}><Undo2 className="h-4 w-4" /> Autre ticket</button>
        <Segmented value={mode} onChange={setMode} options={[{ value: "rapide", label: "Rapide" }, { value: "choix", label: "Avec choix" }]} />
      </div>

      {analysis.deja_ajoute_le && (
        <label className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <input type="checkbox" className="mt-1" checked={forcer} onChange={(e) => setForcer(e.target.checked)} />
          <span>Tu as déjà ajouté ce ticket le {formatFull(analysis.deja_ajoute_le)}. Coche pour l'ajouter une seconde fois.</span>
        </label>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Field label="Magasin"><input className="input" maxLength={60} value={enseigne} onChange={(e) => setEnseigne(e.target.value)} /></Field>
        <Field label="Date d'achat" hint={analysis.date ? undefined : "Absente du ticket"}>
          <input className="input" type="date" max={todayISO()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </Field>
      </div>

      <p className={`text-xs ${analysis.complet === false ? "rounded-xl bg-amber-50 px-3 py-2 text-amber-900" : "text-slate-500"}`}>
        {analysis.nb_lus} article(s) lus, {euros(analysis.somme)}
        {analysis.complet && " : tout correspond au total du ticket ✓"}
        {analysis.complet === false && ` alors que le ticket indique ${analysis.nb_articles ? `${analysis.nb_articles} article(s), ` : ""}${euros(analysis.total!)}. Vérifie qu'il ne manque rien.`}
      </p>

      {todo.length > 0 && (
        <Group title={`À associer (${todo.length})`} action={nonFood.length > 1 && (
          <button type="button" className="btn-ghost text-xs" onClick={() => nonFood.forEach(({ i }) => setRow(i, { action: "ignorer" }))}>
            Ignorer les {nonFood.length} produits à 20 % de TVA
          </button>
        )}>
          {todo.map(({ r, i }) => (
            <Associate
              key={i}
              line={r.line}
              onPick={(ing) => associate(i, ing)}
              onIgnore={() => setRow(i, { action: "ignorer" })}
              onSkip={() => setRow(i, { action: "passer" })}
            />
          ))}
        </Group>
      )}

      {toAdd.length > 0 && (
        <Group title={`À mettre au frigo (${toAdd.length})`}>
          {toAdd.map(({ r, i }) => {
            const ing = r.ingredient!;
            const editable = mode === "choix" || quantite(r) <= 0 || (!r.line.poids_g && !defaultQty(r.line, ing));
            return (
              <li key={i} className="space-y-2 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900">{ing.nom}</div>
                    <LineInfo line={r.line} />
                  </div>
                  <div className="flex shrink-0">
                    <button type="button" className="btn-ghost px-2 text-xs" onClick={() => setRow(i, { action: "associer", ingredient: null })}>Changer</button>
                    <button type="button" className="btn-ghost px-2 text-xs" onClick={() => setRow(i, { action: "passer" })}>Retirer</button>
                  </div>
                </div>
                {editable && (
                  <div className="grid grid-cols-2 gap-2">
                    <Field
                      label={r.line.poids_g ? `Poids total (${ing.unite})` : `Par article (${ing.unite})`}
                      hint={quantite(r) <= 0 ? "Poids du paquet inconnu : retenu pour la prochaine fois" : undefined}
                    >
                      <input className="input" type="number" min={0} step="any" value={r.parArticle} onChange={(e) => setRow(i, { parArticle: e.target.value })} />
                    </Field>
                    {!r.line.poids_g && (
                      <Field label="Nombre">
                        <input className="input" type="number" min={0} step="any" value={r.nombre} onChange={(e) => setRow(i, { nombre: e.target.value })} />
                      </Field>
                    )}
                    {mode === "choix" && (
                      <Field label="Péremption">
                        <input className="input" type="date" value={peremption(r)} onChange={(e) => setRow(i, { peremption: e.target.value || null })} />
                      </Field>
                    )}
                  </div>
                )}
                {quantite(r) > 0 && (
                  <div className="text-xs text-slate-500">
                    {!r.line.poids_g && num(r.nombre) !== 1 ? `${fmt(num(r.nombre), 1)} × ${fmt(num(r.parArticle))} = ` : ""}
                    {fmt(quantite(r))} {ing.unite} · péremption le {formatFull(peremption(r))}
                  </div>
                )}
              </li>
            );
          })}
        </Group>
      )}

      <Folded title={`Ignorés, pas des aliments (${ignored.length})`} rows={ignored} onUndo={reset} />
      <Folded title={`Pas cette fois (${skipped.length})`} rows={skipped} onUndo={reset} />

      <div className="space-y-1">
        <button type="button" className="btn-primary w-full" disabled={!!blocked || save.isPending || (!toAdd.length && !ignored.length)} onClick={() => save.mutate()}>
          {save.isPending ? "Ajout…" : toAdd.length ? `Ajouter ${toAdd.length} aliment(s) au frigo` : "Enregistrer les produits ignorés"}
        </button>
        {blocked && <p className="text-center text-xs text-slate-500">{blocked}</p>}
      </div>
    </div>
  );
}

function Group({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        {action}
      </div>
      <ul className="divide-y divide-slate-100">{children}</ul>
    </section>
  );
}

function Folded({ title, rows, onUndo }: { title: string; rows: { r: Row; i: number }[]; onUndo: (i: number) => void }) {
  if (!rows.length) return null;
  return (
    <details className="rounded-xl bg-slate-50 px-3 py-2 text-sm">
      <summary className="cursor-pointer text-slate-600">{title}</summary>
      <ul className="mt-1">
        {rows.map(({ r, i }) => (
          <li key={i} className="flex items-center justify-between gap-2">
            <span className="text-xs text-slate-600">{r.line.libelle}</span>
            <button type="button" className="btn-ghost text-xs" onClick={() => onUndo(i)}>Remettre</button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function LineInfo({ line }: { line: ReceiptLine }) {
  const before = line.prix_precedent;
  const changed = before != null && Math.abs(before - line.prix) > 0.004;
  return (
    <div className="text-xs text-slate-500">
      {line.libelle} · {line.poids_g ? `${fmt(line.poids_g)} g à ` : line.nombre > 1 ? `${line.nombre} × ` : ""}{prixLabel(line.prix, line.prix_unite)}
      {changed && (
        <span className={before < line.prix ? "text-red-600" : "text-emerald-700"}> {before < line.prix ? "↑" : "↓"} avant {prixLabel(before, line.prix_unite)}</span>
      )}
    </div>
  );
}

/** Un nom inconnu : propositions en un clic, recherche dans le catalogue, scan ou création. */
function Associate({ line, onPick, onIgnore, onSkip }: {
  line: ReceiptLine;
  onPick: (ing: Ingredient) => void;
  onIgnore: () => void;
  onSkip: () => void;
}) {
  const user = useCurrentUser();
  const ingredients = useIngredients();
  const usage = useUsageCounts();
  const [searching, setSearching] = useState(false);
  const [value, setValue] = useState<number | null>(null);
  const [modal, setModal] = useState<"scan" | "create" | null>(null);
  const suggestions = line.suggestions.flatMap((id) => ingredients.byId.get(id) ?? []);
  const selected = value ? ingredients.byId.get(value) : undefined;

  return (
    <li className="space-y-2 py-3">
      {modal === "scan" && <ScanFoodModal onSelect={onPick} onClose={() => setModal(null)} />}
      {modal === "create" && (
        <NewIngredientModal
          allowClaude={user.is_admin}
          initialName={line.libelle}
          onClose={() => setModal(null)}
          onCreated={onPick}
          onExisting={(id) => { const ing = ingredients.byId.get(id); if (ing) onPick(ing); }}
        />
      )}
      <LineInfo line={line} />
      {suggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500">C'est :</span>
          {suggestions.map((ing) => (
            <button key={ing.id} type="button" className="btn-secondary px-3 py-1.5 text-left text-xs" onClick={() => onPick(ing)}>
              <Check className="h-3.5 w-3.5 shrink-0" /> {ing.nom}
            </button>
          ))}
        </div>
      )}
      {searching && (
        <div className="space-y-2 rounded-xl bg-slate-50 p-3">
          <FoodPicker label="Aliment du catalogue" items={ingredients.list} counts={usage.ingredients} value={value} onChange={setValue} onScan={() => setModal("scan")} />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary px-3 py-1.5" disabled={!selected} onClick={() => selected && onPick(selected)}>Associer</button>
            <button type="button" className="btn-ghost" onClick={() => setModal("create")}><Plus className="h-4 w-4" /> Nouvel aliment</button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-1">
        {!searching && <button type="button" className="btn-ghost text-xs text-brand-700" onClick={() => setSearching(true)}>Choisir l'aliment</button>}
        <button type="button" className="btn-ghost text-xs" onClick={onIgnore}>Toujours ignorer</button>
        <button type="button" className="btn-ghost text-xs" onClick={onSkip}>Pas cette fois</button>
      </div>
    </li>
  );
}

/** Ce que l'appli a retenu : associations (avec l'évolution des prix) et produits ignorés. */
function KnownProducts() {
  const user = useCurrentUser();
  const ingredients = useIngredients();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const products = useQuery({
    queryKey: ["receipt_products", user.id],
    queryFn: () => api<ReceiptProduct[]>(`/users/${user.id}/receipts/products`),
  });
  const forget = useMutation({
    mutationFn: (id: number) => api(`/receipt_products/${id}`, { method: "DELETE" }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["receipt_products"] }); toast("Oublié : il sera redemandé au prochain ticket"); },
    onError: (e) => toast(e.message, "error"),
  });
  const nameOf = (p: ReceiptProduct) => (p.ignore ? "Ignoré" : ingredients.byId.get(p.ingredient_id ?? -1)?.nom ?? "À associer de nouveau");
  const list = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (products.data ?? []).filter((p) => !s || p.libelle.toLowerCase().includes(s) || nameOf(p).toLowerCase().includes(s))
      .sort((a, b) => Number(a.ignore) - Number(b.ignore));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products.data, search, ingredients.byId]);

  if (!products.data?.length) return null;
  return (
    <details className="border-t border-slate-100 pt-3">
      <summary className="cursor-pointer text-sm font-medium text-slate-600">Produits retenus et prix ({products.data.length})</summary>
      <input className="input mt-3" placeholder="Rechercher…" value={search} onChange={(e) => setSearch(e.target.value)} />
      {!list.length && <Empty>Aucun résultat.</Empty>}
      <ul className="divide-y divide-slate-100">
        {list.map((p) => (
          <li key={p.id} className="flex items-start justify-between gap-2 py-2">
            <div className="min-w-0 text-xs text-slate-500">
              <div className={`text-sm ${p.ignore ? "text-slate-500" : "font-medium text-slate-900"}`}>{nameOf(p)}</div>
              {p.libelle}{p.enseigne && ` · ${p.enseigne}`}
              {p.historique.length > 0 && (
                <div>{p.historique.slice(0, 6).map((h) => `${prixLabel(h.prix, h.prix_unite)} (${formatFull(h.date)})`).join(" ← ")}</div>
              )}
            </div>
            <ConfirmButton compact label="Oublier" confirmLabel="Oublier" disabled={forget.isPending} onConfirm={() => forget.mutate(p.id)} />
          </li>
        ))}
      </ul>
    </details>
  );
}
