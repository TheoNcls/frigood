import { useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, TrendingDown, TrendingUp } from "lucide-react";
import { useBudget } from "../api/queries";
import type { BudgetData, BudgetMonth, PriceChange } from "../api/types";
import { formatFull } from "../lib/dates";
import { euros, eurosRound, prixLabel } from "../lib/money";
import { fmt } from "../lib/nutrition";
import { Card, Empty, ErrorMessage, Spinner, Stat } from "./ui";

const PRICES_SHOWN = 8;
const WINDOW = 12;   // mois affichés à la fois
const s = (n: number) => (n > 1 ? "s" : "");
function monthName(key: string, style: "long" | "narrow" = "long", year = true): string {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("fr-FR", { month: style, ...(year ? { year: "numeric" } : {}) });
}
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const percent = (n: number) => `${n > 0 ? "+" : "−"}${fmt(Math.abs(n), 1)} %`;

/** Dépenses et prix, d'après les tickets de caisse ajoutés. */
export default function Budget({ onReceipt }: { onReceipt: () => void }) {
  const { data, isLoading, error } = useBudget();
  if (isLoading) return <Spinner />;
  if (error) return <ErrorMessage error={error} />;
  if (!data) return null;
  if (!data.mois.some((m) => m.tickets)) {
    return (
      <Card>
        <Empty>Aucun ticket pour l'instant. Ajoute tes tickets de caisse, même anciens : tu verras ici ce que tu dépenses et les prix qui changent.</Empty>
        <button type="button" className="btn-primary" onClick={onReceipt}>🧾 Ajouter un ticket</button>
      </Card>
    );
  }
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <Spending data={data} onReceipt={onReceipt} />
      <div className="space-y-4">
        <Prices data={data} />
        {data.perdu && (
          <Card title="Supprimé du frigo après sa date">
            <p className="text-sm text-slate-600">
              {data.perdu.valeur > 0 && <><b className="text-slate-900">Environ {euros(data.perdu.valeur)}</b> en 12 mois : </>}
              {data.perdu.aliments.join(", ")}{data.perdu.nombre > data.perdu.aliments.length && ` et ${data.perdu.nombre - data.perdu.aliments.length} autre${s(data.perdu.nombre - data.perdu.aliments.length)}`}.
              {data.perdu.sans_prix > 0 && data.perdu.valeur > 0 && " Le prix de certains n'est pas connu : il n'est pas compté."}
            </p>
          </Card>
        )}
      </div>
    </div>
  );
}

function Spending({ data, onReceipt }: { data: BudgetData; onReceipt: () => void }) {
  const current = data.mois[data.mois.length - 1];
  const previous = data.mois[data.mois.length - 2];
  // Ouvre sur le dernier mois qui a un ticket
  const [chosen, setChosen] = useState(() => [...data.mois].reverse().find((m) => m.tickets)!.mois);
  const month = data.mois.find((m) => m.mois === chosen) ?? current;
  // 12 mois à la fois, en partant de la fin
  const [page, setPage] = useState(() => Math.floor((data.mois.length - 1 - data.mois.indexOf(month)) / WINDOW));
  const end = data.mois.length - page * WINDOW;
  const shown = data.mois.slice(Math.max(0, end - WINDOW), end);
  const top = Math.max(...data.mois.map((m) => m.total), 1);

  return (
    <Card title="Dépenses">
      <div className="mb-4 grid grid-cols-2 gap-4">
        <Stat label="Ce mois-ci" value={euros(current.total)}
          hint={previous.tickets > 0 && data.precedent_meme_jour > 0 && `${euros(data.precedent_meme_jour)} à la même date le mois d'avant`} />
        {data.moyenne !== null && <Stat label="En moyenne par mois" value={euros(data.moyenne)} hint={`sur ${data.mois_complets} mois terminé${s(data.mois_complets)}`} />}
      </div>
      {data.mois.length > WINDOW && (
        <div className="mb-1 flex items-center justify-between text-sm text-slate-600">
          <button type="button" className="btn-ghost" aria-label="12 mois d'avant" disabled={end <= WINDOW} onClick={() => setPage(page + 1)}><ChevronLeft className="h-4 w-4" /></button>
          <span>{capital(monthName(shown[0].mois))} – {monthName(shown[shown.length - 1].mois)}</span>
          <button type="button" className="btn-ghost" aria-label="12 mois d'après" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronRight className="h-4 w-4" /></button>
        </div>
      )}
      {/* Un mois = un bouton : son détail s'affiche dessous */}
      <div className="flex h-36 items-stretch gap-1" role="group" aria-label="Dépenses par mois">
        {shown.map((m) => {
          const on = m.mois === month.mois;
          return (
            <button key={m.mois} type="button" aria-pressed={on} aria-label={`${capital(monthName(m.mois))} : ${euros(m.total)}`} title={`${capital(monthName(m.mois))} : ${euros(m.total)}`}
              className={`flex min-w-0 flex-1 flex-col rounded-lg pt-1 transition ${on ? "bg-slate-100" : "hover:bg-slate-50"}`} onClick={() => setChosen(m.mois)}>
              <span className="flex min-h-0 flex-1 items-end justify-center">
                <span className={`w-full max-w-[1.25rem] rounded-t ${m.total > 0 ? "bg-brand-600" : ""}`} style={{ height: m.total > 0 ? `${Math.max(3, (m.total / top) * 100)}%` : 0 }} />
              </span>
              <span className={`border-t border-slate-200 py-1 text-center text-xs ${on ? "font-semibold text-slate-900" : "text-slate-500"}`}>{monthName(m.mois, "narrow", false)}</span>
            </button>
          );
        })}
      </div>
      <MonthDetail month={month} />
      <Years months={data.mois} />
      <p className="mt-3 text-xs text-slate-500">
        Seuls les tickets ajoutés dans l'appli comptent.{" "}
        <button type="button" className="font-medium text-brand-700 underline" onClick={onReceipt}>Ajouter d'anciens tickets</button>
      </p>
    </Card>
  );
}

/** Total de chaque année, s'il y en a plusieurs. Par mois noté : une année à moitié remplie se compare quand même. */
function Years({ months }: { months: BudgetMonth[] }) {
  const by = new Map<string, BudgetMonth[]>();
  months.filter((m) => m.tickets).forEach((m) => by.set(m.mois.slice(0, 4), [...(by.get(m.mois.slice(0, 4)) ?? []), m]));
  if (by.size < 2) return null;
  return (
    <div className="mt-4">
      <h4 className="text-sm font-medium text-slate-600">Par année</h4>
      <ul className="divide-y divide-slate-100">
        {[...by].reverse().map(([year, l]) => {
          const total = l.reduce((t, m) => t + m.total, 0);
          return (
            <li key={year} className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
              <span className="text-slate-700">{year}<span className="text-slate-500"> · {l.length} mois noté{s(l.length)}, {eurosRound(total / l.length)} par mois</span></span>
              <span className="shrink-0 tabular-nums text-slate-900">{euros(total)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function MonthDetail({ month }: { month: BudgetMonth }) {
  const line = (name: string, value: number, note?: string) => (
    <li key={name} className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
      <span className="min-w-0 text-slate-700">{name}{note && <span className="text-slate-500"> · {note}</span>}</span>
      <span className="shrink-0 tabular-nums text-slate-900">{euros(value)}</span>
    </li>
  );
  return (
    <div className="mt-4" aria-live="polite">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold text-slate-900">{capital(monthName(month.mois))}</h3>
        <span className="text-sm text-slate-500">{month.tickets ? `${euros(month.total)} en ${month.tickets} ticket${s(month.tickets)}` : "aucun ticket"}</span>
      </div>
      {month.tickets > 0 && (
        <>
          {month.enseignes.length > 1 && <ul className="divide-y divide-slate-100">{month.enseignes.map((e) => line(e.enseigne || "Magasin inconnu", e.total))}</ul>}
          {month.aliments.length > 0 && (
            <>
              <h4 className="mt-3 text-sm font-medium text-slate-600">Ce qui a coûté le plus</h4>
              <ul className="divide-y divide-slate-100">{month.aliments.map((a) => line(a.nom, a.total, a.achats > 1 ? `${a.achats} achats` : undefined))}</ul>
            </>
          )}
          {month.hors_frigo > 0 && <p className="mt-2 text-sm text-slate-600">Dont {euros(month.hors_frigo)} de produits ignorés, qui ne sont pas allés au frigo.</p>}
        </>
      )}
    </div>
  );
}

function Prices({ data }: { data: BudgetData }) {
  const [all, setAll] = useState(false);
  const shown = all ? data.prix : data.prix.slice(0, PRICES_SHOWN);
  return (
    <Card title="Prix qui changent">
      {data.panier && (
        <p className="mb-3 text-sm text-slate-600">
          Ce que tu achètes coûte <b className="text-slate-900">{Math.abs(data.panier.pct) < 0.5 ? "pareil" : `${fmt(Math.abs(data.panier.pct), 1)} % de ${data.panier.pct > 0 ? "plus" : "moins"}`}</b> qu'il
          y a un an, ou qu'à ton premier ticket s'il est plus récent ({data.panier.produits} produits suivis).
        </p>
      )}
      {!data.prix.length ? (
        <p className="text-sm text-slate-500">Aucun prix n'a changé pour l'instant. Il faut au moins deux tickets avec le même produit.</p>
      ) : (
        <>
          <ul className="divide-y divide-slate-100">{shown.map((p) => <Price key={p.id} p={p} />)}</ul>
          {data.prix.length > PRICES_SHOWN && (
            <button type="button" className="btn-ghost -ml-2 mt-1 text-brand-700" onClick={() => setAll(!all)}>{all ? "Montrer moins" : `Voir les ${data.prix.length} produits`}</button>
          )}
          <p className="mt-2 text-xs text-slate-500">En premier, ceux qui pèsent le plus sur tes dépenses.</p>
        </>
      )}
    </Card>
  );
}

function Price({ p }: { p: PriceChange }) {
  const [open, setOpen] = useState(false);
  const up = p.pct > 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <li>
      <button type="button" aria-expanded={open} className="flex w-full items-center gap-3 py-2 text-left" onClick={() => setOpen(!open)}>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-slate-900">{p.nom}{p.enseigne && <span className="font-normal text-slate-500"> · {p.enseigne}</span>}</span>
          <span className="block text-sm tabular-nums text-slate-600">{prixLabel(p.avant, p.prix_unite)} → {prixLabel(p.maintenant, p.prix_unite)}</span>
        </span>
        <span className={`inline-flex shrink-0 items-center gap-1 text-sm font-medium tabular-nums ${up ? "text-red-700" : "text-emerald-700"}`}><Icon className="h-4 w-4" /> {percent(p.pct)}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="mb-2 rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-600">
          <p className="text-xs text-slate-500">{p.libelle}</p>
          <ul>{p.historique.map((h) => <li key={`${h.date}${h.prix}`} className="tabular-nums">{prixLabel(h.prix, p.prix_unite)} depuis le {formatFull(h.date)}</li>)}</ul>
          {Math.abs(p.effet) >= 0.5 && <p>Sur 12 mois, tu as payé environ {eurosRound(Math.max(1, Math.abs(p.effet)))} de {up ? "plus" : "moins"} qu'avec l'ancien prix.</p>}
        </div>
      )}
    </li>
  );
}
