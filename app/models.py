import json
import os
from datetime import datetime
from sqlalchemy import false, true, Boolean, Column, Index, Integer, String, Float, ForeignKey, Date, DateTime, Table, Text, UniqueConstraint, text
from sqlalchemy.orm import deferred, relationship
from app.database import Base


class Ingredient(Base):
    __tablename__ = "ingredients"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne (vide pour les plus anciennes)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)   # dernière modification
    nom = Column(String, nullable=False, unique=True)
    # Visible par tout le monde une fois validé ; sinon seulement par la personne qui l'a créé
    valide = Column(Boolean, nullable=False, default=True, server_default=true())
    description = Column(String, nullable=True)
    categorie = Column(String, nullable=True)
    calories = Column(Float, nullable=True)
    proteines = Column(Float, nullable=True)
    glucides = Column(Float, nullable=True)
    lipides = Column(Float, nullable=True)
    unite = Column(String, default="g")
    quantite_defaut = Column(Float, nullable=True)
    # Poids (g) ou volume (ml) total à l'achat : un tofu vendu 2 × 90 g -> 180 (le frigo propose « 1 paquet »)
    poids_paquet = Column(Float, nullable=True)
    duree_conservation = Column(Integer, nullable=True, default=7, server_default="7")
    nutriscore = Column(String(1), nullable=True)   # a à e
    greenscore = Column(String(6), nullable=True)   # a-plus, a à f (impact environnemental)
    nova = Column(Integer, nullable=True)           # 1 (brut) à 4 (ultra-transformé)
    regime = Column(String(20), nullable=True)      # vegan, vegetarien, non_vegetarien, incertain
    image_url = Column(String, nullable=True)       # vignette (lien OpenFoodFacts, non copiée chez nous)
    composition = Column(Text, nullable=True)       # liste des ingrédients d'un produit transformé
    # Qui l'a ajouté au catalogue : id de l'utilisateur, 0 = inconnu (avant ce suivi, script, clé API)
    created_by = Column(Integer, nullable=False, default=0, server_default="0")

    recettes = relationship("RecipeIngredient", back_populates="ingredient")
    nutriments = relationship("IngredientNutriment", back_populates="ingredient", cascade="all, delete-orphan")
    sources = relationship("IngredientSource", back_populates="ingredient", cascade="all, delete-orphan")
    # Pas de clé étrangère (0 n'est pas un utilisateur, et un compte supprimé ne doit pas effacer ses ingrédients)
    creator = relationship("User", primaryjoin="foreign(Ingredient.created_by) == User.id", viewonly=True, lazy="joined")

    @property
    def created_by_nom(self) -> str | None:
        return self.creator.nom if self.creator else None


class Nutriment(Base):
    __tablename__ = "nutriments"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne (vide pour les plus anciennes)
    nom = Column(String, nullable=False, unique=True)
    unite = Column(String, nullable=False, default="g")

    ingredients = relationship("IngredientNutriment", back_populates="nutriment")


class IngredientNutriment(Base):
    __tablename__ = "ingredient_nutriments"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne (vide pour les plus anciennes)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id"), nullable=False)
    nutriment_id = Column(Integer, ForeignKey("nutriments.id"), nullable=False)
    valeur = Column(Float, nullable=False)
    notes = Column(String, nullable=True)

    ingredient = relationship("Ingredient", back_populates="nutriments")
    nutriment = relationship("Nutriment", back_populates="ingredients")


class Recipe(Base):
    __tablename__ = "recipes"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne (vide pour les plus anciennes)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)   # dernière modification
    nom = Column(String, nullable=False, unique=True)
    # Visible par tout le monde une fois validé ; sinon seulement par la personne qui l'a créé
    valide = Column(Boolean, nullable=False, default=True, server_default=true())
    description = Column(String, nullable=True)
    categorie = Column(String, nullable=True)
    portions = Column(Integer, nullable=True, default=1)
    temps_preparation = Column(Integer, nullable=True)
    # Qui l'a ajoutée au catalogue : id de l'utilisateur, 0 = inconnu (avant ce suivi, script, clé API)
    created_by = Column(Integer, nullable=False, default=0, server_default="0")

    ingredients = relationship("RecipeIngredient", back_populates="recette")
    # Pas de clé étrangère, comme pour les ingrédients
    creator = relationship("User", primaryjoin="foreign(Recipe.created_by) == User.id", viewonly=True, lazy="joined")

    @property
    def created_by_nom(self) -> str | None:
        return self.creator.nom if self.creator else None


class RecipeIngredient(Base):
    __tablename__ = "recipe_ingredients"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne (vide pour les plus anciennes)
    recipe_id = Column(Integer, ForeignKey("recipes.id"), nullable=False)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id"), nullable=False)
    quantite = Column(Float, nullable=False)
    type_mesure = Column(String, nullable=False, default="poids")
    # Coché par défaut quand on prépare la recette ; sinon c'est une option (ex. seitan ou steak végétal)
    par_defaut = Column(Boolean, nullable=False, default=True, server_default=true())

    recette = relationship("Recipe", back_populates="ingredients")
    ingredient = relationship("Ingredient", back_populates="recettes")


class ActivityType(Base):
    __tablename__ = "activity_types"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne (vide pour les plus anciennes)
    nom = Column(String, nullable=False, unique=True)
    description = Column(String, nullable=True)
    met_value = Column(Float, nullable=True)
    # Clé Garmin ("running", "cycling"…) pour rattacher automatiquement les activités synchronisées
    garmin_type_key = Column(String(80), nullable=True, unique=True)

    activities = relationship("Activity", back_populates="activity_type")


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne (vide pour les plus anciennes)
    nom = Column(String, nullable=False)
    email = Column(String, nullable=False, unique=True)
    password_hash = Column(String, nullable=False)
    calories_cible = Column(Float, nullable=True)
    proteines_cible = Column(Float, nullable=True)
    glucides_cible = Column(Float, nullable=True)
    lipides_cible = Column(Float, nullable=True)
    # Objectif protéines en g par kg de poids : proteines_cible est recalculé à chaque nouvelle pesée
    proteines_g_kg = Column(Float, nullable=True)
    # Objectif selon le sport du jour (voir sport_energy) : part des calories dépensées à ajouter (vide : pas encore choisi, 0 : non),
    # et sport déjà compté dans l'objectif, en kcal par jour
    sport_kcal_pct = Column(Integer, nullable=True)
    sport_kcal_inclus = Column(Integer, nullable=True)
    date_naissance = Column(Date, nullable=True)
    # Repas et Frigo : la liste d'ingrédients ne montre que les siens, ceux déjà mangés ou au frigo (le scan reste possible)
    ingredients_perso_seulement = Column(Boolean, nullable=False, default=False, server_default=false())
    # Partie Nutrition affichée dans l'appli (masquée sinon : les données restent)
    nutrition_active = Column(Boolean, nullable=False, default=True, server_default=true())
    # Onglet Habitudes (et sa carte sur l'accueil) : à activer dans les préférences
    habitudes_active = Column(Boolean, nullable=False, default=False, server_default=false())
    # Onglet Activité (sorties en détail, avec la carte) : à activer dans les préférences
    activites_active = Column(Boolean, nullable=False, default=False, server_default=false())
    # Onglet Créateur de recettes (aide à la création, avec ou sans IA) : à activer dans les préférences
    createur_recette_active = Column(Boolean, nullable=False, default=False, server_default=false())
    # Régime alimentaire (transmis au coach) : omnivore, flexitarien, pescetarien, vegetarien, vegan
    regime_alimentaire = Column(String(20), nullable=False, default="vegetarien", server_default="vegetarien")
    # Nutriments suivis sur l'accueil (JSON) : [{nutriment_id, cible, sens: "min" à atteindre | "max" à ne pas dépasser}]
    nutriments_suivis_json = Column("nutriments_suivis", Text, nullable=True)
    # Matériel de renfo disponible (JSON, clés de garmin_workouts.EQUIPMENT) ; vide = pas renseigné
    materiel_sport = Column(Text, nullable=True)
    # Texte libre : infos et objectifs de la personne, pour un futur coaching personnalisé (Claude)
    profil_coaching = Column(Text, nullable=True)
    # Plan à long terme vers les objectifs (Markdown) : généré une fois par le coach, puis modifiable à la main
    plan_objectifs = Column(Text, nullable=True)
    plan_genere_at = Column(DateTime, nullable=True)
    # Jour où ce plan a été écrit : ses dates sont en jj/mm, il sert à retrouver leur année
    plan_ecrit_le = Column(Date, nullable=True)
    # Accès au coach IA (chaque bilan coûte un appel à Claude) : activé par l'administration
    coach_autorise = Column(Boolean, nullable=False, default=False, server_default=false())
    # Bilans Claude en plus du « un par semaine », accordés par l'administration (« Autoriser une nouvelle génération »)
    coach_bilans_bonus = Column(Integer, nullable=False, default=0, server_default="0")

    # Augmente à chaque changement de mot de passe ou « Déconnecter mes autres appareils » : les anciennes connexions sont refusées
    session_version = Column(Integer, nullable=False, default=0, server_default="0")

    garmin_tokens = Column(String, nullable=True)
    # Zones cardiaques Garmin (profil course) : JSON {zones: [{zone, min, max}], fc_max, …}
    garmin_zones_fc = Column(Text, nullable=True)
    garmin_zones_at = Column(DateTime, nullable=True)
    # Synchro automatique à l'ouverture de l'appli (si la dernière date de plus de 2 h)
    garmin_auto_sync = Column(Boolean, nullable=False, default=True, server_default=true())
    # Dernière synchro réussie, manuelle ou automatique : ce qu'elle a rapporté
    garmin_last_sync_at = Column(DateTime, nullable=True)   # UTC
    garmin_last_sync_auto = Column(Boolean, nullable=True)
    garmin_last_sync_activities = Column(Integer, nullable=True)
    garmin_last_sync_days = Column(Integer, nullable=True)
    # Dernier essai de synchro à l'ouverture de l'appli (UTC) : pas plus d'un essai toutes les 30 min
    garmin_open_try_at = Column(DateTime, nullable=True)

    meal_logs = relationship("MealLog", back_populates="user", cascade="all, delete-orphan")
    activities = relationship("Activity", back_populates="user", cascade="all, delete-orphan")
    daily_stats = relationship("DailyStat", back_populates="user", cascade="all, delete-orphan")
    fridge_items = relationship("FridgeItem", cascade="all, delete-orphan")
    preparations = relationship("Preparation", cascade="all, delete-orphan")
    fridge_history = relationship("FridgeHistory", cascade="all, delete-orphan")
    tasks = relationship("Task", cascade="all, delete-orphan")
    push_subscriptions = relationship("PushSubscription", cascade="all, delete-orphan")
    body_compositions = relationship("BodyComposition", cascade="all, delete-orphan")
    fitness_metrics = relationship("FitnessMetric", cascade="all, delete-orphan")
    garmin_ignored = relationship("GarminIgnoredActivity", cascade="all, delete-orphan")
    coach_reports = relationship("CoachReport", cascade="all, delete-orphan")
    habits = relationship("Habit", cascade="all, delete-orphan")
    routines = relationship("DailyRoutine", cascade="all, delete-orphan")

    @property
    def zones_fc(self) -> dict | None:
        try:
            return json.loads(self.garmin_zones_fc) if self.garmin_zones_fc else None
        except ValueError:
            return None

    @property
    def nutriments_suivis(self) -> list[dict]:
        try:
            return json.loads(self.nutriments_suivis_json) if self.nutriments_suivis_json else []
        except ValueError:
            return []

    @property
    def materiel(self) -> list[str] | None:
        try:
            return json.loads(self.materiel_sport) if self.materiel_sport else None
        except ValueError:
            return None

    @property
    def garmin_connected(self) -> bool:
        return self.garmin_tokens is not None

    @property
    def is_admin(self) -> bool:
        admins = {e.strip().lower() for e in os.getenv("ADMIN_EMAILS", "").split(",") if e.strip()}
        return (self.email or "").lower() in admins

    @property
    def coach_access(self) -> bool:
        """Activé compte par compte dans l'administration, y compris pour les comptes admin."""
        return bool(self.coach_autorise)


class MealLog(Base):
    __tablename__ = "meal_logs"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne (vide pour les plus anciennes)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    date = Column(Date, nullable=False)
    moment = Column(String, nullable=False)
    recipe_id = Column(Integer, ForeignKey("recipes.id"), nullable=True)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id"), nullable=True)
    quantite = Column(Float, nullable=True)
    type_mesure = Column(String, nullable=True, default="poids")
    notes = Column(String, nullable=True)
    # Part d'un plat préparé : sa composition réelle (ingrédients cochés, quantités modifiées)
    preparation_id = Column(Integer, ForeignKey("preparations.id", ondelete="SET NULL"), nullable=True)
    # Quantité réellement retirée du frigo (g / ml, ou portions d'un plat) ; 0 : l'aliment n'y était pas
    pris_au_frigo = Column(Float, nullable=False, default=0, server_default="0")

    user = relationship("User", back_populates="meal_logs")
    recipe = relationship("Recipe")
    ingredient = relationship("Ingredient")
    preparation = relationship("Preparation")


class Activity(Base):
    __tablename__ = "activities"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne (vide pour les plus anciennes)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    date = Column(Date, nullable=False)
    activity_type_id = Column(Integer, ForeignKey("activity_types.id"), nullable=True)
    source = Column(String, nullable=False, default="manual")
    garmin_activity_id = Column(String, nullable=True, unique=True)
    duree_min = Column(Integer, nullable=True)
    calories = Column(Float, nullable=True)
    distance_km = Column(Float, nullable=True)
    freq_cardiaque_moy = Column(Integer, nullable=True)
    notes = Column(String, nullable=True)
    # JSON brut Garmin, chargé seulement à la demande (volumineux)
    raw_data = deferred(Column(Text, nullable=True))
    # Tours (segments) Garmin, récupérés à la première ouverture du détail (JSON brut)
    laps_data = deferred(Column(Text, nullable=True))
    # Repris du résumé Garmin, pour la liste et les totaux de l'onglet Activité
    denivele_pos_m = Column(Float, nullable=True)
    trace_gps = Column(Boolean, nullable=True)   # Garmin a un tracé (récupéré ou non)

    user = relationship("User", back_populates="activities")
    activity_type = relationship("ActivityType", back_populates="activities")


gear_sports = Table(
    "gear_sports", Base.metadata,
    Column("gear_id", Integer, ForeignKey("gear.id", ondelete="CASCADE"), primary_key=True),
    Column("activity_type_id", Integer, ForeignKey("activity_types.id", ondelete="CASCADE"), primary_key=True),
)


class Gear(Base):
    """Matériel dont on suit l'usure : chaussures, vélo, pièce d'un vélo. Ses kilomètres ne sont pas gardés : ils se calculent
    d'après les activités (voir gear)."""
    __tablename__ = "gear"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    nom = Column(String(80), nullable=False)
    genre = Column(String(12), nullable=False)      # chaussures, velo, piece, autre
    parent_id = Column(Integer, ForeignKey("gear.id", ondelete="CASCADE"), nullable=True)   # pièce : le vélo où elle est montée
    debut = Column(Date, nullable=False)            # premier jour d'utilisation
    fin = Column(Date, nullable=True)               # rangé : dernier jour d'utilisation
    km_depart = Column(Float, nullable=False, default=0, server_default="0")   # déjà faits avant d'être suivi ici
    limite_km = Column(Float, nullable=True)        # à changer vers ce kilométrage ; vide : pas d'alerte
    alerte_le = Column(Date, nullable=True)         # notification déjà envoyée pour cette limite

    sports = relationship("ActivityType", secondary=gear_sports)


class ActivityGear(Base):
    """Correction faite sur une activité : ce matériel y a servi, ou non, contrairement à la règle automatique."""
    __tablename__ = "activity_gear"

    activity_id = Column(Integer, ForeignKey("activities.id", ondelete="CASCADE"), primary_key=True)
    gear_id = Column(Integer, ForeignKey("gear.id", ondelete="CASCADE"), primary_key=True)
    utilise = Column(Boolean, nullable=False)


class ActivityTrack(Base):
    """Tracé GPS et courbes d'une activité (voir garmin_track) : à part, car volumineux."""
    __tablename__ = "activity_tracks"

    activity_id = Column(Integer, ForeignKey("activities.id", ondelete="CASCADE"), primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    points = Column(Text, nullable=False)   # JSON : colonnes de même longueur
    apercu = Column(Text, nullable=True)    # JSON : [[lat, lon], …] simplifié, pour la liste
    # Activité réduite (voir garmin_crop) : portions retirées [[premier point, dernier point], …] et chiffres d'avant
    coupes = Column(Text, nullable=True)
    original = Column(Text, nullable=True)
    resume = Column(Text, nullable=True)    # JSON : meilleurs temps et tracé régulier (voir track_resume) ; vide : à calculer
    carte = Column(Text, nullable=True)     # JSON : tracé simplifié pour la carte de toutes les sorties ; vide : à calculer
    segments_vus = Column(Integer, nullable=True)   # dernier segment cherché dans cette sortie (voir segments) ; vide : aucun


class Segment(Base):
    """Bout de parcours choisi par la personne, pour comparer tous ses passages (voir segments)."""
    __tablename__ = "segments"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    nom = Column(String(80), nullable=False)
    sport = Column(String(50), nullable=False)      # famille de sport : course, velo, marche… ou type Garmin
    ligne = Column(Text, nullable=False)            # JSON : [[lat, lon, altitude], …] à pas régulier
    distance_m = Column(Float, nullable=False)
    d_plus_m = Column(Float, nullable=True)
    pente = Column(Float, nullable=True)            # moyenne, en %


class SegmentEffort(Base):
    """Un passage sur un segment, retrouvé dans une sortie."""
    __tablename__ = "segment_efforts"

    id = Column(Integer, primary_key=True)
    segment_id = Column(Integer, ForeignKey("segments.id", ondelete="CASCADE"), nullable=False, index=True)
    activity_id = Column(Integer, ForeignKey("activities.id", ondelete="CASCADE"), nullable=False, index=True)
    de = Column(Integer, nullable=False)            # premier et dernier point, parmi ceux affichés
    a = Column(Integer, nullable=False)
    secondes = Column(Float, nullable=False)
    fc = Column(Integer, nullable=True)
    watts = Column(Integer, nullable=True)


class DailyStat(Base):
    __tablename__ = "daily_stats"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne (vide pour les plus anciennes)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    date = Column(Date, nullable=False)

    # Sommeil
    sommeil_total_h = Column(Float, nullable=True)
    sommeil_profond_h = Column(Float, nullable=True)
    sommeil_leger_h = Column(Float, nullable=True)
    sommeil_rem_h = Column(Float, nullable=True)
    sommeil_eveil_h = Column(Float, nullable=True)
    sommeil_score = Column(Integer, nullable=True)
    heure_coucher = Column(String, nullable=True)
    heure_reveil = Column(String, nullable=True)

    # Cœur
    bpm_repos = Column(Integer, nullable=True)
    bpm_moy = Column(Integer, nullable=True)
    bpm_min = Column(Integer, nullable=True)
    bpm_max = Column(Integer, nullable=True)

    # Stress
    stress_moy = Column(Integer, nullable=True)
    stress_max = Column(Integer, nullable=True)

    # Énergie
    body_battery_max = Column(Integer, nullable=True)
    body_battery_min = Column(Integer, nullable=True)

    # Activité physique
    steps = Column(Integer, nullable=True)
    steps_goal = Column(Integer, nullable=True)
    etages = Column(Integer, nullable=True)

    # Respiration
    respiration_moy = Column(Float, nullable=True)

    # SpO2
    spo2_moy = Column(Integer, nullable=True)

    # HRV
    hrv_moy = Column(Integer, nullable=True)

    # Réponses Garmin brutes de la journée (stats, sommeil, body battery…), chargées seulement à la demande
    raw_data = deferred(Column(Text, nullable=True))
    # Une journée est complète si elle a été synchronisée après sa fin
    synced_at = Column(DateTime, nullable=True)

    user = relationship("User", back_populates="daily_stats")


class IngredientSource(Base):
    __tablename__ = "ingredient_sources"

    id = Column(Integer, primary_key=True)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id", ondelete="CASCADE"), nullable=False)
    source_type = Column(String(50), nullable=False)  # 'openfoodfacts', 'claude', 'manual'
    code_barre = Column(String(50), nullable=True)
    raw_data = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    ingredient = relationship("Ingredient", back_populates="sources")


class FridgeItem(Base):
    __tablename__ = "fridge_items"

    id = Column(Integer, primary_key=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)   # dernière modification
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id", ondelete="CASCADE"), nullable=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id", ondelete="CASCADE"), nullable=True)
    # Unité de base de l'ingrédient (g/cl) ou nombre de portions pour une recette
    quantite = Column(Float, nullable=False)
    date_achat = Column(Date, nullable=True)
    date_peremption = Column(Date, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    # Plat cuisiné : ce qui a réellement été préparé
    preparation_id = Column(Integer, ForeignKey("preparations.id", ondelete="SET NULL"), nullable=True)

    preparation = relationship("Preparation")


class Preparation(Base):
    """Une recette préparée : ingrédients réellement utilisés (en g / ml) et nombre de portions obtenues.
    Gardée après que le plat a quitté le frigo : les repas qui en viennent s'y réfèrent."""
    __tablename__ = "preparations"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id", ondelete="CASCADE"), nullable=False)
    portions = Column(Float, nullable=False)
    date = Column(Date, nullable=True)
    # Différente de la recette d'origine (ingrédient retiré, ajouté ou quantité changée)
    adaptee = Column(Boolean, nullable=False, default=False, server_default=false())
    created_at = Column(DateTime, default=datetime.utcnow)

    ingredients = relationship("PreparationIngredient", cascade="all, delete-orphan", lazy="selectin",
                               order_by="PreparationIngredient.id")


class PreparationIngredient(Base):
    __tablename__ = "preparation_ingredients"

    id = Column(Integer, primary_key=True)
    preparation_id = Column(Integer, ForeignKey("preparations.id", ondelete="CASCADE"), nullable=False, index=True)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id", ondelete="CASCADE"), nullable=False)
    quantite = Column(Float, nullable=False)  # unité de base de l'ingrédient (g / ml)

    ingredient = relationship("Ingredient")


class FridgeHistory(Base):
    __tablename__ = "fridge_history"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id", ondelete="SET NULL"), nullable=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id", ondelete="SET NULL"), nullable=True)
    quantite = Column(Float, nullable=False)  # positif = ajout, négatif = retrait
    action = Column(String(30), nullable=False)  # ajout, repas, cuisine, modification, suppression, annulation (anciennes lignes : perime, consomme)
    meal_log_id = Column(Integer, ForeignKey("meal_logs.id", ondelete="SET NULL"), nullable=True)
    # Action « cuisine » : le plat pour lequel l'ingrédient a été pris (pour le remettre si on annule le plat)
    preparation_id = Column(Integer, ForeignKey("preparations.id", ondelete="SET NULL"), nullable=True, index=True)
    # Pas de clé étrangère : la ligne d'historique survit à la suppression de l'élément du frigo
    fridge_item_id = Column(Integer, nullable=True, index=True)
    date_achat = Column(Date, nullable=True)
    date_peremption = Column(Date, nullable=True)
    notes = Column(String, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class ReceiptProduct(Base):
    """Nom lu sur un ticket de caisse et ce que la personne en fait : un aliment, ou rien (ignoré).
    Plusieurs noms peuvent mener au même aliment (le magasin change ses libellés)."""
    __tablename__ = "receipt_products"
    # Avec une référence (La Fourche), c'est elle qui compte : deux produits différents peuvent porter le même nom
    __table_args__ = (
        Index("uq_receipt_product_libelle", "user_id", "enseigne", "libelle", unique=True, postgresql_where=text("reference IS NULL")),
        Index("uq_receipt_product_reference", "user_id", "enseigne", "reference", unique=True, postgresql_where=text("reference IS NOT NULL")),
    )

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    enseigne = Column(String(60), nullable=False, default="", server_default="")   # vide : magasin non reconnu
    libelle = Column(String(120), nullable=False)
    reference = Column(String(40), nullable=True)   # référence du produit chez le marchand, si la facture la donne
    # Vide et pas ignoré : l'aliment a été supprimé du catalogue, il est redemandé au prochain ticket
    ingredient_id = Column(Integer, ForeignKey("ingredients.id", ondelete="SET NULL"), nullable=True, index=True)
    ignore = Column(Boolean, nullable=False, default=False, server_default=false())   # pas un aliment : ne plus le proposer
    # Quantité par article (g / ml) choisie pour ce nom, si elle diffère du paquet du catalogue
    quantite = Column(Float, nullable=True)
    # Dernier prix connu, par article ou par kg
    prix = Column(Float, nullable=True)
    prix_unite = Column(String(10), nullable=True)
    prix_date = Column(Date, nullable=True)

    ingredient = relationship("Ingredient")
    historique = relationship("PriceHistory", order_by="PriceHistory.date.desc(), PriceHistory.id.desc()", passive_deletes=True)


class PriceHistory(Base):
    """Une ligne à chaque changement de prix d'un produit lu sur un ticket."""
    __tablename__ = "price_history"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    receipt_product_id = Column(Integer, ForeignKey("receipt_products.id", ondelete="SET NULL"), nullable=True, index=True)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id", ondelete="SET NULL"), nullable=True, index=True)
    # Recopiés : l'historique reste lisible si l'association est oubliée
    enseigne = Column(String(60), nullable=False, default="", server_default="")
    libelle = Column(String(120), nullable=False)
    prix = Column(Float, nullable=False)
    prix_unite = Column(String(10), nullable=False)   # article, kg
    date = Column(Date, nullable=False)               # date du ticket


class Receipt(Base):
    """Ticket déjà ajouté, avec ses articles pour le relire (ni son texte, ni la carte de fidélité)."""
    __tablename__ = "receipts"
    __table_args__ = (UniqueConstraint("user_id", "empreinte", name="uq_receipt_empreinte"),)

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    empreinte = Column(String(64), nullable=False)
    enseigne = Column(String(60), nullable=True)
    date = Column(Date, nullable=True)
    total = Column(Float, nullable=True)
    # Ancien ticket : compté dans les dépenses et les prix, rien n'est allé au frigo
    budget_seul = Column(Boolean, nullable=False, default=False, server_default=false())

    articles = relationship("ReceiptItem", cascade="all, delete-orphan", order_by="ReceiptItem.position")


class ReceiptItem(Base):
    """Article d'un ticket ajouté, tel qu'il a été lu, et ce qui en a été fait."""
    __tablename__ = "receipt_items"

    id = Column(Integer, primary_key=True)
    receipt_id = Column(Integer, ForeignKey("receipts.id", ondelete="CASCADE"), nullable=False, index=True)
    position = Column(Integer, nullable=False)
    libelle = Column(String(120), nullable=False)
    reference = Column(String(40), nullable=True)
    nombre = Column(Float, nullable=True)
    poids_g = Column(Float, nullable=True)
    prix = Column(Float, nullable=True)
    prix_unite = Column(String(10), nullable=True)   # article, kg
    total = Column(Float, nullable=True)
    action = Column(String(10), nullable=False)      # ajouter, ignorer, passer
    ingredient_id = Column(Integer, ForeignKey("ingredients.id", ondelete="SET NULL"), nullable=True)
    quantite = Column(Float, nullable=True)          # g / ml : mise au frigo, ou seulement achetée (ticket « budget_seul », si on la connaît)


class ReceiptDraft(Base):
    """Ticket en cours de vérification : commencé sur le PC, il se continue sur le téléphone (pour scanner).
    Supprimé dès que le ticket est ajouté au frigo ou abandonné."""
    __tablename__ = "receipt_drafts"
    __table_args__ = (UniqueConstraint("user_id", "empreinte", name="uq_receipt_draft"),)

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    empreinte = Column(String(64), nullable=False)
    enseigne = Column(String(60), nullable=False, default="", server_default="")
    date = Column(Date, nullable=False)
    contenu = Column(Text, nullable=False)   # articles lus (JSON), sans le texte du ticket ni la carte de fidélité
    budget_seul = Column(Boolean, nullable=True)   # seulement pour les dépenses, rien au frigo ; vide : d'après la date du ticket

    lignes = relationship("ReceiptDraftLine", cascade="all, delete-orphan", order_by="ReceiptDraftLine.position")


class ReceiptDraftLine(Base):
    """Choix fait pour un article. Une ligne par article : deux appareils peuvent avancer sur le même ticket."""
    __tablename__ = "receipt_draft_lines"
    __table_args__ = (UniqueConstraint("draft_id", "position", name="uq_receipt_draft_line"),)

    id = Column(Integer, primary_key=True)
    draft_id = Column(Integer, ForeignKey("receipt_drafts.id", ondelete="CASCADE"), nullable=False)
    position = Column(Integer, nullable=False)   # rang de l'article dans « contenu »
    action = Column(String(10), nullable=False)  # associer, ajouter, ignorer, passer
    ingredient_id = Column(Integer, ForeignKey("ingredients.id", ondelete="SET NULL"), nullable=True)
    nombre = Column(Float, nullable=True)
    quantite_article = Column(Float, nullable=True)   # g / ml par article, ou poids total d'un produit pesé ; vide = par défaut
    date_peremption = Column(Date, nullable=True)     # vide = par défaut


class ShoppingItem(Base):
    """Article de la liste de courses : un aliment du catalogue, ou un texte libre (« papier toilette »)."""
    __tablename__ = "shopping_items"
    __table_args__ = (
        Index("uq_shopping_item_ingredient", "user_id", "ingredient_id", unique=True, postgresql_where=text("ingredient_id IS NOT NULL")),
    )

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id", ondelete="SET NULL"), nullable=True)
    libelle = Column(String(200), nullable=False)   # nom de l'aliment recopié : reste lisible s'il quitte le catalogue
    # Besoins en g / ml, arrondis au paquet à l'affichage : demandé par la personne, et calculé pour les recettes prévues.
    # On achète le plus grand des deux ; les deux vides = comme d'habitude
    quantite = Column(Float, nullable=True)
    quantite_recettes = Column(Float, nullable=True)
    pour = Column(String(300), nullable=True)       # recettes prévues qui en ont besoin, séparées par « · »
    coche = Column(Boolean, nullable=False, default=False, server_default=false())   # dans le chariot

    ingredient = relationship("Ingredient")


class ShoppingPlan(Base):
    """Recette prévue, pour laquelle on fait les courses. Quitte la liste quand elle est préparée."""
    __tablename__ = "shopping_plans"
    __table_args__ = (UniqueConstraint("user_id", "recipe_id", name="uq_shopping_plan"),)

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id", ondelete="CASCADE"), nullable=False)
    portions = Column(Float, nullable=False)

    recipe = relationship("Recipe")


class Task(Base):
    __tablename__ = "tasks"

    id = Column(Integer, primary_key=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)   # dernière modification
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    titre = Column(String(200), nullable=False)
    notes = Column(String, nullable=True)
    date = Column(Date, nullable=False)                 # date de la tâche, ou première occurrence si récurrente
    heure = Column(String(5), nullable=True)            # "HH:MM", facultative
    recurrence = Column(String(10), nullable=True)      # None, daily, weekly, monthly
    recurrence_fin = Column(Date, nullable=True)        # dernière occurrence possible, facultative
    # Importante : reste plus longtemps « en retard » sur l'accueil et envoie des rappels
    important = Column(Boolean, nullable=False, default=False, server_default=false())
    # Tâche sportive : validée automatiquement par une activité de ce type le jour prévu (Garmin ou manuelle)
    activity_type_id = Column(Integer, ForeignKey("activity_types.id", ondelete="SET NULL"), nullable=True)
    # Ajoutée depuis un bilan du coach (et non à la main)
    par_coach = Column(Boolean, nullable=False, default=False, server_default=false())
    # Séance structurée (JSON : étapes, blocs répétés, cibles) et envoi sur la montre via Garmin Connect
    seance = Column(Text, nullable=True)
    garmin_workout_id = Column(String(40), nullable=True)
    garmin_schedule_id = Column(String(40), nullable=True)
    garmin_envoye_at = Column(DateTime, nullable=True)
    # Modifiée ou déplacée depuis l'envoi, et la montre n'a pas encore pu être mise à jour : refait à la prochaine synchro
    garmin_a_renvoyer = Column(Boolean, nullable=False, default=False, server_default=false())
    created_at = Column(DateTime, default=datetime.utcnow)

    completions = relationship("TaskCompletion", cascade="all, delete-orphan", back_populates="task")
    reminders = relationship("TaskReminder", cascade="all, delete-orphan")
    activity_type = relationship("ActivityType")
    user = relationship("User", overlaps="tasks")


class TaskCompletion(Base):
    """Une occurrence tranchée (faite ou pas faite) : sert aussi d'historique. Sans ligne : à faire."""
    __tablename__ = "task_completions"
    __table_args__ = (UniqueConstraint("task_id", "date", name="uq_task_completion_day"),)

    id = Column(Integer, primary_key=True)
    task_id = Column(Integer, ForeignKey("tasks.id", ondelete="CASCADE"), nullable=False, index=True)
    date = Column(Date, nullable=False)
    statut = Column(String(10), nullable=False, default="fait", server_default="fait")  # fait, pas_fait
    done_at = Column(DateTime, default=datetime.utcnow)

    task = relationship("Task", back_populates="completions")


class TaskReminder(Base):
    """Rappel déjà envoyé pour une occurrence (j3, j1, j0) : jamais deux fois le même."""
    __tablename__ = "task_reminders"
    __table_args__ = (UniqueConstraint("task_id", "date", "kind", name="uq_task_reminder"),)

    id = Column(Integer, primary_key=True)
    task_id = Column(Integer, ForeignKey("tasks.id", ondelete="CASCADE"), nullable=False, index=True)
    date = Column(Date, nullable=False)
    kind = Column(String(4), nullable=False)
    sent_at = Column(DateTime, default=datetime.utcnow)


class AuthAttempt(Base):
    """Essai de connexion ou de code : sert seulement à limiter leur nombre, effacé au bout d'un jour."""
    __tablename__ = "auth_attempts"
    __table_args__ = (Index("ix_auth_attempts_email", "action", "email", "created_at"),)

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow, index=True)
    action = Column(String(12), nullable=False)   # connexion, code, reset
    email = Column(String(255), nullable=False)   # tel que tapé (en minuscules), même sans compte à ce nom
    ip = Column(String(64), nullable=True)


class PasswordCode(Base):
    """Code reçu par mail pour choisir un nouveau mot de passe : un seul par compte, haché, valable quelques minutes."""
    __tablename__ = "password_codes"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    code_hash = Column(String(64), nullable=False)
    expire_le = Column(DateTime, nullable=False)   # UTC
    essais = Column(Integer, nullable=False, default=0, server_default="0")


class PushSubscription(Base):
    """Un appareil (navigateur / app de l'écran d'accueil) qui accepte les notifications."""
    __tablename__ = "push_subscriptions"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    endpoint = Column(Text, nullable=False, unique=True)
    p256dh = Column(String(200), nullable=False)
    auth = Column(String(100), nullable=False)
    user_agent = Column(String(300), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class BodyComposition(Base):
    """Une pesée : balance connectée Garmin ou saisie à la main (sans balance)."""
    __tablename__ = "body_compositions"
    __table_args__ = (UniqueConstraint("user_id", "garmin_sample_pk", name="uq_body_comp_sample"),)

    id = Column(Integer, primary_key=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)   # dernière modification
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    date = Column(Date, nullable=False, index=True)
    mesure_at = Column(DateTime, nullable=True)            # UTC, si l'heure est connue
    poids_kg = Column(Float, nullable=False)
    imc = Column(Float, nullable=True)
    masse_grasse_pct = Column(Float, nullable=True)
    masse_musculaire_kg = Column(Float, nullable=True)
    masse_osseuse_kg = Column(Float, nullable=True)
    eau_pct = Column(Float, nullable=True)
    graisse_viscerale = Column(Float, nullable=True)
    age_metabolique = Column(Integer, nullable=True)
    source = Column(String(10), nullable=False, default="garmin")   # garmin, manuel
    # Corrigée à la main (poids, masse grasse) : la synchro Garmin ne l'écrase plus
    modifie = Column(Boolean, nullable=False, default=False, server_default=false())
    garmin_sample_pk = Column(String(40), nullable=True)
    raw_data = deferred(Column(Text, nullable=True))
    created_at = Column(DateTime, default=datetime.utcnow)


class FitnessMetric(Base):
    """Indicateurs de forme Garmin d'un jour (selon la montre : disposition, statut, VO2max, prédictions…)."""
    __tablename__ = "fitness_metrics"
    __table_args__ = (UniqueConstraint("user_id", "date", name="uq_fitness_day"),)

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne (vide pour les plus anciennes)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    date = Column(Date, nullable=False)
    readiness_score = Column(Integer, nullable=True)       # disposition à l'entraînement, 0-100
    readiness_niveau = Column(String(20), nullable=True)
    readiness_conseil = Column(String(80), nullable=True)
    statut_entrainement = Column(String(30), nullable=True)
    charge_aigue = Column(Integer, nullable=True)
    charge_chronique = Column(Integer, nullable=True)
    vo2max = Column(Float, nullable=True)
    vo2max_velo = Column(Float, nullable=True)
    prediction_5k_s = Column(Integer, nullable=True)
    prediction_10k_s = Column(Integer, nullable=True)
    prediction_semi_s = Column(Integer, nullable=True)
    prediction_marathon_s = Column(Integer, nullable=True)
    endurance_score = Column(Integer, nullable=True)
    hill_score = Column(Integer, nullable=True)
    age_forme = Column(Float, nullable=True)
    raw_data = deferred(Column(Text, nullable=True))
    synced_at = Column(DateTime, nullable=True)


class GarminIgnoredActivity(Base):
    """Activité Garmin supprimée dans Frigood : la synchro ne la réimporte plus."""
    __tablename__ = "garmin_ignored_activities"
    __table_args__ = (UniqueConstraint("user_id", "garmin_activity_id", name="uq_garmin_ignored"),)

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    garmin_activity_id = Column(String, nullable=False)
    deleted_at = Column(DateTime, default=datetime.utcnow)


class CoachReport(Base):
    """Bilan du coach Claude : gardé pour être relu (et, plus tard, pour suivre l'évolution)."""
    __tablename__ = "coach_reports"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)
    texte = Column(Text, nullable=False)
    model = Column(String(60), nullable=True)
    input_tokens = Column(Integer, nullable=True)
    output_tokens = Column(Integer, nullable=True)
    contexte = deferred(Column(Text, nullable=True))   # données envoyées (JSON), pour comprendre un bilan après coup
    donnees = Column(Text, nullable=True)               # bilan structuré (JSON) : sections, recettes, activités
    activites_ajoutees_at = Column(DateTime, nullable=True)
    # Lundi de la semaine préparée (un bilan par semaine préparée ; le week-end : la semaine suivante possible)
    semaine_cible = Column(Date, nullable=True)


class Habit(Base):
    """Habitude (piano, méditation, lecture…) et les jours de la semaine où elle a lieu."""
    __tablename__ = "habits"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)   # dernière modification
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    nom = Column(String(80), nullable=False)
    emoji = Column(String(16), nullable=True)
    jours = Column(String(7), nullable=False, default="0123456")   # jours prévus : 0 = lundi … 6 = dimanche
    # Objectif « X fois par semaine » (n'importe quels jours) à la place des jours précis ; vide = jours précis
    objectif_semaine = Column(Integer, nullable=True)
    rappel_heure = Column(String(5), nullable=True)      # notification « HH:MM » les jours où elle est à faire
    rappel_envoye_le = Column(Date, nullable=True)       # un rappel par jour au plus
    # En pause : gardée (avec son historique) mais plus proposée chaque jour
    active = Column(Boolean, nullable=False, default=True, server_default=true())

    logs = relationship("HabitLog", cascade="all, delete-orphan", back_populates="habit")


class HabitLog(Base):
    """Habitude faite tel jour (supprimer la ligne = annuler)."""
    __tablename__ = "habit_logs"
    __table_args__ = (UniqueConstraint("habit_id", "date", name="uq_habit_log_day"),)

    id = Column(Integer, primary_key=True)
    habit_id = Column(Integer, ForeignKey("habits.id", ondelete="CASCADE"), nullable=False, index=True)
    date = Column(Date, nullable=False)
    done_at = Column(DateTime, default=datetime.utcnow)

    habit = relationship("Habit", back_populates="logs")


class DailyRoutine(Base):
    """Habitude journalière : une série de rappels à heures fixes, activée pour la journée d'un clic
    (ex. télétravail : se lever toutes les heures). S'arrête d'elle-même à minuit."""
    __tablename__ = "daily_routines"

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, default=datetime.utcnow)   # création de la ligne
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)   # dernière modification
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    nom = Column(String(80), nullable=False)
    active_le = Column(Date, nullable=True)   # jour où les rappels sont activés (vide ou autre jour : éteinte)

    rappels = relationship("RoutineReminder", cascade="all, delete-orphan", back_populates="routine",
                           order_by="RoutineReminder.heure")


class RoutineReminder(Base):
    """Un rappel d'une habitude journalière : notification « message » à « heure »."""
    __tablename__ = "routine_reminders"

    id = Column(Integer, primary_key=True)
    routine_id = Column(Integer, ForeignKey("daily_routines.id", ondelete="CASCADE"), nullable=False, index=True)
    heure = Column(String(5), nullable=False)        # « HH:MM »
    message = Column(String(200), nullable=False)
    envoye_le = Column(Date, nullable=True)          # une fois par jour au plus

    routine = relationship("DailyRoutine", back_populates="rappels")
