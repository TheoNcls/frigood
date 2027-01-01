import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Barcode, Check, FileText, ListChecks, Plus, Undo2, Zap } from "lucide-react";
import { NewIngredientModal } from "../admin/IngredientsAdmin";
import { ApiError, api } from "../api/client";
import { useIngredients, useReceiptDrafts } from "../api/queries";
import type { Ingredient, Receipt, ReceiptDraft, ReceiptDraftLine, ReceiptItem, ReceiptLine, ReceiptProduct, ReceiptSummary } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import { addDays, formatFull, todayISO } from "../lib/dates";
import { euros, prixLabel } from "../lib/money";
import { fmt } from "../lib/nutrition";
import { searchKey } from "../lib/text";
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

const TYPING = 600;   // ms après la dernière touche
const MAX_FILES = 20;  // même limite que le serveur pour les tickets en cours

const orNull = (s: string) => (Number.isFinite(parseFloat(s.replace(",", "."))) ? num(s) : null);
const quantite = (r: Row) => (r.line.poids_g ? num(r.parArticle) : num(r.parArticle) * num(r.nombre));
const peremption = (r: Row, date: string) => r.peremption ?? addDays(date, r.ingredient?.duree_conservation ?? 7);
const amount = (d: ReceiptDraft) => d.analyse.total ?? d.analyse.somme;

/** Ligne enregistrée -> ligne à l'écran. `old` : celle déjà affichée. */
function toRow(draft: ReceiptDraft, l: ReceiptDraftLine, byId: Map<number, Ingredient>, old?: Row): Row {
  const line = draft.analyse.articles[l.position];
  const oldId = old?.ingredient?.id ?? null;
  // Aliment tout juste créé : pas encore dans la liste rechargée
  const ing = l.ingredient_id ? byId.get(l.ingredient_id) ?? (oldId === l.ingredient_id ? old!.ingredient : null) : null;
  const same = !!old && oldId === l.ingredient_id;
  return {
    line, ingredient: ing, peremption: l.date_peremption,
    // Aliment supprimé du catalogue entre-temps : à associer de nouveau
    action: l.action === "ajouter" && !ing ? "associer" : l.action,
    // Même valeur : on garde le texte en cours de frappe (« 1, », champ vidé)
    nombre: same && orNull(old.nombre) === l.nombre ? old.nombre : String(l.nombre ?? line.nombre),
    parArticle: same && orNull(old.parArticle) === l.quantite_article ? old.parArticle
      : l.quantite_article != null ? String(l.quantite_article) : ing ? defaultQty(line, ing) : "",
  };
}

/** Ce qu'on envoie pour finir le ticket : tous les articles, dans l'ordre, pour pouvoir le relire plus tard. */
function importBody(draft: ReceiptDraft, rows: Row[], enseigne: string, date: string, { frigo, forcer = false }: { frigo: boolean; forcer?: boolean }) {
  return {
    enseigne, date, total: amount(draft), empreinte: draft.analyse.empreinte, frigo, forcer,
    articles: rows.map((r) => ({
      libelle: r.line.libelle, reference: r.line.reference,
      // Budget : un article pas associé compte dans le total ; il sera redemandé au prochain ticket
      action: r.action === "associer" ? "passer" : r.action,
      nombre: r.line.nombre, poids_g: r.line.poids_g, total: r.line.total, prix: r.line.prix, prix_unite: r.line.prix_unite,
      ...(r.action === "ajouter" ? {
        ingredient_id: r.ingredient!.id, quantite: quantite(r) || null, date_peremption: frigo ? peremption(r, date) : null,
        quantite_article: r.line.poids_g ? null : num(r.parArticle) || null,
      } : {}),
    })),
  };
}

/** Ticket de caisse (PDF ou texte copié) -> aliments au frigo, ou seulement dépenses et prix. Gardé en base tant qu'il n'est pas terminé. */
export default function ReceiptImport({ initialDraft, onDone }: { initialDraft: number | null; onDone: () => void }) {
  const user = useCurrentUser();
  const toast = useToast();
  const queryClient = useQueryClient();
  const ingredients = useIngredients();
  const drafts = useReceiptDrafts();
  const [files, setFiles] = useState<File[]>([]);
  const [texte, setTexte] = useState("");
  const [open, setOpen] = useState<{ id: number; mode: Mode } | null>(initialDraft ? { id: initialDraft, mode: "rapide" } : null);
  const queryKey = ["receipt_drafts", user.id];
  const read = (body: { pdf_base64: string } | { texte: string }) => api<ReceiptDraft>(`/users/${user.id}/receipts/drafts`, { method: "POST", body });

  const start = useMutation({
    mutationFn: async (_mode: Mode) => read(files.length ? { pdf_base64: await toBase64(files[0]) } : { texte }),
    onSuccess: async (draft, mode) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<ReceiptDraft[]>(queryKey, (old) => [draft, ...(old ?? []).filter((d) => d.id !== draft.id)]);
      // Lu et gardé : la place est libre pour le ticket suivant
      setFiles([]);
      setTexte("");
      setOpen({ id: draft.id, mode });
    },
  });
  // Plusieurs PDF : lus l'un après l'autre, ils attendent ensuite dans la liste des tickets en cours
  const [done, setDone] = useState(0);
  const startMany = useMutation({
    mutationFn: async () => {
      const failed: { name: string; why: string }[] = [];
      for (const [i, f] of files.entries()) {
        setDone(i);
        try { await read({ pdf_base64: await toBase64(f) }); } catch (e) { failed.push({ name: f.name, why: (e as Error).message }); }
      }
      return failed;
    },
    onSuccess: (failed) => { toast(`${files.length - failed.length} ticket(s) lu(s)`, failed.length === files.length ? "error" : undefined); setFiles([]); },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  const abandon = useMutation({
    mutationFn: (id: number) => api(`/receipt_drafts/${id}`, { method: "DELETE" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
    onError: (e) => toast(e.message, "error"),
  });

  function pickFile(e: ChangeEvent<HTMLInputElement>) {
    const picked = [...(e.target.files ?? [])];
    e.target.value = "";   // pouvoir rechoisir le même fichier
    const light = picked.filter((f) => f.size <= MAX_PDF);
    if (light.length < picked.length) toast("PDF trop lourd (3 Mo maximum)", "error");
    const room = Math.max(1, MAX_FILES - (drafts.data?.length ?? 0));
    if (light.length > room) toast(`${room} tickets au plus cette fois : termine d'abord ceux en cours`, "error");
    start.reset();
    startMany.reset();
    setFiles(light.slice(0, room));
  }

  if (open) {
    const error = ingredients.data ? (drafts.data ? null : drafts.error) : ingredients.error;
    if (error) return <ErrorMessage error={error} />;
    if (!ingredients.data || !drafts.data) return <Spinner />;
    const draft = drafts.data.find((d) => d.id === open.id);
    if (draft) return <Review key={draft.id} draft={draft} mode={open.mode} onBack={() => setOpen(null)} onDone={onDone} />;
    return (
      <div className="space-y-3">
        <p className="text-sm text-slate-600">Ce ticket n'est plus en cours : il a été terminé ou abandonné, peut-être sur un autre appareil.</p>
        <button type="button" className="btn-secondary" onClick={() => setOpen(null)}>Ajouter un ticket</button>
      </div>
    );
  }

  const ready = files.length > 0 || !!texte.trim();
  const busy = start.isPending || startMany.isPending;
  return (
    <div className="space-y-4">
      {!!drafts.data?.length && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-slate-900">Tickets en cours</h3>
          <ul className="space-y-2">
            {drafts.data.map((d) => {
              const left = d.lignes.filter((l) => l.action === "associer").length;
              return (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-x-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <span className="min-w-0">
                    <span className="font-medium">{d.enseigne || "Magasin inconnu"} du {formatFull(d.date)}</span> · {euros(amount(d))}
                    <span className="block text-xs">{[d.analyse.deja_ajoute_le ? "déjà ajouté" : d.budget_seul ? "budget seulement" : "pour le frigo", left > 0 && `${left} à associer`].filter(Boolean).join(" · ")}</span>
                  </span>
                  <span className="flex items-center">
                    <button type="button" className="btn-secondary px-3 py-1.5" onClick={() => setOpen({ id: d.id, mode: "rapide" })}>Continuer</button>
                    <ConfirmButton compact label="Abandonner ce ticket" confirmLabel="Abandonner" disabled={abandon.isPending} onConfirm={() => abandon.mutate(d.id)} />
                  </span>
                </li>
              );
            })}
          </ul>
          <CountAll drafts={drafts.data} />
        </section>
      )}
      <p className="text-sm text-slate-500">
        Ajoute le ticket PDF de l'appli du magasin ou la facture La Fourche, ou copie son texte.
        La première fois, tu indiques à quoi correspond chaque nom ; ensuite c'est retenu.
      </p>
      <p className="text-sm text-slate-500">
        <b className="font-medium text-slate-700">D'anciens tickets ?</b> Choisis-en plusieurs d'un coup : au-delà de deux semaines, ils comptent
        seulement dans ton budget et rien ne va au frigo.
      </p>
      <label className="btn-secondary w-full cursor-pointer">
        <FileText className="h-4 w-4 shrink-0" /> <span className="min-w-0 truncate">{files.length > 1 ? `${files.length} tickets choisis` : files.length ? files[0].name : "Choisir un ou plusieurs tickets (PDF)"}</span>
        <input type="file" accept="application/pdf,.pdf" multiple className="sr-only" onChange={pickFile} />
      </label>
      {files.length ? (
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => setFiles([])}>{files.length > 1 ? "Retirer les fichiers" : "Retirer le fichier"}</button>
      ) : (
        <Field label="Ou colle le texte du ticket">
          <textarea
            className="input min-h-32 font-mono text-xs"
            placeholder={"TOFU NATURE 2X125G   3,50 EUR A\nPOMME GALA VRAC\n0,500 kg X 2,00EURO/kg   1,00 EUR A"}
            value={texte}
            onChange={(e) => setTexte(e.target.value)}
          />
        </Field>
      )}
      {files.length > 1 ? (
        <button type="button" className="btn-primary w-full" disabled={busy} onClick={() => startMany.mutate()}>
          <FileText className="h-4 w-4" /> Lire les {files.length} tickets
        </button>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <button type="button" className="btn-primary" disabled={!ready || busy} onClick={() => start.mutate("rapide")}>
              <Zap className="h-4 w-4" /> Ajout rapide
            </button>
            <button type="button" className="btn-secondary" disabled={!ready || busy} onClick={() => start.mutate("choix")}>
              <ListChecks className="h-4 w-4" /> Ajout avec choix
            </button>
          </div>
          <p className="text-xs text-slate-500">
            Rapide : paquet entier et péremption par défaut. Avec choix : tu règles les quantités et les dates.
            Tu peux charger le ticket sur PC, puis continuer sur le téléphone pour scanner.
          </p>
        </>
      )}
      {start.isPending && <Spinner label="Lecture du ticket…" />}
      {startMany.isPending && <Spinner label={`Lecture du ticket ${done + 1} sur ${files.length}…`} />}
      <ErrorMessage error={start.error} />
      {!!startMany.data?.length && (
        <div className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
          Pas pu être lus : <ul>{startMany.data.map((f, i) => <li key={i}><b className="font-medium">{f.name}</b> : {f.why}</li>)}</ul>
        </div>
      )}
      <PastReceipts />
      <KnownProducts />
    </div>
  );
}

/** Anciens tickets en cours : tous comptés d'un seul appui, même si des articles ne sont pas associés. */
function CountAll({ drafts }: { drafts: ReceiptDraft[] }) {
  const user = useCurrentUser();
  const ingredients = useIngredients();
  const refresh = useRefresh();
  const toast = useToast();
  const old = drafts.filter((d) => d.budget_seul && !d.analyse.deja_ajoute_le);
  const count = useMutation({
    mutationFn: async () => {
      let total = 0;
      for (const d of old) {
        const rows = d.lignes.map((l) => toRow(d, l, ingredients.byId));
        await api(`/users/${user.id}/receipts/import`, { method: "POST", body: importBody(d, rows, d.enseigne, d.date, { frigo: false }) });
        total += amount(d);
      }
      return total;
    },
    onSuccess: (total) => toast(`🧾 ${old.length} tickets comptés dans ton budget : ${euros(total)}`),
    onError: (e) => toast(e.message, "error"),
    onSettled: refresh,
  });
  if (old.length < 2 || !ingredients.data) return null;
  const left = old.reduce((n, d) => n + d.lignes.filter((l) => l.action === "associer").length, 0);
  return (
    <div>
      <button type="button" className="btn-primary w-full" disabled={count.isPending} onClick={() => count.mutate()}>
        {count.isPending ? "Enregistrement…" : `Compter les ${old.length} anciens tickets dans le budget`}
      </button>
      {left > 0 && (
        <p className="mt-1 text-xs text-slate-500">
          {left} article(s) pas encore associés : ils comptent dans le total, mais pas dans le suivi des prix. Associe ceux d'un ticket, les autres tickets les reconnaîtront.
        </p>
      )}
    </div>
  );
}

/** Après un ticket : tout ce qui en dépend. */
function useRefresh() {
  const queryClient = useQueryClient();
  const invalidateFridge = useInvalidateFridge();
  return () => {
    invalidateFridge();
    ["receipt_drafts", "receipt_products", "receipts"].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
  };
}

/** Lignes du ticket : modifiées sur place, enregistrées une par une, et complétées par ce que fait un autre appareil. */
function useDraftRows(draft: ReceiptDraft) {
  const user = useCurrentUser();
  const ingredients = useIngredients();
  const queryClient = useQueryClient();
  const toast = useToast();
  const queryKey = ["receipt_drafts", user.id];
  useReceiptDrafts({ live: true });

  const [rows, setRows] = useState<Row[]>(() => draft.lignes.map((l) => toRow(draft, l, ingredients.byId)));
  const [enseigne, setEnseigne] = useState(draft.enseigne);
  const [date, setDate] = useState(draft.date);
  const [budget, setBudget] = useState(draft.budget_seul);
  // À jour dès le clic, sans attendre l'affichage : quitter la page aussitôt après n'oublie rien
  const latest = useRef(rows);
  function apply(next: Row[]) {
    latest.current = next;
    setRows(next);
  }

  // Ce qui reste à envoyer
  const dirty = useRef({ lines: new Set<number>(), meta: {} as { enseigne?: string; date?: string; budget_seul?: boolean } });
  const sending = useRef(false);
  const closed = useRef(false);
  const timer = useRef<number>();
  const isDirty = () => dirty.current.lines.size > 0 || Object.keys(dirty.current.meta).length > 0;

  async function flush() {
    window.clearTimeout(timer.current);
    if (closed.current || sending.current || !isDirty()) return;
    const { lines, meta } = dirty.current;
    dirty.current = { lines: new Set(), meta: {} };
    sending.current = true;
    const lignes = [...lines].map((i) => {
      const r = latest.current[i];
      return {
        position: i, action: r.action, ingredient_id: r.ingredient?.id ?? null, nombre: orNull(r.nombre),
        quantite_article: orNull(r.parArticle), date_peremption: r.peremption,
      };
    });
    try {
      const saved = await api<ReceiptDraft>(`/receipt_drafts/${draft.id}`, { method: "PUT", body: { ...meta, lignes } });
      // Une lecture partie avant l'enregistrement ramènerait l'ancien état
      await queryClient.cancelQueries({ queryKey });
      sending.current = false;
      queryClient.setQueryData<ReceiptDraft[]>(queryKey, (old) => old?.map((d) => (d.id === saved.id ? saved : d)));
      if (isDirty()) schedule(0);
    } catch (e) {
      sending.current = false;
      if (closed.current) return;
      if (e instanceof ApiError && e.status === 404) {
        queryClient.invalidateQueries({ queryKey });   // ticket terminé, ou aliment supprimé, sur un autre appareil
        return;
      }
      lines.forEach((i) => dirty.current.lines.add(i));
      dirty.current.meta = { ...meta, ...dirty.current.meta };
      toast(`Choix pas encore enregistrés : ${(e as Error).message}`, "error");
      schedule(5000);
    }
  }
  const flushRef = useRef(flush);
  flushRef.current = flush;
  function schedule(delay: number) {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => flushRef.current(), delay);
  }

  // Quitter la page ou passer à une autre appli : on enregistre tout de suite
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") flushRef.current(); };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      flushRef.current();
    };
  }, []);

  // Nouvel état reçu du serveur : partout, sauf ce qu'on est en train de modifier ici
  useEffect(() => {
    if (sending.current) return;
    const { lines, meta } = dirty.current;
    apply(draft.lignes.map((l, i) => (lines.has(i) ? latest.current[i] : toRow(draft, l, ingredients.byId, latest.current[i]))));
    if (meta.enseigne === undefined) setEnseigne((e) => (e.trim() === draft.enseigne ? e : draft.enseigne));
    if (meta.date === undefined) setDate(draft.date);
    if (meta.budget_seul === undefined) setBudget(draft.budget_seul);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, ingredients.byId]);

  return {
    rows, enseigne, date, budget,
    setRow: (i: number, patch: Partial<Row>, delay = 0) => {
      apply(latest.current.map((r, j) => (j === i ? { ...r, ...patch } : r)));
      dirty.current.lines.add(i);
      schedule(delay);
    },
    changeEnseigne: (v: string) => { setEnseigne(v); dirty.current.meta.enseigne = v; schedule(TYPING); },
    changeDate: (v: string) => { setDate(v); dirty.current.meta.date = v; schedule(0); },
    changeBudget: (v: boolean) => { setBudget(v); dirty.current.meta.budget_seul = v; schedule(0); },
    /** Ticket ajouté : plus rien à enregistrer */
    close: () => { closed.current = true; window.clearTimeout(timer.current); },
  };
}

function Review({ draft, mode: initialMode, onBack, onDone }: {
  draft: ReceiptDraft;
  mode: Mode;
  onBack: () => void;
  onDone: () => void;
}) {
  const analysis = draft.analyse;
  const user = useCurrentUser();
  const refresh = useRefresh();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { rows, setRow, enseigne, changeEnseigne, date, changeDate, budget, changeBudget, close } = useDraftRows(draft);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [forcer, setForcer] = useState(false);

  // Article remis dans la liste : avec son aliment s'il en avait un
  const reset = (i: number) => setRow(i, rows[i].ingredient ? { action: "ajouter" } : { action: "associer" });
  const associate = (i: number, ing: Ingredient) =>
    setRow(i, { action: "ajouter", ingredient: ing, parArticle: defaultQty(rows[i].line, ing), peremption: null });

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
    mutationFn: () => api<{ ajoutes: number; ignores: number; courses: number }>(`/users/${user.id}/receipts/import`, {
      method: "POST", body: importBody(draft, rows, enseigne, date, { frigo: !budget, forcer: forcer && !budget }),
    }),
    onSuccess: (r) => {
      close();
      refresh();
      if (budget) {   // souvent plusieurs à la suite : retour à la liste
        toast(`🧾 ${euros(amount(draft))} comptés dans ton budget, rien au frigo`);
        onBack();
        return;
      }
      toast(r.ajoutes ? `🧾 ${r.ajoutes} aliment(s) ajouté(s) au frigo${r.courses ? `, ${r.courses} rayé(s) de ta liste de courses` : ""}` : "🧾 Ticket enregistré");
      if (r.ajoutes) onDone();
      else onBack();
    },
    onError: (e) => {
      // Ajouté entre-temps sur un autre appareil : l'avertissement et sa case à cocher apparaissent
      if (e instanceof ApiError && e.status === 409) queryClient.invalidateQueries({ queryKey: ["receipt_drafts"] });
      toast(e.message, "error");
    },
  });

  const blocked = budget ? (analysis.deja_ajoute_le ? "Ce ticket est déjà compté" : null)
    : todo.length ? `Encore ${todo.length} produit(s) à associer ou à ignorer`
    : missing.length ? `Indique la quantité de ${missing.length} produit(s)`
    : analysis.deja_ajoute_le && !forcer ? "Ce ticket est déjà ajouté" : null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="btn-ghost -ml-2" onClick={onBack}><Undo2 className="h-4 w-4" /> Mes tickets</button>
        {!budget && <Segmented value={mode} onChange={setMode} options={[{ value: "rapide", label: "Rapide" }, { value: "choix", label: "Avec choix" }]} />}
      </div>

      <div>
        <Segmented full value={budget ? "budget" : "frigo"} onChange={(v) => changeBudget(v === "budget")}
          options={[{ value: "frigo", label: "Mettre au frigo" }, { value: "budget", label: "Budget seulement" }]} />
        <p className="mt-1 text-xs text-slate-500">
          {budget ? "Dépenses et prix sont comptés à la date du ticket. Ton frigo et ta liste de courses ne changent pas."
            : "Les aliments vont au frigo, et le ticket compte aussi dans ton budget."}
        </p>
      </div>

      {analysis.deja_ajoute_le && (budget ? (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">Ce ticket a déjà été ajouté le {formatFull(analysis.deja_ajoute_le)} : il compte déjà dans ton budget. Tu peux l'abandonner depuis « Mes tickets ».</p>
      ) : (
        <label className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <input type="checkbox" className="mt-1" checked={forcer} onChange={(e) => setForcer(e.target.checked)} />
          <span>{analysis.deja_budget
            ? "Ce ticket est déjà compté dans ton budget. Coche pour mettre aussi ses aliments au frigo : il ne comptera qu'une fois."
            : `Tu as déjà ajouté ce ticket le ${formatFull(analysis.deja_ajoute_le)}. Coche pour l'ajouter une seconde fois.`}</span>
        </label>
      ))}

      <div className="grid grid-cols-2 gap-3">
        <Field label="Magasin"><input className="input" maxLength={60} value={enseigne} onChange={(e) => changeEnseigne(e.target.value)} /></Field>
        <Field label="Date d'achat" hint={analysis.date ? undefined : "Absente du ticket"}>
          <input className="input" type="date" max={todayISO()} value={date} onChange={(e) => e.target.value && changeDate(e.target.value)} />
        </Field>
      </div>

      <p className={`text-xs ${analysis.complet === false ? "rounded-xl bg-amber-50 px-3 py-2 text-amber-900" : "text-slate-500"}`}>
        {analysis.nb_lus} article(s) lus, {euros(analysis.somme)}
        {analysis.complet && " : tout correspond au total du ticket ✓"}
        {analysis.complet === false && ` alors que le ticket indique ${analysis.nb_articles ? `${analysis.nb_articles} article(s), ` : ""}${euros(analysis.total!)}. Vérifie qu'il ne manque rien.`}
      </p>

      {analysis.non_lus?.length > 0 && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {analysis.non_lus.length} ligne(s) de la facture n'ont pas pu être lues : {analysis.non_lus.join(", ")}. Ajoute ces produits à la main.
        </p>
      )}

      {todo.length > 0 && (
        <Group title={budget ? `À associer, si tu veux (${todo.length})` : `À associer (${todo.length})`}
          note={budget && "Sinon ils comptent dans le total, sans suivi du prix."} action={nonFood.length > 1 && (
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
        <Group title={budget ? `Aliments reconnus (${toAdd.length})` : `À mettre au frigo (${toAdd.length})`}>
          {toAdd.map(({ r, i }) => {
            const ing = r.ingredient!;
            const editable = !budget && (mode === "choix" || quantite(r) <= 0 || (!r.line.poids_g && !defaultQty(r.line, ing)));
            return (
              <li key={i} className={`space-y-2 ${budget ? "py-1.5" : "py-3"}`}>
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
                      <input className="input" type="number" min={0} step="any" value={r.parArticle} onChange={(e) => setRow(i, { parArticle: e.target.value }, TYPING)} />
                    </Field>
                    {!r.line.poids_g && (
                      <Field label="Nombre">
                        <input className="input" type="number" min={0} step="any" value={r.nombre} onChange={(e) => setRow(i, { nombre: e.target.value }, TYPING)} />
                      </Field>
                    )}
                    {mode === "choix" && (
                      <Field label="Péremption">
                        <input className="input" type="date" value={peremption(r, date)} onChange={(e) => setRow(i, { peremption: e.target.value || null })} />
                      </Field>
                    )}
                  </div>
                )}
                {!budget && quantite(r) > 0 && (
                  <div className="text-xs text-slate-500">
                    {!r.line.poids_g && num(r.nombre) !== 1 ? `${fmt(num(r.nombre), 1)} × ${fmt(num(r.parArticle))} = ` : ""}
                    {fmt(quantite(r))} {ing.unite} · péremption le {formatFull(peremption(r, date))}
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
        <p className="text-center text-xs text-slate-500">Enregistré au fur et à mesure : tu peux continuer plus tard, ou sur un autre appareil.</p>
        <button type="button" className="btn-primary w-full" disabled={!!blocked || save.isPending || (!budget && !toAdd.length && !ignored.length)} onClick={() => save.mutate()}>
          {save.isPending ? "Ajout…" : budget ? `Compter ${euros(amount(draft))} dans le budget` : toAdd.length ? `Ajouter ${toAdd.length} aliment(s) au frigo` : "Enregistrer les produits ignorés"}
        </button>
        {blocked && <p className="text-center text-xs text-slate-500">{blocked}</p>}
      </div>
    </div>
  );
}

function Group({ title, note, action, children }: { title: string; note?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        {action}
      </div>
      {note && <p className="text-xs text-slate-500">{note}</p>}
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
          initialName={line.reference ? line.libelle.charAt(0) + line.libelle.slice(1).toLowerCase() : line.libelle}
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
          <FoodPicker label="Aliment du catalogue" items={ingredients.list} counts={usage.ingredients} value={value} onChange={setValue} />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary px-3 py-1.5" disabled={!selected} onClick={() => selected && onPick(selected)}>Associer</button>
            <button type="button" className="btn-ghost" onClick={() => setModal("create")}><Plus className="h-4 w-4" /> Nouvel aliment</button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-1">
        <button type="button" className="btn-ghost text-xs text-brand-700" onClick={() => setModal("scan")}><Barcode className="h-4 w-4" /> Scanner</button>
        {!searching && <button type="button" className="btn-ghost text-xs text-brand-700" onClick={() => setSearching(true)}>Choisir l'aliment</button>}
        <button type="button" className="btn-ghost text-xs" onClick={onIgnore}>Toujours ignorer</button>
        <button type="button" className="btn-ghost text-xs" onClick={onSkip}>Pas cette fois</button>
      </div>
    </li>
  );
}

const PAST_STEP = 10;

/** Tickets déjà ajoutés : on peut relire leurs articles et leurs prix. */
function PastReceipts() {
  const user = useCurrentUser();
  const [shown, setShown] = useState(PAST_STEP);
  const [open, setOpen] = useState<number | null>(null);
  const receipts = useQuery({
    queryKey: ["receipts", user.id],
    queryFn: () => api<ReceiptSummary[]>(`/users/${user.id}/receipts`),
  });
  const list = receipts.data ?? [];
  if (!list.length) return null;
  return (
    <details className="border-t border-slate-100 pt-3">
      <summary className="cursor-pointer text-sm font-medium text-slate-600">Tickets déjà ajoutés ({list.length})</summary>
      <ul className="mt-2 divide-y divide-slate-100">
        {list.slice(0, shown).map((r) => (
          <li key={r.id}>
            <button
              type="button"
              className="flex w-full items-baseline justify-between gap-2 py-2 text-left text-sm"
              aria-expanded={open === r.id}
              onClick={() => setOpen(open === r.id ? null : r.id)}
            >
              <span className="font-medium text-slate-900">{r.enseigne || "Magasin inconnu"}{r.date && ` du ${formatFull(r.date)}`}
                {r.budget_seul && <span className="badge ml-1.5 bg-slate-100 text-slate-600">budget seulement</span>}</span>
              {r.total !== null && <span className="shrink-0 tabular-nums text-slate-600">{euros(r.total)}</span>}
            </button>
            {open === r.id && <PastReceipt id={r.id} onDeleted={() => setOpen(null)} />}
          </li>
        ))}
      </ul>
      {list.length > shown && (
        <button type="button" className="btn-ghost text-xs" onClick={() => setShown(shown + PAST_STEP)}>Voir plus</button>
      )}
    </details>
  );
}

function PastReceipt({ id, onDeleted }: { id: number; onDeleted: () => void }) {
  const queryClient = useQueryClient();
  const ingredients = useIngredients();
  const toast = useToast();
  const receipt = useQuery({ queryKey: ["receipts", "detail", id], queryFn: () => api<Receipt>(`/receipts/${id}`) });
  const remove = useMutation({
    mutationFn: () => api(`/receipts/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      onDeleted();
      queryClient.invalidateQueries({ queryKey: ["receipts"] });
      toast("Ticket supprimé : il ne compte plus dans ton budget. Ton frigo ne change pas");
    },
    onError: (e) => toast(e.message, "error"),
  });
  if (receipt.error) return <ErrorMessage error={receipt.error} />;
  if (!receipt.data) return <Spinner />;

  const fate = (a: ReceiptItem) => {
    if (a.action === "ignorer") return "ignoré";
    if (a.action === "passer") return receipt.data.budget_seul ? "pas associé" : "pas ajouté";
    if (receipt.data.budget_seul) return null;
    return `au frigo : ${fmt(a.quantite ?? 0)} ${ingredients.byId.get(a.ingredient_id ?? -1)?.unite ?? "g"}`;
  };
  const detail = (a: ReceiptItem) => {
    if (a.prix === null) return null;
    const count = a.poids_g ? `${fmt(a.poids_g)} g à ` : (a.nombre ?? 1) > 1 ? `${fmt(a.nombre!, 1)} × ` : "";
    return count + prixLabel(a.prix, a.prix_unite ?? "article");
  };
  return (
    <div className="mb-3 rounded-xl bg-slate-50 px-3 py-2">
      {receipt.data.partiel && (
        <p className="text-xs text-slate-500">
          Ce ticket a été ajouté avant que le détail soit gardé : {receipt.data.articles.length
            ? "voici ce qui est allé au frigo, sans les prix." : "ses articles ne sont pas connus."}
        </p>
      )}
      <ul className="divide-y divide-slate-200/70">
        {receipt.data.articles.map((a, i) => {
          const nom = ingredients.byId.get(a.ingredient_id ?? -1)?.nom;
          return (
            <li key={i} className="flex items-baseline justify-between gap-2 py-1.5">
              <div className="min-w-0">
                <div className={`text-sm ${a.action === "ajouter" ? "text-slate-900" : "text-slate-500"}`}>{nom ?? a.libelle}</div>
                <div className="text-xs text-slate-500">
                  {[nom && nom !== a.libelle ? a.libelle : null, detail(a), fate(a)].filter(Boolean).join(" · ")}
                </div>
              </div>
              {a.total !== null && <span className="shrink-0 text-sm tabular-nums text-slate-700">{euros(a.total)}</span>}
            </li>
          );
        })}
      </ul>
      <div className="mt-1 flex justify-end">
        <ConfirmButton compact label="Supprimer ce ticket de la liste" confirmLabel="Supprimer le ticket" disabled={remove.isPending} onConfirm={() => remove.mutate()} />
      </div>
    </div>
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
    const s = searchKey(search);
    return (products.data ?? []).filter((p) => !s || searchKey(p.libelle).includes(s) || searchKey(nameOf(p)).includes(s))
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
              {p.libelle}{p.enseigne && ` · ${p.enseigne}`}{p.reference && ` · ${p.reference}`}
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
