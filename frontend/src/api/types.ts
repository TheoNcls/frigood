import type { MissingTracks } from "../lib/segments";

export interface User {
  id: number;
  nom: string;
  email: string;
  calories_cible: number | null;
  proteines_cible: number | null;
  glucides_cible: number | null;
  lipides_cible: number | null;
  /** Objectif protéines en g/kg : proteines_cible suit alors le dernier poids */
  proteines_g_kg: number | null;
  /** Part (%) des calories de sport du jour ajoutée à l'objectif ; null : pas encore choisi, 0 : non */
  sport_kcal_pct: number | null;
  /** Sport déjà compté dans l'objectif, en kcal par jour */
  sport_kcal_inclus: number | null;
  date_naissance: string | null;
  /** Infos et objectifs en texte libre (futur coaching personnalisé) */
  profil_coaching: string | null;
  /** Plan à long terme vers les objectifs (Markdown), généré une fois par le coach puis modifiable */
  plan_objectifs: string | null;
  plan_genere_at: string | null;
  regime_alimentaire: RegimeAlimentaire;
  /** Partie Nutrition affichée (masquée sinon : repas, objectifs, calories ; les données restent) */
  nutrition_active: boolean;
  /** Onglet Habitudes et sa carte sur l'accueil */
  habitudes_active: boolean;
  /** Onglet Activité : sorties en détail, avec la carte */
  activites_active: boolean;
  /** Onglet Créateur de recettes */
  createur_recette_active: boolean;
  /** Repas et Frigo : seulement ses ingrédients, ceux déjà mangés ou au frigo (le scan reste possible) */
  ingredients_perso_seulement: boolean;
  /** Nutriments suivis sur l'accueil, avec la valeur visée */
  nutriments_suivis: NutrimentSuivi[];
  /** Matériel de renfo disponible (null : pas renseigné, le coach a tous les exercices) */
  materiel: string[] | null;
  /** Zones cardiaques Garmin (profil course) */
  zones_fc: { profil: string; fc_max: number | null; fc_repos: number | null; zones: { zone: number; min: number; max: number | null }[] } | null;
  garmin_connected: boolean;
  /** Synchro Garmin automatique à l'ouverture de l'appli, si la dernière date de plus de 2 h (réglage du compte) */
  garmin_auto_sync: boolean;
  /** Dernière synchro réussie (manuelle ou automatique), en UTC */
  garmin_last_sync_at: string | null;
  garmin_last_sync_auto: boolean | null;
  garmin_last_sync_activities: number | null;
  garmin_last_sync_days: number | null;
  is_admin: boolean;
  /** Coach IA activé par l'administration (l'administration y a toujours accès) */
  coach_autorise: boolean;
  coach_access: boolean;
  /** Bilans du coach (Claude) en plus du « un par semaine », accordés par l'administration */
  coach_bilans_bonus?: number;
}

export interface NutrimentSuivi {
  nutriment_id: number;
  cible: number | null;
  /** « min » : à atteindre ; « max » : à ne pas dépasser */
  sens: "min" | "max";
}

export interface AuthResponse extends User {
  access_token: string;
  token_type: string;
}

export interface Nutriment {
  id: number;
  nom: string;
  unite: string;
}

export interface IngredientNutriment {
  id: number;
  nutriment_id: number;
  valeur: number;
  notes: string | null;
  nutriment: Nutriment;
}

export interface Ingredient {
  id: number;
  /** Création et dernière modification (UTC) ; vides pour les lignes antérieures à ces champs */
  created_at?: string | null;
  updated_at?: string | null;
  nom: string;
  description: string | null;
  categorie: string | null;
  calories: number | null;
  proteines: number | null;
  glucides: number | null;
  lipides: number | null;
  unite: string;
  quantite_defaut: number | null;
  /** Poids (g) ou volume (ml) total à l'achat : 1 paquet au frigo */
  poids_paquet: number | null;
  duree_conservation: number | null;
  nutriscore: NutriScore | null;
  greenscore: GreenScore | null;
  nova: Nova | null;
  regime: Regime | null;
  image_url: string | null;
  /** Liste des ingrédients d'un produit transformé */
  composition: string | null;
  /** Validé : visible par tout le monde ; sinon seulement par la personne qui l'a créé */
  valide: boolean;
  /** Utilisateur qui l'a ajouté au catalogue (0 = inconnu) */
  created_by: number;
  created_by_nom: string | null;
  nutriments: IngredientNutriment[];
  sources: IngredientSource[];
}

export type NutriScore = "a" | "b" | "c" | "d" | "e";
export type GreenScore = "a-plus" | "a" | "b" | "c" | "d" | "e" | "f";
export type Nova = 1 | 2 | 3 | 4;
export type Regime = "vegan" | "vegetarien" | "non_vegetarien" | "incertain";

export interface IngredientSource {
  id: number;
  ingredient_id: number;
  source_type: string;
  code_barre: string | null;
  created_at: string | null;
}

/** Champs modifiables d'un ingrédient (création / modification). */
export interface IngredientInput {
  nom: string;
  description: string | null;
  categorie: string | null;
  calories: number | null;
  proteines: number | null;
  glucides: number | null;
  lipides: number | null;
  unite: string;
  quantite_defaut: number | null;
  /** Poids (g) ou volume (ml) total à l'achat : 1 paquet au frigo */
  poids_paquet: number | null;
  duree_conservation: number | null;
  nutriscore: NutriScore | null;
  greenscore: GreenScore | null;
  nova: Nova | null;
  regime: Regime | null;
  image_url: string | null;
  composition: string | null;
}

export interface NutrimentSuggestion {
  nom: string;
  unite: string;
  valeur: number;
}

/** Réponse de /ingredients/from_claude et /ingredients/from_barcode. */
export interface IngredientSuggestion extends Partial<IngredientInput> {
  /** Catégories OpenFoodFacts en français, de la plus précise à la plus générale. */
  categories?: string[];
  /** Ingrédients qui rendent le produit non végétarien (ou douteux), selon OpenFoodFacts */
  regime_causes?: string[];
  nutriments?: NutrimentSuggestion[];
  raw_data?: string;
  code_barre?: string;
}

export interface RecipeInput {
  nom: string;
  description: string | null;
  categorie: string | null;
  portions: number | null;
  temps_preparation: number | null;
}

export type TypeMesure = "poids" | "unite";

export interface RecipeIngredient {
  id: number;
  ingredient_id: number;
  quantite: number;
  type_mesure: TypeMesure;
  /** Coché par défaut à la préparation ; sinon une option (non comptée dans la recette) */
  par_defaut: boolean;
  ingredient: Ingredient;
}

export interface Recipe {
  id: number;
  /** Création et dernière modification (UTC) ; vides pour les lignes antérieures à ces champs */
  created_at?: string | null;
  updated_at?: string | null;
  nom: string;
  description: string | null;
  categorie: string | null;
  portions: number | null;
  temps_preparation: number | null;
  /** Validée : visible par tout le monde ; sinon seulement par la personne qui l'a créée */
  valide: boolean;
  /** Utilisateur qui l'a ajoutée au catalogue (0 = inconnu) */
  created_by: number;
  created_by_nom: string | null;
  ingredients: RecipeIngredient[];
}

export type Moment = "matin" | "midi" | "soir" | "snack";

/** Recette préparée : ingrédients réellement utilisés (g / ml) et portions obtenues */
export interface Preparation {
  id: number;
  recipe_id: number;
  portions: number;
  date: string | null;
  /** Différente de la recette d'origine */
  adaptee: boolean;
  ingredients: { ingredient_id: number; quantite: number }[];
}

export interface MealLog {
  id: number;
  user_id: number;
  date: string;
  moment: Moment;
  recipe_id: number | null;
  ingredient_id: number | null;
  quantite: number | null;
  type_mesure: TypeMesure;
  notes: string | null;
  /** Part d'un plat préparé (null : ancien repas, recette d'origine) */
  preparation_id: number | null;
  preparation: Preparation | null;
  /** Quantité retirée du frigo (g / ml, ou portions) ; 0 : l'aliment n'y était pas */
  pris_au_frigo: number;
  fridge_updates: string[];
}

export interface MealLogCreate {
  date: string;
  moment: Moment;
  recipe_id: number | null;
  ingredient_id: number | null;
  quantite: number;
  type_mesure: TypeMesure;
  notes: string | null;
  /** Recette : le plat du frigo dont on prend une part */
  fridge_item_id?: number | null;
}

export interface MealIdeaFood {
  ingredient_id: number;
  nom: string;
  quantite: number;
  unite: string;
}

/** Idée de repas : plat déjà prêt, recette faisable avec le frigo, ou assiette simple. Calories et protéines pour une portion. */
export type MealIdea = {
  nom: string;
  calories: number;
  proteines: number;
  /** Jours avant la péremption de ce qu'elle permet de finir (3 au plus), ou du plat */
  jours: number | null;
} & (
  | { type: "plat"; recipe_id: number; fridge_item_id: number; portions: number; reste: number }
  | {
      type: "recette";
      recipe_id: number;
      /** Portions faisables avec le frigo */
      portions: number;
      temps_preparation: number | null;
      a_finir: { nom: string; jours: number }[];
      manque: MealIdeaFood[];
      a_verifier: string[];
      /** Prix d'une portion, si celui de chaque ingrédient est connu */
      cout: number | null;
    }
  | { type: "assiette"; aliments: (MealIdeaFood & { jours: number | null })[] }
);

export interface MealIdeas {
  moment: Moment;
  /** Ce qu'il reste à manger dans la journée ; null sans objectif */
  restant: { calories: number; proteines: number | null } | null;
  frigo_vide: boolean;
  /** Aliments mangés aujourd'hui qui ont fait écarter des idées */
  deja_mange?: string[];
  idees: MealIdea[];
}

/** Ce qu'on prend au magasin : des paquets, des unités ou un poids. */
export interface Purchase {
  nombre: number;
  /** Contenu d'un paquet ou d'une unité (g / ml) */
  pas: number;
  mesure: "paquet" | "unite" | "poids";
  a_acheter: number;
  prix_estime: number | null;
}

export interface ShoppingArticle extends Omit<Purchase, "nombre" | "pas" | "mesure" | "a_acheter"> {
  id: number;
  /** null : texte libre, sans quantité ni prix */
  ingredient_id: number | null;
  nom: string;
  categorie: string | null;
  unite: string | null;
  /** Recettes prévues qui en ont besoin */
  pour: string | null;
  coche: boolean;
  nombre: number | null;
  pas: number | null;
  mesure: Purchase["mesure"] | null;
  a_acheter: number | null;
  prix_enseigne: string | null;
  au_frigo: number;
}

export interface ShoppingSuggestion extends Purchase {
  ingredient_id: number;
  nom: string;
  categorie: string | null;
  unite: string;
  quantite: number;
  achats: number;
  rythme_jours: number;
  dernier_jours: number;
  reste: number;
}

export interface ShoppingList {
  articles: ShoppingArticle[];
  recettes: { recipe_id: number; nom: string; portions: number }[];
  suggestions: ShoppingSuggestion[];
}

export interface BudgetMonth {
  /** AAAA-MM */
  mois: string;
  total: number;
  tickets: number;
  /** Produits ignorés des tickets : pas des aliments */
  hors_frigo: number;
  enseignes: { enseigne: string; total: number }[];
  aliments: { ingredient_id: number; nom: string; total: number; achats: number }[];
}

export interface PriceChange {
  id: number;
  nom: string;
  libelle: string;
  enseigne: string;
  prix_unite: string;
  avant: number;
  avant_date: string;
  maintenant: number;
  maintenant_date: string;
  pct: number;
  effet: number;
  historique: { date: string; prix: number }[];
}

export interface BudgetData {
  /** Depuis le premier ticket, 12 mois au moins ; le dernier est celui en cours */
  mois: BudgetMonth[];
  /** Mois terminés avec au moins un ticket */
  moyenne: number | null;
  mois_complets: number;
  precedent_meme_jour: number;
  prix: PriceChange[];
  panier: { pct: number; produits: number } | null;
  perdu: { valeur: number; sans_prix: number; aliments: string[]; nombre: number } | null;
}

export interface ActivityType {
  id: number;
  nom: string;
  description: string | null;
  met_value: number | null;
  garmin_type_key: string | null;
}

export interface Activity {
  id: number;
  user_id: number;
  date: string;
  activity_type_id: number | null;
  source: "manual" | "garmin";
  garmin_activity_id: string | null;
  duree_min: number | null;
  calories: number | null;
  distance_km: number | null;
  freq_cardiaque_moy: number | null;
  notes: string | null;
  activity_type: ActivityType | null;
  denivele_pos_m: number | null;
  /** Garmin a un tracé GPS (récupéré ou non) */
  trace_gps: boolean | null;
}

/** Une ligne de l'onglet Activité */
export interface ActivityFeedItem extends Activity {
  heure: string | null;
  lieu: string | null;
  duree_s: number | null;
  allure_s_km: number | null;
  allure_s_100m: number | null;
  vitesse_moy_kmh: number | null;
  /** Tracé simplifié [[lat, lon], …] */
  apercu: [number, number][] | null;
}

export interface ActivityTotal {
  nombre: number;
  distance_km: number;
  duree_min: number;
  denivele_m: number;
}

export interface ActivityTotals {
  semaines: (ActivityTotal & { debut: string })[];
  annee: ActivityTotal & { annee: number };
  /** Tous les sports pratiqués (dans l'année choisie), même ceux qui ne sont pas affichés */
  types: { id: number; nom: string; nombre: number; endurance: boolean }[];
  /** Faux : aucun sport d'endurance, toutes années confondues (tout est alors affiché d'office) */
  a_endurance: boolean;
  /** Toutes les activités, tous sports confondus */
  total: number;
  /** Années avec des activités, la plus récente d'abord */
  annees: { annee: number; nombre: number }[];
}

/** Objectif d'un jour, sport compris si la personne l'a choisi */
export interface DayTarget {
  date: string;
  /** Dépensées en sport, sans ce que le corps dépense au repos */
  sport_kcal: number;
  ajout_kcal: number;
  calories: number | null;
  proteines: number | null;
  glucides: number | null;
  lipides: number | null;
}

export interface DayTargets {
  jours: DayTarget[];
  poids_kg: number | null;
  /** Aujourd'hui : séances prévues pas encore faites, avec leur durée et leur dépense probables */
  prevu: { task_id: number; titre: string; heure: string | null; type_nom: string | null; duree_min: number | null; kcal: number | null; ajout_kcal: number }[];
  /** Aujourd'hui : activités finies, avec leur heure de fin */
  faites: { id: number; nom: string | null; duree_min: number | null; fin: string }[];
}

export interface RecordEntry {
  id: number;
  date: string;
  nom: string;
  valeur: number;
}

export interface SportRecord {
  cle: string;
  libelle: string;
  /** s : durée ; m : distance ; m+ : dénivelé */
  unite: "s" | "m" | "m+";
  meilleurs: RecordEntry[];
  /** Le record d'avant, battu par le premier */
  precedent: RecordEntry | null;
}

export interface SportRecords {
  sports: { cle: string; nom: string; nombre: number }[];
  sport: string | null;
  records: SportRecord[];
  /** Mises de côté : une partie semble faite en voiture */
  a_verifier: { id: number; date: string; nom: string }[];
  progression: {
    fc: number;
    sorties: { id: number; date: string; nom: string; fc: number; allure_s_km: number }[];
    recent: number | null;
    avant: number | null;
  } | null;
  /** Meilleures allures ou puissances tenues ; null pour la marche et la natation */
  tenues: BestEfforts | null;
  en_attente: number;
  /** Sorties de ce sport sans parcours : elles ne comptent ni dans les allures tenues, ni dans les meilleurs temps à vélo */
  sans_parcours: MissingTracks;
}

export interface BestEffort { duree_s: number; /** m/s, ou watts */ valeur: number; id: number; date: string; nom: string }
export interface BestEfforts {
  mesures: {
    /** plat : vitesse ramenée au plat (course) */
    cle: "vitesse" | "plat" | "watts";
    /** 12m, 12m_avant, une année, toujours */
    periodes: { cle: string; nom: string; valeurs: BestEffort[] }[];
  }[];
}

/** Un passage sur le même parcours */
export interface RoutePassage {
  id: number;
  date: string;
  nom: string;
  secondes: number;
  distance_m: number;
  s_km: number | null;
  fc: number | null;
}

export interface ActivityMarks {
  records: { cle: string; libelle: string; unite: SportRecord["unite"]; rang: number; valeur: number; precedent: RecordEntry | null }[];
  passages: RoutePassage[];
  en_attente: number;
}

export interface DailyStat {
  id: number;
  user_id: number;
  date: string;
  sommeil_total_h: number | null;
  sommeil_profond_h: number | null;
  sommeil_leger_h: number | null;
  sommeil_rem_h: number | null;
  sommeil_eveil_h: number | null;
  sommeil_score: number | null;
  heure_coucher: string | null;
  heure_reveil: string | null;
  bpm_repos: number | null;
  bpm_moy: number | null;
  bpm_min: number | null;
  bpm_max: number | null;
  stress_moy: number | null;
  stress_max: number | null;
  body_battery_max: number | null;
  body_battery_min: number | null;
  steps: number | null;
  steps_goal: number | null;
  etages: number | null;
  respiration_moy: number | null;
  spo2_moy: number | null;
  hrv_moy: number | null;
}

export interface FridgeItem {
  id: number;
  user_id: number;
  ingredient_id: number | null;
  recipe_id: number | null;
  quantite: number;
  date_achat: string | null;
  date_peremption: string | null;
  created_at: string | null;
  /** Plat cuisiné : ce qui a réellement été préparé */
  preparation: Preparation | null;
}

export type FridgeAction = "ajout" | "repas" | "cuisine" | "modification" | "consomme" | "perime" | "suppression" | "annulation";

export interface FridgeHistory {
  id: number;
  ingredient_id: number | null;
  recipe_id: number | null;
  quantite: number;
  action: FridgeAction;
  meal_log_id: number | null;
  date_achat: string | null;
  date_peremption: string | null;
  notes: string | null;
  created_at: string | null;
}

/** Article lu sur un ticket de caisse (les lignes identiques sont regroupées). */
export interface ReceiptLine {
  libelle: string;
  /** Référence chez le marchand (facture La Fourche) */
  reference: string | null;
  nombre: number;
  /** Produit pesé : poids total en g */
  poids_g: number | null;
  total: number;
  prix: number;
  prix_unite: "article" | "kg";
  tva: number | null;
  /** Contenance lue dans le nom (« 2X90G ») */
  taille: number | null;
  taille_unite: "g" | "ml" | null;
  statut: "associe" | "ignore" | "inconnu";
  ingredient_id: number | null;
  quantite_apprise: number | null;
  prix_precedent: number | null;
  suggestions: number[];
}

export interface ReceiptAnalysis {
  enseigne: string | null;
  date: string | null;
  total: number | null;
  somme: number;
  remises: number;
  nb_articles: number | null;
  nb_lus: number;
  /** Total et nombre d'articles conformes au ticket (null : le ticket ne donne pas son total) */
  complet: boolean | null;
  /** Références de la facture dont la ligne n'a pas pu être lue */
  non_lus: string[];
  empreinte: string;
  deja_ajoute_le: string | null;
  /** Déjà ajouté, mais seulement dans le budget */
  deja_budget: boolean;
  articles: ReceiptLine[];
}

/** Choix fait pour un article d'un ticket en cours (position dans analyse.articles). */
export interface ReceiptDraftLine {
  position: number;
  action: "associer" | "ajouter" | "ignorer" | "passer";
  ingredient_id: number | null;
  nombre: number | null;
  /** null : quantité par défaut */
  quantite_article: number | null;
  date_peremption: string | null;
}

/** Ticket en cours de vérification, partagé entre les appareils. */
export interface ReceiptDraft {
  id: number;
  created_at: string;
  enseigne: string;
  date: string;
  /** Ancien ticket : dépenses et prix seulement, rien au frigo (d'office s'il est vieux) */
  budget_seul: boolean;
  analyse: ReceiptAnalysis;
  lignes: ReceiptDraftLine[];
}

/** Ticket déjà ajouté. */
export interface ReceiptSummary {
  id: number;
  created_at: string | null;
  enseigne: string | null;
  date: string | null;
  total: number | null;
  budget_seul: boolean;
}

export interface ReceiptItem {
  libelle: string;
  reference: string | null;
  nombre: number | null;
  poids_g: number | null;
  prix: number | null;
  prix_unite: "article" | "kg" | null;
  total: number | null;
  action: "ajouter" | "ignorer" | "passer";
  ingredient_id: number | null;
  /** Mise au frigo, ou seulement achetée (g / ml) */
  quantite: number | null;
}

export interface Receipt extends ReceiptSummary {
  articles: ReceiptItem[];
  /** Ajouté avant que le détail soit gardé : retrouvé d'après le frigo, sans les prix */
  partiel: boolean;
}

/** Nom de ticket connu : associé à un aliment, ou ignoré. */
export interface ReceiptProduct {
  id: number;
  enseigne: string;
  libelle: string;
  reference: string | null;
  ingredient_id: number | null;
  ignore: boolean;
  quantite: number | null;
  prix: number | null;
  prix_unite: "article" | "kg" | null;
  prix_date: string | null;
  historique: { date: string; prix: number; prix_unite: "article" | "kg" }[];
}

/** Import de toutes les activités, par lots */
export interface GarminAllActivities {
  imported: number;
  /** Activités lues depuis le début */
  lues: number;
  plus_ancienne: string | null;
  /** Position à redemander ; null : tout est lu */
  suite: number | null;
}

export interface GarminSyncResult {
  imported: number;
  skipped: number;
  stats_days: number;
  /** Jours encore à récupérer (synchronisation par lots) */
  remaining_days: number;
  /** Nouvelles pesées de la balance */
  weigh_ins?: number;
}

export interface BodyComposition {
  id: number;
  date: string;
  mesure_at: string | null;
  poids_kg: number;
  imc: number | null;
  masse_grasse_pct: number | null;
  masse_musculaire_kg: number | null;
  masse_osseuse_kg: number | null;
  eau_pct: number | null;
  graisse_viscerale: number | null;
  age_metabolique: number | null;
  source: "garmin" | "manuel";
  /** Pesée de la balance corrigée à la main */
  modifie: boolean;
}

export interface FitnessMetric {
  date: string;
  readiness_score: number | null;
  readiness_niveau: string | null;
  readiness_conseil: string | null;
  statut_entrainement: string | null;
  charge_aigue: number | null;
  charge_chronique: number | null;
  vo2max: number | null;
  vo2max_velo: number | null;
  prediction_5k_s: number | null;
  prediction_10k_s: number | null;
  prediction_semi_s: number | null;
  prediction_marathon_s: number | null;
  endurance_score: number | null;
  hill_score: number | null;
  age_forme: number | null;
  synced_at: string | null;
}

export type Recurrence = "daily" | "weekly" | "monthly";
/** Occurrence tranchée ; null = encore à faire. */
export type TaskStatut = "fait" | "pas_fait";

export interface TaskInput {
  titre: string;
  notes: string | null;
  date: string;
  heure: string | null;
  recurrence: Recurrence | null;
  recurrence_fin: string | null;
  important: boolean;
  /** Tâche sportive : validée par une activité de ce type le jour prévu */
  activity_type_id: number | null;
  /** Séance détaillée : envoyée seulement pour la changer (les deux vides : plus de séance) */
  etapes?: SeanceStep[];
  exercices?: StrengthExercise[];
}

/** Séance proposée par le créateur de séances (Claude ou une autre IA), pour remplir le formulaire de tâche */
export interface WorkoutProposal {
  titre: string;
  activity_type_id: number | null;
  sport: string | null;
  duree_min: number | null;
  /** Objectif et consignes : vont dans les notes */
  details: string;
  etapes: SeanceStep[];
  exercices: StrengthExercise[];
  /** Ce que l'IA a ajouté, adapté ou remplacé (Markdown simple, pas enregistré) */
  remarques: string;
}

/** Une tâche à une date donnée (les tâches récurrentes ont une occurrence par jour concerné). */
export interface TaskOccurrence {
  task_id: number;
  date: string;
  titre: string;
  notes: string | null;
  heure: string | null;
  recurrence: Recurrence | null;
  recurrence_fin: string | null;
  serie_debut: string;
  important: boolean;
  activity_type_id: number | null;
  activity_type_nom: string | null;
  /** Ajoutée depuis un bilan du coach */
  par_coach: boolean;
  /** Séance structurée (course) et envoi sur la montre */
  seance: SeanceStep[] | null;
  /** Séance de renforcement : exercices */
  exercices: StrengthExercise[] | null;
  garmin_envoye: boolean;
  /** Faite parce qu'une activité du bon type existe ce jour-là (pas de coche manuelle) */
  auto: boolean;
  activity_id: number | null;
  statut: TaskStatut | null;
  /** statut === "fait" */
  fait: boolean;
  done_at: string | null;
}

export type RegimeAlimentaire = "omnivore" | "flexitarien" | "pescetarien" | "vegetarien" | "vegan";

export interface SeanceSimpleStep {
  type: "echauffement" | "effort" | "recuperation" | "retour_au_calme";
  duree_s: number | null;
  distance_m: number | null;
  zone_fc: number | null;
  allure_s_km: number | null;
}

export type SeanceStep = SeanceSimpleStep | { type: "repetition"; repetitions: number; etapes: SeanceSimpleStep[] };

export interface StrengthExercise {
  exercice: string;
  series: number;
  repetitions: number | null;
  duree_s: number | null;
  charge_kg: number | null;
  repos_s: number;
}

/** Jalon (bloc) en cours, lu dans le plan, et où on en est (calculé par le serveur). */
export interface PlanMilestone {
  numero: number;
  nombre: number;
  titre: string;
  statut: "en_cours" | "a_venir" | "termine";
  debut: string;
  fin: string;
  jour: number;
  jours: number;
  lignes: string[];
  cibles: {
    km_semaine_min?: number;
    km_semaine_max?: number;
    d_plus_semaine?: number;
    sortie_longue_km?: number;
    sortie_longue_d_plus?: number;
  };
  sport: "pied" | "velo" | "natation";
  /** Sports écrits dans le plan (« Sports comptés »), sinon null et sports_auto décrit ceux pris par défaut */
  sports_comptes: string[] | null;
  sports_auto: string | null;
  semaine: { km: number; d_plus_m: number; seances: number; depuis: string };
  plus_longue_sortie: { km: number; d_plus_m: number; date: string | null };
}

/** Habitude (piano, méditation, lecture…) : jours prévus, de 0 = lundi à 6 = dimanche */
export interface Habit {
  id: number;
  nom: string;
  emoji: string | null;
  jours: number[];
  /** En pause : gardée avec son historique, mais plus proposée chaque jour */
  active: boolean;
  /** Objectif « X fois par semaine » (n'importe quels jours) à la place des jours précis ; null = jours précis */
  objectif_semaine: number | null;
  /** Rappel par notification « HH:MM », les jours où elle est à faire */
  rappel_heure: string | null;
  created_at: string | null;
  updated_at: string | null;
}

/** Rappel d'une habitude journalière : notification « message » à « heure » (HH:MM) */
export interface RoutineReminder {
  id: number;
  heure: string;
  message: string;
}

/** Habitude journalière : une série de rappels à heures fixes, activée pour la journée d'un clic (ex. télétravail) */
export interface DailyRoutine {
  id: number;
  /** Titre des notifications */
  nom: string;
  /** Triés par heure */
  rappels: RoutineReminder[];
  /** Jour où elle a été activée : aujourd'hui = ses rappels partent jusqu'à minuit */
  active_le: string | null;
  created_at: string | null;
}

/** Habitude faite tel jour */
export interface HabitLog {
  id: number;
  habit_id: number;
  date: string;
  done_at: string | null;
}

/** Valeurs proposées par l'IA pour un ingrédient pas encore au catalogue (pour 100 g ou 100 ml) */
export interface CreatorNutrition {
  categorie: string | null;
  unite: "g" | "ml";
  calories: number | null;
  proteines: number | null;
  glucides: number | null;
  lipides: number | null;
  quantite_defaut: number | null;
  duree_conservation: number;
  regime: string | null;
}

/** Ingrédient d'une recette en création : du catalogue (ingredient_id) ou nouveau (nom, unité, valeurs de l'IA) */
export interface CreatorIngredient {
  ingredient_id: number | null;
  nom: string;
  quantite: number | null;
  type_mesure: TypeMesure;
  unite?: "g" | "ml";
  par_defaut: boolean;
  nutrition?: CreatorNutrition | null;
}

/** Proposition de l'IA (Claude ou une autre IA) pour remplir le créateur de recettes */
export interface RecipeProposal {
  nom: string;
  types: string[];
  portions: number | null;
  temps_preparation: number | null;
  description: string;
  ingredients: CreatorIngredient[];
  conseils: string;
}

export interface YearTotal {
  nombre: number;
  /** Jours avec au moins une activité */
  jours: number;
  duree_min: number;
  /** Distance et dénivelé : sports d'endurance seulement */
  distance_km: number;
  denivele_m: number;
}

export interface YearHighlight {
  id: number;
  date: string;
  nom: string;
  type: string;
  cle: string | null;
  km: number;
  min: number;
  d_plus: number;
  kcal: number;
  titres: { titre: string; record: boolean }[];
  apercu: [number, number][] | null;
}

export interface YearRecord extends RecordEntry {
  sport: string;
  libelle: string;
  metres: number;
  velo: boolean;
  avant: RecordEntry;
}

/** Page « Ton année » */
export interface YearReviewData {
  annee: number;
  /** Dernier jour compté */
  jusqua: string;
  terminee: boolean;
  annees: number[];
  total: YearTotal;
  /** Année précédente à la même date ; null si elle n'est pas entière */
  avant: YearTotal | null;
  mois: YearTotal[];
  par_annee: (YearTotal & { annee: number })[];
  rythme: {
    /** Minutes de sport par jour */
    minutes: Record<string, number>;
    serie: { jours: number; debut: string; fin: string } | null;
    semaine: { debut: string; duree_min: number } | null;
    /** 0 = lundi */
    jour_prefere: number | null;
  };
  sports: (YearTotal & { nom: string; cle: string | null; endurance: boolean })[];
  /** La plus grosse sortie en premier */
  temps_forts: YearHighlight[];
  /** Meilleurs temps battus dans l'année */
  records: YearRecord[];
  /** Une partie semble faite en voiture */
  a_verifier: { id: number; date: string; nom: string }[];
  parcours: { total: number; lignes: { id: number; ligne: [number, number][] }[] };
  repas: {
    jours: number;
    repas: number;
    differents: number;
    cuisines: number;
    plats: { nom: string; fois: number }[];
    aliments: { nom: string; fois: number }[];
    /** Sur les jours où le midi et le soir sont notés */
    moyenne: { jours: number; kcal: number; proteines_g: number } | null;
  } | null;
  sante: {
    pas?: { jours: number; moyenne: number; avant: number | null; total: number; record: { date: string; pas: number } };
    sommeil_h?: { jours: number; moyenne: number; avant: number | null };
    bpm_repos?: { jours: number; moyenne: number; avant: number | null };
    vo2max?: { debut: { date: string; valeur: number }; fin: { date: string; valeur: number } };
  };
  habitudes: { nom: string; emoji: string | null; fois: number }[];
  /** Parcours pas encore lus par le serveur */
  en_attente: number;
}
