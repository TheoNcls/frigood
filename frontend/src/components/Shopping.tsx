import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChefHat, Minus, Plus, Refrigerator, Share2, ShoppingCart, X } from "lucide-react";
import { api } from "../api/client";
import { useFridge, useIngredients, useShopping } from "../api/queries";
import type { Ingredient, ShoppingArticle, ShoppingList, ShoppingSuggestion } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import { euros, eurosRound } from "../lib/money";
import { fmt } from "../lib/nutrition";
import { searchKey } from "../lib/text";
import { sortByUsage, usePickerIngredients, usePickerRecipes, useUsageCounts } from "../lib/usage";
import FoodPicker from "./FoodPicker";
import { RAYONS, rayon } from "./FoodThumb";
import { useInvalidateFridge } from "./Preparation";
import { useToast } from "./Toast";
import { Card, Empty, ErrorMessage, Field, Spinner } from "./ui";

const s = (n: number) => (n > 1 ? "s" : "");
const weight = (q: number, unite: string | null) =>
  q >= 1000 ? `${fmt(q / 1000, 2)} ${unite === "ml" ? "L" : "kg"}` : `${fmt(q)} ${unite ?? "g"}`;

/** « 2 × 200 g », « 3 unités », « 150 g » */
function amount(a: Pick<ShoppingArticle, "nombre" | "pas" | "mesure" | "a_acheter" | "unite">): string {
  if (!a.nombre || !a.pas) return "";
  if (a.mesure === "paquet") return `${a.nombre} × ${weight(a.pas, a.unite)}`;
  if (a.mesure === "unite") return `${a.nombre} unité${s(a.nombre)}`;
  return weight(a.a_acheter ?? 0, a.unite);
}

/** Une modification : montrée tout de suite (en magasin, le réseau est lent), puis confirmée par le serveur. */
function useChange() {
  const user = useCurrentUser();
  const queryClient = useQueryClient();
  const toast = useToast();
  const queryKey = ["fridge", "courses", user.id];
  return useMutation({
    mutationKey: ["courses"],
    mutationFn: ({ id, nombre, pas, coche, retirer }: { id: number; nombre?: number; pas?: number; coche?: boolean; retirer?: boolean }) =>
      retirer ? api(`/courses/${id}`, { method: "DELETE" })
        : api(`/courses/${id}`, { method: "PUT", body: { coche, quantite: nombre && pas ? nombre * pas : undefined } }),
    onMutate: async ({ id, nombre, coche, retirer }) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<ShoppingList>(queryKey, (old) => old && {
        ...old,
        articles: old.articles.flatMap((a) => {
          if (a.id !== id) return [a];
          if (retirer) return [];
          const n = nombre ?? a.nombre;
          return [{
            ...a, coche: coche ?? a.coche, nombre: n, a_acheter: n && a.pas ? n * a.pas : a.a_acheter,
            prix_estime: a.prix_estime !== null && a.nombre && n ? (a.prix_estime * n) / a.nombre : a.prix_estime,
          }];
        }),
      });
    },
    onError: (e) => toast(e.message, "error"),
    // La dernière modification en cours relit la liste ; une relecture plus tôt ramènerait l'ancien état des autres
    onSettled: () => { if (queryClient.isMutating({ mutationKey: ["courses"] }) === 1) queryClient.invalidateQueries({ queryKey }); },
  });
}

/** Liste de courses : ce qu'il faut pour les recettes prévues, ce qu'on rachète souvent, et le reste à la main. */
export default function Shopping({ onReceipt }: { onReceipt: () => void }) {
  const user = useCurrentUser();
  const queryClient = useQueryClient();
  const toast = useToast();
  const invalidateFridge = useInvalidateFridge();
  const { data, isLoading, error } = useShopping();
  const change = useChange();
  const reload = () => queryClient.invalidateQueries({ queryKey: ["fridge", "courses"] });

  const add = useMutation({
    mutationFn: (articles: { ingredient_id?: number; libelle?: string; quantite?: number }[]) =>
      api<{ ajoutes: number }>(`/users/${user.id}/courses`, { method: "POST", body: { articles } }),
    onSuccess: (r) => { if (!r.ajoutes) toast("Déjà dans ta liste"); },
    onError: (e) => toast(e.message, "error"),
    onSettled: reload,
  });
  const finish = useMutation({
    mutationFn: (au_frigo: boolean) => api<{ au_frigo: number; retires: number }>(`/users/${user.id}/courses/terminer`, { method: "POST", body: { au_frigo } }),
    onSuccess: (r) => {
      invalidateFridge();
      toast(r.au_frigo ? `🧊 ${r.au_frigo} aliment${s(r.au_frigo)} rangé${s(r.au_frigo)} au frigo` : `${r.retires} article${s(r.retires)} retiré${s(r.retires)} de la liste`);
    },
    onError: (e) => { toast(e.message, "error"); reload(); },
  });

  if (isLoading) return <Spinner />;
  if (error) return <ErrorMessage error={error} />;
  if (!data) return null;

  const todo = data.articles.filter((a) => !a.coche);
  const done = data.articles.filter((a) => a.coche);
  const foodsDone = done.filter((a) => a.ingredient_id).length;
  const groups = RAYONS.map((r) => ({ rayon: r, rows: todo.filter((a) => rayon(a.nom, a.categorie) === r).sort((a, b) => a.nom.localeCompare(b.nom, "fr")) }))
    .filter((g) => g.rows.length);
  const sum = (rows: ShoppingArticle[]) => rows.reduce((t, a) => t + (a.prix_estime ?? 0), 0);
  const unpriced = data.articles.filter((a) => a.prix_estime === null).length;

  async function share() {
    const text = groups.map((g) => `${g.rayon}\n${g.rows.map((a) => `- ${a.nom}${a.nombre ? ` (${amount(a)})` : ""}`).join("\n")}`).join("\n\n");
    try {
      if (navigator.share) await navigator.share({ title: "Liste de courses", text });
      else { await navigator.clipboard.writeText(text); toast("Liste copiée"); }
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast("Impossible de partager la liste ici", "error");
    }
  }

  const details = (a: ShoppingArticle) => [
    a.coche ? amount(a) : null, a.prix_estime !== null ? `environ ${euros(a.prix_estime)}` : null, a.pour ? `pour ${a.pour}` : null,
    a.au_frigo > 0 && !a.coche ? `il en reste ${weight(a.au_frigo, a.unite)}` : null,
  ].filter(Boolean).join(" · ");

  // Détails sur leur propre ligne : sur un téléphone, le nom garde la place à côté des boutons
  const row = (a: ShoppingArticle) => (
    <li key={a.id} className="flex flex-wrap items-center gap-x-2 py-2">
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-brand-600" checked={a.coche} onChange={(e) => change.mutate({ id: a.id, coche: e.target.checked })} />
        <span className={`min-w-0 text-sm ${a.coche ? "text-slate-500 line-through" : "font-medium text-slate-900"}`}>{a.nom}</span>
      </label>
      {!a.coche && a.nombre !== null && a.pas !== null && (
        <span className="flex shrink-0 items-center rounded-xl border border-slate-200">
          <button type="button" className="p-2 text-slate-500 disabled:opacity-30" aria-label={`Moins de ${a.nom}`} disabled={a.nombre <= 1}
            onClick={() => change.mutate({ id: a.id, nombre: a.nombre! - 1, pas: a.pas! })}><Minus className="h-3.5 w-3.5" /></button>
          <span className="min-w-[4.5rem] text-center text-sm tabular-nums text-slate-800">{amount(a)}</span>
          <button type="button" className="p-2 text-slate-500" aria-label={`Plus de ${a.nom}`}
            onClick={() => change.mutate({ id: a.id, nombre: a.nombre! + 1, pas: a.pas! })}><Plus className="h-3.5 w-3.5" /></button>
        </span>
      )}
      <button type="button" className="btn-ghost shrink-0 px-1.5" aria-label={`Retirer ${a.nom} de la liste`} onClick={() => change.mutate({ id: a.id, retirer: true })}>
        <X className="h-4 w-4" />
      </button>
      {details(a) && <span className="w-full pl-8 text-xs text-slate-500">{details(a)}</span>}
    </li>
  );

  return (
    <div className="grid items-start gap-4 lg:grid-cols-5">
      <Card
        className="lg:col-span-3"
        title={<span className="inline-flex items-center gap-1.5"><ShoppingCart className="h-4 w-4" /> Ma liste</span>}
        action={todo.length > 0 ? <button type="button" className="btn-ghost text-brand-700" onClick={share}><Share2 className="h-4 w-4" /> Partager</button> : undefined}
      >
        <AddArticle onAdd={(a) => add.mutate([a])} taken={data.articles} />
        {!data.articles.length ? (
          <Empty>Ta liste est vide. Ajoute un article, ou prévois une recette : ce qui manque au frigo arrive ici.</Empty>
        ) : (
          <>
            {groups.map((g) => (
              <section key={g.rayon} className="mt-4">
                <h3 className="text-sm font-semibold text-slate-700">{g.rayon}</h3>
                <ul className="divide-y divide-slate-100">{g.rows.map(row)}</ul>
              </section>
            ))}
            {!todo.length && <p className="mt-4 text-sm text-slate-600">Tout est dans le chariot.</p>}
            {done.length > 0 && (
              <section className="mt-5 rounded-xl bg-slate-50 px-3 py-3">
                <h3 className="text-sm font-semibold text-slate-700">Dans le chariot ({done.length}){sum(done) > 0 && <span className="font-normal text-slate-500"> · environ {eurosRound(sum(done))}</span>}</h3>
                <ul className="divide-y divide-slate-200/70">{done.map(row)}</ul>
                <div className="mt-3 flex flex-wrap gap-2">
                  {foodsDone > 0 && (
                    <button type="button" className="btn-primary" disabled={finish.isPending || change.isPending} onClick={() => finish.mutate(true)}>
                      <Refrigerator className="h-4 w-4" /> Ranger au frigo ({foodsDone})
                    </button>
                  )}
                  {foodsDone > 0 && <button type="button" className="btn-secondary" onClick={onReceipt}>🧾 J'ai le ticket</button>}
                  <button type="button" className="btn-ghost" disabled={finish.isPending || change.isPending} onClick={() => finish.mutate(false)}>
                    {foodsDone ? "Retirer sans ranger" : "Retirer de la liste"}
                  </button>
                </div>
                {foodsDone > 0 && <p className="mt-2 text-xs text-slate-500">Avec le ticket, les aliments achetés vont au frigo et sortent tout seuls de la liste, avec leur vrai prix.</p>}
              </section>
            )}
            <p className="mt-4 border-t border-slate-100 pt-3 text-sm text-slate-600">
              {sum(data.articles) > 0 && <>Total estimé : <b className="text-slate-900">{eurosRound(sum(data.articles))}</b>, d'après tes derniers tickets. </>}
              {unpriced > 0 && `${unpriced} article${s(unpriced)} sans prix connu.`}
            </p>
          </>
        )}
      </Card>

      <div className="space-y-4 lg:col-span-2">
        <Plans list={data} onCheck={(id) => add.mutate([{ ingredient_id: id }])} />
        <Usual rows={data.suggestions} busy={add.isPending} onAdd={(rows) => add.mutate(rows.map((r) => ({ ingredient_id: r.ingredient_id, quantite: r.quantite })))} />
      </div>
    </div>
  );
}

/** Saisie libre : les aliments connus sont proposés (quantité et prix suivis), sinon le texte est gardé tel quel. */
function AddArticle({ onAdd, taken }: { onAdd: (a: { ingredient_id?: number; libelle?: string }) => void; taken: ShoppingArticle[] }) {
  const [text, setText] = useState("");
  const picker = usePickerIngredients(null);
  const all = useIngredients();
  const usage = useUsageCounts();
  const key = searchKey(text);
  const matches = useMemo(() => {
    if (key.length < 2) return [];
    const inList = new Set(taken.map((a) => a.ingredient_id));
    const find = (items: Ingredient[]) => sortByUsage(items.filter((i) => !inList.has(i.id) && searchKey(i.nom).includes(key)), usage.ingredients);
    const own = find(picker.list);
    return (own.length ? own : find(all.list)).slice(0, 5);
  }, [key, picker.list, all.list, usage.ingredients, taken]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    const exact = matches.find((m) => searchKey(m.nom) === key);
    onAdd(exact ? { ingredient_id: exact.id } : { libelle: text.trim() });
    setText("");
  }
  return (
    <form onSubmit={submit}>
      <div className="flex gap-2">
        <input className="input" placeholder="Ajouter un article…" aria-label="Ajouter un article" maxLength={120} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="btn-primary px-3" aria-label="Ajouter" disabled={!text.trim()}><Plus className="h-4 w-4" /></button>
      </div>
      {matches.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {matches.map((m) => (
            <button key={m.id} type="button" className="rounded-full border border-slate-200 bg-white px-3 py-1 text-sm text-slate-700 transition hover:border-brand-500 hover:bg-brand-50"
              onClick={() => { onAdd({ ingredient_id: m.id }); setText(""); }}>
              + {m.nom}
            </button>
          ))}
        </div>
      )}
    </form>
  );
}

/** Recettes prévues : ce qui manque est calculé pour toutes ensemble. */
function Plans({ list, onCheck }: { list: ShoppingList; onCheck: (ingredientId: number) => void }) {
  const user = useCurrentUser();
  const queryClient = useQueryClient();
  const toast = useToast();
  const fridge = useFridge();
  const usage = useUsageCounts();
  const [adding, setAdding] = useState(false);
  const [recipeId, setRecipeId] = useState<number | null>(null);
  const [portions, setPortions] = useState("2");
  const picker = usePickerRecipes(recipeId);
  const [result, setResult] = useState<{ nom: string; a_acheter: string[]; au_frigo: string[]; a_verifier: { ingredient_id: number; nom: string }[] } | null>(null);
  const reload = () => queryClient.invalidateQueries({ queryKey: ["fridge", "courses"] });
  const ready = useMemo(() => new Set((fridge.data ?? []).flatMap((f) => (f.recipe_id ? [f.recipe_id] : []))), [fridge.data]);

  const plan = useMutation({
    mutationFn: () => api<Omit<NonNullable<typeof result>, "nom">>(`/users/${user.id}/courses/recette`, {
      method: "POST", body: { recipe_id: recipeId, portions: parseFloat(portions.replace(",", ".")) },
    }),
    onSuccess: (r) => {
      setResult({ nom: picker.list.find((x) => x.id === recipeId)?.nom ?? "", ...r });
      setAdding(false);
      setRecipeId(null);
    },
    onError: (e) => toast(e.message, "error"),
    onSettled: reload,
  });
  const drop = useMutation({
    mutationFn: (id: number) => api(`/users/${user.id}/courses/recette/${id}`, { method: "DELETE" }),
    onSuccess: () => setResult(null),
    onError: (e) => toast(e.message, "error"),
    onSettled: reload,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!recipeId) return toast("Choisis une recette", "error");
    if (!(parseFloat(portions.replace(",", ".")) > 0)) return toast("Indique le nombre de portions", "error");
    plan.mutate();
  }
  const checks = (result?.a_verifier ?? []).filter((v) => !list.articles.some((a) => a.ingredient_id === v.ingredient_id));

  return (
    <Card title={<span className="inline-flex items-center gap-1.5"><ChefHat className="h-4 w-4" /> Recettes prévues</span>}>
      {list.recettes.length > 0 && (
        <ul className="mb-3 divide-y divide-slate-100">
          {list.recettes.map((r) => (
            <li key={r.recipe_id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
              <span className="min-w-0"><span className="font-medium text-slate-900">{r.nom}</span> <span className="text-slate-500">· {fmt(r.portions, 1)} portion{s(r.portions)}</span></span>
              <button type="button" className="btn-ghost px-1.5" aria-label={`Ne plus prévoir ${r.nom}`} disabled={drop.isPending} onClick={() => drop.mutate(r.recipe_id)}><X className="h-4 w-4" /></button>
            </li>
          ))}
        </ul>
      )}
      {result && (
        <div className="mb-3 space-y-1 rounded-xl bg-brand-50 px-3 py-2 text-sm text-slate-700">
          <p>{result.a_acheter.length ? <>Pour {result.nom}, il faut acheter : <b className="font-medium text-slate-900">{result.a_acheter.join(", ")}</b>.</> : <>Tout est déjà au frigo pour {result.nom}.</>}</p>
          {checks.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span>En as-tu encore ?</span>
              {checks.map((v) => (
                <button key={v.ingredient_id} type="button" className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 hover:border-brand-500" onClick={() => onCheck(v.ingredient_id)}>+ {v.nom}</button>
              ))}
            </div>
          )}
        </div>
      )}
      {adding ? (
        <form onSubmit={submit} className="space-y-3">
          <FoodPicker label="Recette" items={picker.list} counts={usage.recipes} inFridge={ready} value={recipeId}
            onChange={(id) => { setRecipeId(id); setPortions(String(picker.list.find((r) => r.id === id)?.portions || 2)); }} />
          <Field label="Nombre de portions"><input className="input max-w-[8rem]" type="number" min={0} step="any" value={portions} onChange={(e) => setPortions(e.target.value)} /></Field>
          <div className="flex gap-2">
            <button type="submit" className="btn-primary" disabled={plan.isPending || !recipeId}>Ajouter ce qui manque</button>
            <button type="button" className="btn-ghost" onClick={() => setAdding(false)}>Annuler</button>
          </div>
        </form>
      ) : (
        <>
          {!list.recettes.length && <p className="mb-2 text-sm text-slate-500">Choisis ce que tu vas cuisiner : ce qui manque au frigo s'ajoute à la liste.</p>}
          <button type="button" className="btn-secondary" onClick={() => { setAdding(true); setResult(null); }}><Plus className="h-4 w-4" /> Prévoir une recette</button>
        </>
      )}
      {list.recettes.length > 0 && !adding && <p className="mt-2 text-xs text-slate-500">Une recette sort d'ici quand tu la prépares.</p>}
    </Card>
  );
}

/** Aliments rachetés régulièrement et (presque) finis. */
function Usual({ rows, busy, onAdd }: { rows: ShoppingSuggestion[]; busy: boolean; onAdd: (rows: ShoppingSuggestion[]) => void }) {
  return (
    <Card title="Tu en rachètes souvent" action={rows.length > 1 ? <button type="button" className="btn-ghost text-brand-700" disabled={busy} onClick={() => onAdd(rows)}>Tout ajouter</button> : undefined}>
      {!rows.length ? (
        <p className="text-sm text-slate-500">Rien à racheter pour l'instant. Les aliments que tu achètes régulièrement apparaissent ici quand ils sont finis.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {rows.map((r) => (
            <li key={r.ingredient_id} className="flex items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <div className="text-sm font-medium text-slate-900">{r.nom} <span className="font-normal text-slate-500">{amount(r)}</span></div>
                <div className="text-xs text-slate-500">
                  {[r.reste > 0 ? `il en reste ${weight(r.reste, r.unite)}` : "fini", `acheté il y a ${r.dernier_jours} j, d'habitude tous les ${Math.max(1, r.rythme_jours)} j`,
                    r.prix_estime !== null ? `environ ${euros(r.prix_estime)}` : null].filter(Boolean).join(" · ")}
                </div>
              </div>
              <button type="button" className="btn-secondary shrink-0 px-2.5 py-1.5" aria-label={`Ajouter ${r.nom} à la liste`} disabled={busy} onClick={() => onAdd([r])}><Plus className="h-4 w-4" /></button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
