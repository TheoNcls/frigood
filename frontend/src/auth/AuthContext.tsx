import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, api, getToken, setToken, setUnauthorizedHandler } from "../api/client";
import type { AuthResponse, User } from "../api/types";
import { restorePush, stopPush } from "../lib/push";

// Au démarrage, serveur injoignable : 4 nouveaux essais espacés de 2 s avant d'abandonner
const RETRIES = 4;
const RETRY_MS = 2000;
// Déconnexion : temps laissé pour arrêter les notifications avant de continuer
const PUSH_STOP_MS = 2500;

export interface RegisterData {
  nom: string;
  email: string;
  password: string;
  calories_cible: number | null;
  proteines_cible: number | null;
  glucides_cible: number | null;
  lipides_cible: number | null;
}

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (data: RegisterData) => Promise<void>;
  logout: () => void;
  /** Nouvelle connexion renvoyée par l'API (mot de passe changé, autres appareils déconnectés) */
  adoptSession: (res: AuthResponse) => void;
  refreshUser: () => Promise<void>;
  setUser: (user: User) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function stripToken({ access_token: _t, token_type: _tt, ...user }: AuthResponse): User {
  return user;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(() => getToken() !== null);
  const queryClient = useQueryClient();

  const userId = useRef<number | null>(null);
  userId.current = user?.id ?? null;

  const endSession = useCallback(() => {
    setToken(null);
    setUser(null);
    queryClient.clear();
  }, [queryClient]);

  /** Session refusée ou serveur injoignable : l'appareil ne doit plus recevoir les notifications de ce compte. */
  const dropSession = useCallback(() => {
    stopPush(null).catch(() => {});
    endSession();
  }, [endSession]);

  const logout = useCallback(async () => {
    // Avant d'oublier la connexion : il la faut pour prévenir le serveur
    await Promise.race([
      stopPush(userId.current).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, PUSH_STOP_MS)),
    ]);
    endSession();
  }, [endSession]);

  useEffect(() => {
    setUnauthorizedHandler(dropSession);
    return () => setUnauthorizedHandler(null);
  }, [dropSession]);

  const refreshUser = useCallback(async () => {
    setUser(await api<User>("/users/me"));
  }, []);

  const adoptSession = useCallback((res: AuthResponse) => {
    setToken(res.access_token);
    setUser(stripToken(res));
    restorePush(res.id).catch(() => {});   // facultatif : se réactive aussi dans le Profil
  }, []);

  useEffect(() => {
    if (!getToken()) return;
    let cancelled = false;
    // Session refusée (401) : déconnexion. Serveur injoignable (coupure réseau, page rechargée pendant la requête) :
    // on garde la session et on réessaie, au lieu de déconnecter pour rien
    const attempt = (n: number) => {
      refreshUser()
        .then(() => { if (!cancelled) setLoading(false); })
        .catch((e) => {
          if (cancelled) return;
          if ((e instanceof ApiError && e.status === 401) || n >= RETRIES) {
            dropSession();
            setLoading(false);
          } else {
            setTimeout(() => attempt(n + 1), RETRY_MS);
          }
        });
    };
    attempt(0);
    return () => { cancelled = true; };
  }, [refreshUser, dropSession]);

  // Appareil déjà abonné : le serveur sait à quel compte il appartient, même après « Déconnecter mes autres appareils »
  const startedWithSession = useRef(getToken() !== null);
  useEffect(() => {
    if (!user?.id || !startedWithSession.current) return;
    startedWithSession.current = false;
    restorePush(user.id).catch(() => {});
  }, [user?.id]);

  const login = useCallback(async (email: string, password: string) => {
    adoptSession(await api<AuthResponse>("/users/login", { method: "POST", body: { email, password } }));
  }, [adoptSession]);

  const register = useCallback(async (data: RegisterData) => {
    adoptSession(await api<AuthResponse>("/users/", { method: "POST", body: data }));
  }, [adoptSession]);

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, adoptSession, refreshUser, setUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth doit être utilisé dans AuthProvider");
  return ctx;
}

export function useCurrentUser(): User {
  const { user } = useAuth();
  if (!user) throw new Error("Utilisateur non connecté");
  return user;
}
