"""Ce qu'on tire une fois pour toutes des points d'un parcours : meilleurs temps, et tracé à pas régulier pour reconnaître un
même parcours. Calculé à la première lecture, puis gardé dans `activity_tracks.resume` (vidé quand l'activité est réduite).
"""
import json
import math
import time

from sqlalchemy.orm import Session

from app.garmin_crop import best_time, cut_points, filled
from app.models import Activity, ActivityTrack

EFFORTS = (1000, 5000, 10_000, 20_000, 40_000, 100_000)
STEP_M = 75
MIN_POINTS, MAX_POINTS = 50, 400
EARTH = 111_320   # mètres par degré de latitude
BUDGET_S = 1.5    # par demande : le reste au prochain passage


def kept_points(track: ActivityTrack) -> dict:
    """Points de l'activité, sans les portions retirées."""
    points = json.loads(track.points)
    cuts = json.loads(track.coupes) if track.coupes else []
    return cut_points(points, cuts)[0] if cuts else points


def positions(points: dict) -> tuple[list[int], list[float], list[float], list[float]]:
    """Index des points placés, coordonnées en mètres (autour du premier) et distance parcourue sur la carte."""
    lat, lon = points.get("lat") or [], points.get("lon") or []
    index = [i for i, (a, o) in enumerate(zip(lat, lon)) if a is not None and o is not None]
    if len(index) < 2:
        return [], [], [], []
    squeeze = math.cos(math.radians(lat[index[0]])) * EARTH
    x = [lon[i] * squeeze for i in index]
    y = [lat[i] * EARTH for i in index]
    along = [0.0]
    for k in range(1, len(index)):
        along.append(along[-1] + math.hypot(x[k] - x[k - 1], y[k] - y[k - 1]))
    return index, x, y, along


def regular_line(points: dict) -> tuple[list[list[float]], float]:
    """Tracé rééchantillonné à pas régulier : deux passages au même endroit donnent des points comparables."""
    index, _, _, along = positions(points)
    total = along[-1] if along else 0
    if total < 500:
        return [], total
    n = min(MAX_POINTS, max(MIN_POINTS, round(total / STEP_M)))
    lat, lon, out, k = points["lat"], points["lon"], [], 0
    for j in range(n + 1):
        at = total * j / n
        while k < len(along) - 2 and along[k + 1] < at:
            k += 1
        span = along[k + 1] - along[k]
        f = min(1, (at - along[k]) / span) if span else 0
        a, b = index[k], index[k + 1]
        out.append([round(lat[a] + (lat[b] - lat[a]) * f, 5), round(lon[a] + (lon[b] - lon[a]) * f, 5)])
    return out, total


def summarize(points: dict) -> dict:
    efforts = {}
    if points.get("t") and points.get("d"):
        n = len(points["t"])
        t, d = filled(points["t"], n), filled(points["d"], n)
        for length in EFFORTS:
            if d[-1] - d[0] >= length and (best := best_time(t, d, length)):
                efforts[str(length)] = round(best)
    line, total = regular_line(points)
    return {"efforts": efforts, "ligne": line, "m": round(total)}


def fill_missing(db: Session, user_id: int) -> int:
    """Complète les parcours pas encore résumés, sans faire attendre plus d'un instant. Renvoie combien il en reste."""
    missing = [i for (i,) in db.query(ActivityTrack.activity_id).join(Activity, Activity.id == ActivityTrack.activity_id)
               .filter(Activity.user_id == user_id, ActivityTrack.resume.is_(None)).order_by(Activity.date.desc())]
    start, done = time.monotonic(), 0
    for id_ in missing:
        if done and time.monotonic() - start > BUDGET_S:
            break
        # Verrou : une réduction faite au même moment attend, puis revide le résumé
        track = (db.query(ActivityTrack).filter(ActivityTrack.activity_id == id_, ActivityTrack.resume.is_(None))
                 .with_for_update(skip_locked=True).first())
        if track:
            track.resume = json.dumps(summarize(kept_points(track)), separators=(",", ":"))
        db.commit()
        done += 1
    return len(missing) - done
