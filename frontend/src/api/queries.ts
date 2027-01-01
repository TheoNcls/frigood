import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./client";
import { useAuth } from "../auth/AuthContext";
import type {
  Activity, ActivityType, BodyComposition, BudgetData, DailyRoutine, DailyStat, DayTargets, FitnessMetric, FridgeHistory, FridgeItem, Habit, HabitLog, Ingredient, MealLog, ReceiptDraft,
  MealIdeas, Moment, Nutriment, Recipe, PlanMilestone, ShoppingList, TaskOccurrence,
} from "./types";

const CATALOG_STALE = 2 * 60 * 1000;
const EMPTY: never[] = [];

function useById<T extends { id: number }>(data: T[] | undefined): Map<number, T> {
  return useMemo(() => new Map((data ?? []).map((x) => [x.id, x])), [data]);
}

/** Ingrédients validés et ceux de la personne ; `tous` (administration) : tout le catalogue. */
export function useIngredients({ tous = false }: { tous?: boolean } = {}) {
  const query = useQuery({
    queryKey: tous ? ["ingredients", "tous"] : ["ingredients"],
    queryFn: () => api<Ingredient[]>("/ingredients/", { query: tous ? { tous: true } : {} }),
    staleTime: CATALOG_STALE,
  });
  const byId = useById(query.data);
  return { ...query, list: query.data ?? EMPTY, byId };
}

/** Recettes validées et celles de la personne ; `tous` (administration) : toutes. */
export function useRecipes({ tous = false }: { tous?: boolean } = {}) {
  const query = useQuery({
    queryKey: tous ? ["recipes", "tous"] : ["recipes"],
    queryFn: () => api<Recipe[]>("/recipes/", { query: tous ? { tous: true } : {} }),
    staleTime: CATALOG_STALE,
  });
  const byId = useById(query.data);
  return { ...query, list: query.data ?? EMPTY, byId };
}

export function useActivityTypes() {
  const query = useQuery({
    queryKey: ["activity_types"],
    queryFn: () => api<ActivityType[]>("/activity_types/"),
    staleTime: CATALOG_STALE,
  });
  const byId = useById(query.data);
  return { ...query, list: query.data ?? EMPTY, byId };
}

export function useNutriments() {
  const query = useQuery({
    queryKey: ["nutriments"],
    queryFn: () => api<Nutriment[]>("/nutriments/"),
    staleTime: CATALOG_STALE,
  });
  return { ...query, list: query.data ?? EMPTY };
}

export interface DateFilter {
  date?: string;
  date_from?: string;
  date_to?: string;
}

function useUserId(): number {
  const { user } = useAuth();
  if (!user) throw new Error("Utilisateur non connecté");
  return user.id;
}

export function useMealLogs(filter: DateFilter = {}) {
  const uid = useUserId();
  return useQuery({
    queryKey: ["meal_logs", uid, filter],
    queryFn: () => api<MealLog[]>(`/users/${uid}/meal_logs/`, { query: { ...filter } }),
  });
}

export function useActivities(filter: DateFilter = {}) {
  const uid = useUserId();
  return useQuery({
    queryKey: ["activities", uid, filter],
    queryFn: () => api<Activity[]>(`/users/${uid}/activities/`, { query: { ...filter } }),
  });
}

/**
 * Objectifs de chaque jour, avec le sport. Sous « activities » : rafraîchis avec les activités ; et avec les réglages, qui sont dans la clé.
 */
export function useDayTargets(date_from: string, date_to: string, enabled = true) {
  const { user } = useAuth();
  const uid = useUserId();
  return useQuery({
    queryKey: ["activities", "objectifs", uid, date_from, date_to,
      [user?.calories_cible, user?.proteines_cible, user?.glucides_cible, user?.lipides_cible, user?.sport_kcal_pct, user?.sport_kcal_inclus]],
    queryFn: () => api<DayTargets>(`/users/${uid}/objectifs`, { query: { date_from, date_to } }),
    enabled,
  });
}

export function useDailyStat(date: string) {
  const uid = useUserId();
  return useQuery({
    queryKey: ["daily_stats", uid, date],
    queryFn: () => api<DailyStat | null>(`/users/${uid}/daily_stats/`, { query: { date } }),
  });
}

export function useDailyStatsRange(date_from: string, date_to: string) {
  const uid = useUserId();
  return useQuery({
    queryKey: ["daily_stats", uid, "range", date_from, date_to],
    queryFn: () => api<DailyStat[]>(`/users/${uid}/daily_stats/range`, { query: { date_from, date_to } }),
  });
}

/** Jalon en cours du plan (null sans plan, ou si ses dates ne sont pas lisibles). */
export function usePlanMilestone() {
  const uid = useUserId();
  return useQuery({
    queryKey: ["plan_jalon", uid],
    queryFn: () => api<PlanMilestone | null>(`/users/${uid}/plan/jalon`),
  });
}

export function useFridge() {
  const uid = useUserId();
  return useQuery({
    queryKey: ["fridge", uid],
    queryFn: () => api<FridgeItem[]>(`/users/${uid}/fridge/`),
  });
}

/** Idées de repas pour aujourd'hui. Sous « fridge », comme les courses : refaites dès que le frigo change. */
export function useMealIdeas(moment: Moment, enabled = true) {
  const uid = useUserId();
  return useQuery({
    queryKey: ["fridge", "idees", uid, moment],
    queryFn: () => api<MealIdeas>(`/users/${uid}/idees_repas`, { query: { moment } }),
    enabled,
  });
}

export function useShopping() {
  const uid = useUserId();
  return useQuery({
    queryKey: ["fridge", "courses", uid],
    queryFn: () => api<ShoppingList>(`/users/${uid}/courses`),
  });
}

/** Dépenses et prix d'après les tickets. Sous « receipts » : refait après chaque ticket ajouté ou supprimé. */
export function useBudget() {
  const uid = useUserId();
  return useQuery({
    queryKey: ["receipts", "budget", uid],
    queryFn: () => api<BudgetData>(`/users/${uid}/budget`),
  });
}

/** Tickets de caisse en cours. `live` : suit ce qui est fait sur un autre appareil. */
export function useReceiptDrafts({ live = false }: { live?: boolean } = {}) {
  const uid = useUserId();
  return useQuery({
    queryKey: ["receipt_drafts", uid],
    queryFn: () => api<ReceiptDraft[]>(`/users/${uid}/receipts/drafts`),
    refetchInterval: live ? 4000 : false,
  });
}

export function useFridgeHistory({ enabled = true }: { enabled?: boolean } = {}) {
  const uid = useUserId();
  return useQuery({
    queryKey: ["fridge_history", uid],
    queryFn: () => api<FridgeHistory[]>(`/users/${uid}/fridge/history`, { query: { limit: 200 } }),
    enabled,
  });
}

export function useTasks(date_from: string, date_to: string) {
  const uid = useUserId();
  return useQuery({
    queryKey: ["tasks", uid, date_from, date_to],
    queryFn: () => api<TaskOccurrence[]>(`/users/${uid}/tasks/`, { query: { date_from, date_to } }),
  });
}

export function useBody(date_from: string, date_to: string) {
  const uid = useUserId();
  return useQuery({
    queryKey: ["body", uid, date_from, date_to],
    queryFn: () => api<BodyComposition[]>(`/users/${uid}/body/`, { query: { date_from, date_to } }),
  });
}

export function useFitness(date_from: string, date_to: string) {
  const uid = useUserId();
  return useQuery({
    queryKey: ["fitness", uid, date_from, date_to],
    queryFn: () => api<FitnessMetric[]>(`/users/${uid}/fitness/`, { query: { date_from, date_to } }),
  });
}

export function useHabits(enabled = true) {
  const uid = useUserId();
  const query = useQuery({
    queryKey: ["habits", uid],
    queryFn: () => api<Habit[]>(`/users/${uid}/habits/`),
    enabled,
  });
  return { ...query, list: query.data ?? (EMPTY as Habit[]) };
}

/** Habitudes journalières (rappels à heures fixes) */
export function useRoutines() {
  const uid = useUserId();
  const query = useQuery({
    queryKey: ["routines", uid],
    queryFn: () => api<DailyRoutine[]>(`/users/${uid}/routines/`),
  });
  return { ...query, list: query.data ?? (EMPTY as DailyRoutine[]) };
}

/** Habitudes faites entre deux dates (incluses) */
export function useHabitLogs(date_from: string, date_to: string, enabled = true) {
  const uid = useUserId();
  return useQuery({
    queryKey: ["habit_logs", uid, date_from, date_to],
    queryFn: () => api<HabitLog[]>(`/users/${uid}/habit_logs/`, { query: { date_from, date_to } }),
    enabled,
  });
}
