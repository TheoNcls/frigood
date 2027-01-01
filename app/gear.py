"""Matériel : kilomètres faits par chaque paire de chaussures, vélo ou pièce, d'après les activités.

Rien n'est à noter après une sortie : chaque activité va à la paire (ou au vélo) la plus récente prévue pour ce sport ce jour-là.
Une correction faite sur une activité l'emporte. Une pièce suit son vélo entre ses deux dates.
"""
import logging
from collections import defaultdict
from datetime import date, datetime, timedelta

from sqlalchemy import or_
from sqlalchemy.orm import Session, selectinload

from app.models import Activity, ActivityGear, ActivityType, Gear
from app.sport_records import sport_of

log = logging.getLogger("frigood.gear")

ONE_AT_A_TIME = ("chaussures", "velo")     # une seule paire, un seul vélo par sortie ; le reste peut se cumuler
SOON = 0.85                                # part de la limite où l'on commence à prévenir
RATE_DAYS = 56                             # rythme : les 8 dernières semaines
FOOT_NAMES = ("course à pied", "course a pied", "footing", "jogging", "trail")   # types ajoutés à la main, sans clé Garmin
BIKE_NAMES = ("vélo", "velo", "vtt", "cyclisme", "gravel")
ICONS = {"chaussures": "👟", "velo": "🚴", "piece": "🔧", "autre": "🎒"}


def suits(kind: ActivityType) -> str | None:
    """Matériel proposé d'office pour ce sport."""
    key, name = (kind.garmin_type_key or "").lower(), kind.nom.lower()
    if sport_of(key) == "course" or "treadmill" in key or "indoor_running" in key or not key and any(w in name for w in FOOT_NAMES):
        return "chaussures"
    if sport_of(key) == "velo" or not key and any(w in name for w in BIKE_NAMES):
        return "velo"
    return None


def owned(db: Session, user_id: int) -> list[Gear]:
    return db.query(Gear).options(selectinload(Gear.sports)).filter(Gear.user_id == user_id).order_by(Gear.debut.desc(), Gear.id.desc()).all()


def _covers(g: Gear, day: date) -> bool:
    return g.debut <= day and (g.fin is None or day <= g.fin)


def _automatic(gears: list[Gear], day: date, type_id: int | None) -> list[Gear]:
    """Sans correction : la paire et le vélo les plus récents pour ce sport, et tout le reste prévu pour lui. `gears` : le plus récent d'abord."""
    out, taken = [], set()
    for g in gears:
        if g.genre == "piece" or g.genre in taken or not _covers(g, day) or all(s.id != type_id for s in g.sports):
            continue
        out.append(g)
        if g.genre in ONE_AT_A_TIME:
            taken.add(g.genre)
    return out


def used(gears: list[Gear], day: date, type_id: int | None, choices: dict[int, bool]) -> list[Gear]:
    """Matériel d'une activité, corrections comprises (`choices` : matériel → utilisé ou non), pièces du vélo à part."""
    chosen = [g for g in gears if choices.get(g.id)]
    decided = {g.genre for g in chosen if g.genre in ONE_AT_A_TIME}
    return chosen + [g for g in _automatic(gears, day, type_id) if g.id not in choices and g.genre not in decided]


def _choices(db: Session, user_id: int) -> dict[int, dict[int, bool]]:
    out: dict[int, dict[int, bool]] = defaultdict(dict)
    for activity_id, gear_id, on in (db.query(ActivityGear.activity_id, ActivityGear.gear_id, ActivityGear.utilise)
                                     .join(Gear, Gear.id == ActivityGear.gear_id).filter(Gear.user_id == user_id)):
        out[activity_id][gear_id] = on
    return out


def wear(db: Session, user_id: int, today: date) -> list[dict]:
    """Chaque objet avec ses kilomètres, son rythme et ce qu'il lui reste avant la limite."""
    gears = owned(db, user_id)
    if not gears:
        return []
    choices = _choices(db, user_id)
    parts = defaultdict(list)
    for g in gears:
        if g.genre == "piece":
            parts[g.parent_id].append(g)
    sums = {g.id: {"km": 0.0, "sorties": 0, "min": 0, "d_plus": 0.0, "recent": 0.0, "derniere": None} for g in gears}
    # Une correction peut viser une sortie d'avant le premier jour : elle compte aussi
    first = min(g.debut for g in gears)
    query = (db.query(Activity.id, Activity.date, Activity.activity_type_id, Activity.distance_km, Activity.duree_min, Activity.denivele_pos_m)
             .filter(Activity.user_id == user_id, Activity.date <= today, or_(Activity.date >= first, Activity.id.in_(list(choices)))))
    for id_, day, type_id, km, minutes, climb in query:
        for g in used(gears, day, type_id, choices.get(id_, {})):
            for target in [g, *(p for p in parts[g.id] if _covers(p, day))]:
                s = sums[target.id]
                s["km"] += km or 0
                s["sorties"] += 1
                s["min"] += minutes or 0
                s["d_plus"] += climb or 0
                s["derniere"] = max(s["derniere"] or day, day)
                if day > today - timedelta(days=RATE_DAYS):
                    s["recent"] += km or 0
    return [_state(g, sums[g.id], today) for g in gears]


def _state(g: Gear, s: dict, today: date) -> dict:
    km = g.km_depart + s["km"]
    # Tout neuf : le rythme se lit sur ses premiers jours, deux semaines au moins
    weeks = min(RATE_DAYS, max(14, (today - g.debut).days + 1)) / 7
    rate = s["recent"] / weeks if not g.fin else 0
    left = g.limite_km - km if g.limite_km else None
    state = None
    if left is not None and not g.fin:
        state = "a_changer" if left <= 0 else "bientot" if km >= g.limite_km * SOON else "ok"
    return {
        "id": g.id, "nom": g.nom, "genre": g.genre, "parent_id": g.parent_id, "debut": g.debut, "fin": g.fin, "km_depart": g.km_depart, "limite_km": g.limite_km,
        "sports": [t.id for t in g.sports], "km": round(km, 1), "sorties": s["sorties"], "duree_min": s["min"], "denivele_m": round(s["d_plus"]), "derniere": s["derniere"],
        "km_semaine": round(rate, 1), "etat": state,
        "jours_restants": round(left / rate * 7) if left and left > 0 and rate >= 1 else None,
    }


def practised(db: Session, user_id: int) -> list[dict]:
    """Sports pratiqués, le plus fréquent d'abord, avec le matériel qui leur va d'office."""
    counts: dict[int, int] = defaultdict(int)
    for (type_id,) in db.query(Activity.activity_type_id).filter(Activity.user_id == user_id, Activity.activity_type_id.isnot(None)):
        counts[type_id] += 1
    kinds = db.query(ActivityType).filter(ActivityType.id.in_(counts)).all() if counts else []
    return [{"id": t.id, "nom": t.nom, "nombre": counts[t.id], "pour": suits(t)} for t in sorted(kinds, key=lambda t: (-counts[t.id], t.nom))]


def of_activity(db: Session, activity: Activity) -> list[dict]:
    """Matériel qu'on peut choisir pour cette activité, et celui qui lui est compté."""
    gears = [g for g in owned(db, activity.user_id) if g.genre != "piece"]
    choices = {i: on for i, on in db.query(ActivityGear.gear_id, ActivityGear.utilise).filter(ActivityGear.activity_id == activity.id)}
    on = {g.id for g in used(gears, activity.date, activity.activity_type_id, choices)}
    kind = suits(activity.activity_type) if activity.activity_type else None
    # Des chaussures pour une sortie à vélo : pas proposées, sauf prévues pour ce sport
    return [{"id": g.id, "nom": g.nom, "genre": g.genre, "utilise": g.id in on} for g in gears
            if g.id in on or (_covers(g, activity.date) and (g.genre == kind or any(s.id == activity.activity_type_id for s in g.sports)))]


def choose(db: Session, activity: Activity, gear: Gear, on: bool):
    """Correction : ce matériel a servi (à la place de l'autre paire), ou n'a pas servi."""
    gears = owned(db, activity.user_id)
    mine = db.query(ActivityGear).filter(ActivityGear.activity_id == activity.id)
    same = [g.id for g in gears if g.genre == gear.genre] if gear.genre in ONE_AT_A_TIME else [gear.id]
    mine.filter(ActivityGear.gear_id.in_(same)).delete(synchronize_session=False)
    usual = {g.id for g in _automatic(gears, activity.date, activity.activity_type_id)}
    if on and gear.id not in usual:
        db.add(ActivityGear(activity_id=activity.id, gear_id=gear.id, utilise=True))
    elif not on:
        # Sans quoi la règle en remettrait une
        db.add_all([ActivityGear(activity_id=activity.id, gear_id=i, utilise=False) for i in same if i in usual])


# --- Notification ---

DAYTIME = range(9, 21)
CHECK_EVERY = timedelta(hours=1)
_last_check: datetime | None = None


def run_gear_alerts(db: Session, now: datetime | None = None) -> int:
    """Prévient une seule fois quand une limite est atteinte. Regardé une fois par heure, en journée."""
    global _last_check
    from app.push_service import enabled, now_local, send_to_user

    now = now or now_local()
    if not enabled() or now.hour not in DAYTIME or (_last_check and timedelta(0) <= now - _last_check < CHECK_EVERY):
        return 0
    _last_check = now
    watched = db.query(Gear.user_id).filter(Gear.limite_km.isnot(None), Gear.fin.is_(None), Gear.alerte_le.is_(None)).distinct().all()
    sent = 0
    for (user_id,) in watched:
        for g in wear(db, user_id, now.date()):
            if g["etat"] != "a_changer":
                continue
            # Réservé avant l'envoi : même lancé deux fois en parallèle, la notification ne part qu'une fois
            reserved = db.query(Gear).filter(Gear.id == g["id"], Gear.alerte_le.is_(None)).update({Gear.alerte_le: now.date()}, synchronize_session=False)
            db.commit()
            if reserved:
                sent += send_to_user(db, user_id, {
                    "title": f"{ICONS.get(g['genre'], '🎒')} {g['nom']} : {round(g['km'])} km", "url": "/activites/materiel", "tag": f"gear-{g['id']}",
                    "body": f"La limite de {round(g['limite_km'])} km que tu as choisie est atteinte : regarde leur état." if g["genre"] == "chaussures"
                    else f"La limite de {round(g['limite_km'])} km que tu as choisie est atteinte : pense à vérifier."})
    return sent
