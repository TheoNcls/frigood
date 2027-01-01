"""Records (meilleurs temps, plus longues sorties) et progression de l'allure à même fréquence cardiaque.

Tout vient des résumés Garmin déjà en base (aucun appel à Garmin) ; pour le vélo, dont Garmin ne donne pas les meilleurs temps,
des parcours déjà récupérés (voir track_resume).
"""
import json
import math
from datetime import date, timedelta
from statistics import median

from sqlalchemy.orm import Session, joinedload, undefer

from app.garmin_service import FASTEST_SPLITS
from app.garmin_track import number
from app.models import Activity, ActivityTrack, ActivityType, DailyStat, User
from app.push_service import now_local

SPORTS = {"course": "Course", "velo": "Vélo", "marche": "Marche et rando", "natation": "Natation"}
# À l'intérieur, la distance est estimée par la montre ou l'appareil ; avec un moteur, ce n'est pas un record
NOT_COMPARABLE = ("treadmill", "indoor", "virtual", "motor", "e_bike", "ebike")
BIKE_LENGTHS = (5000, 10_000, 20_000, 40_000, 100_000)
# Plus rapide que ça : une partie en voiture ou un saut du GPS, pas un record (temps juste sous les records du monde, en secondes)
RUN_FLOORS = {1000: 130, 5000: 750, 10_000: 1560, 21098: 3380, 42195: 7170}
MAX_KMH = {"course": 24, "marche": 14, "velo": 60, "natation": 8}
PODIUM = 3
# Même garde-fou pour les meilleures allures tenues : (jusqu'à cette durée en secondes, mètres par seconde au plus). En vélo, les descentes comptent
HOLD_LIMITS = {"course": ((300, 7.7), (1200, 6.7), (math.inf, 6.4)), "velo": ((300, 25), (1200, 18), (math.inf, 16.7))}
MAX_WATTS = 2000

MIN_STEADY_S, MIN_STEADY_M = 20 * 60, 3000
FLAT_M_PER_KM = 15        # au-delà, l'allure brute ne se compare plus (sauf allure ajustée à la pente)
HR_AROUND = 15
RECENT, BEFORE = timedelta(days=42), timedelta(days=90)
MIN_RUNS = 3


def sport_of(key: str | None) -> str | None:
    """Famille de sport où les sorties se comparent entre elles."""
    key = (key or "").lower()
    if not key or any(w in key for w in NOT_COMPARABLE):
        return None
    if "swim" in key:
        return "natation"
    if any(w in key for w in ("cycling", "biking", "bike", "ride")):
        return "velo"
    if any(w in key for w in ("walking", "hiking", "rucking")):
        return "marche"
    if any(w in key for w in ("running", "trail", "track")):
        return "course"
    return None


# Sports d'endurance : affichés d'office dans l'onglet Activité. Ni remontées mécaniques ni moteur, qui faussent le dénivelé
ENDURANCE = ("running", "_run", "cycling", "biking", "bike", "ride", "cyclocross", "mtb", "walking", "hiking", "rucking", "mountaineering", "swim", "rowing", "kayak",
             "paddl", "cross_country_ski", "skate_ski", "backcountry", "snow_shoe", "skating", "elliptical", "stair_climbing", "multi_sport", "triathlon", "duathlon")
NOT_ENDURANCE = ("motor", "downhill", "resort")
# Types ajoutés à la main, sans clé Garmin
ENDURANCE_NAMES = ("course à pied", "course a pied", "footing", "jogging", "trail", "vélo", "velo", "vtt", "cyclisme", "gravel", "marche", "rando", "natation", "nage",
                   "aviron", "rameur", "ski de fond", "raquettes", "alpinisme", "triathlon", "elliptique")


def is_endurance(kind: ActivityType) -> bool:
    if key := (kind.garmin_type_key or "").lower():
        return any(w in key for w in ENDURANCE) and not any(w in key for w in NOT_ENDURANCE)
    return any(w in kind.nom.lower() for w in ENDURANCE_NAMES)


def read(activity: Activity) -> dict:
    """Chiffres d'une activité, qu'elle vienne de Garmin ou soit saisie à la main."""
    try:
        raw = json.loads(activity.raw_data) if activity.raw_data else {}
    except ValueError:
        raw = {}
    key = ((raw.get("activityType") or {}).get("typeKey")) or (activity.activity_type.garmin_type_key if activity.activity_type else None)
    distance = number(raw.get("distance")) or (activity.distance_km or 0) * 1000
    seconds = number(raw.get("duration")) or (activity.duree_min or 0) * 60
    return {"id": activity.id, "date": activity.date, "nom": activity.notes or (activity.activity_type.nom if activity.activity_type else None) or "Activité",
            "sport": sport_of(key), "distance": distance, "secondes": seconds, "d_plus": number(raw.get("elevationGain")) or activity.denivele_pos_m or 0,
            "fc": number(raw.get("averageHR")), "raw": raw}


def load(db: Session, user_id: int, sport: str | None = None) -> list[dict]:
    query = db.query(Activity).options(undefer(Activity.raw_data), joinedload(Activity.activity_type)).filter(Activity.user_id == user_id)
    if sport:   # les autres ne sont pas lues : leur détail est volumineux
        query = query.filter(Activity.activity_type_id.in_([t.id for t in db.query(ActivityType) if sport_of(t.garmin_type_key) == sport]))
    return [r for r in map(read, query.order_by(Activity.date, Activity.garmin_activity_id, Activity.id)) if r["sport"]]


def suspicious(r: dict) -> bool:
    """Sans doute une partie en voiture : rien de cette activité ne compte tant qu'elle n'est pas réduite."""
    fastest = number(r["raw"].get("fastestSplit_1000"))
    if fastest and (r["sport"] == "course" and fastest < RUN_FLOORS[1000] or r["sport"] == "marche" and fastest < 3600 / MAX_KMH["marche"]):
        return True
    return bool(r["secondes"] and r["distance"] / r["secondes"] * 3.6 > MAX_KMH[r["sport"]])


def _record(key: str, label: str, unit: str, entries: list[tuple[dict, float]], lowest: bool) -> dict | None:
    """`entries` dans l'ordre des dates. Garde le podium, et l'ancien record (celui battu par le premier)."""
    entries = [(r, v) for r, v in entries if v]
    if not entries:
        return None
    ranked = sorted(entries, key=lambda e: (e[1] if lowest else -e[1], e[0]["date"], e[0]["id"]))
    best = ranked[0][0]
    before = [e for e in ranked if (e[0]["date"], e[0]["id"]) < (best["date"], best["id"])]
    show = lambda r, v: {"id": r["id"], "date": r["date"], "nom": r["nom"], "valeur": round(v)}
    return {"cle": key, "libelle": label, "unite": unit, "meilleurs": [show(r, v) for r, v in ranked[:PODIUM]],
            "precedent": show(*before[0]) if before else None}


def _label(metres: int) -> str:
    return {21098: "Semi-marathon", 42195: "Marathon"}.get(metres) or f"{metres // 1000} km"


def records(db: Session, user_id: int, rows: list[dict], sport: str) -> tuple[list[dict], list[dict]]:
    """Records d'un sport, et activités mises de côté parce qu'une partie semble faite en voiture."""
    mine = [r for r in rows if r["sport"] == sport]
    aside = [r for r in mine if suspicious(r)]
    ids = {r["id"] for r in aside}
    mine = [r for r in mine if r["id"] not in ids]
    out = []
    if sport == "course":
        for m in FASTEST_SPLITS:
            entries = [(r, number(r["raw"].get(f"fastestSplit_{m}"))) for r in mine]
            out.append(_record(f"temps_{m}", _label(m), "s", [(r, s) for r, s in entries if s and s >= RUN_FLOORS[m]], lowest=True))
    if sport == "velo":
        efforts = {i: json.loads(x)["efforts"] for i, x in db.query(ActivityTrack.activity_id, ActivityTrack.resume)
                   .filter(ActivityTrack.activity_id.in_([r["id"] for r in mine]), ActivityTrack.resume.isnot(None))}
        for m in BIKE_LENGTHS:
            entries = [(r, efforts.get(r["id"], {}).get(str(m))) for r in mine]
            out.append(_record(f"temps_{m}", _label(m), "s", [(r, s) for r, s in entries if s and m / s * 3.6 <= MAX_KMH["velo"] + 10], lowest=True))
    out.append(_record("distance", "Plus longue distance", "m", [(r, r["distance"]) for r in mine], lowest=False))
    out.append(_record("duree", "Plus longue durée", "s", [(r, r["secondes"]) for r in mine], lowest=False))
    if sport != "natation":
        out.append(_record("d_plus", "Plus grand dénivelé", "m+", [(r, r["d_plus"]) for r in mine if r["d_plus"] >= 30], lowest=False))
    return [r for r in out if r], [{"id": r["id"], "date": r["date"], "nom": r["nom"]} for r in reversed(aside)]


def holds(db: Session, user_id: int, rows: list[dict], sport: str, today: date) -> dict | None:
    """Meilleure allure (ou puissance) tenue pendant 1 min, 5 min, 1 h…, par période : 12 derniers mois, 12 d'avant, chaque année, et depuis le début."""
    if sport not in HOLD_LIMITS:
        return None
    mine = {r["id"]: r for r in rows if r["sport"] == sport and not suspicious(r)}
    limits = HOLD_LIMITS[sport]
    measures: dict[str, list[tuple[dict, dict[int, float]]]] = {"vitesse": [], "plat": [], "watts": []}
    for id_, text in (db.query(ActivityTrack.activity_id, ActivityTrack.resume).filter(ActivityTrack.activity_id.in_(mine), ActivityTrack.resume.isnot(None))):
        kept = json.loads(text)
        for key, source in (("vitesse", "tenues"), ("plat", "tenues_plat")):
            speeds = {int(s): m / int(s) for s, m in (kept.get(source) or {}).items()}
            fast = {s for s, v in speeds.items() if v > next(top for until, top in limits if s <= until)}
            if speeds and not any(s >= 300 for s in fast):   # trop vite pendant plusieurs minutes : une partie en voiture, rien ne compte
                measures[key].append((mine[id_], {s: v for s, v in speeds.items() if s not in fast}))
        if sport == "velo" and kept.get("watts"):
            measures["watts"].append((mine[id_], {int(s): w for s, w in kept["watts"].items() if w <= MAX_WATTS}))
    year = timedelta(days=365)
    periods = [("12m", "12 derniers mois", today - year, today), ("12m_avant", "12 mois d'avant", today - 2 * year, today - year)]
    periods += [(str(y), str(y), date(y - 1, 12, 31), date(y, 12, 31)) for y in sorted({r["date"].year for r in mine.values()}, reverse=True)]
    periods.append(("toujours", "Depuis le début", date.min, today))
    out = []
    for key, found in measures.items():
        shown = []
        for code, name, after, until in periods:
            best: dict[int, tuple[float, dict]] = {}
            for r, values in found:
                if after < r["date"] <= until:
                    for s, v in values.items():
                        if s not in best or v > best[s][0]:
                            best[s] = (v, r)
            if best:
                shown.append({"cle": code, "nom": name, "valeurs": [{"duree_s": s, "valeur": round(v, 3), "id": r["id"], "date": r["date"], "nom": r["nom"]}
                                                                   for s, (v, r) in sorted(best.items())]})
        if shown:
            out.append({"cle": key, "periodes": shown})
    return {"mesures": out} if out else None


def _resting_hr(db: Session, user: User) -> float:
    values = [v for (v,) in db.query(DailyStat.bpm_repos).filter(DailyStat.user_id == user.id, DailyStat.bpm_repos.isnot(None))]
    return median(values) if values else (user.zones_fc or {}).get("fc_repos") or 55


def progress(db: Session, user: User, rows: list[dict]) -> dict | None:
    """Allure de chaque course ramenée à une même fréquence cardiaque : plus rapide au même cœur = plus en forme.

    La vitesse suit à peu près l'effort au-dessus du repos : sortie à 145 bpm ou à 155, on ramène les deux à la même valeur.
    """
    steady = []
    for r in rows:
        if r["sport"] != "course" or not r["fc"] or r["secondes"] < MIN_STEADY_S or r["distance"] < MIN_STEADY_M or suspicious(r):
            continue
        adjusted = number(r["raw"].get("avgGradeAdjustedSpeed"))
        if not adjusted and r["d_plus"] / (r["distance"] / 1000) > FLAT_M_PER_KM:
            continue
        steady.append((r, adjusted or r["distance"] / r["secondes"]))
    if not steady:
        return None
    rest = _resting_hr(db, user)
    target = round(median(r["fc"] for r, _ in steady) / 5) * 5
    points = [{"id": r["id"], "date": r["date"], "nom": r["nom"], "fc": round(r["fc"]),
               "allure_s_km": round(1000 / (speed * (target - rest) / (r["fc"] - rest)), 1)}
              for r, speed in steady if abs(r["fc"] - target) <= HR_AROUND and r["fc"] > rest + 20 and target > rest + 20]
    if not points:
        return None
    today = now_local().date()
    recent = [p["allure_s_km"] for p in points if p["date"] > today - RECENT]
    before = [p["allure_s_km"] for p in points if today - RECENT - BEFORE < p["date"] <= today - RECENT]
    return {"fc": target, "sorties": points,
            "recent": round(median(recent)) if len(recent) >= MIN_RUNS else None, "avant": round(median(before)) if len(before) >= MIN_RUNS else None}


def held_by(records_: list[dict], activity_id: int) -> list[dict]:
    """Places de cette activité dans les records, avec l'ancien record quand elle est première."""
    out = []
    for r in records_:
        for rank, m in enumerate(r["meilleurs"], 1):
            # Première sortie du sport, ou presque : tout serait un record
            if m["id"] == activity_id and (rank > 1 or len(r["meilleurs"]) > 1):
                out.append({"cle": r["cle"], "libelle": r["libelle"], "unite": r["unite"], "rang": rank, "valeur": m["valeur"],
                            "precedent": r["precedent"] if rank == 1 else None})
    return out
