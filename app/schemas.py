import json
from typing import Literal
from pydantic import BaseModel, Field, field_validator, model_validator
from datetime import date as date_type, datetime as datetime_type


# --- Nutriment ---

class NutrimentCreate(BaseModel):
    nom: str
    unite: str = "g"

class NutrimentRead(NutrimentCreate):
    id: int
    created_at: datetime_type | None = None

    model_config = {"from_attributes": True}


# --- IngredientNutriment ---

class IngredientNutrimentCreate(BaseModel):
    nutriment_id: int
    valeur: float
    notes: str | None = None

class IngredientNutrimentRead(IngredientNutrimentCreate):
    id: int
    nutriment: NutrimentRead

    model_config = {"from_attributes": True}


# --- IngredientSource ---

class IngredientSourceRead(BaseModel):
    id: int
    ingredient_id: int
    source_type: str
    code_barre: str | None = None
    created_at: datetime_type | None = None

    model_config = {"from_attributes": True}


# --- Ingredient ---

REGIMES = ("vegan", "vegetarien", "non_vegetarien", "incertain")
GREENSCORES = ("a-plus", "a", "b", "c", "d", "e", "f")

class IngredientBase(BaseModel):
    nom: str
    description: str | None = None
    categorie: str | None = None
    calories: float | None = None
    proteines: float | None = None
    glucides: float | None = None
    lipides: float | None = None
    unite: str = "g"
    quantite_defaut: float | None = None
    poids_paquet: float | None = None
    duree_conservation: int | None = 7
    nutriscore: str | None = None
    greenscore: str | None = None
    nova: int | None = None
    regime: str | None = None
    image_url: str | None = None
    composition: str | None = None

    @field_validator("composition")
    @classmethod
    def _check_composition(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        return v[:5000] or None

    @field_validator("image_url")
    @classmethod
    def _check_image_url(cls, v: str | None) -> str | None:
        # Uniquement des liens https : un lien "javascript:" ou "data:" ne doit jamais atteindre une balise <img>
        v = (v or "").strip()
        return v if v.startswith("https://") and len(v) <= 2000 else None

    @field_validator("greenscore")
    @classmethod
    def _check_greenscore(cls, v: str | None) -> str | None:
        v = (v or "").strip().lower().replace("+", "-plus")
        return v if v in GREENSCORES else None

    @field_validator("nutriscore")
    @classmethod
    def _check_nutriscore(cls, v: str | None) -> str | None:
        v = (v or "").strip().lower()
        return v if v in ("a", "b", "c", "d", "e") else None

    @field_validator("nova")
    @classmethod
    def _check_nova(cls, v: int | None) -> int | None:
        return v if v in (1, 2, 3, 4) else None

    @field_validator("regime")
    @classmethod
    def _check_regime(cls, v: str | None) -> str | None:
        v = (v or "").strip().lower()
        return v if v in REGIMES else None

    @model_validator(mode="after")
    def _normalize_unit(self):
        # Les valeurs sont pour 100 g ou 100 ml et les calculs lisent la quantité comme des g / ml :
        # toute autre unité fausserait les calories (25 cl compteraient pour 25 ml)
        unit = (self.unite or "g").strip().lower()
        factor = {"cl": 10, "l": 1000, "kg": 1000}.get(unit)
        if factor:
            unit = "g" if unit == "kg" else "ml"
            if self.quantite_defaut:
                self.quantite_defaut = round(self.quantite_defaut * factor, 2)
            if self.poids_paquet:
                self.poids_paquet = round(self.poids_paquet * factor, 2)
        if self.poids_paquet is not None and self.poids_paquet <= 0:
            self.poids_paquet = None
        self.unite = unit
        return self

class IngredientCreate(IngredientBase):
    # Champs optionnels pour traçabilité source (non stockés sur Ingredient)
    source_type: str | None = None
    source_code_barre: str | None = None
    source_raw_data: str | None = None

class IngredientRead(IngredientBase):
    id: int
    created_at: datetime_type | None = None
    updated_at: datetime_type | None = None
    valide: bool = True
    created_by: int = 0
    created_by_nom: str | None = None
    nutriments: list[IngredientNutrimentRead] = []
    sources: list[IngredientSourceRead] = []

    model_config = {"from_attributes": True}


# --- RecipeIngredient ---

class RecipeIngredientCreate(BaseModel):
    ingredient_id: int
    quantite: float
    type_mesure: str = "poids"
    # Décoché : une option, proposée à la préparation sans être comptée dans la recette
    par_defaut: bool = True

class RecipeIngredientUpdate(BaseModel):
    quantite: float | None = None
    type_mesure: str | None = None
    par_defaut: bool | None = None

class RecipeIngredientRead(RecipeIngredientCreate):
    id: int
    ingredient: IngredientRead

    model_config = {"from_attributes": True}


# --- Recipe ---

class RecipeCreate(BaseModel):
    nom: str
    description: str | None = None
    categorie: str | None = None
    portions: int | None = 1
    temps_preparation: int | None = None

class RecipeRead(RecipeCreate):
    id: int
    created_at: datetime_type | None = None
    updated_at: datetime_type | None = None
    valide: bool = True
    created_by: int = 0
    created_by_nom: str | None = None
    ingredients: list[RecipeIngredientRead] = []

    model_config = {"from_attributes": True}


# --- ActivityType ---

class ActivityTypeCreate(BaseModel):
    nom: str
    description: str | None = None
    met_value: float | None = None
    garmin_type_key: str | None = None

    @field_validator("garmin_type_key")
    @classmethod
    def _normalize_key(cls, v: str | None) -> str | None:
        v = (v or "").strip().lower()
        return v or None

class ActivityTypeRead(ActivityTypeCreate):
    id: int
    model_config = {"from_attributes": True}


# --- Activity ---

class ActivityCreate(BaseModel):
    date: date_type
    activity_type_id: int | None = None
    source: str = "manual"
    garmin_activity_id: str | None = None
    duree_min: int | None = None
    calories: float | None = None
    distance_km: float | None = None
    freq_cardiaque_moy: int | None = None
    notes: str | None = None

class ActivityRead(ActivityCreate):
    id: int
    user_id: int
    created_at: datetime_type | None = None
    activity_type: ActivityTypeRead | None = None
    denivele_pos_m: float | None = None
    trace_gps: bool | None = None
    model_config = {"from_attributes": True}


class ActivityFeedItem(ActivityRead):
    """Une ligne de l'onglet Activité."""
    heure: str | None = None
    lieu: str | None = None
    duree_s: int | None = None
    allure_s_km: int | None = None
    allure_s_100m: int | None = None
    vitesse_moy_kmh: float | None = None
    apercu: list[list[float]] | None = None


class ActivityFeed(BaseModel):
    total: int
    activites: list[ActivityFeedItem]


class ActivityCuts(BaseModel):
    """Portions retirées : premier et dernier point, dans l'activité entière. Vide : tout remettre."""
    coupes: list[tuple[int, int]] = Field(max_length=20)


class TrackBatch(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=50)


class SegmentName(BaseModel):
    nom: str = Field(min_length=1, max_length=80)

    @field_validator("nom")
    @classmethod
    def _strip_nom(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Donne un nom")
        return v.strip()


class SegmentCreate(SegmentName):
    de: int = Field(ge=0)   # premier et dernier point, parmi ceux affichés (sans les portions retirées)
    a: int = Field(ge=0)


# --- DailyStat ---

class DailyStatRead(BaseModel):
    id: int
    user_id: int
    date: date_type
    sommeil_total_h: float | None = None
    sommeil_profond_h: float | None = None
    sommeil_leger_h: float | None = None
    sommeil_rem_h: float | None = None
    sommeil_eveil_h: float | None = None
    sommeil_score: int | None = None
    heure_coucher: str | None = None
    heure_reveil: str | None = None
    bpm_repos: int | None = None
    bpm_moy: int | None = None
    bpm_min: int | None = None
    bpm_max: int | None = None
    stress_moy: int | None = None
    stress_max: int | None = None
    body_battery_max: int | None = None
    body_battery_min: int | None = None
    steps: int | None = None
    steps_goal: int | None = None
    etages: int | None = None
    respiration_moy: float | None = None
    spo2_moy: int | None = None
    hrv_moy: int | None = None
    model_config = {"from_attributes": True}


# --- GarminCredentials ---

class GarminCredentials(BaseModel):
    email: str | None = None
    password: str | None = None
    mfa_code: str | None = None


class GarminTokens(BaseModel):
    tokens: str


# --- User ---

class UserCreate(BaseModel):
    nom: str
    email: str
    password: str
    calories_cible: float | None = None
    proteines_cible: float | None = None
    glucides_cible: float | None = None
    lipides_cible: float | None = None

PROFIL_COACHING_MAX = 4000
NUTRIMENTS_SUIVIS_MAX = 8


class NutrimentSuivi(BaseModel):
    nutriment_id: int
    cible: float | None = None
    # « min » : valeur à atteindre (fer, fibres…) ; « max » : à ne pas dépasser (sel, sucres…)
    sens: str = "min"

    @field_validator("cible")
    @classmethod
    def _check_cible(cls, v: float | None) -> float | None:
        return round(v, 3) if v is not None and v > 0 else None

    @field_validator("sens")
    @classmethod
    def _check_sens(cls, v: str) -> str:
        if v not in ("min", "max"):
            raise ValueError("Sens inconnu (min ou max)")
        return v
PLAN_OBJECTIFS_MAX = 20000
REGIMES_ALIMENTAIRES = ("omnivore", "flexitarien", "pescetarien", "vegetarien", "vegan")


class UserUpdate(BaseModel):
    nom: str | None = None
    calories_cible: float | None = None
    proteines_cible: float | None = None
    glucides_cible: float | None = None
    lipides_cible: float | None = None
    # Envoyé à null pour revenir à un objectif fixe en grammes
    proteines_g_kg: float | None = None
    sport_kcal_pct: int | None = Field(default=None, ge=0, le=100)
    sport_kcal_inclus: int | None = Field(default=None, ge=0, le=3000)
    # Envoyés à null (ou vides) pour effacer
    date_naissance: date_type | None = None
    profil_coaching: str | None = None
    plan_objectifs: str | None = None
    regime_alimentaire: str | None = None
    nutrition_active: bool | None = None
    habitudes_active: bool | None = None
    activites_active: bool | None = None
    createur_recette_active: bool | None = None
    ingredients_perso_seulement: bool | None = None
    # Envoyé à null pour revenir à « pas renseigné » (tous les exercices)
    materiel: list[str] | None = None
    nutriments_suivis: list[NutrimentSuivi] | None = None

    @field_validator("nutriments_suivis")
    @classmethod
    def _check_suivis(cls, v: list[NutrimentSuivi] | None) -> list[NutrimentSuivi] | None:
        if v is None:
            return None
        ids = [n.nutriment_id for n in v]
        if len(ids) != len(set(ids)):
            raise ValueError("Un nutriment n'est suivi qu'une fois")
        if len(v) > NUTRIMENTS_SUIVIS_MAX:
            raise ValueError(f"{NUTRIMENTS_SUIVIS_MAX} nutriments suivis au maximum")
        return v

    @field_validator("materiel")
    @classmethod
    def _check_materiel(cls, v: list[str] | None) -> list[str] | None:
        from app.garmin_workouts import EQUIPMENT
        if v is None:
            return None
        unknown = [m for m in v if m not in EQUIPMENT]
        if unknown:
            raise ValueError(f"Matériel inconnu : {', '.join(unknown)}")
        return sorted(set(v))

    @field_validator("regime_alimentaire")
    @classmethod
    def _check_regime(cls, v: str | None) -> str | None:
        if v is not None and v not in REGIMES_ALIMENTAIRES:
            raise ValueError("Régime alimentaire inconnu")
        return v

    @field_validator("date_naissance")
    @classmethod
    def _check_naissance(cls, v: date_type | None) -> date_type | None:
        if v is not None and not (date_type(1900, 1, 1) <= v <= date_type.today()):
            raise ValueError("Date de naissance invalide")
        return v

    @field_validator("plan_objectifs")
    @classmethod
    def _check_plan(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        if len(v) > PLAN_OBJECTIFS_MAX:
            raise ValueError(f"Plan trop long ({PLAN_OBJECTIFS_MAX} caractères maximum)")
        return v or None

    @field_validator("profil_coaching")
    @classmethod
    def _check_coaching(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        if len(v) > PROFIL_COACHING_MAX:
            raise ValueError(f"Texte trop long ({PROFIL_COACHING_MAX} caractères maximum)")
        return v or None

    @field_validator("proteines_g_kg")
    @classmethod
    def _check_g_kg(cls, v: float | None) -> float | None:
        if v is None or v <= 0:
            return None
        if v > 4:
            raise ValueError("Objectif protéines trop élevé (4 g/kg maximum)")
        return round(v, 2)

class UserRead(BaseModel):
    id: int
    nom: str
    email: str
    calories_cible: float | None = None
    proteines_cible: float | None = None
    glucides_cible: float | None = None
    lipides_cible: float | None = None
    proteines_g_kg: float | None = None
    sport_kcal_pct: int | None = None
    sport_kcal_inclus: int | None = None
    date_naissance: date_type | None = None
    profil_coaching: str | None = None
    plan_objectifs: str | None = None
    plan_genere_at: datetime_type | None = None
    regime_alimentaire: str = "vegetarien"
    nutrition_active: bool = True
    habitudes_active: bool = False
    activites_active: bool = False
    createur_recette_active: bool = False
    ingredients_perso_seulement: bool = False
    nutriments_suivis: list[NutrimentSuivi] = []
    materiel: list[str] | None = None
    zones_fc: dict | None = None
    garmin_connected: bool = False
    garmin_auto_sync: bool = True
    garmin_last_sync_at: datetime_type | None = None
    garmin_last_sync_auto: bool | None = None
    garmin_last_sync_activities: int | None = None
    garmin_last_sync_days: int | None = None
    is_admin: bool = False
    coach_autorise: bool = False
    coach_access: bool = False
    coach_bilans_bonus: int = 0   # bilans Claude en plus du « un par semaine »

    model_config = {"from_attributes": True}

class GarminAutoSettings(BaseModel):
    enabled: bool

class UserWithToken(UserRead):
    access_token: str
    token_type: str = "bearer"

class UserLogin(BaseModel):
    email: str
    password: str

class ChangePassword(BaseModel):
    old_password: str
    new_password: str

class BackupRequest(BaseModel):
    mot_de_passe_compte: str = Field(default="", max_length=200)
    mot_de_passe_fichier: str = Field(max_length=200)

class PasswordCodeRequest(BaseModel):
    email: str = Field(max_length=255)

class PasswordReset(BaseModel):
    email: str = Field(max_length=255)
    code: str = Field(max_length=20)
    new_password: str


# --- Plat préparé ---

class PreparationIngredientIn(BaseModel):
    ingredient_id: int
    quantite: float  # g / ml

class PreparationIngredientRead(PreparationIngredientIn):
    model_config = {"from_attributes": True}

class PreparationRead(BaseModel):
    id: int
    recipe_id: int
    portions: float
    date: date_type | None = None
    adaptee: bool = False
    ingredients: list[PreparationIngredientRead] = []

    model_config = {"from_attributes": True}


# --- MealLog ---

class MealLogCreate(BaseModel):
    date: date_type
    moment: str
    recipe_id: int | None = None
    ingredient_id: int | None = None
    quantite: float | None = None
    type_mesure: str = "poids"
    notes: str | None = None
    # Recette : le plat du frigo dont on prend une part (sinon celui de cette recette qui périme le plus tôt)
    fridge_item_id: int | None = None

class MealLogRead(BaseModel):
    id: int
    user_id: int
    created_at: datetime_type | None = None
    date: date_type
    moment: str
    recipe_id: int | None = None
    ingredient_id: int | None = None
    quantite: float | None = None
    type_mesure: str = "poids"
    notes: str | None = None
    preparation_id: int | None = None
    preparation: PreparationRead | None = None
    pris_au_frigo: float = 0
    fridge_updates: list[str] = []

    model_config = {"from_attributes": True}


# --- Frigo ---

class FridgeItemCreate(BaseModel):
    ingredient_id: int | None = None
    recipe_id: int | None = None
    quantite: float
    date_achat: date_type | None = None
    date_peremption: date_type | None = None
    deduire_ingredients: bool = False
    # Plat cuisiné : ingrédients réellement utilisés pour toute la préparation (g / ml).
    # Absent : la recette d'origine, à l'échelle du nombre de portions
    ingredients: list[PreparationIngredientIn] | None = None

class FridgeItemUpdate(BaseModel):
    quantite: float | None = None
    date_achat: date_type | None = None
    date_peremption: date_type | None = None

class FridgeItemRead(BaseModel):
    id: int
    user_id: int
    created_at: datetime_type | None = None
    updated_at: datetime_type | None = None
    ingredient_id: int | None = None
    recipe_id: int | None = None
    quantite: float
    date_achat: date_type | None = None
    date_peremption: date_type | None = None
    created_at: datetime_type | None = None
    preparation: PreparationRead | None = None

    model_config = {"from_attributes": True}

class FridgeHistoryRead(BaseModel):
    id: int
    ingredient_id: int | None = None
    recipe_id: int | None = None
    quantite: float
    action: str
    meal_log_id: int | None = None
    date_achat: date_type | None = None
    date_peremption: date_type | None = None
    notes: str | None = None
    created_at: datetime_type | None = None

    model_config = {"from_attributes": True}


# --- Ticket de caisse ---

class ReceiptText(BaseModel):
    texte: str | None = Field(default=None, max_length=60000)
    pdf_base64: str | None = Field(default=None, max_length=4_300_000)   # 3 Mo une fois décodé

class ReceiptLine(BaseModel):
    libelle: str
    reference: str | None = None          # référence chez le marchand (La Fourche)
    nombre: int
    poids_g: float | None = None
    total: float
    prix: float
    prix_unite: str                       # article, kg
    tva: float | None = None
    taille: float | None = None           # « 2X90G » dans le nom
    taille_unite: str | None = None
    statut: str                           # associe, ignore, inconnu
    ingredient_id: int | None = None
    quantite_apprise: float | None = None
    prix_precedent: float | None = None   # dernier prix connu, dans la même unité
    suggestions: list[int] = []

class ReceiptAnalysis(BaseModel):
    enseigne: str | None = None
    date: date_type | None = None
    total: float | None = None
    somme: float
    remises: float = 0
    nb_articles: int | None = None
    nb_lus: int
    complet: bool | None = None
    non_lus: list[str] = []               # références vues sur la facture, mais dont la ligne n'a pas pu être lue
    empreinte: str
    deja_ajoute_le: datetime_type | None = None
    deja_budget: bool = False             # déjà ajouté, mais seulement dans le budget
    articles: list[ReceiptLine]

class ReceiptImportLine(BaseModel):
    libelle: str = Field(min_length=1, max_length=120)
    reference: str | None = Field(default=None, max_length=40)
    action: Literal["ajouter", "ignorer", "passer"]
    ingredient_id: int | None = None
    quantite: float | None = Field(default=None, gt=0, le=1_000_000, allow_inf_nan=False)          # total, g / ml
    quantite_article: float | None = Field(default=None, gt=0, le=1_000_000, allow_inf_nan=False)  # à retenir pour ce nom
    prix: float | None = Field(default=None, ge=0, le=100_000, allow_inf_nan=False)
    prix_unite: Literal["article", "kg"] = "article"
    date_peremption: date_type | None = None
    # Pour relire le ticket plus tard
    nombre: float | None = Field(default=None, ge=0, le=10_000, allow_inf_nan=False)
    poids_g: float | None = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)
    total: float | None = Field(default=None, ge=0, le=100_000, allow_inf_nan=False)

class ReceiptImport(BaseModel):
    enseigne: str = Field(default="", max_length=60)
    date: date_type
    total: float | None = None
    empreinte: str = Field(min_length=64, max_length=64)
    frigo: bool = True                    # sinon : ancien ticket, seulement pour les dépenses et les prix
    forcer: bool = False                  # ticket déjà ajouté : l'ajouter quand même
    articles: list[ReceiptImportLine] = Field(max_length=200)

class ReceiptSummary(BaseModel):
    """Ticket déjà ajouté, dans la liste des anciens tickets."""
    id: int
    created_at: datetime_type | None = None
    enseigne: str | None = None
    date: date_type | None = None
    total: float | None = None
    budget_seul: bool = False             # rien n'est allé au frigo

    model_config = {"from_attributes": True}

class ReceiptItemRead(BaseModel):
    libelle: str
    reference: str | None = None
    nombre: float | None = None
    poids_g: float | None = None
    prix: float | None = None
    prix_unite: str | None = None
    total: float | None = None
    action: str                           # ajouter, ignorer, passer
    ingredient_id: int | None = None
    quantite: float | None = None         # mise au frigo, ou seulement achetée (g / ml)

    model_config = {"from_attributes": True}

class ReceiptRead(ReceiptSummary):
    articles: list[ReceiptItemRead]
    partiel: bool = False                 # ajouté avant que le détail soit gardé : retrouvé d'après le frigo, sans les prix

class ReceiptDraftLineIn(BaseModel):
    position: int = Field(ge=0)
    action: Literal["associer", "ajouter", "ignorer", "passer"]
    ingredient_id: int | None = None
    nombre: float | None = Field(default=None, ge=0, le=10_000, allow_inf_nan=False)
    quantite_article: float | None = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)
    date_peremption: date_type | None = None

    model_config = {"from_attributes": True}

class ReceiptDraftUpdate(BaseModel):
    enseigne: str | None = Field(default=None, max_length=60)
    date: date_type | None = None
    budget_seul: bool | None = None
    lignes: list[ReceiptDraftLineIn] = Field(default=[], max_length=200)   # seulement celles qui changent

class ReceiptDraftRead(BaseModel):
    id: int
    created_at: datetime_type
    enseigne: str
    date: date_type
    budget_seul: bool                     # choisi, sinon d'après la date du ticket
    analyse: ReceiptAnalysis
    lignes: list[ReceiptDraftLineIn]

class PriceRead(BaseModel):
    date: date_type
    prix: float
    prix_unite: str

    model_config = {"from_attributes": True}

class ReceiptProductRead(BaseModel):
    id: int
    enseigne: str
    libelle: str
    reference: str | None = None
    ingredient_id: int | None = None
    ignore: bool
    quantite: float | None = None
    prix: float | None = None
    prix_unite: str | None = None
    prix_date: date_type | None = None
    historique: list[PriceRead] = []

    model_config = {"from_attributes": True}


# --- Liste de courses ---

class ShoppingLine(BaseModel):
    """Un aliment du catalogue, ou un texte libre."""
    ingredient_id: int | None = None
    libelle: str | None = Field(default=None, max_length=120)
    quantite: float | None = Field(default=None, gt=0, le=1_000_000, allow_inf_nan=False)   # g / ml ; vide = comme d'habitude

class ShoppingAdd(BaseModel):
    articles: list[ShoppingLine] = Field(min_length=1, max_length=60)

class ShoppingRecipe(BaseModel):
    recipe_id: int
    portions: float = Field(gt=0, le=100, allow_inf_nan=False)

class ShoppingUpdate(BaseModel):
    coche: bool | None = None
    quantite: float | None = Field(default=None, gt=0, le=1_000_000, allow_inf_nan=False)

class ShoppingDone(BaseModel):
    au_frigo: bool = True                 # sinon : seulement vider ce qui est coché


# --- Matériel ---

class GearIn(BaseModel):
    nom: str = Field(min_length=1, max_length=80)
    genre: Literal["chaussures", "velo", "piece", "autre"]
    parent_id: int | None = None                                   # pièce : son vélo
    sports: list[int] = Field(default=[], max_length=60)           # types d'activité où il sert d'office
    debut: date_type
    fin: date_type | None = None                                   # rangé
    km_depart: float = Field(default=0, ge=0, le=500_000, allow_inf_nan=False)
    limite_km: float | None = Field(default=None, gt=0, le=500_000, allow_inf_nan=False)

    @field_validator("nom")
    @classmethod
    def _strip_nom(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Donne un nom")
        return v.strip()

class GearChoice(BaseModel):
    gear_id: int
    utilise: bool


# --- Tâches ---

RECURRENCES = ("daily", "weekly", "monthly")


class TaskBase(BaseModel):
    titre: str
    notes: str | None = None
    date: date_type
    heure: str | None = None
    recurrence: str | None = None
    recurrence_fin: date_type | None = None
    important: bool = False
    activity_type_id: int | None = None

    @field_validator("titre")
    @classmethod
    def _check_titre(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Le titre est obligatoire")
        return v[:200]

    @field_validator("heure")
    @classmethod
    def _check_heure(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        if not v:
            return None
        hh, _, mm = v.partition(":")
        if not (hh.isdigit() and mm.isdigit() and 0 <= int(hh) < 24 and 0 <= int(mm) < 60):
            raise ValueError("Heure invalide (format HH:MM)")
        return f"{int(hh):02d}:{int(mm):02d}"

    @field_validator("recurrence")
    @classmethod
    def _check_recurrence(cls, v: str | None) -> str | None:
        v = (v or "").strip().lower()
        return v if v in RECURRENCES else None

    @model_validator(mode="after")
    def _check_fin(self):
        if self.recurrence is None or (self.recurrence_fin and self.recurrence_fin < self.date):
            self.recurrence_fin = None
        return self


class TaskCreate(TaskBase):
    # Séance détaillée (créateur de séances) : envoyées seulement pour la changer ; absentes, elle est gardée.
    # Course : étapes ; renforcement : exercices ; les deux vides : plus de séance détaillée
    etapes: list | None = Field(default=None, max_length=40)
    exercices: list | None = Field(default=None, max_length=30)


class TaskRead(TaskBase):
    id: int
    created_at: datetime_type | None = None
    updated_at: datetime_type | None = None
    par_coach: bool = False
    # Séance déjà envoyée à Garmin et modifiée : a_jour, retiree, plus_tard (à la prochaine synchro) ; vide : rien à y changer
    montre: Literal["a_jour", "retiree", "plus_tard"] | None = None
    model_config = {"from_attributes": True}


class TaskOccurrence(BaseModel):
    """Une tâche à une date donnée : les tâches récurrentes ont une occurrence par jour concerné."""
    task_id: int
    date: date_type
    titre: str
    notes: str | None = None
    heure: str | None = None
    recurrence: str | None = None
    recurrence_fin: date_type | None = None
    serie_debut: date_type
    important: bool = False
    activity_type_id: int | None = None
    activity_type_nom: str | None = None
    par_coach: bool = False
    seance: list | None = None
    exercices: list | None = None
    garmin_envoye: bool = False
    # Validée par une activité du bon type ce jour-là (sans coche manuelle)
    auto: bool = False
    activity_id: int | None = None
    statut: Literal["fait", "pas_fait"] | None = None
    fait: bool
    done_at: datetime_type | None = None


class TaskDone(BaseModel):
    """statut : "fait", "pas_fait", ou null pour remettre « à faire ». `fait` (booléen) reste accepté."""
    date: date_type
    statut: Literal["fait", "pas_fait"] | None = "fait"

    @model_validator(mode="before")
    @classmethod
    def _from_fait(cls, data):
        if isinstance(data, dict) and "statut" not in data and "fait" in data:
            return {**data, "statut": "fait" if data["fait"] else None}
        return data


# --- Notifications ---

class PushKeys(BaseModel):
    p256dh: str
    auth: str


class PushSubscriptionIn(BaseModel):
    endpoint: str
    keys: PushKeys


# --- Corps & forme ---

class BodyCompositionCreate(BaseModel):
    """Pesée saisie à la main (sans balance connectée)."""
    date: date_type
    poids_kg: float
    masse_grasse_pct: float | None = None
    masse_musculaire_kg: float | None = None

    @field_validator("poids_kg")
    @classmethod
    def _check_poids(cls, v: float) -> float:
        if not 20 <= v <= 400:
            raise ValueError("Poids invalide")
        return round(v, 2)

    @field_validator("masse_grasse_pct")
    @classmethod
    def _check_mg(cls, v: float | None) -> float | None:
        if v is not None and not 1 <= v <= 75:
            raise ValueError("Masse grasse invalide")
        return v


class BodyCompositionUpdate(BaseModel):
    """Correction d'une pesée : poids et masse grasse."""
    poids_kg: float
    masse_grasse_pct: float | None = None

    _check_poids = field_validator("poids_kg")(BodyCompositionCreate._check_poids.__func__)
    _check_mg = field_validator("masse_grasse_pct")(BodyCompositionCreate._check_mg.__func__)


class BodyCompositionRead(BaseModel):
    id: int
    created_at: datetime_type | None = None
    updated_at: datetime_type | None = None
    date: date_type
    mesure_at: datetime_type | None = None
    poids_kg: float
    imc: float | None = None
    masse_grasse_pct: float | None = None
    masse_musculaire_kg: float | None = None
    masse_osseuse_kg: float | None = None
    eau_pct: float | None = None
    graisse_viscerale: float | None = None
    age_metabolique: int | None = None
    source: str
    modifie: bool = False

    model_config = {"from_attributes": True}


class FitnessMetricRead(BaseModel):
    date: date_type
    readiness_score: int | None = None
    readiness_niveau: str | None = None
    readiness_conseil: str | None = None
    statut_entrainement: str | None = None
    charge_aigue: int | None = None
    charge_chronique: int | None = None
    vo2max: float | None = None
    vo2max_velo: float | None = None
    prediction_5k_s: int | None = None
    prediction_10k_s: int | None = None
    prediction_semi_s: int | None = None
    prediction_marathon_s: int | None = None
    endurance_score: int | None = None
    hill_score: int | None = None
    age_forme: float | None = None
    synced_at: datetime_type | None = None

    model_config = {"from_attributes": True}


class CoachManualIn(BaseModel):
    """Réponse d'une autre IA, collée telle quelle (le JSON du bilan, avec ou sans texte autour)."""
    texte: str = Field(min_length=2, max_length=200_000)


class CoachReportRead(BaseModel):
    id: int
    created_at: datetime_type
    texte: str
    model: str | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    donnees: dict | None = None
    activites_ajoutees_at: datetime_type | None = None
    semaine_cible: date_type | None = None

    @field_validator("donnees", mode="before")
    @classmethod
    def _parse_donnees(cls, v):
        if isinstance(v, str):
            try:
                return json.loads(v)
            except ValueError:
                return None
        return v

    model_config = {"from_attributes": True}


class CoachActivitiesAdd(BaseModel):
    """Index des activités du bilan à ajouter à l'agenda (toutes si absent)."""
    indexes: list[int] | None = None


# --- Administration des comptes ---

class AdminUserRead(BaseModel):
    id: int
    nom: str
    email: str
    created_at: datetime_type | None = None   # inscription (vide pour les comptes les plus anciens)
    is_admin: bool = False
    coach_autorise: bool = False
    coach_access: bool = False
    coach_bilans_bonus: int = 0   # bilans Claude en plus du « un par semaine »
    garmin_connected: bool = False
    garmin_last_sync_at: datetime_type | None = None
    bilans_coach: int = 0
    dernier_bilan_at: datetime_type | None = None
    plan_genere_at: datetime_type | None = None
    a_un_plan: bool = False

    model_config = {"from_attributes": True}

class AdminUserUpdate(BaseModel):
    coach_autorise: bool | None = None
    # true : le plan peut être généré une nouvelle fois (le texte actuel reste jusqu'à la nouvelle génération)
    plan_regenerable: bool | None = None
    # true : un bilan du coach (Claude) de plus, même si celui de la semaine est déjà fait
    bilan_supplementaire: bool | None = None


# --- Habitudes ---

def _habit_days(v):
    """Jours prévus : liste (ou texte « 024 ») de 0 = lundi à 6 = dimanche, triés, sans doublon."""
    if v is None:
        return v
    if isinstance(v, str):
        v = [c for c in v if c.isdigit()]
    days = sorted({int(d) for d in v if 0 <= int(d) <= 6})
    return days


def _habit_name(v):
    if v is None:
        return v
    v = v.strip()
    if not v:
        raise ValueError("Donne un nom à l'habitude")
    return v


def _habit_emoji(v):
    return (v or "").strip() or None


def _habit_goal(v):
    """Objectif par semaine : 1 à 7 fois, ou vide (jours précis)."""
    if v is not None and not 1 <= v <= 7:
        raise ValueError("Objectif : de 1 à 7 fois par semaine")
    return v


def _habit_time(v):
    """Heure du rappel « HH:MM », ou vide (pas de rappel)."""
    v = (v or "").strip()
    if not v:
        return None
    try:
        hh, mm = (int(x) for x in v.split(":"))
    except ValueError:
        raise ValueError("Heure du rappel au format HH:MM")
    if not (0 <= hh <= 23 and 0 <= mm <= 59):
        raise ValueError("Heure du rappel au format HH:MM")
    return f"{hh:02d}:{mm:02d}"


class HabitCreate(BaseModel):
    nom: str = Field(min_length=1, max_length=80)
    emoji: str | None = Field(default=None, max_length=16)
    jours: list[int] = Field(default_factory=lambda: list(range(7)))
    objectif_semaine: int | None = None   # « 3 fois par semaine » : les jours ne comptent plus
    rappel_heure: str | None = None

    _nom = field_validator("nom")(_habit_name)
    _emoji = field_validator("emoji")(_habit_emoji)
    _goal = field_validator("objectif_semaine")(_habit_goal)
    _time = field_validator("rappel_heure")(_habit_time)

    @field_validator("jours")
    @classmethod
    def _jours(cls, v):
        days = _habit_days(v)
        if not days:
            raise ValueError("Choisis au moins un jour")
        return days


class HabitUpdate(BaseModel):
    nom: str | None = Field(default=None, max_length=80)
    emoji: str | None = Field(default=None, max_length=16)   # null : enlever l'emoji
    jours: list[int] | None = None
    active: bool | None = None
    objectif_semaine: int | None = None   # null : revenir aux jours précis
    rappel_heure: str | None = None       # null : plus de rappel

    _nom = field_validator("nom")(_habit_name)
    _emoji = field_validator("emoji")(_habit_emoji)
    _goal = field_validator("objectif_semaine")(_habit_goal)
    _time = field_validator("rappel_heure")(_habit_time)

    @field_validator("jours")
    @classmethod
    def _jours(cls, v):
        days = _habit_days(v)
        if days is not None and not days:
            raise ValueError("Choisis au moins un jour")
        return days


class HabitRead(BaseModel):
    id: int
    nom: str
    emoji: str | None = None
    jours: list[int]
    active: bool = True
    objectif_semaine: int | None = None
    rappel_heure: str | None = None
    created_at: datetime_type | None = None
    updated_at: datetime_type | None = None

    _jours = field_validator("jours", mode="before")(_habit_days)
    model_config = {"from_attributes": True}


class HabitLogCreate(BaseModel):
    habit_id: int
    date: date_type


class HabitLogRead(BaseModel):
    id: int
    habit_id: int
    date: date_type
    done_at: datetime_type | None = None

    model_config = {"from_attributes": True}


# --- Créateur de recettes ---

class CreatorIngredient(BaseModel):
    """Ingrédient du brouillon : du catalogue (ingredient_id) ou nouveau (nom, unité, valeurs proposées par l'IA)."""
    ingredient_id: int | None = None
    nom: str | None = Field(default=None, max_length=120)
    quantite: float | None = None
    type_mesure: str = "poids"   # poids (g / ml) ou unite
    unite: str | None = None     # nouveau : g ou ml
    par_defaut: bool = True      # faux : ingrédient au choix (option)
    nutrition: dict | None = None

    @field_validator("type_mesure")
    @classmethod
    def _mesure(cls, v):
        return "unite" if v == "unite" else "poids"


class CreatorDraft(BaseModel):
    """Brouillon : tout est facultatif."""
    nom: str | None = Field(default=None, max_length=120)
    types: list[str] = Field(default_factory=list, max_length=10)
    description: str | None = Field(default=None, max_length=8000)
    portions: int | None = Field(default=None, ge=1, le=50)
    temps_preparation: int | None = Field(default=None, ge=0, le=1440)
    ingredients: list[CreatorIngredient] = Field(default_factory=list, max_length=60)
    consignes: str | None = Field(default=None, max_length=2000)
    utiliser_frigo: bool = False


class CreatorSave(BaseModel):
    nom: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=8000)
    categorie: str | None = Field(default=None, max_length=120)
    portions: int = Field(default=1, ge=1, le=50)
    temps_preparation: int | None = Field(default=None, ge=0, le=1440)
    ingredients: list[CreatorIngredient] = Field(default_factory=list, max_length=60)

    _nom = field_validator("nom")(_habit_name)


# --- Habitudes journalières (rappels à heures fixes, activées pour la journée) ---


class RoutineReminderIn(BaseModel):
    heure: str
    message: str = Field(min_length=1, max_length=200)

    @field_validator("heure")
    @classmethod
    def _heure(cls, v):
        v = _habit_time(v)
        if not v:
            raise ValueError("Heure du rappel au format HH:MM")
        return v

    @field_validator("message")
    @classmethod
    def _message(cls, v):
        v = v.strip()
        if not v:
            raise ValueError("Écris le message du rappel")
        return v


class RoutineCreate(BaseModel):
    nom: str = Field(min_length=1, max_length=80)
    rappels: list[RoutineReminderIn] = Field(default_factory=list, max_length=48)

    _nom = field_validator("nom")(_habit_name)


class RoutineUpdate(BaseModel):
    nom: str | None = Field(default=None, max_length=80)
    rappels: list[RoutineReminderIn] | None = Field(default=None, max_length=48)

    _nom = field_validator("nom")(_habit_name)


class RoutineToday(BaseModel):
    """Activer (ou arrêter) les rappels pour aujourd'hui."""
    active: bool


class RoutineReminderRead(BaseModel):
    id: int
    heure: str
    message: str

    model_config = {"from_attributes": True}


class RoutineRead(BaseModel):
    id: int
    nom: str
    rappels: list[RoutineReminderRead] = []
    active_le: date_type | None = None   # activée ce jour-là (aujourd'hui = rappels en route)
    created_at: datetime_type | None = None

    model_config = {"from_attributes": True}


# --- Créateur de séances ---

class WorkoutDraft(BaseModel):
    """Ce que la personne veut (texte libre) et l'état du formulaire de tâche : sport, date, séance déjà prévue."""
    demande: str = Field(min_length=1, max_length=3000)
    activity_type_id: int | None = None
    date: date_type | None = None
    heure: str | None = Field(default=None, max_length=5)
    titre: str | None = Field(default=None, max_length=200)
    notes: str | None = Field(default=None, max_length=4000)
    task_id: int | None = None          # tâche modifiée : pas comptée dans les séances « autour »
    etapes: list | None = Field(default=None, max_length=40)
    exercices: list | None = Field(default=None, max_length=30)

    @field_validator("demande")
    @classmethod
    def _demande(cls, v):
        v = v.strip()
        if not v:
            raise ValueError("Décris la séance que tu veux")
        return v
