import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Copy, DatabaseBackup, Download, Upload } from "lucide-react";
import { api, apiFile, setToken } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { useToast } from "../components/Toast";
import { Card, ErrorMessage, Field } from "../components/ui";
import { todayISO } from "../lib/dates";

const PASSWORD_MIN = 12;

interface Restored {
  date: string;
  lignes: Record<string, number>;
  reglages: string;
}

/** Tout le site dans un fichier chiffré et, sur un site neuf seulement, sa remise en place. */
export default function BackupAdmin() {
  const state = useQuery({ queryKey: ["admin_backup"], queryFn: () => api<{ site_neuf: boolean }>("/admin/backup") });
  return (
    <>
      <BackupCard />
      {state.data?.site_neuf && <RestoreCard />}
    </>
  );
}

function BackupCard() {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [filePassword, setFilePassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [mismatch, setMismatch] = useState(false);

  const close = () => { setOpen(false); setFilePassword(""); setConfirm(""); setPassword(""); setMismatch(false); };

  const backup = useMutation({
    mutationFn: () => apiFile("/admin/backup", {
      method: "POST", body: { mot_de_passe_compte: password, mot_de_passe_fichier: filePassword },
    }),
    onSuccess: (blob) => {
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `frigood_${todayISO()}.zip.enc`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      toast(`Sauvegarde prête (${(blob.size / 1e6).toFixed(1).replace(".", ",")} Mo)`);
      close();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setMismatch(filePassword !== confirm);
    if (filePassword === confirm) backup.mutate();
  }

  return (
    <Card title={<span className="inline-flex items-center gap-1.5"><DatabaseBackup className="h-4 w-4" /> Sauvegarde complète</span>}>
      <p className="mb-3 text-sm text-slate-500">
        Tout le site dans un fichier chiffré : comptes, repas, frigos, sport, catalogue et réglages du serveur.
        Il contient les données de tout le monde : garde-le en lieu sûr, ailleurs que sur Railway.
      </p>
      {!open ? (
        <button type="button" className="btn-primary" onClick={() => setOpen(true)}>
          <Download className="h-4 w-4" /> Télécharger une sauvegarde
        </button>
      ) : (
        <form className="max-w-md space-y-3" onSubmit={submit}>
          <Field label="Mot de passe du fichier" hint={`${PASSWORD_MIN} caractères minimum. Note-le : sans lui, la sauvegarde est illisible.`}>
            <input className="input" type="password" autoComplete="new-password" required minLength={PASSWORD_MIN}
              value={filePassword} onChange={(e) => setFilePassword(e.target.value)} />
          </Field>
          <Field label="Confirmer le mot de passe du fichier">
            <input className="input" type="password" autoComplete="new-password" required
              value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </Field>
          <Field label="Ton mot de passe Frigood" hint="Pour vérifier que c'est bien toi.">
            <input className="input" type="password" autoComplete="current-password" required
              value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <ErrorMessage error={mismatch ? new Error("Les deux mots de passe du fichier sont différents") : backup.error} />
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={backup.isPending}>
              <Download className="h-4 w-4" /> {backup.isPending ? "Préparation…" : "Télécharger"}
            </button>
            <button type="button" className="btn-ghost" disabled={backup.isPending} onClick={close}>Annuler</button>
          </div>
        </form>
      )}
    </Card>
  );
}

function RestoreCard() {
  const { logout } = useAuth();
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");

  const restore = useMutation({
    mutationFn: () => {
      const form = new FormData();
      form.append("fichier", file!);
      form.append("mot_de_passe_fichier", password);
      return api<Restored>("/admin/backup/restore", { method: "POST", body: form });
    },
    // Le compte créé sur ce site neuf n'existe plus : on oublie sa connexion, mais on reste ici pour lire les réglages
    onSuccess: () => setToken(null),
  });

  const done = restore.data;
  if (done) {
    const n = (table: string) => done.lignes[table] ?? 0;
    return (
      <Card title="Sauvegarde remise en place">
        <div className="space-y-3 text-sm text-slate-600">
          <p>
            Sauvegarde du {new Date(done.date).toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" })} : {n("users")} compte(s),{" "}
            {n("meal_logs")} repas notés, {n("activities")} activités, {n("ingredients")} ingrédients.
          </p>
          <p>
            Dernière étape : copie ces réglages dans Railway (service de l'API, Variables, RAW Editor), sans toucher
            à <code>DATABASE_URL</code>. Si l'adresse du site a changé, corrige <code>CORS_ORIGINS</code>. Ils sont secrets et ne seront plus affichés.
          </p>
          <textarea readOnly className="input min-h-[10rem] font-mono text-[11px]" value={done.reglages} aria-label="Réglages du serveur"
            onFocus={(e) => e.target.select()} />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-secondary" onClick={() => navigator.clipboard.writeText(done.reglages)
              .then(() => toast("Réglages copiés"), () => toast("Copie impossible ici : sélectionne le texte affiché", "error"))}>
              <Copy className="h-4 w-4" /> Copier les réglages
            </button>
            <button type="button" className="btn-primary" onClick={logout}>C'est copié, me reconnecter</button>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <Card title={<span className="inline-flex items-center gap-1.5"><Upload className="h-4 w-4" /> Remettre une sauvegarde</span>}>
      <p className="mb-3 text-sm text-slate-500">
        Ce site est neuf : tu peux y remettre une sauvegarde complète. Le compte que tu viens de créer sera remplacé par ceux de la sauvegarde.
      </p>
      <form className="max-w-md space-y-3" onSubmit={(e) => { e.preventDefault(); restore.mutate(); }}>
        <input type="file" required aria-label="Fichier de sauvegarde"
          className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-medium hover:file:bg-slate-200"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <Field label="Mot de passe du fichier">
          <input className="input" type="password" autoComplete="off" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <ErrorMessage error={restore.error} />
        <button className="btn-primary" disabled={!file || restore.isPending}>
          <Upload className="h-4 w-4" /> {restore.isPending ? "Remise en place…" : "Remettre cette sauvegarde"}
        </button>
      </form>
    </Card>
  );
}
