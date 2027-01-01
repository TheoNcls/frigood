import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowLeft, Check, Pencil, Plus, Undo2 } from "lucide-react";
import { api } from "../api/client";
import { useCurrentUser } from "../auth/AuthContext";
import Modal from "../components/Modal";
import { useToast } from "../components/Toast";
import { Card, ConfirmButton, ErrorMessage, Field, PageHeader, Segmented, Spinner } from "../components/ui";
import { duration } from "../lib/activity";
import { formatFull, todayISO } from "../lib/dates";
import { GEAR_ICONS, useGear, type Gear, type GearKind, type GearSport } from "../lib/gear";
import { fmt } from "../lib/nutrition";

const KINDS: { value: GearKind; label: string }[] = [
  { value: "chaussures", label: "Chaussures" }, { value: "velo", label: "Vélo" }, { value: "piece", label: "Pièce" }, { value: "autre", label: "Autre" },
];
/** Repères courants, modifiables : la vraie usure dépend du terrain, du poids et de l'entretien. */
const GUIDES: Record<GearKind, { limit: string; hint: string; name: string }> = {
  chaussures: { limit: "700", hint: "Repère courant : 500 à 800 km. Ton confort et l'état des semelles comptent plus que le chiffre.", name: "Pegasus 41" },
  velo: { limit: "", hint: "Par exemple pour penser à la révision. Vide : pas d'alerte.", name: "Vélo de route" },
  piece: { limit: "", hint: "Chaîne : environ 1 500 à 4 000 km selon le terrain et l'entretien. Pneus : regarde plutôt leur état. Vide : pas d'alerte.", name: "Chaîne" },
  autre: { limit: "", hint: "Vide : pas d'alerte.", name: "Skis de rando" },
};
const STATES = {
  ok: { bar: "bg-brand-500", badge: null },
  bientot: { bar: "bg-amber-500", badge: <span className="badge bg-amber-100 text-amber-800">bientôt</span> },
  a_changer: { bar: "bg-red-500", badge: <span className="badge bg-red-100 text-red-700">à changer</span> },
};

/** Kilomètres des chaussures, des vélos et de leurs pièces : tout se compte tout seul d'après les sorties. */
export default function GearPage() {
  const navigate = useNavigate();
  const gear = useGear();
  const [editing, setEditing] = useState<Gear | "nouveau" | null>(null);
  const all = gear.data?.objets ?? [];
  const top = all.filter((g) => g.genre !== "piece");
  const active = top.filter((g) => !g.fin);
  const stored = top.filter((g) => g.fin);
  const partsOf = (g: Gear) => all.filter((p) => p.parent_id === g.id).sort((a, b) => Number(!!a.fin) - Number(!!b.fin));

  return (
    <div className="space-y-4">
      <button type="button" className="btn-ghost -ml-2" onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/activites"))}><ArrowLeft className="h-4 w-4" /> Retour</button>
      <PageHeader title="Matériel" subtitle="Les kilomètres de tes chaussures et de ton vélo, et quand les changer"
        action={gear.data && top.length > 0 && <button type="button" className="btn-primary" onClick={() => setEditing("nouveau")}><Plus className="h-4 w-4" /> Ajouter</button>} />
      {gear.isLoading ? <Spinner /> : gear.error ? <ErrorMessage error={gear.error} /> : !top.length ? (
        <Card>
          <p className="text-sm text-slate-600">
            Ajoute ta paire de chaussures ou ton vélo avec la date où tu as commencé à l'utiliser : tes sorties passées sont comptées tout de suite,
            et les suivantes s'ajoutent toutes seules.
          </p>
          <button type="button" className="btn-primary mt-3" onClick={() => setEditing("nouveau")}><Plus className="h-4 w-4" /> Ajouter du matériel</button>
        </Card>
      ) : (
        <>
          <div className="grid items-start gap-4 md:grid-cols-2">
            {active.map((g) => <GearCard key={g.id} gear={g} parts={partsOf(g)} onEdit={setEditing} />)}
          </div>
          <p className="text-xs text-slate-500">
            Une sortie va à la paire (ou au vélo) la plus récente prévue pour ce sport. Tu as couru avec une autre ? Ouvre la sortie et touche son nom.
          </p>
          {stored.length > 0 && (
            <details className="card">
              <summary className="cursor-pointer text-sm font-medium text-slate-600">Rangé ({stored.length})</summary>
              <div className="mt-3 space-y-4">{stored.map((g) => <GearBody key={g.id} gear={g} parts={partsOf(g)} onEdit={setEditing} />)}</div>
            </details>
          )}
        </>
      )}
      {editing && gear.data && <GearForm gear={editing === "nouveau" ? null : editing} sports={gear.data.sports} bikes={active.filter((g) => g.genre === "velo")} onClose={() => setEditing(null)} />}
    </div>
  );
}

const GearCard = (props: { gear: Gear; parts: Gear[]; onEdit: (g: Gear) => void }) => <section className="card !p-4"><GearBody {...props} /></section>;

function GearBody({ gear: g, parts, onEdit }: { gear: Gear; parts: Gear[]; onEdit: (g: Gear) => void }) {
  return (
    <div>
      <Wear gear={g} onEdit={onEdit} />
      {parts.length > 0 && <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">{parts.map((p) => <Wear key={p.id} gear={p} small onEdit={onEdit} />)}</div>}
    </div>
  );
}

function remaining(days: number): string {
  if (days < 21) return `${Math.max(1, days)} jour${days > 1 ? "s" : ""}`;
  return days < 75 ? `${Math.round(days / 7)} semaines` : days < 700 ? `${Math.round(days / 30.4)} mois` : "plus de deux ans";
}

function Wear({ gear: g, small = false, onEdit }: { gear: Gear; small?: boolean; onEdit: (g: Gear) => void }) {
  const state = STATES[g.etat ?? "ok"];
  const details = [
    `${g.sorties} sortie${g.sorties > 1 ? "s" : ""}`, duration(g.duree_min * 60), g.denivele_m >= 100 ? `+${fmt(g.denivele_m)} m` : null,
    g.fin ? `du ${formatFull(g.debut)} au ${formatFull(g.fin)}` : `depuis le ${formatFull(g.debut)}`,
  ].filter(Boolean).join(" · ");
  return (
    <div>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className={`flex flex-wrap items-center gap-x-2 font-semibold text-slate-900 ${small ? "text-sm" : ""}`}>
            <span className="min-w-0 break-words">{GEAR_ICONS[g.genre]} {g.nom}</span>{state.badge}
          </div>
          <div className={small ? "text-sm text-slate-700" : "mt-1"}>
            <span className={small ? "font-semibold text-slate-900" : "text-2xl font-bold text-slate-900"}>{fmt(g.km)} km</span>
            {g.limite_km && !g.fin && <span className="text-sm text-slate-500"> sur {fmt(g.limite_km)}</span>}
          </div>
        </div>
        <button type="button" className="btn-ghost shrink-0" aria-label={`Modifier ${g.nom}`} onClick={() => onEdit(g)}><Pencil className="h-4 w-4" /></button>
      </div>
      {g.limite_km && !g.fin && (
        <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`${fmt((g.km / g.limite_km) * 100)} % de la limite`}>
          <div className={`h-full rounded-full ${state.bar}`} style={{ width: `${Math.min(100, (g.km / g.limite_km) * 100)}%` }} />
        </div>
      )}
      {!g.fin && g.km_semaine > 0 && (
        <p className="mt-1.5 text-sm text-slate-600">
          {fmt(g.km_semaine, g.km_semaine < 10 ? 1 : 0)} km par semaine en ce moment
          {g.jours_restants !== null && <> : limite dans <b className="font-semibold text-slate-900">{remaining(g.jours_restants)}</b> environ</>}
          {g.etat === "a_changer" && <> : limite dépassée de {fmt(g.km - g.limite_km!)} km</>}.
        </p>
      )}
      <p className="mt-0.5 text-xs text-slate-500">{details}</p>
    </div>
  );
}

const decimal = (v: string) => parseFloat(v.replace(/\s/g, "").replace(",", "."));

function GearForm({ gear, sports, bikes, onClose }: { gear: Gear | null; sports: GearSport[]; bikes: Gear[]; onClose: () => void }) {
  const user = useCurrentUser();
  const toast = useToast();
  const queryClient = useQueryClient();
  const suggested = (k: GearKind) => sports.filter((s) => s.pour === k).map((s) => s.id);
  const [kind, setKind] = useState<GearKind>(gear?.genre ?? "chaussures");
  const [f, setF] = useState({
    nom: gear?.nom ?? "", debut: gear?.debut ?? todayISO(), depart: gear?.km_depart ? String(gear.km_depart) : "",
    limite: gear ? (gear.limite_km ? String(gear.limite_km) : "") : GUIDES.chaussures.limit,
    sports: gear?.sports ?? suggested("chaussures"), parent: gear?.parent_id ?? bikes[0]?.id ?? null,
  });
  // Un vélo rangé reste celui de ses pièces
  const change = (k: GearKind) => { setKind(k); setF({ ...f, limite: GUIDES[k].limit, sports: suggested(k) }); };
  const toggle = (id: number) => setF({ ...f, sports: f.sports.includes(id) ? f.sports.filter((s) => s !== id) : [...f.sports, id] });

  const body = (fin: string | null) => ({
    nom: f.nom.trim(), genre: kind, parent_id: kind === "piece" ? f.parent : null, sports: kind === "piece" ? [] : f.sports, debut: f.debut, fin,
    km_depart: decimal(f.depart) || 0, limite_km: decimal(f.limite) || null,
  });
  const finish = (message: string) => { queryClient.invalidateQueries({ queryKey: ["materiel"] }); toast(message); onClose(); };
  const save = useMutation({
    mutationFn: (fin: string | null) => api<Gear>(gear ? `/materiel/${gear.id}` : `/users/${user.id}/materiel`, { method: gear ? "PUT" : "POST", body: body(fin) }),
    onSuccess: (g) => finish(gear && !gear.fin && g.fin ? `${g.nom} rangé` : `${GEAR_ICONS[g.genre]} ${g.nom} : ${fmt(g.km)} km`),
    onError: (e) => toast(e.message, "error"),
  });
  const remove = useMutation({
    mutationFn: () => api(`/materiel/${gear!.id}`, { method: "DELETE" }),
    onSuccess: () => finish("Supprimé. Tes sorties ne changent pas"),
    onError: (e) => toast(e.message, "error"),
  });
  const missing = !f.nom.trim() ? "Donne un nom" : kind === "piece" && !f.parent ? "Ajoute d'abord ton vélo" : kind !== "piece" && !f.sports.length ? "Choisis au moins un sport" : null;
  const guide = GUIDES[kind];
  const pending = save.isPending || remove.isPending;

  return (
    <Modal title={gear ? gear.nom : "Ajouter du matériel"} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!missing) save.mutate(gear?.fin ?? null); }}>
        {!gear && <div className="[&_button]:px-2"><Segmented full value={kind} onChange={change} options={KINDS} /></div>}
        <Field label="Nom"><input className="input" maxLength={80} placeholder={guide.name} value={f.nom} onChange={(e) => setF({ ...f, nom: e.target.value })} /></Field>
        {kind === "piece" && !gear && (bikes.length ? (
          <Field label="Montée sur">
            <select className="input" value={f.parent ?? ""} onChange={(e) => setF({ ...f, parent: Number(e.target.value) })}>{bikes.map((b) => <option key={b.id} value={b.id}>{b.nom}</option>)}</select>
          </Field>
        ) : <p className="text-sm text-slate-600">Ajoute d'abord ton vélo : la pièce comptera ses kilomètres.</p>)}
        {kind !== "piece" && (
          <div>
            <span className="label">Sert d'office pour</span>
            {sports.length ? (
              <div className="flex flex-wrap gap-2">
                {sports.map((s) => {
                  const on = f.sports.includes(s.id);
                  return (
                    <button key={s.id} type="button" aria-pressed={on} onClick={() => toggle(s.id)}
                      className={`rounded-full border px-3 py-1 text-sm font-medium ${on ? "border-brand-600 bg-brand-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}>
                      {on && <Check className="-ml-0.5 mr-1 inline h-3.5 w-3.5" />}{s.nom}
                    </button>
                  );
                })}
              </div>
            ) : <p className="text-sm text-slate-600">Ajoute d'abord une activité, ou synchronise Garmin : tes sports apparaîtront ici.</p>}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Utilisé depuis" hint="Les sorties depuis ce jour comptent"><input className="input" type="date" required max={todayISO()} value={f.debut} onChange={(e) => setF({ ...f, debut: e.target.value })} /></Field>
          <Field label="Km déjà faits avant" hint="Si tu l'as acheté d'occasion, par exemple"><input className="input" inputMode="decimal" placeholder="0" value={f.depart} onChange={(e) => setF({ ...f, depart: e.target.value })} /></Field>
        </div>
        <Field label="Prévenir à (km)" hint={guide.hint}><input className="input" inputMode="decimal" placeholder="pas d'alerte" value={f.limite} onChange={(e) => setF({ ...f, limite: e.target.value })} /></Field>
        <div>
          <button type="submit" className="btn-primary w-full" disabled={!!missing || pending}>{gear ? "Enregistrer" : "Ajouter"}</button>
          {missing && <p className="mt-1 text-center text-xs text-slate-500">{missing}</p>}
        </div>
        {gear && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
            {gear.fin
              ? <button type="button" className="btn-secondary" disabled={pending || !!missing} onClick={() => save.mutate(null)}><Undo2 className="h-4 w-4" /> Ressortir</button>
              : <button type="button" className="btn-secondary" disabled={pending || !!missing} onClick={() => save.mutate(todayISO())}><Archive className="h-4 w-4" /> Ranger</button>}
            <ConfirmButton compact label="Supprimer" confirmLabel="Supprimer" disabled={pending} onConfirm={() => remove.mutate()} />
            <p className="basis-full text-xs text-slate-500">
              {gear.fin ? "Ressortir : les sorties comptent de nouveau, y compris celles faites depuis." : "Ranger : tu ne t'en sers plus, ses kilomètres restent."}
              {gear.genre === "velo" && " Supprimer enlève aussi ses pièces."}
            </p>
          </div>
        )}
      </form>
    </Modal>
  );
}
