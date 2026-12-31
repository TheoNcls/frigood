import json
import re
import threading
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import Activity, ActivityType, DailyStat, GarminIgnoredActivity

BATCH_DAYS = 30            # jours de santé traités par appel (≈ 6 requêtes Garmin par jour)
DEFAULT_DAYS = 7           # fenêtre minimale d'une synchronisation normale
MAX_CATCHUP_DAYS = 30      # rattrapage automatique depuis la dernière journée complète
MAX_HISTORY_DAYS = 365
MAX_CONSECUTIVE_FAILURES = 3
# Toutes les activités du compte : la liste seule, une demande à Garmin pour 100 activités (la santé en coûte 6 par jour)
ALL_PAGE = 100
ALL_CALLS = 5              # par appel : l'écran relance pour la suite
ALL_MAX = 30_000           # garde-fou si Garmin renvoyait toujours quelque chose

DAY_ENDPOINTS = [
    ("stats", "get_stats"),
    ("sleep", "get_sleep_data"),
    ("body_battery", "get_body_battery"),
    ("respiration", "get_respiration_data"),
    ("spo2", "get_spo2_data"),
    ("hrv", "get_hrv_data"),
]


def _int(v):
    try:
        return int(v) if v is not None else None
    except (ValueError, TypeError):
        return None


def _float(v, decimals=1):
    try:
        return round(float(v), decimals) if v is not None else None
    except (ValueError, TypeError):
        return None


def _hours(seconds):
    val = _float((seconds or 0) / 3600)
    return val if val else None


def _value(v):
    """Garmin renvoie selon les modèles un nombre ou {"value": nombre}."""
    return _int(v.get("value")) if isinstance(v, dict) else _int(v)


def is_complete(stat_date: date, synced_at: datetime | None) -> bool:
    # synced_at est en UTC : en France, une date UTC postérieure au jour garantit que la journée locale est finie
    return synced_at is not None and synced_at.date() > stat_date


# ── Extraction : JSON brut Garmin → colonnes de daily_stats ────────────────────

def _apply_stats(stat: DailyStat, s: dict):
    stat.bpm_repos = _int(s.get("restingHeartRate"))
    stat.bpm_moy = _int(s.get("averageHeartRate"))
    stat.bpm_min = _int(s.get("minHeartRate") or s.get("minAvgHeartRate"))
    stat.bpm_max = _int(s.get("maxHeartRate") or s.get("maxAvgHeartRate"))
    # Garmin met -1 / -2 quand la montre n'a pas assez de mesures
    sm, sx = _int(s.get("averageStressLevel")), _int(s.get("maxStressLevel"))
    stat.stress_moy = sm if sm is not None and sm >= 0 else None
    stat.stress_max = sx if sx is not None and sx >= 0 else None
    stat.steps = _int(s.get("totalSteps"))
    stat.steps_goal = _int(s.get("dailyStepGoal"))
    stat.etages = _int(s.get("floorsAscended"))
    stat.body_battery_max = _int(s.get("bodyBatteryHighestValue"))
    stat.body_battery_min = _int(s.get("bodyBatteryLowestValue"))


def _apply_sleep(stat: DailyStat, sleep: dict):
    dto = sleep.get("dailySleepDTO") or {}
    stat.sommeil_total_h = _hours(dto.get("sleepTimeSeconds"))
    stat.sommeil_profond_h = _hours(dto.get("deepSleepSeconds"))
    stat.sommeil_leger_h = _hours(dto.get("lightSleepSeconds"))
    stat.sommeil_rem_h = _hours(dto.get("remSleepSeconds"))
    stat.sommeil_eveil_h = _hours(dto.get("awakeSleepSeconds"))
    scores = dto.get("sleepScores") or {}
    stat.sommeil_score = (
        _value(scores.get("overall"))
        or _value(scores.get("overallScore"))
        or _value(scores.get("totalSleep"))
        or _int(dto.get("sleepScore") or sleep.get("sleepScore"))
    )
    for key, attr in [("sleepStartTimestampLocal", "heure_coucher"), ("sleepEndTimestampLocal", "heure_reveil")]:
        ts = dto.get(key) or sleep.get(key)
        # Horodatage "local" exprimé en ms : on le lit en UTC pour ne pas le décaler une seconde fois
        setattr(stat, attr, datetime.fromtimestamp(ts / 1000, tz=timezone.utc).strftime("%H:%M") if ts else None)


def _apply_body_battery(stat: DailyStat, bb):
    # Complète seulement si get_stats n'a pas fourni les extrêmes
    if stat.body_battery_max is not None and stat.body_battery_min is not None:
        return
    days = bb if isinstance(bb, list) else [bb]
    values = []
    for d in days:
        points = d.get("bodyBatteryValuesArray") if isinstance(d, dict) else [d]
        for p in points or []:
            if isinstance(p, (list, tuple)) and len(p) >= 2 and isinstance(p[-1], (int, float)):
                values.append(p[-1])
    if values:
        stat.body_battery_max = max(values)
        stat.body_battery_min = min(values)


def _apply_respiration(stat: DailyStat, r: dict):
    stat.respiration_moy = _float(r.get("avgWakingRespirationValue") or r.get("avgSleepRespirationValue"))


def _apply_spo2(stat: DailyStat, s: dict):
    stat.spo2_moy = _int(s.get("averageSpO2") or s.get("avgSleepSpO2"))


def _apply_hrv(stat: DailyStat, h: dict):
    summary = h.get("hrvSummary") or {}
    stat.hrv_moy = _int(summary.get("lastNightAvg") or summary.get("lastNight") or summary.get("weeklyAvg"))


APPLIERS = {
    "stats": _apply_stats,
    "sleep": _apply_sleep,
    "body_battery": _apply_body_battery,
    "respiration": _apply_respiration,
    "spo2": _apply_spo2,
    "hrv": _apply_hrv,
}


def apply_day(stat: DailyStat, raw: dict):
    """Recalcule les colonnes à partir du JSON brut. Une section en erreur ne touche pas aux valeurs déjà connues."""
    errors = raw.get("errors") or {}
    for key, _ in DAY_ENDPOINTS:
        if key in errors:
            continue
        data = raw.get(key)
        try:
            APPLIERS[key](stat, data if data is not None else ({} if key != "body_battery" else []))
        except Exception:
            pass


# ── Récupération Garmin ─────────────────────────────────────────────────────

def fetch_day(api, day: date) -> tuple[dict, bool]:
    day_str = day.isoformat()
    raw: dict = {"date": day_str}
    ok = False
    for key, method in DAY_ENDPOINTS:
        try:
            raw[key] = getattr(api, method)(day_str)
            ok = True
        except Exception as e:
            raw.setdefault("errors", {})[key] = str(e)[:300]
    return raw, ok


def days_to_sync(db: Session, user_id: int, today: date, history_days: int | None) -> list[date]:
    """Jours manquants ou incomplets, du plus récent au plus ancien."""
    known = {d: synced for d, synced in db.query(DailyStat.date, DailyStat.synced_at).filter(DailyStat.user_id == user_id)}

    if history_days:
        start = today - timedelta(days=min(history_days, MAX_HISTORY_DAYS) - 1)
    else:
        complete = [d for d, synced in known.items() if is_complete(d, synced)]
        start = max(complete) + timedelta(days=1) if complete else today - timedelta(days=DEFAULT_DAYS - 1)
        start = max(start, today - timedelta(days=MAX_CATCHUP_DAYS - 1))
        start = min(start, today - timedelta(days=DEFAULT_DAYS - 1))

    days = [start + timedelta(days=i) for i in range((today - start).days + 1)]
    return [d for d in reversed(days) if d not in known or not is_complete(d, known[d])]


def sync_days(api, db: Session, user_id: int, days: list[date]) -> int:
    synced = failures = 0
    for day in days:
        raw, ok = fetch_day(api, day)
        if not ok:
            # Garmin ne répond plus (limite de requêtes, panne) : inutile d'insister
            failures += 1
            if failures >= MAX_CONSECUTIVE_FAILURES:
                break
            continue
        failures = 0
        stat = db.query(DailyStat).filter_by(user_id=user_id, date=day).first()
        if not stat:
            stat = DailyStat(user_id=user_id, date=day)
            db.add(stat)
        apply_day(stat, raw)
        stat.raw_data = json.dumps(raw, ensure_ascii=False, default=str)
        stat.synced_at = datetime.utcnow()
        db.commit()
        synced += 1
    return synced


# Noms français des types Garmin les plus courants ; les autres sont dérivés de la clé ("paddle_board" → "Paddle board")
GARMIN_TYPE_LABELS = {
    "running": "Course à pied",
    "trail_running": "Trail",
    "treadmill_running": "Course sur tapis",
    "track_running": "Course sur piste",
    "indoor_running": "Course en salle",
    "cycling": "Vélo",
    "road_biking": "Vélo de route",
    "mountain_biking": "VTT",
    "gravel_cycling": "Gravel",
    "indoor_cycling": "Vélo d'intérieur",
    "virtual_ride": "Vélo virtuel",
    "e_bike_fitness": "Vélo électrique",
    "walking": "Marche",
    "casual_walking": "Marche",
    "speed_walking": "Marche rapide",
    "hiking": "Randonnée",
    "swimming": "Natation",
    "lap_swimming": "Natation en piscine",
    "open_water_swimming": "Natation en eau libre",
    "strength_training": "Renforcement musculaire",
    "cardio": "Cardio",
    "indoor_cardio": "Cardio",
    "hiit": "HIIT",
    "yoga": "Yoga",
    "pilates": "Pilates",
    "breathwork": "Respiration",
    "elliptical": "Elliptique",
    "stair_climbing": "Escaliers",
    "indoor_rowing": "Rameur",
    "rowing": "Aviron",
    "tennis": "Tennis",
    "padel": "Padel",
    "badminton": "Badminton",
    "soccer": "Football",
    "basketball": "Basket",
    "golf": "Golf",
    "rock_climbing": "Escalade",
    "indoor_climbing": "Escalade en salle",
    "bouldering": "Bloc",
    "resort_skiing_snowboarding_ws": "Ski alpin",
    "cross_country_skiing_ws": "Ski de fond",
    "backcountry_skiing": "Ski de randonnée",
    "kayaking": "Kayak",
    "stand_up_paddleboarding": "Paddle",
    "surfing": "Surf",
    "fitness_equipment": "Fitness",
    "multi_sport": "Multisport",
    "triathlon": "Triathlon",
    "other": "Autre",
}


class TypeResolver:
    """Trouve (ou crée) le type d'activité correspondant à une clé Garmin, avec un cache par synchronisation."""

    def __init__(self, db: Session):
        self.db = db
        self.cache: dict[str, int] = {}

    def __call__(self, type_key: str | None) -> int | None:
        key = (type_key or "").strip().lower()
        if not key:
            return None
        if key in self.cache:
            return self.cache[key]
        at = self.db.query(ActivityType).filter(ActivityType.garmin_type_key == key).first()
        if not at:
            label = GARMIN_TYPE_LABELS.get(key) or key.replace("_", " ").capitalize()
            # Un type du même nom existe déjà (créé à la main) : on le rattache plutôt que de dupliquer
            at = self.db.query(ActivityType).filter(func.lower(ActivityType.nom) == label.lower()).first()
            if at is None:
                at = ActivityType(nom=label, garmin_type_key=key)
                self.db.add(at)
            elif at.garmin_type_key is None:
                at.garmin_type_key = key
            self.db.flush()
        self.cache[key] = at.id
        return at.id


def _type_key(a: dict) -> str | None:
    return (a.get("activityType") or {}).get("typeKey")


def sync_activities(db: Session, user_id: int, raw_activities: list[dict]) -> tuple[int, int]:
    resolve = TypeResolver(db)
    existing = {
        gid: (has_raw, type_id)
        for gid, has_raw, type_id in db.query(Activity.garmin_activity_id, Activity.raw_data.isnot(None), Activity.activity_type_id)
        .filter(Activity.user_id == user_id, Activity.garmin_activity_id.isnot(None))
    }
    ignored = {gid for (gid,) in db.query(GarminIgnoredActivity.garmin_activity_id).filter_by(user_id=user_id)}
    imported = skipped = 0
    for a in raw_activities:
        garmin_id = str(a.get("activityId") or "")
        if not garmin_id:
            continue
        if garmin_id in ignored:  # supprimée dans Frigood
            skipped += 1
            continue
        raw_json = json.dumps(a, ensure_ascii=False, default=str)
        if garmin_id in existing:
            # Déjà importée : on complète seulement ce qui manque (JSON brut, type)
            has_raw, type_id = existing[garmin_id]
            updates = {}
            if not has_raw:
                updates[Activity.raw_data] = raw_json
                updates[Activity.denivele_pos_m] = _float(a.get("elevationGain"))
                updates[Activity.trace_gps] = bool(a.get("hasPolyline"))
            if type_id is None and (new_type := resolve(_type_key(a))):
                updates[Activity.activity_type_id] = new_type
            if updates:
                db.query(Activity).filter_by(garmin_activity_id=garmin_id).update(updates)
            skipped += 1
            continue
        try:
            activity_date = datetime.strptime((a.get("startTimeLocal") or "")[:10], "%Y-%m-%d").date()
        except ValueError:
            continue
        duration_s = a.get("duration") or 0
        distance_m = a.get("distance") or 0
        db.add(Activity(
            user_id=user_id,
            date=activity_date,
            activity_type_id=resolve(_type_key(a)),
            source="garmin",
            garmin_activity_id=garmin_id,
            duree_min=int(duration_s / 60) if duration_s else None,
            calories=a.get("calories"),
            distance_km=round(distance_m / 1000, 2) if distance_m else None,
            freq_cardiaque_moy=_int(a.get("averageHR")),
            notes=a.get("activityName"),
            denivele_pos_m=_float(a.get("elevationGain")),
            trace_gps=bool(a.get("hasPolyline")),
            raw_data=raw_json,
        ))
        existing[garmin_id] = (True, 1)
        imported += 1
    db.commit()
    return imported, skipped


def import_all_activities(api, db: Session, user_id: int, start: int, wait) -> dict:
    """Liste des activités du compte, de la plus récente à la plus ancienne, à partir de la position `start` (sans santé ni tracés).
    `suite` : position à redemander, None quand tout est lu. Ce qui est déjà enregistré le reste si Garmin s'arrête en route."""
    imported, oldest, more = 0, None, start
    for _ in range(ALL_CALLS):
        wait()
        page = api.get_activities(more, ALL_PAGE)
        if isinstance(page, dict):
            page = page.get("activities") or page.get("activityList") or []
        if not page:   # une page incomplète n'est pas forcément la dernière
            return {"imported": imported, "lues": more, "plus_ancienne": oldest, "suite": None}
        imported += sync_activities(db, user_id, page)[0]
        more += len(page)
        oldest = min(filter(None, [oldest, *((a.get("startTimeLocal") or "")[:10] for a in page)]), default=None)
        if more >= ALL_MAX:
            return {"imported": imported, "lues": more, "plus_ancienne": oldest, "suite": None}
    return {"imported": imported, "lues": more, "plus_ancienne": oldest, "suite": more}


# ── Fiche d'une activité : lecture du résumé Garmin déjà stocké (aucun appel réseau) ───────

TRAINING_EFFECT_LABELS = {
    "RECOVERY": "Récupération",
    "BASE": "Endurance de base",
    "TEMPO": "Tempo",
    "THRESHOLD": "Seuil",
    "LACTATE_THRESHOLD": "Seuil lactique",
    "VO2MAX": "VO2 max",
    "ANAEROBIC_CAPACITY": "Capacité anaérobie",
    "SPEED": "Vitesse",
    "NO_BENEFIT": "Aucun bénéfice",
}

PACE_SPORTS = ("running", "walking", "hiking", "trail", "treadmill", "track")


def _num(v, decimals=1):
    try:
        return round(float(v), decimals) if v is not None else None
    except (ValueError, TypeError):
        return None


# Meilleurs temps calculés par Garmin dans l'activité (secondes), du plus court au plus long
FASTEST_SPLITS = (1000, 5000, 10000, 21098, 42195)
WORKOUT_FEEL = {0: "Très faible", 25: "Faible", 50: "Normal", 75: "Fort", 100: "Très fort"}


def _time_in_zones(a: dict, prefix: str) -> list[dict]:
    zones = []
    for z in range(1, 6):
        seconds = _num(a.get(f"{prefix}{z}"), 0)
        if seconds:
            zones.append({"zone": z, "secondes": int(seconds)})
    return zones


def activity_details(a: dict) -> dict:
    """Champs utiles d'un résumé d'activité Garmin ; chaque valeur vaut None si la montre ne la fournit pas."""
    type_key = ((a.get("activityType") or {}).get("typeKey") or "").lower()
    # Ressenti et effort perçu : notés sur la montre en fin de séance (selon le modèle)
    summary = a.get("summaryDTO") if isinstance(a.get("summaryDTO"), dict) else {}

    def pick(key):
        return a.get(key) if a.get(key) is not None else summary.get(key)

    speed = _num(a.get("averageSpeed"), 3)      # m/s
    max_speed = _num(a.get("maxSpeed"), 3)
    distance_m = _num(a.get("distance"), 0)
    is_swim = "swim" in type_key

    zones = _time_in_zones(a, "hrTimeInZone_")
    pace_sport = any(s in type_key for s in PACE_SPORTS)
    gap = _num(a.get("avgGradeAdjustedSpeed"), 3)
    rpe = _num(pick("directWorkoutRpe"), 0)
    feel = _num(pick("directWorkoutFeel"), 0)

    pool = _num(a.get("poolLength"), 1)
    pool_unit = ((a.get("unitOfPoolLength") or {}).get("unitKey") or "meter").lower()
    if pool and pool_unit.startswith("yard"):
        pool = round(pool * 0.9144, 1)

    label = (a.get("trainingEffectLabel") or "").upper()
    return {
        "type_key": type_key or None,
        "nom": a.get("activityName"),
        "description": a.get("description"),
        "lieu": a.get("locationName"),
        "debut": (a.get("startTimeLocal") or "")[:16] or None,
        "duree_s": _num(a.get("duration"), 0),
        "duree_mouvement_s": _num(a.get("movingDuration"), 0),
        "duree_totale_s": _num(a.get("elapsedDuration"), 0),
        "distance_km": round(distance_m / 1000, 2) if distance_m else None,
        "vitesse_moy_kmh": round(speed * 3.6, 1) if speed else None,
        "vitesse_max_kmh": round(max_speed * 3.6, 1) if max_speed else None,
        # Allure en secondes par km (course, marche) ou par 100 m (natation)
        "allure_s_km": round(1000 / speed) if speed and pace_sport else None,
        # Allure ajustée à la pente (GAP) : l'effort à plat équivalent, utile en trail
        "allure_ajustee_s_km": round(1000 / gap) if gap and pace_sport else None,
        "meilleurs_temps": [
            {"distance_m": d, "secondes": int(s)} for d in FASTEST_SPLITS if (s := _num(a.get(f"fastestSplit_{d}"), 0))
        ] if pace_sport else [],
        "allure_s_100m": round(100 / speed) if speed and is_swim else None,
        "denivele_pos_m": _num(a.get("elevationGain"), 0),
        "denivele_neg_m": _num(a.get("elevationLoss"), 0),
        "altitude_min_m": _num(a.get("minElevation"), 0),
        "altitude_max_m": _num(a.get("maxElevation"), 0),
        "calories": _num(a.get("calories"), 0),
        "fc_moy": _num(a.get("averageHR"), 0),
        "fc_max": _num(a.get("maxHR"), 0),
        "zones_fc": zones,
        "effet_aerobie": _num(a.get("aerobicTrainingEffect")),
        "effet_anaerobie": _num(a.get("anaerobicTrainingEffect")),
        "effet_libelle": TRAINING_EFFECT_LABELS.get(label, label.replace("_", " ").capitalize() or None),
        "charge": _num(a.get("activityTrainingLoad"), 0),
        "vo2max": _num(a.get("vO2MaxValue"), 0),
        "cadence_course": _num(a.get("averageRunningCadenceInStepsPerMinute"), 0),
        "cadence_velo": _num(a.get("averageBikingCadenceInRevPerMinute"), 0),
        "foulee_m": round(v / 100, 2) if (v := _num(a.get("avgStrideLength"))) else None,
        # Dynamique de course (ceinture HRM-Pro / Run ou montre compatible)
        "contact_sol_ms": _num(a.get("avgGroundContactTime"), 0),
        "oscillation_cm": _num(a.get("avgVerticalOscillation"), 1),
        "ratio_vertical": _num(a.get("avgVerticalRatio"), 1),
        "equilibre_gauche": _num(a.get("avgGroundContactBalance"), 1),
        "respiration_moy": _num(a.get("avgRespirationRate"), 0),
        "respiration_max": _num(a.get("maxRespirationRate"), 0),
        "effort_percu": round(rpe / 10) if rpe else None,   # 10…100 -> 1…10
        "ressenti": WORKOUT_FEEL.get(int(feel)) if feel is not None else None,
        "endurance_debut": _num(a.get("beginPotentialStamina"), 0),
        "endurance_fin": _num(a.get("endPotentialStamina"), 0),
        "endurance_min": _num(a.get("minAvailableStamina"), 0),
        "zones_puissance": _time_in_zones(a, "powerTimeInZone_"),
        "pas": _num(a.get("steps"), 0),
        "puissance_moy_w": _num(a.get("avgPower"), 0),
        "puissance_norm_w": _num(a.get("normPower"), 0),
        "puissance_max_w": _num(a.get("maxPower"), 0),
        "longueurs": _num(a.get("activeLengths") or a.get("numberOfActiveLengths"), 0),
        "mouvements": _num(a.get("strokes") or a.get("totalNumberOfStrokes"), 0),
        "piscine_m": pool,
        "swolf": _num(a.get("averageSwolf"), 0),
        "tours": _num(a.get("lapCount"), 0),
        "temperature_min": _num(a.get("minTemperature"), 0),
        "temperature_max": _num(a.get("maxTemperature"), 0),
        "minutes_moderees": _num(a.get("moderateIntensityMinutes"), 0),
        "minutes_intenses": _num(a.get("vigorousIntensityMinutes"), 0),
        "sueur_ml": _num(a.get("waterEstimated"), 0),
        "body_battery": _num(a.get("differenceBodyBattery"), 0),
        "reduite": a.get("frigoodReduite"),   # portions retirées dans Frigood (voir garmin_crop)
    }


def recompute_days(db: Session, user_id: int) -> tuple[int, int]:
    """Réapplique l'extraction sur tous les JSON bruts stockés, sans appeler Garmin.
    Retourne (jours recalculés, activités auxquelles un type a été attribué)."""
    days = 0
    for stat in db.query(DailyStat).filter(DailyStat.user_id == user_id, DailyStat.raw_data.isnot(None)):
        try:
            apply_day(stat, json.loads(stat.raw_data))
            days += 1
        except (ValueError, TypeError):
            continue

    resolve = TypeResolver(db)
    typed = 0
    untyped = db.query(Activity).filter(
        Activity.user_id == user_id, Activity.activity_type_id.is_(None), Activity.raw_data.isnot(None),
    )
    for activity in untyped:
        try:
            type_id = resolve(_type_key(json.loads(activity.raw_data)))
        except (ValueError, TypeError):
            continue
        if type_id:
            activity.activity_type_id = type_id
            typed += 1
    db.commit()
    return days, typed


# --- Synchronisation complète (bouton « Synchroniser » et synchro automatique à l'ouverture de l'appli) ---

class GarminSessionExpired(Exception):
    """La session enregistrée ne passe plus : il faut se reconnecter (mot de passe)."""


class GarminUnavailable(Exception):
    """Garmin injoignable, en panne ou qui bloque le serveur : la session enregistrée est gardée."""


def unavailable_http(e: GarminUnavailable) -> HTTPException:
    from app import garmin_auto
    if garmin_auto.is_blocked_error(str(e)):
        garmin_auto.block()
        return HTTPException(status_code=429, detail="GARMIN_BLOQUE")
    return HTTPException(status_code=503, detail="Garmin ne répond pas pour le moment : réessaie plus tard, ta connexion est gardée")


def _causes(e: BaseException | None) -> str:
    """Message d'une erreur et de celles qui l'ont provoquée : garminconnect cache la vraie raison sous un message général."""
    out = []
    while e is not None and len(out) < 6:
        out.append(str(e))
        e = e.__cause__ or e.__context__
    return " < ".join(out)[:500]


_login_locks: dict[int, threading.Lock] = {}
_login_locks_guard = threading.Lock()


def login_with_tokens(user, db: Session):
    """Connexion avec la session enregistrée, sans mot de passe (seul mode utilisé par la synchro automatique).
    La session n'est oubliée que si Garmin la refuse vraiment (GarminSessionExpired), pas pour une coupure (GarminUnavailable).

    Une connexion à la fois par personne : la renouveler annule l'ancienne, et la synchro, les segments et le tracé
    peuvent la demander au même moment."""
    with _login_locks_guard:
        lock = _login_locks.setdefault(user.id, threading.Lock())
    with lock:
        db.refresh(user, ["garmin_tokens"])   # peut-être renouvelée pendant l'attente
        if not user.garmin_tokens:
            raise GarminSessionExpired("Session Garmin oubliée")
        api = _login(user, db)
        save_tokens(user, api, db)
        return api


def _login(user, db: Session):
    from garminconnect import Garmin, GarminConnectAuthenticationError

    tokens = user.garmin_tokens
    for last_try in (False, True):
        api = Garmin()
        try:
            # Les tokens doivent être passés à login() : chargés à part, login() redemanderait email et mot de passe
            api.login(tokenstore=tokens)
            return api
        except Exception as e:
            reason = _causes(e)
            expired = not api.client.di_refresh_token   # session enregistrée illisible
            renewed = False
            if not expired and re.search(r"\b401\b", reason):
                # Refusée… ou renouvellement raté à cause d'une coupure : on le redemande pour en être sûr
                try:
                    api.client._refresh_di_token()
                    renewed = True
                    expired = last_try   # renouvelée, et pourtant toujours refusée
                except GarminConnectAuthenticationError as refused:
                    reason = _causes(refused)
                    expired = bool(re.search(r"\b40[01]\b", str(refused)))
                except Exception as other:
                    reason = _causes(other)
            if expired:
                user.garmin_tokens = None
                db.commit()
                raise GarminSessionExpired(reason) from e
            # Session renouvelée juste avant la coupure : l'ancienne ne marcherait plus
            save_tokens(user, api, db)
            tokens = user.garmin_tokens
            if not renewed:
                raise GarminUnavailable(reason) from e
    raise GarminUnavailable("Garmin ne répond pas")


def save_tokens(user, api, db: Session):
    """Enregistre la session Garmin (JSON), y compris après un rafraîchissement automatique du token."""
    tokens = api.client.dumps()
    # Rien de nouveau de ce côté : un autre appel a pu renouveler la session entre-temps, ne pas l'écraser
    if tokens == getattr(api, "saved_tokens", None):
        return
    if tokens != user.garmin_tokens:
        user.garmin_tokens = tokens
        db.commit()
    api.saved_tokens = tokens


def run_sync(api, db: Session, user, today: date, history_days: int | None = None, auto: bool = False) -> dict:
    if history_days:
        start = today - timedelta(days=history_days - 1)
        raw_activities = api.get_activities_by_date(start.isoformat(), today.isoformat())
    else:
        raw_activities = api.get_activities(0, 50)
    if isinstance(raw_activities, dict):
        raw_activities = raw_activities.get("activities") or raw_activities.get("activityList") or []
    imported, skipped = sync_activities(db, user.id, raw_activities or [])

    todo = days_to_sync(db, user.id, today, history_days)
    stats_days = sync_days(api, db, user.id, todo[:BATCH_DAYS])

    # Balance et forme : facultatives (pas de balance, montre qui ne gère pas un indicateur…)
    from app.garmin_body import sync_body, sync_fitness
    weigh_ins = 0
    try:
        weigh_ins = sync_body(api, db, user, today, history_days)
    except Exception:
        db.rollback()
    try:
        sync_fitness(api, db, user, today)
    except Exception:
        db.rollback()
    try:
        from app.garmin_workouts import sync_hr_zones
        sync_hr_zones(api, db, user)
    except Exception:
        db.rollback()
    # Séances faites : on les retire de la montre (avec la session déjà ouverte)
    workouts_removed = 0
    try:
        from app.garmin_workouts import remove_done_workouts
        workouts_removed = remove_done_workouts(api, db, user, today)
    except Exception:
        db.rollback()
    # Séances modifiées ou déplacées depuis leur envoi, quand la montre n'avait pas pu être mise à jour
    try:
        from app.garmin_workouts import resend_changed
        resend_changed(api, db, user, today)
    except Exception:
        db.rollback()
    # Onglet Activité : tracé des dernières sorties, pour l'aperçu de la carte dans la liste
    try:
        from app.garmin_track import fetch_recent
        fetch_recent(api, db, user, today)
    except Exception:
        db.rollback()
    save_tokens(user, api, db)
    user.garmin_last_sync_at = datetime.utcnow()
    user.garmin_last_sync_auto = auto
    user.garmin_last_sync_activities = imported
    user.garmin_last_sync_days = stats_days
    db.commit()
    return {"imported": imported, "skipped": skipped, "stats_days": stats_days, "remaining_days": len(todo) - stats_days,
            "weigh_ins": weigh_ins, "workouts_removed": workouts_removed}
