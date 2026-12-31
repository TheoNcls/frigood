"""Objectif de calories du jour selon le sport : une part des calories dépensées s'ajoute à l'objectif de base.

L'objectif de base couvre déjà le corps au repos, alors que Garmin compte aussi le repos pendant la séance : on ne garde
que la dépense en plus. Le total ajouté va surtout aux glucides (le carburant de l'effort) ; les protéines ne changent pas.
"""
import json
from collections import defaultdict
from datetime import date, datetime, timedelta
from statistics import median

from sqlalchemy.orm import Session, undefer

from app.garmin_body import latest_weight
from app.garmin_crop import MARK
from app.garmin_track import number
from app.garmin_workouts import _estimate_s
from app.models import Activity, Task, TaskCompletion, User
from app.push_service import now_local
from app.routers.tasks import occurrences

CARB_SHARE = 0.75          # le reste en lipides
DEFAULT_WEIGHT_KG = 70     # sans pesée, seulement pour estimer le repos pendant la séance
AVERAGE_DAYS = 28
SIMILAR_DAYS = 180         # durée et dépense d'une séance prévue : celles des dernières du même sport
SIMILAR_MAX = 10


def active_kcal(activity: Activity, weight: float | None) -> float:
    """Calories de l'activité sans celles que le corps aurait dépensées au repos."""
    kcal = activity.calories or 0
    try:
        raw = json.loads(activity.raw_data) if activity.raw_data else None
    except ValueError:
        raw = None
    if not raw or kcal <= 0:
        return kcal   # saisie à la main : prise telle quelle
    duration = number(raw.get("duration")) or (activity.duree_min or 0) * 60
    rest = number(raw.get("bmrCalories"))
    if rest is None:
        rest = duration / 3600 * (weight or DEFAULT_WEIGHT_KG)   # environ 1 kcal par kg et par heure
    elif cut := number((raw.get(MARK) or {}).get("duree_s")):
        rest *= duration / (duration + cut)   # activité réduite : Garmin compte le repos sur l'activité entière
    return max(kcal - rest, 0)


def _activities(db: Session, user_id: int, start: date, end: date) -> list[Activity]:
    return (db.query(Activity).options(undefer(Activity.raw_data))
            .filter(Activity.user_id == user_id, Activity.date >= start, Activity.date <= end).all())


def _by_day(activities: list[Activity], weight: float | None) -> dict[date, float]:
    out: dict[date, float] = defaultdict(float)
    for a in activities:
        out[a.date] += active_kcal(a, weight)
    return out


def bonus(user: User, sport_kcal: float) -> int:
    """À ajouter à l'objectif, arrondi à 10 kcal ; jamais moins que l'objectif de base."""
    extra = sport_kcal * (user.sport_kcal_pct or 0) / 100 - (user.sport_kcal_inclus or 0)
    return max(0, round(extra / 10) * 10) if user.sport_kcal_pct else 0


def targets(user: User, extra: int) -> dict:
    def plus(base: float | None, more: float) -> float | None:
        return round(base + more) if base and more else base

    return {
        "calories": plus(user.calories_cible, extra), "proteines": user.proteines_cible,
        "glucides": plus(user.glucides_cible, extra * CARB_SHARE / 4), "lipides": plus(user.lipides_cible, extra * (1 - CARB_SHARE) / 9),
    }


def _planned_seconds(raw: str | None) -> int | None:
    """Durée d'une séance de course détaillée ; None si elle ne le dit pas."""
    try:
        steps = json.loads(raw) if raw else None
    except ValueError:
        return None
    if not isinstance(steps, list) or not steps:
        return None
    return sum(s["repetitions"] * sum(_estimate_s(x) for x in s["etapes"]) if s.get("type") == "repetition" else _estimate_s(s) for s in steps)


def planned(db: Session, user: User, day: date, weight: float | None) -> list[dict]:
    """Séances de sport prévues ce jour-là et pas encore faites, avec leur durée et leur dépense probables."""
    tasks = db.query(Task).filter(Task.user_id == user.id, Task.activity_type_id.isnot(None), Task.date <= day).all()
    tasks = [t for t in tasks if occurrences(t, day, day)]
    if not tasks:
        return []
    settled = {c.task_id for c in db.query(TaskCompletion).filter(TaskCompletion.task_id.in_([t.id for t in tasks]), TaskCompletion.date == day)}
    done = {type_id for (type_id,) in db.query(Activity.activity_type_id).filter(Activity.user_id == user.id, Activity.date == day)}
    out = []
    for t in tasks:
        if t.id in settled or t.activity_type_id in done:
            continue
        similar = (db.query(Activity).options(undefer(Activity.raw_data))
                   .filter(Activity.user_id == user.id, Activity.activity_type_id == t.activity_type_id, Activity.duree_min > 0,
                           Activity.date >= day - timedelta(days=SIMILAR_DAYS), Activity.date < day)
                   .order_by(Activity.date.desc()).limit(SIMILAR_MAX).all())
        seconds = _planned_seconds(t.seance)
        minutes = round(seconds / 60) if seconds else round(median(a.duree_min for a in similar)) if similar else None
        rates = [active_kcal(a, weight) / a.duree_min for a in similar if a.calories]
        out.append({
            "task_id": t.id, "titre": t.titre, "heure": t.heure, "type_nom": t.activity_type.nom if t.activity_type else None,
            "duree_min": minutes, "kcal": round(median(rates) * minutes / 10) * 10 if rates and minutes else None,
        })
    return sorted(out, key=lambda p: p["heure"] or "")


def _finished(activity: Activity) -> dict | None:
    """Heure de fin d'une activité (heure du lieu) ; None si on ne la connaît pas."""
    try:
        raw = json.loads(activity.raw_data) if activity.raw_data else {}
        start = datetime.fromisoformat(str(raw.get("startTimeLocal"))[:19])
    except ValueError:
        return None
    seconds = number(raw.get("elapsedDuration")) or number(raw.get("duration")) or 0
    return {"id": activity.id, "nom": activity.notes, "duree_min": activity.duree_min, "fin": (start + timedelta(seconds=seconds)).isoformat(timespec="minutes")}


def day_targets(db: Session, user: User, start: date, end: date) -> dict:
    today = now_local().date()
    weight = latest_weight(db, user.id)
    activities = _activities(db, user.id, start, end)
    sport = _by_day(activities, weight)
    days = []
    for i in range((end - start).days + 1):
        d = start + timedelta(days=i)
        extra = bonus(user, sport[d])
        days.append({"date": d, "sport_kcal": round(sport[d]), "ajout_kcal": extra, **targets(user, extra)})
    out = {"jours": days, "poids_kg": weight, "prevu": [], "faites": []}
    if start <= today <= end:
        out["faites"] = [f for a in activities if a.date == today and (f := _finished(a))]
        out["prevu"] = planned(db, user, today, weight)
        for p in out["prevu"]:
            # Ce que l'objectif deviendrait une fois cette séance faite
            p["ajout_kcal"] = bonus(user, sport[today] + p["kcal"]) - bonus(user, sport[today]) if p["kcal"] else 0
    return out


def daily_average(db: Session, user: User) -> int:
    """Sport par jour en moyenne sur les 4 dernières semaines (sans aujourd'hui), jours de repos compris."""
    today = now_local().date()
    by_day = _by_day(_activities(db, user.id, today - timedelta(days=AVERAGE_DAYS), today - timedelta(days=1)), latest_weight(db, user.id))
    return round(sum(by_day.values()) / AVERAGE_DAYS)
