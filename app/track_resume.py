"""Ce qu'on tire une fois pour toutes des points d'un parcours : meilleurs temps, meilleures allures tenues, tracé à pas régulier
pour reconnaître un même parcours, et tracé simplifié pour la carte de toutes les sorties. Calculé à la première lecture, puis gardé
dans `activity_tracks` (`resume` et `carte`, vidés quand l'activité est réduite).
"""
import json
import math
import time

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app import slope
from app.garmin_crop import best_time, cut_points, filled
from app.models import Activity, ActivityTrack, ActivityType

EFFORTS = (1000, 5000, 10_000, 20_000, 40_000, 100_000)
HOLDS = (60, 120, 300, 600, 1200, 1800, 3600, 5400, 7200, 10_800, 14_400)   # secondes
STEP_M = 75
MIN_POINTS, MAX_POINTS = 50, 400
EARTH = 111_320   # mètres par degré de latitude
MAP_M = 8         # tracé de la carte : écart le plus grand avec le vrai
BUDGET_S = 1.5    # par demande : le reste au prochain passage


def kept_track(track: ActivityTrack) -> tuple[dict, list[int]]:
    """Points de l'activité, sans les portions retirées, et l'index où commence chaque morceau recollé."""
    points = json.loads(track.points)
    cuts = json.loads(track.coupes) if track.coupes else []
    return cut_points(points, cuts) if cuts else (points, [])


def kept_points(track: ActivityTrack) -> dict:
    return kept_track(track)[0]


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


def _simplified(x: list[float], y: list[float], a: int, b: int) -> list[int]:
    """Index des points qui suffisent pour rester à moins de MAP_M du tracé (Douglas-Peucker)."""
    kept, todo = {a, b}, [(a, b)]
    while todo:
        a, b = todo.pop()
        dx, dy = x[b] - x[a], y[b] - y[a]
        size = dx * dx + dy * dy
        far, at = MAP_M * MAP_M, None
        for i in range(a + 1, b):
            px, py = x[i] - x[a], y[i] - y[a]
            f = min(1, max(0, (px * dx + py * dy) / size)) if size else 0
            gap = (px - dx * f) ** 2 + (py - dy * f) ** 2
            if gap > far:
                far, at = gap, i
        if at is not None:
            kept.add(at)
            todo += [(a, at), (at, b)]
    return sorted(kept)


def map_line(points: dict, breaks: list[int] = []) -> list[list[int]]:
    """Morceaux du tracé pour la carte : le premier point en cent-millièmes de degré, puis l'écart avec le précédent."""
    index, x, y, _ = positions(points)
    if not index:
        return []
    edges = [next((k for k, i in enumerate(index) if i >= b), len(index)) for b in [0, *breaks]] + [len(index)]
    out = []
    for first, end in zip(edges, edges[1:]):
        if end - first < 2:
            continue
        flat, last = [], (0, 0)
        for k in _simplified(x, y, first, end - 1):
            here = (round(points["lat"][index[k]] * 1e5), round(points["lon"][index[k]] * 1e5))
            flat += [here[0] - last[0], here[1] - last[1]]
            last = here
        out.append(flat)
    return out


def _most(t: list[float], total: list[float], seconds: float) -> float | None:
    """Plus grande progression de `total` pendant `seconds` d'affilée."""
    def ending(t: list[float], total: list[float]) -> float | None:
        best, a = None, 0
        for b in range(len(t)):
            start = t[b] - seconds
            if start < t[0]:
                continue
            while t[a + 1] <= start:
                a += 1
            step = t[a + 1] - t[a]
            gain = total[b] - total[a] - (total[a + 1] - total[a]) * ((start - t[a]) / step if step else 0)
            best = gain if best is None else max(best, gain)
        return best

    # Le meilleur moment commence ou finit sur un point : on lit dans les deux sens
    found = [v for v in (ending(t, total), ending([-v for v in reversed(t)], [-v for v in reversed(total)])) if v is not None]
    return max(found) if found else None


def holds(t: list[float], total: list[float], breaks: list[int] = []) -> dict[str, float]:
    """Le plus parcouru en 1 min, 2 min, 5 min… sans passer par-dessus une portion retirée."""
    edges, out = [0, *breaks, len(t)], {}
    for seconds in HOLDS:
        found = [v for a, b in zip(edges, edges[1:]) if b - a > 1 and t[b - 1] - t[a] >= seconds and (v := _most(t[a:b], total[a:b], seconds)) is not None]
        if found and max(found) > 0:
            out[str(seconds)] = round(max(found), 1)
    return out


def summarize(points: dict, breaks: list[int] = [], key: str = "") -> dict:
    out: dict = {"efforts": {}, "tenues": {}}
    if points.get("t") and points.get("d"):
        n = len(points["t"])
        t, d = filled(points["t"], n), filled(points["d"], n)
        for length in EFFORTS:
            if d[-1] - d[0] >= length and (best := best_time(t, d, length)):
                out["efforts"][str(length)] = round(best)
        out["tenues"] = holds(t, d, breaks)                     # mètres
        terrain = slope.read(points, breaks, key) if slope.is_run(key) else None
        if terrain and terrain["plat"]:
            out["tenues_plat"] = holds(t, terrain["plat"], breaks)   # mètres, ramenés au plat
    if points.get("t") and (w := points.get("w")) and sum(v is not None for v in w) >= 0.8 * len(w):
        t, work = filled(points["t"], len(w)), [0.0]
        for i in range(1, len(w)):
            work.append(work[-1] + ((w[i - 1] or 0) + (w[i] or 0)) / 2 * (t[i] - t[i - 1]))
        out["watts"] = {s: round(v / int(s)) for s, v in holds(t, work, breaks).items()}
    line, total = regular_line(points)
    return {**out, "ligne": line, "m": round(total)}


def fill_missing(db: Session, user_id: int, first: int | None = None, budget: float = BUDGET_S) -> int:
    """Complète les parcours pas encore résumés, sans faire attendre plus d'un instant (`first` : cette sortie d'abord). Renvoie combien il en reste."""
    to_do = or_(ActivityTrack.resume.is_(None), ActivityTrack.carte.is_(None))
    missing = (db.query(ActivityTrack.activity_id, ActivityType.garmin_type_key).join(Activity, Activity.id == ActivityTrack.activity_id)
               .outerjoin(ActivityType, ActivityType.id == Activity.activity_type_id)
               .filter(Activity.user_id == user_id, to_do).order_by(Activity.date.desc()).all())
    missing.sort(key=lambda m: m[0] != first)
    start, done = time.monotonic(), 0
    for id_, key in missing:
        if done and time.monotonic() - start > budget:
            break
        # Verrou : une réduction faite au même moment attend, puis revide le résumé
        track = db.query(ActivityTrack).filter(ActivityTrack.activity_id == id_, to_do).with_for_update(skip_locked=True).first()
        if track:
            points, breaks = kept_track(track)
            track.resume = json.dumps(summarize(points, breaks, (key or "").lower()), separators=(",", ":"))
            track.carte = json.dumps(map_line(points, breaks), separators=(",", ":"))
        db.commit()
        done += 1
    # Recompté : une autre page ouverte peut être en train d'en lire
    return (db.query(ActivityTrack.activity_id).join(Activity, Activity.id == ActivityTrack.activity_id).filter(Activity.user_id == user_id, to_do).count()
            if missing else 0)
