import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { Bell, BellOff, LogOut, Pencil, Plus, Send, Sparkles, X } from "lucide-react";
import { currentSubscription, disablePush, enablePush, isIOS, isStandalone, pushSupported } from "../lib/push";
import { api } from "../api/client";
import type { AuthResponse, NutrimentSuivi, RegimeAlimentaire, User } from "../api/types";
import { useNutriments } from "../api/queries";
import { nutrientReference } from "../lib/nutrients";
import { useAuth, useCurrentUser } from "../auth/AuthContext";
import { useToast } from "../components/Toast";
import { usePreferences } from "../lib/preferences";
import { fmt } from "../lib/nutrition";
import { todayISO } from "../lib/dates";
import { CoachText } from "../components/Coach";
import CopyPromptButton from "../components/CopyPrompt";
import PasswordByCode, { usePasswordByCode } from "../components/PasswordByCode";
import { GarminSettingsCard } from "../components/Garmin";
import { WeighInsCard, useLatestWeight } from "../components/Body";
import { Card, Field, PageHeader, Spinner } from "../components/ui";

function numOrNull(v: string): number | null {
  const n = parseFloat(v.replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export default function Profile() {
  // Lien vers /profil#garmin : défiler jusqu'à la carte Garmin
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [hash]);

  return (
    <div className="max-w-2xl space-y-4">
      <PageHeader title="Profil" />
      <ProfileForm />
      <div id="garmin" className="scroll-mt-4"><GarminSettingsCard /></div>
      <WeighInsCard />
      <PreferencesCard />
      <CoachingProfileCard />
      <PasswordForm />
      <LogoutCard />
    </div>
  );
}

/** Déconnexion : sur téléphone, le menu du bas n'a pas de bouton pour ça. */
function LogoutCard() {
  const user = useCurrentUser();
  const { logout, adoptSession } = useAuth();
  const toast = useToast();
  const others = useMutation({
    mutationFn: () => api<AuthResponse>(`/users/${user.id}/logout_others`, { method: "POST" }),
    onSuccess: (res) => { adoptSession(res); toast("Tes autres appareils sont déconnectés"); },
    onError: (e) => toast(e.message, "error"),
  });
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-slate-600">
          Connecté en tant que <span className="font-medium text-slate-800">{user.email}</span>
        </div>
        <button type="button" className="btn-secondary text-red-600" onClick={logout}>
          <LogOut className="h-4 w-4" /> Se déconnecter
        </button>
      </div>
      <button
        type="button"
        className="btn-ghost mt-2 -ml-2 text-xs"
        disabled={others.isPending}
        onClick={() => window.confirm("Déconnecter Frigood sur tous tes autres appareils ? Celui-ci reste connecté.") && others.mutate()}
      >
        Déconnecter mes autres appareils
      </button>
    </Card>
  );
}

function ProfileForm() {
  const user = useCurrentUser();
  const { setUser } = useAuth();
  const toast = useToast();
  const [nom, setNom] = useState(user.nom);
  const [naissance, setNaissance] = useState(user.date_naissance ?? "");
  const [t, setT] = useState({
    cal: String(user.calories_cible ?? ""),
    prot: String(user.proteines_cible ?? ""),
    gluc: String(user.glucides_cible ?? ""),
    lip: String(user.lipides_cible ?? ""),
  });
  // Objectif selon le sport du jour : part ajoutée, et sport déjà compté dans l'objectif ci-dessus
  const [sport, setSport] = useState({ pct: user.sport_kcal_pct, inclus: user.sport_kcal_inclus ? String(user.sport_kcal_inclus) : "" });
  // Protéines : en grammes fixes, ou en g/kg de poids (suit alors la dernière pesée)
  const poids = useLatestWeight();
  const [parKg, setParKg] = useState(user.proteines_g_kg !== null);
  const [gKg, setGKg] = useState(String(user.proteines_g_kg ?? "1.4"));
  const gKgNum = parseFloat(gKg.replace(",", "."));
  const [suivis, setSuivis] = useState(() => toRows(user.nutriments_suivis));
  const protFromKg = poids && gKgNum > 0 ? Math.round(gKgNum * poids) : null;

  const save = useMutation({
    mutationFn: () => api<User>(`/users/${user.id}`, {
      method: "PUT",
      body: {
        nom: nom.trim(),
        date_naissance: naissance || null,
        calories_cible: numOrNull(t.cal),
        proteines_cible: parKg ? (protFromKg ?? numOrNull(t.prot)) : numOrNull(t.prot),
        glucides_cible: numOrNull(t.gluc),
        lipides_cible: numOrNull(t.lip),
        proteines_g_kg: parKg && gKgNum > 0 ? gKgNum : null,
        // Pas encore choisi : reste à choisir (l'accueil le proposera)
        ...(sport.pct === null ? {} : { sport_kcal_pct: sport.pct, sport_kcal_inclus: Math.min(SPORT_INCLUS_MAX, numOrNull(sport.inclus) ?? 0) }),
        nutriments_suivis: suivis.map((s) => ({ nutriment_id: s.nutriment_id, cible: numOrNull(s.cible), sens: s.sens })),
      },
    }),
    onSuccess: (u) => {
      setUser(u);
      setT((x) => ({ ...x, prot: String(u.proteines_cible ?? "") }));
      setSuivis(toRows(u.nutriments_suivis));
      toast("Profil mis à jour !");
    },
    onError: (e) => toast(e.message, "error"),
  });

  return (
    <Card title="Informations & objectifs">
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Nom">
          <input className="input" required value={nom} onChange={(e) => setNom(e.target.value)} />
        </Field>
        <p className="text-sm text-slate-500">Email : {user.email}</p>
        <Field label="Date de naissance" hint={naissance ? `${ageFrom(naissance)} ans` : "Facultatif : servira aux calculs adaptés à l'âge."}>
          <input className="input max-w-[12rem]" type="date" min="1900-01-01" max={todayISO()} value={naissance} onChange={(e) => setNaissance(e.target.value)} />
        </Field>
        {user.nutrition_active && <div>
          <div className="label">Objectifs nutritionnels (par jour)</div>
          <div className="grid grid-cols-2 gap-3">
            {([["cal", "Calories (kcal)"], ["prot", "Protéines (g)"], ["gluc", "Glucides (g)"], ["lip", "Lipides (g)"]] as const).map(([key, label]) => (
              <Field key={key} label={label} hint={key === "prot" && parKg ? (protFromKg ? `= ${gKg} g/kg × ${fmt(poids!, 1)} kg` : "Ajoute une pesée pour le calcul") : undefined}>
                <input
                  className="input"
                  type="number"
                  min={0}
                  step="any"
                  value={key === "prot" && parKg && protFromKg ? String(protFromKg) : t[key]}
                  disabled={key === "prot" && parKg && !!protFromKg}
                  onChange={(e) => setT({ ...t, [key]: e.target.value })}
                />
              </Field>
            ))}
          </div>
          <label className="mt-3 flex cursor-pointer flex-wrap items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={parKg} onChange={(e) => setParKg(e.target.checked)} />
            Protéines selon mon poids
            {parKg && (
              <span className="inline-flex items-center gap-1.5">
                :
                <input className="input w-20 py-1" inputMode="decimal" value={gKg} onChange={(e) => setGKg(e.target.value)} aria-label="Grammes de protéines par kg" />
                g/kg
              </span>
            )}
          </label>
          {parKg && (
            <p className="mt-1 text-xs text-slate-500">
              Repère : 1,2 à 1,6 g/kg pour un sportif végétarien. L'objectif suit automatiquement ta dernière pesée.
            </p>
          )}
          <SportCalories value={sport} onChange={setSport} base={numOrNull(t.cal)} />
          <TrackedNutrients rows={suivis} onChange={setSuivis} />
        </div>}
        <button type="submit" className="btn-primary" disabled={save.isPending}>Enregistrer</button>
      </form>
    </Card>
  );
}

const SPORT_INCLUS_MAX = 3000;

interface SportSetting {
  pct: number | null;
  inclus: string;
}

/** Ajouter à l'objectif une part des calories dépensées en sport le jour même. Enregistré avec les objectifs. */
function SportCalories({ value, onChange, base }: { value: SportSetting; onChange: (v: SportSetting) => void; base: number | null }) {
  const user = useCurrentUser();
  const average = useQuery({ queryKey: ["activities", "sport_moyen", user.id], queryFn: () => api<{ kcal: number }>(`/users/${user.id}/objectifs/sport_moyen`) }).data?.kcal ?? 0;
  const pct = value.pct ?? 0;
  const inclus = numOrNull(value.inclus) ?? 0;
  const added = Math.max(0, Math.round((600 * pct / 100 - inclus) / 10) * 10);
  return (
    <div id="sport-calories" className="mt-4 scroll-mt-4">
      <label className="label mb-0.5" htmlFor="sport-pct">Calories selon mon sport</label>
      <p className="mb-2 text-xs text-slate-500">
        Les jours de sport, ton objectif monte d'une part de ce que tu as dépensé, surtout en glucides. Il ne descend jamais sous l'objectif ci-dessus.
      </p>
      <select id="sport-pct" className="input" value={value.pct ?? ""} onChange={(e) => onChange({ ...value, pct: Number(e.target.value) })}>
        {value.pct === null && <option value="" disabled>Choisir…</option>}
        <option value={0}>Ne pas en tenir compte</option>
        <option value={50}>Ajouter la moitié (50 %), prudent</option>
        <option value={75}>Ajouter les trois quarts (75 %), conseillé</option>
        <option value={100}>Tout ajouter (100 %), grosse période d'entraînement</option>
      </select>
      {pct > 0 && (
        <div className="mt-3 space-y-2 text-sm text-slate-700">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="sport-inclus">Sport déjà compté dans mon objectif :</label>
            <span className="inline-flex items-center gap-1.5">
              <input id="sport-inclus" className="input w-24 py-1 text-right" inputMode="numeric" placeholder="0" value={value.inclus} onChange={(e) => onChange({ ...value, inclus: e.target.value.replace(/\D/g, "").slice(0, 4) })}
                onBlur={() => inclus > SPORT_INCLUS_MAX && onChange({ ...value, inclus: String(SPORT_INCLUS_MAX) })} />
              kcal par jour
            </span>
            {average > 0 && String(average) !== value.inclus && (
              <button type="button" className="btn-ghost py-1 text-xs" onClick={() => onChange({ ...value, inclus: String(average) })}>Mettre ma moyenne ({fmt(average)})</button>
            )}
          </div>
          <p className="text-xs text-slate-500">
            Laisse 0 si tu as calculé ton objectif pour une journée sans sport.
            {average > 0 && <> Sur 4 semaines, ton sport fait environ {fmt(average)} kcal par jour, jours de repos compris.</>}
          </p>
          {base && <p className="rounded-xl bg-slate-50 px-3 py-2">Exemple : 600 kcal de sport, et ton objectif passe de {fmt(base)} à <b className="text-slate-900">{fmt(base + added)} kcal</b> ce jour-là.</p>}
          <p className="text-xs text-slate-500">Les calories des montres sont des estimations, parfois loin de la réalité : regarde l'évolution de ton poids pour ajuster.</p>
        </div>
      )}
    </div>
  );
}

interface SuiviRow {
  nutriment_id: number;
  cible: string;
  sens: "min" | "max";
}

const toRows = (list: NutrimentSuivi[] | undefined): SuiviRow[] =>
  (list ?? []).map((s) => ({ nutriment_id: s.nutriment_id, cible: s.cible !== null ? String(s.cible) : "", sens: s.sens }));

const SUIVIS_MAX = 8;

/** Nutriments affichés sur l'accueil (Nutrition du jour), avec la valeur visée : enregistrés avec les objectifs. */
function TrackedNutrients({ rows, onChange }: { rows: SuiviRow[]; onChange: (rows: SuiviRow[]) => void }) {
  const nutriments = useNutriments();
  const [adding, setAdding] = useState("");
  const byId = new Map(nutriments.list.map((n) => [n.id, n]));
  const available = [...nutriments.list]
    .filter((n) => !rows.some((r) => r.nutriment_id === n.id))
    .sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
  const set = (i: number, patch: Partial<SuiviRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  function add() {
    const n = byId.get(Number(adding));
    if (!n) return;
    const ref = nutrientReference(n.nom);
    onChange([...rows, { nutriment_id: n.id, cible: ref ? String(ref.cible) : "", sens: ref?.sens ?? "min" }]);
    setAdding("");
  }

  return (
    <div className="mt-4">
      <div className="label mb-0.5">Nutriments suivis</div>
      <p className="mb-2 text-xs text-slate-500">
        Affichés sur l'accueil, dans « Nutrition du jour ». La valeur proposée est un repère pour un adulte : adapte-la.
      </p>
      {rows.length > 0 && (
        <ul className="mb-2 space-y-2">
          {rows.map((r, i) => {
            const n = byId.get(r.nutriment_id);
            const note = n ? nutrientReference(n.nom)?.note : undefined;
            return (
              <li key={r.nutriment_id} className="rounded-xl border border-slate-200 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-[7rem] flex-1 text-sm font-medium text-slate-800">{n?.nom ?? "?"}</span>
                  <select
                    className="input w-auto py-1 text-sm"
                    aria-label={`Sens de l'objectif pour ${n?.nom ?? ""}`}
                    value={r.sens}
                    onChange={(e) => set(i, { sens: e.target.value as "min" | "max" })}
                  >
                    <option value="min">à atteindre</option>
                    <option value="max">maximum</option>
                  </select>
                  <span className="inline-flex items-center gap-1">
                    <input
                      className="input w-24 py-1 text-right"
                      inputMode="decimal"
                      aria-label={`Valeur visée pour ${n?.nom ?? ""}`}
                      placeholder="—"
                      value={r.cible}
                      onChange={(e) => set(i, { cible: e.target.value })}
                    />
                    <span className="w-6 text-xs text-slate-500">{n?.unite}</span>
                  </span>
                  <button type="button" className="btn-ghost px-1" aria-label={`Ne plus suivre ${n?.nom ?? ""}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
                    <X className="h-4 w-4" />
                  </button>
                </div>
                {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {rows.length < SUIVIS_MAX && available.length > 0 && (
        <div className="flex gap-2">
          <select className="input py-1.5 text-sm" aria-label="Nutriment à suivre" value={adding} onChange={(e) => setAdding(e.target.value)}>
            <option value="">Suivre un nutriment…</option>
            {available.map((n) => <option key={n.id} value={n.id}>{n.nom} ({n.unite})</option>)}
          </select>
          <button type="button" className="btn-secondary shrink-0" disabled={!adding} onClick={add}>
            <Plus className="h-4 w-4" /> Ajouter
          </button>
        </div>
      )}
    </div>
  );
}

function ageFrom(iso: string): number {
  const birth = new Date(`${iso}T12:00`);
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  if (now.getMonth() < birth.getMonth() || (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate())) age--;
  return age;
}

const COACHING_MAX = 4000;

/** Texte libre enregistré sur le compte : infos et objectifs, pour un futur coaching personnalisé. */
function CoachingProfileCard() {
  const user = useCurrentUser();
  const { setUser } = useAuth();
  const toast = useToast();
  const [text, setText] = useState(user.profil_coaching ?? "");
  const changed = text.trim() !== (user.profil_coaching ?? "");

  const save = useMutation({
    mutationFn: () => api<User>(`/users/${user.id}`, { method: "PUT", body: { profil_coaching: text.trim() || null } }),
    onSuccess: (u) => { setUser(u); setText(u.profil_coaching ?? ""); toast("Infos & objectifs enregistrés"); },
    onError: (e) => toast(e.message, "error"),
  });

  return (
    <Card title="Mes infos & objectifs">
      <p className="mb-2 text-sm text-slate-600">
        Écris librement ce qui compte pour toi : objectifs (avec une date si possible), contexte, contraintes.
        Le coach s'en sert pour ses bilans et pour ton plan.
      </p>
      <textarea
        className="input min-h-[10rem]"
        maxLength={COACHING_MAX}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={"ex. Je prépare un semi-marathon en mars, 3 sorties par semaine.\nObjectif : perdre 2 kg en gardant ma masse musculaire.\nVégétarien, pas de champignons, peu de temps le midi.\nBlessure au genou droit l'an dernier."}
      />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-slate-500">{text.length} / {COACHING_MAX}</span>
        <button type="button" className="btn-primary" disabled={save.isPending || !changed} onClick={() => save.mutate()}>
          Enregistrer
        </button>
      </div>
      <div className="my-5 border-t border-slate-100" />
      <PlanSection objectivesReady={!changed && !!user.profil_coaching} />
    </Card>
  );
}

const PLAN_MAX = 20000;

/** Plan à long terme vers les objectifs : jalons en blocs, générés une fois par le coach, puis modifiables. */
function PlanSection({ objectivesReady }: { objectivesReady: boolean }) {
  const user = useCurrentUser();
  const { setUser } = useAuth();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(user.plan_objectifs ?? "");
  const plan = user.plan_objectifs;

  const queryClient = useQueryClient();
  const refreshMilestone = () => queryClient.invalidateQueries({ queryKey: ["plan_jalon"] });
  const generate = useMutation({
    mutationFn: () => api<User>(`/users/${user.id}/plan`, { method: "POST" }),
    onSuccess: (u) => { setUser(u); setText(u.plan_objectifs ?? ""); refreshMilestone(); toast("Ton plan est prêt : relis-le et ajuste-le si besoin"); },
    onError: (e) => toast(e.message, "error"),
  });
  const save = useMutation({
    mutationFn: () => api<User>(`/users/${user.id}`, { method: "PUT", body: { plan_objectifs: text.trim() || null } }),
    onSuccess: (u) => { setUser(u); setText(u.plan_objectifs ?? ""); setEditing(false); refreshMilestone(); toast("Plan enregistré"); },
    onError: (e) => toast(e.message, "error"),
  });

  const title = <div id="plan" className="label mb-1 scroll-mt-4">Mon plan vers mes objectifs</div>;
  // Le texte qu'aurait reçu le coach, pour une autre IA : sa réponse se colle avec « Modifier » / « L'écrire moi-même »
  const copyPrompt = (className: string) => (
    <CopyPromptButton
      className={className}
      label="Texte pour une autre IA"
      load={() => api<{ texte: string }>(`/users/${user.id}/plan/prompt`, { method: "POST" }).then((x) => x.texte)}
    />
  );
  // Une nouvelle génération (autorisée par l'administration) remplace le texte actuel
  const canGenerate = user.coach_access && !user.plan_genere_at;
  const generatedOn = user.plan_genere_at
    ? new Date(/[zZ]$/.test(user.plan_genere_at) ? user.plan_genere_at : `${user.plan_genere_at}Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "long" })
    : null;

  if (editing) {
    return (
      <div>
        {title}
        <textarea
          className="input min-h-[24rem] font-mono text-xs leading-relaxed"
          maxLength={PLAN_MAX}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Mon plan vers mes objectifs"
          placeholder={"## Objectif\nTrail de 40 km / 2000 m D+ en avril\n**Sports comptés** : Course à pied, Trail\n\n## Jalons\n### Bloc 1 · Base · 08/10 → 08/11\n- **But** : construire l'endurance\n- **Volume** : 25–30 km/semaine · 400 m D+/semaine\n- **Sortie longue** : 15 km · 300 m D+"}
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-slate-500">
            Pour suivre le bloc en cours sur l'accueil : « **Sports comptés** : Course à pied, Trail » (dans Objectif, ou dans un bloc
            pour ce bloc-là), un titre par bloc avec ses dates « ### Bloc 1 · Base · 08/10 → 08/11 » (de la durée que tu veux),
            puis « - **Volume** : 25–30 km/semaine · 400 m D+ » et « - **Sortie longue** : 15 km · 300 m D+ » · {text.length} / {PLAN_MAX}
          </span>
          <div className="flex gap-2">
            <button type="button" className="btn-secondary" onClick={() => { setText(plan ?? ""); setEditing(false); }}>Annuler</button>
            <button type="button" className="btn-primary" disabled={save.isPending || text.trim() === (plan ?? "")} onClick={() => save.mutate()}>
              Enregistrer
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (plan) {
    return (
      <div>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            {title}
            <p className="text-xs text-slate-500">
              {generatedOn ? `Préparé par le coach le ${generatedOn}, modifiable à volonté.` : "Écrit par toi."} Le coach de la semaine s'en sert.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canGenerate && (
              <button
                type="button"
                className="btn-secondary py-1.5"
                disabled={generate.isPending || !objectivesReady}
                onClick={() => window.confirm("Le coach va écrire un nouveau plan qui remplacera celui-ci. Continuer ?") && generate.mutate()}
              >
                <Sparkles className="h-4 w-4" /> Régénérer
              </button>
            )}
            <button type="button" className="btn-secondary py-1.5" onClick={() => { setText(plan); setEditing(true); }}>
              <Pencil className="h-4 w-4" /> Modifier
            </button>
            {copyPrompt("btn-secondary py-1.5")}
          </div>
        </div>
        {generate.isPending && <div className="mt-3 rounded-xl bg-violet-50 px-3 py-2"><Spinner label="Le coach prépare ton nouveau plan (1 à 2 minutes)…" /></div>}
        {canGenerate && !generate.isPending && (
          <p className="mt-2 text-xs text-violet-700">Une nouvelle génération est possible : elle remplacera ce plan.</p>
        )}
        <div className="mt-3 rounded-xl bg-slate-50 px-3 py-2"><CoachText text={plan} /></div>
      </div>
    );
  }

  return (
    <div>
      {title}
      <p className="text-sm text-slate-600">
        Les grandes étapes jusqu'à ton objectif, en blocs (base, spécifique, affûtage…) de la durée qu'il faut : volume (km, D+),
        sortie longue, séances clés et repères à atteindre. Par exemple pour un trail dans 6 mois : où tu dois en être à la fin de chaque bloc.
      </p>
      {generate.isPending ? (
        <div className="mt-3 rounded-xl bg-violet-50 px-3 py-2"><Spinner label="Le coach prépare ton plan (1 à 2 minutes)…" /></div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {canGenerate && (
            <button type="button" className="btn-primary" disabled={!objectivesReady} onClick={() => generate.mutate()}>
              <Sparkles className="h-4 w-4" /> Générer mon plan avec le coach
            </button>
          )}
          <button type="button" className="btn-secondary" onClick={() => { setText(""); setEditing(true); }}>
            <Pencil className="h-4 w-4" /> L'écrire moi-même
          </button>
          {copyPrompt("btn-secondary")}
        </div>
      )}
      <p className="mt-2 text-xs text-slate-500">
        {!user.coach_access
          ? "La génération par Claude demande l'accès au coach IA (à demander à l'administrateur). Avec une autre IA : « Texte pour une autre IA », puis colle sa réponse avec « L'écrire moi-même »."
          : user.plan_genere_at
            ? "Ton plan a déjà été généré une fois : tu peux en réécrire un toi-même (ou demander une nouvelle génération à l'administrateur)."
            : !objectivesReady
              ? "Écris et enregistre d'abord tes objectifs ci-dessus."
              : "Une seule génération possible : vérifie tes objectifs avant. Tu pourras ensuite le modifier à la main."}
      </p>
    </div>
  );
}

function PreferencesCard() {
  const user = useCurrentUser();
  const { showPhotos, setPreference } = usePreferences();
  return (
    <Card title="Préférences">
      <NutritionSetting />
      <div className="my-4 border-t border-slate-100" />
      <HabitsSetting />
      <div className="my-4 border-t border-slate-100" />
      <ActivitySetting />
      <div className="my-4 border-t border-slate-100" />
      {user.nutrition_active && (
        <>
          <RegimeSetting />
          <div className="my-4 border-t border-slate-100" />
          <PersoIngredientsSetting />
          <div className="my-4 border-t border-slate-100" />
          <CreatorSetting />
          <div className="my-4 border-t border-slate-100" />
        </>
      )}
      <MaterielSetting />
      <div className="my-4 border-t border-slate-100" />
      {user.nutrition_active && <>
      <label className="flex cursor-pointer items-start justify-between gap-4">
        <span>
          <span className="block text-sm font-medium text-slate-800">Photos des produits</span>
          <span className="block text-xs text-slate-500">
            {showPhotos
              ? "Photo du produit quand elle existe, sinon l'emoji de sa catégorie."
              : "Emoji de la catégorie uniquement : aucune image n'est téléchargée."}
            {" "}Réglage propre à cet appareil.
          </span>
        </span>
        <span className="relative mt-0.5 inline-flex shrink-0">
          <input
            type="checkbox"
            role="switch"
            className="peer sr-only"
            checked={showPhotos}
            onChange={(e) => setPreference("showPhotos", e.target.checked)}
          />
          <span className="h-6 w-11 rounded-full bg-slate-300 transition peer-checked:bg-brand-600 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-100" />
          <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
        </span>
      </label>
      <div className="my-4 border-t border-slate-100" />
      </>}
      <NotificationsSetting />
    </Card>
  );
}

/** Repas : seulement ses ingrédients (créés, déjà mangés, au frigo) au lieu de tout le catalogue. */
function PersoIngredientsSetting() {
  const user = useCurrentUser();
  const { setUser } = useAuth();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (v: boolean) => api<User>(`/users/${user.id}`, { method: "PUT", body: { ingredients_perso_seulement: v } }),
    onSuccess: (u) => {
      setUser(u);
      toast(u.ingredients_perso_seulement ? "Repas et Frigo : seulement tes ingrédients et recettes" : "Repas et Frigo : tout le catalogue");
    },
    onError: (e) => toast(e.message, "error"),
  });
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4">
      <span>
        <span className="block text-sm font-medium text-slate-800">Seulement mes ingrédients et recettes dans Repas et Frigo</span>
        <span className="block text-xs text-slate-500">
          Les listes ne montrent que tes ingrédients et recettes, et ceux du catalogue que tu as déjà mangés, préparés ou mis au frigo.
          Pour un nouveau produit, le scan reste possible. Réglage de ton compte.
        </span>
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input
          type="checkbox"
          role="switch"
          aria-label="Seulement mes ingrédients et recettes dans Repas et Frigo"
          className="peer sr-only"
          checked={user.ingredients_perso_seulement}
          disabled={save.isPending}
          onChange={(e) => save.mutate(e.target.checked)}
        />
        <span className="h-6 w-11 rounded-full bg-slate-300 transition peer-checked:bg-brand-600 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-100" />
        <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
      </span>
    </label>
  );
}

/** Partie Nutrition : affichée ou masquée (réglage du compte ; rien n'est supprimé). */
function NutritionSetting() {
  const user = useCurrentUser();
  const { setUser } = useAuth();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (nutrition_active: boolean) => api<User>(`/users/${user.id}`, { method: "PUT", body: { nutrition_active } }),
    onSuccess: (u) => { setUser(u); toast(u.nutrition_active ? "Nutrition et frigo affichés" : "Nutrition et frigo masqués"); },
    onError: (e) => toast(e.message, "error"),
  });
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4">
      <span>
        <span className="block text-sm font-medium text-slate-800">Nutrition et frigo</span>
        <span className="block text-xs text-slate-500">
          {user.nutrition_active
            ? "Repas, frigo, calories et objectifs nutritionnels. Désactive si tu ne suis pas ton alimentation : c'est seulement masqué, rien n'est supprimé."
            : "Masqués : pas d'onglets Repas ni Frigo, ni de calories ou d'objectifs nutritionnels. Tes repas et ton frigo sont conservés."}
          {" "}Réglage de ton compte.
        </span>
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input
          type="checkbox"
          role="switch"
          aria-label="Afficher la nutrition et le frigo"
          className="peer sr-only"
          checked={user.nutrition_active}
          disabled={save.isPending}
          onChange={(e) => save.mutate(e.target.checked)}
        />
        <span className="h-6 w-11 rounded-full bg-slate-300 transition peer-checked:bg-brand-600 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-100" />
        <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
      </span>
    </label>
  );
}

function CreatorSetting() {
  const user = useCurrentUser();
  const { setUser } = useAuth();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (createur_recette_active: boolean) => api<User>(`/users/${user.id}`, { method: "PUT", body: { createur_recette_active } }),
    onSuccess: (u) => { setUser(u); toast(u.createur_recette_active ? "Onglet Créateur de recettes affiché" : "Onglet Créateur de recettes masqué"); },
    onError: (e) => toast(e.message, "error"),
  });
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4">
      <span>
        <span className="block text-sm font-medium text-slate-800">Onglet Créateur de recettes</span>
        <span className="block text-xs text-slate-500">
          Pour imaginer une recette : tu donnes ce que tu as en tête (tout est facultatif), l'IA complète, puis la recette
          rejoint le catalogue.{" "}Réglage de ton compte.
        </span>
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input
          type="checkbox"
          role="switch"
          aria-label="Afficher l'onglet Créateur de recettes"
          className="peer sr-only"
          checked={user.createur_recette_active}
          disabled={save.isPending}
          onChange={(e) => save.mutate(e.target.checked)}
        />
        <span className="h-6 w-11 rounded-full bg-slate-300 transition peer-checked:bg-brand-600 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-100" />
        <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
      </span>
    </label>
  );
}

function HabitsSetting() {
  const user = useCurrentUser();
  const { setUser } = useAuth();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (habitudes_active: boolean) => api<User>(`/users/${user.id}`, { method: "PUT", body: { habitudes_active } }),
    onSuccess: (u) => { setUser(u); toast(u.habitudes_active ? "Onglet Habitudes affiché" : "Onglet Habitudes masqué"); },
    onError: (e) => toast(e.message, "error"),
  });
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4">
      <span>
        <span className="block text-sm font-medium text-slate-800">Onglet Habitudes</span>
        <span className="block text-xs text-slate-500">
          {user.habitudes_active
            ? "Pour ajouter et régler tes habitudes (piano, méditation, lecture…). Une fois réglées, tu peux le masquer : elles restent sur l'accueil, avec leurs rappels."
            : "Masqué : tes habitudes restent sur l'accueil, avec leurs rappels. Réaffiche l'onglet pour en ajouter ou les modifier."}
          {" "}Réglage de ton compte.
        </span>
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input
          type="checkbox"
          role="switch"
          aria-label="Afficher l'onglet Habitudes"
          className="peer sr-only"
          checked={user.habitudes_active}
          disabled={save.isPending}
          onChange={(e) => save.mutate(e.target.checked)}
        />
        <span className="h-6 w-11 rounded-full bg-slate-300 transition peer-checked:bg-brand-600 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-100" />
        <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
      </span>
    </label>
  );
}

function ActivitySetting() {
  const user = useCurrentUser();
  const { setUser } = useAuth();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (activites_active: boolean) => api<User>(`/users/${user.id}`, { method: "PUT", body: { activites_active } }),
    onSuccess: (u) => { setUser(u); toast(u.activites_active ? "Onglet Activité affiché" : "Onglet Activité masqué"); },
    onError: (e) => toast(e.message, "error"),
  });
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4">
      <span>
        <span className="block text-sm font-medium text-slate-800">Onglet Activité</span>
        <span className="block text-xs text-slate-500">
          Tes sorties Garmin en détail : carte du parcours, courbes (altitude, allure, cœur) et kilomètre par kilomètre.
          Le tracé est demandé à Garmin à la première ouverture. Afficher une carte envoie la zone du parcours au
          fournisseur du fond de carte (OpenStreetMap, OpenTopoMap ou IGN), et pour la 3D à celui du relief (Mapterhorn).
          {" "}Réglage de ton compte.
        </span>
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input
          type="checkbox"
          role="switch"
          aria-label="Afficher l'onglet Activité"
          className="peer sr-only"
          checked={user.activites_active}
          disabled={save.isPending}
          onChange={(e) => save.mutate(e.target.checked)}
        />
        <span className="h-6 w-11 rounded-full bg-slate-300 transition peer-checked:bg-brand-600 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-100" />
        <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
      </span>
    </label>
  );
}

const REGIME_OPTIONS: { value: RegimeAlimentaire; label: string }[] = [
  { value: "omnivore", label: "Omnivore" },
  { value: "flexitarien", label: "Flexitarien" },
  { value: "pescetarien", label: "Pescétarien" },
  { value: "vegetarien", label: "Végétarien" },
  { value: "vegan", label: "Végan" },
];

/** Régime alimentaire : réglage du compte, transmis au coach. */
function RegimeSetting() {
  const user = useCurrentUser();
  const { setUser } = useAuth();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (regime_alimentaire: RegimeAlimentaire) => api<User>(`/users/${user.id}`, { method: "PUT", body: { regime_alimentaire } }),
    onSuccess: (u) => { setUser(u); toast("Régime alimentaire enregistré"); },
    onError: (e) => toast(e.message, "error"),
  });
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <span>
        <span className="block text-sm font-medium text-slate-800">Régime alimentaire</span>
        <span className="block text-xs text-slate-500">Le coach en tient compte pour ses conseils et ses recettes. Réglage de ton compte.</span>
      </span>
      <select
        className="input w-auto"
        aria-label="Régime alimentaire"
        value={user.regime_alimentaire}
        disabled={save.isPending}
        onChange={(e) => save.mutate(e.target.value as RegimeAlimentaire)}
      >
        {REGIME_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
}

// Mêmes clés que garmin_workouts.EQUIPMENT côté serveur
const MATERIEL_OPTIONS: { value: string; label: string }[] = [
  { value: "halteres", label: "Haltères" },
  { value: "kettlebell", label: "Kettlebell" },
  { value: "elastiques", label: "Élastiques" },
  { value: "barre", label: "Barre et disques" },
  { value: "banc", label: "Banc de musculation" },
  { value: "barre_traction", label: "Barre de traction" },
  { value: "machines", label: "Machines et poulies (salle)" },
  { value: "trx", label: "TRX / sangles" },
  { value: "swiss_ball", label: "Swiss ball" },
  { value: "medecine_ball", label: "Médecine-ball" },
];

/** Matériel de renfo : le coach ne propose que des exercices faisables avec. */
function MaterielSetting() {
  const user = useCurrentUser();
  const { setUser } = useAuth();
  const toast = useToast();
  const [picked, setPicked] = useState<string[]>(user.materiel ?? []);
  const changed = user.materiel === null || [...picked].sort().join() !== [...user.materiel].sort().join();
  const all = picked.length === MATERIEL_OPTIONS.length;

  const save = useMutation({
    mutationFn: () => api<User>(`/users/${user.id}`, { method: "PUT", body: { materiel: picked } }),
    onSuccess: (u) => { setUser(u); setPicked(u.materiel ?? []); toast("Matériel enregistré"); },
    onError: (e) => toast(e.message, "error"),
  });
  const toggle = (v: string) => setPicked((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]));

  return (
    <div>
      <span className="block text-sm font-medium text-slate-800">Matériel de renforcement</span>
      <span className="block text-xs text-slate-500">
        Le coach choisit ses exercices (poids du corps, mobilité, et ceux de ton matériel) parmi ceux que ta montre Garmin connaît.
        {user.materiel === null && " Pas encore renseigné : il peut tout proposer."}
      </span>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <span className="rounded-full border border-brand-100 bg-brand-50 px-3 py-1 text-xs text-brand-700">Poids du corps ✓</span>
        {MATERIEL_OPTIONS.map((o) => {
          const on = picked.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              className={`rounded-full border px-3 py-1 text-xs transition ${on ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"}`}
              onClick={() => toggle(o.value)}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="text-xs font-medium text-brand-700 hover:underline"
          onClick={() => setPicked(all ? [] : MATERIEL_OPTIONS.map((o) => o.value))}>
          {all ? "Tout décocher" : "Salle de sport : tout cocher"}
        </button>
        <button type="button" className="btn-primary" disabled={save.isPending || !changed} onClick={() => save.mutate()}>
          Enregistrer
        </button>
      </div>
    </div>
  );
}

/** Notifications de cet appareil (rappels des tâches importantes). */
function NotificationsSetting() {
  const user = useCurrentUser();
  const toast = useToast();
  const [active, setActive] = useState<boolean | null>(null);
  const supported = pushSupported();
  const needsHomeScreen = isIOS() && !isStandalone();

  useEffect(() => {
    currentSubscription().then((s) => setActive(!!s)).catch(() => setActive(false));
  }, []);

  const toggle = useMutation({
    mutationFn: async (on: boolean) => {
      if (on) await enablePush(user.id);
      else await disablePush(user.id);
      return on;
    },
    onSuccess: (on) => {
      setActive(on);
      toast(on ? "Notifications activées sur cet appareil" : "Notifications désactivées sur cet appareil");
    },
    onError: (e) => toast(e.message, "error"),
  });

  const test = useMutation({
    mutationFn: () => api(`/users/${user.id}/push/test`, { method: "POST" }),
    onSuccess: () => toast("Notification de test envoyée"),
    onError: (e) => toast(e.message, "error"),
  });

  return (
    <div>
      <span className="block text-sm font-medium text-slate-800">Notifications</span>
      <p className="mb-2 text-xs text-slate-500">
        Rappels des tâches importantes : 3 jours avant, la veille (9 h) et le jour même (8 h, ou 1 h avant l'heure prévue).
        Réglage propre à cet appareil.
      </p>
      {needsHomeScreen ? (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Sur iPhone, ouvre Frigood depuis l'icône de l'écran d'accueil (Partager → « Sur l'écran d'accueil ») pour activer les notifications.
        </p>
      ) : !supported ? (
        <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-600">Ce navigateur ne gère pas les notifications.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {active ? (
            <>
              <span className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-700"><Bell className="h-4 w-4" /> Activées</span>
              <button type="button" className="btn-secondary" disabled={test.isPending} onClick={() => test.mutate()}>
                <Send className="h-4 w-4" /> Envoyer un test
              </button>
              <button type="button" className="btn-ghost" disabled={toggle.isPending} onClick={() => toggle.mutate(false)}>
                <BellOff className="h-4 w-4" /> Désactiver
              </button>
            </>
          ) : (
            <button type="button" className="btn-primary" disabled={toggle.isPending || active === null} onClick={() => toggle.mutate(true)}>
              <Bell className="h-4 w-4" /> Activer sur cet appareil
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function PasswordForm() {
  const user = useCurrentUser();
  const toast = useToast();
  const { adoptSession } = useAuth();
  const canReset = usePasswordByCode();
  const [byCode, setByCode] = useState(false);
  const [f, setF] = useState({ old: "", next: "", confirm: "" });

  const change = useMutation({
    mutationFn: () => api<AuthResponse>(`/users/${user.id}/change_password`, {
      method: "POST",
      body: { old_password: f.old, new_password: f.next },
    }),
    onSuccess: (res) => {
      adoptSession(res);
      toast("Mot de passe changé ! Tes autres appareils sont déconnectés");
      setF({ old: "", next: "", confirm: "" });
    },
    onError: (e) => toast(e.message, "error"),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (f.next !== f.confirm) return toast("Les mots de passe ne correspondent pas", "error");
    change.mutate();
  }

  if (byCode) {
    return (
      <Card title="Changer de mot de passe">
        <PasswordByCode initialEmail={user.email} locked onClose={() => setByCode(false)} />
      </Card>
    );
  }
  return (
    <Card title="Changer de mot de passe">
      <form className="space-y-3" onSubmit={submit}>
        <Field label="Mot de passe actuel">
          <input className="input" type="password" required autoComplete="current-password" value={f.old} onChange={(e) => setF({ ...f, old: e.target.value })} />
        </Field>
        <Field label="Nouveau mot de passe" hint="8 caractères minimum">
          <input className="input" type="password" required minLength={8} autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} />
        </Field>
        <Field label="Confirmer le nouveau mot de passe">
          <input className="input" type="password" required autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className="btn-secondary" disabled={change.isPending}>Changer</button>
          {canReset && <button type="button" className="btn-ghost" onClick={() => setByCode(true)}>Je l'ai oublié : recevoir un code par mail</button>}
        </div>
        <p className="text-xs text-slate-500">Tes autres appareils seront déconnectés. Après 5 erreurs, il faut attendre 15 minutes.</p>
      </form>
    </Card>
  );
}
