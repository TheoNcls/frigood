import { useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, X } from "lucide-react";

const KEY = "frigood_annee_masquee";

/** Du 15 décembre à la fin janvier : l'année à raconter. */
function season(now = new Date()): number | null {
  const [m, d] = [now.getMonth(), now.getDate()];
  return m === 11 && d >= 15 ? now.getFullYear() : m === 0 ? now.getFullYear() - 1 : null;
}

function hidden(): string | null {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

/** Accueil, en fin d'année : lien vers « Ton année », à fermer si on n'en veut pas. */
export default function YearBanner() {
  const year = season();
  const [closed, setClosed] = useState(() => hidden() === String(year));
  if (!year || closed) return null;
  function close() {
    try { localStorage.setItem(KEY, String(year)); } catch { /* reviendra à la prochaine ouverture */ }
    setClosed(true);
  }
  return (
    <div className="flex items-stretch overflow-hidden rounded-2xl bg-[#064e3b] text-white">
      <Link to={`/annee?annee=${year}`} className="flex min-w-0 flex-1 items-center gap-4 py-3 pl-4 transition hover:bg-white/5">
        <span className="text-3xl font-black tracking-tight">{year}</span>
        <span className="min-w-0 flex-1 text-sm">
          <b className="block font-semibold">Ton année est prête</b>
          <span className="text-emerald-100/80">Tes sorties, tes records, tes plats préférés</span>
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-emerald-200" />
      </Link>
      <button type="button" className="px-3 text-emerald-200 transition hover:bg-white/5 hover:text-white" aria-label="Ne plus afficher" onClick={close}><X className="h-4 w-4" /></button>
    </div>
  );
}
