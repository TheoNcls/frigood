import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { AuthResponse } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { useToast } from "./Toast";
import { ErrorMessage, Field } from "./ui";

/** Le serveur sait-il envoyer des mails ? Sinon « Mot de passe oublié » n'est pas proposé. */
export function usePasswordByCode(): boolean {
  const config = useQuery({
    queryKey: ["auth_config"],
    queryFn: () => api<{ code_par_mail: boolean }>("/users/auth_config"),
    staleTime: Infinity,
  });
  return config.data?.code_par_mail ?? false;
}

/** Nouveau mot de passe avec un code reçu par mail. `email` fixe : celui du compte connecté. */
export default function PasswordByCode({ initialEmail, locked = false, onClose }: {
  initialEmail: string;
  locked?: boolean;
  onClose: () => void;
}) {
  const { adoptSession } = useAuth();
  const toast = useToast();
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [mismatch, setMismatch] = useState(false);

  const send = useMutation({
    mutationFn: () => api<{ message: string }>("/users/password/code", { method: "POST", body: { email } }),
    onSuccess: () => { setSent(true); setCode(""); reset.reset(); },
  });
  const reset = useMutation({
    mutationFn: () => api<AuthResponse>("/users/password/reset", { method: "POST", body: { email, code, new_password: password } }),
    onSuccess: (res) => {
      adoptSession(res);
      toast("Mot de passe changé ! Tes autres appareils sont déconnectés");
      onClose();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!sent) return send.mutate();
    setMismatch(password !== confirm);
    if (password === confirm) reset.mutate();
  }

  return (
    <form className="space-y-3" onSubmit={submit}>
      <p className="text-sm text-slate-600">
        {sent
          ? <>Si un compte existe pour <span className="font-medium text-slate-800">{email}</span>, un code à 6 chiffres vient d'y être envoyé. Il est valable 15 minutes. Rien reçu ? Regarde dans les indésirables.</>
          : "Tu reçois un code par mail, puis tu choisis un nouveau mot de passe."}
      </p>
      {!sent && (
        <Field label="Email">
          <input className="input" type="email" required readOnly={locked} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        </Field>
      )}
      {sent && (
        <>
          <Field label="Code reçu par mail">
            <input className="input" inputMode="numeric" autoComplete="one-time-code" required autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
          <Field label="Nouveau mot de passe" hint="8 caractères minimum">
            <input className="input" type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label="Confirmer le nouveau mot de passe">
            <input className="input" type="password" required autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </Field>
        </>
      )}
      <ErrorMessage error={mismatch ? "Les mots de passe ne correspondent pas" : reset.error ?? send.error} />
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn-primary" disabled={send.isPending || reset.isPending}>
          {sent ? "Changer le mot de passe" : send.isPending ? "Envoi…" : "Recevoir un code"}
        </button>
        {sent && <button type="button" className="btn-secondary" disabled={send.isPending} onClick={() => send.mutate()}>Renvoyer un code</button>}
        <button type="button" className="btn-ghost" onClick={onClose}>Retour</button>
      </div>
    </form>
  );
}
