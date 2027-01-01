"""Réduire une activité : retirer une ou plusieurs portions (montre oubliée en voiture, longue pause…).

Rien n'est perdu : les points restent entiers en base (`activity_tracks.points`), on note seulement les portions retirées,
et le résumé Garmin d'origine est gardé à côté. Le résumé corrigé prend sa place dans `activities.raw_data` : la fiche,
les totaux, l'historique et le coach, qui le lisent tous, suivent sans rien savoir des coupes.
"""
import json
import math
from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from app.garmin_service import FASTEST_SPLITS
from app.garmin_track import number, preview, smooth
from app.models import Activity, ActivityTrack, SegmentEffort

MIN_LEFT_S = 60
MARK = "frigoodReduite"   # dans le résumé corrigé : ce qui a été retiré
COLUMNS = ("duree_min", "calories", "distance_km", "freq_cardiaque_moy", "denivele_pos_m")


class CropError(ValueError):
    """Portions impossibles à retirer (message affiché tel quel)."""


# ── Portions ─────────────────────────────────────────────────────────────────

def filled(values: list | None, n: int) -> list[float]:
    """Colonne sans trou ni retour en arrière (temps, distance)."""
    out, last = [], next((v for v in values or [] if v is not None), 0)
    for v in values or [None] * n:
        last = max(last, v) if v is not None else last
        out.append(last)
    return out


def _size(points: dict) -> int:
    return max((len(c) for c in points.values()), default=0)


def clean_cuts(cuts, points: dict) -> list[list[int]]:
    """Portions dans l'ordre et sans chevauchement (premier et dernier point compris) ; refuse de tout retirer."""
    n = _size(points)
    out: list[list[int]] = []
    for a, b in sorted((max(0, min(c)), min(n - 1, max(c))) for c in cuts):
        if a > b:
            raise CropError("Cette partie n'existe pas dans l'activité")
        if out and a <= out[-1][1] + 1:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    t = filled(points.get("t"), n)
    if out and sum(t[e] - t[s] for s, e in kept_runs(out, n)) < MIN_LEFT_S:
        raise CropError("Il ne resterait presque rien : pour tout enlever, supprime l'activité")
    return out


def kept_runs(cuts: list[list[int]], n: int) -> list[tuple[int, int]]:
    """Morceaux gardés (premier et dernier point compris) ; un point isolé ne fait pas un morceau."""
    runs, start = [], 0
    for a, b in cuts:
        runs.append((start, a - 1))
        start = b + 1
    runs.append((start, n - 1))
    return [(s, e) for s, e in runs if e > s]


def cut_points(points: dict, cuts: list[list[int]]) -> tuple[dict, list[int]]:
    """Points gardés, temps et distance recollés ; et l'index où commence chaque nouveau morceau (le tracé s'y interrompt)."""
    n = _size(points)
    runs = kept_runs(cuts, n)
    out, breaks = {}, []
    for key, values in points.items():
        if key in ("t", "d"):
            full, column = filled(values, n), []
            for s, e in runs:
                shift = full[s] - (column[-1] if column else 0)
                column += [v - shift for v in full[s:e + 1]]
        else:
            column = [v for s, e in runs for v in values[s:e + 1]]
        if any(v is not None for v in column):
            out[key] = column
    at = 0
    for s, e in runs[:-1]:
        at += e - s + 1
        breaks.append(at)
    return out, breaks


# ── Chiffres ─────────────────────────────────────────────────────────────────

def _measure(points: dict, runs: list[tuple[int, int]], floors: list[float]) -> dict:
    """Totaux mesurés sur ces morceaux. Comparés à ceux de l'activité entière, ils corrigent les chiffres de Garmin."""
    n = _size(points)
    empty = [None] * n
    t, d = filled(points.get("t"), n), filled(points.get("d"), n)
    fc, v, cad, w, temp = (points.get(k) or empty for k in ("fc", "v", "cad", "w", "temp"))
    alt = list(points.get("alt") or empty)
    for s, e in runs:   # chaque morceau à part : l'altitude peut sauter de l'un à l'autre
        alt[s:e + 1] = smooth(alt[s:e + 1])
    has_fc = any(x is not None for x in fc)
    m = dict.fromkeys(("time", "moving", "dist", "up", "down", "effort", "beats", "beat_time", "turns", "turn_time", "watts", "watts4", "watt_time"), 0.0)
    m["zones"] = [0.0] * 5
    for s, e in runs:
        for i in range(s + 1, e + 1):
            dt, dd = t[i] - t[i - 1], d[i] - d[i - 1]
            m["time"] += dt
            m["dist"] += dd
            if (v[i] if v[i] is not None else dd / dt if dt else 0) > 0.3:
                m["moving"] += dt
            if alt[i] is not None and alt[i - 1] is not None:
                climb = alt[i] - alt[i - 1]
                m["up" if climb > 0 else "down"] += abs(climb)
            # Part des calories : l'effort au-dessus du repos, donné par le cœur (très peu en voiture)
            m["effort"] += dt * (max(fc[i] - 60, 10) if fc[i] is not None else 10 if has_fc else 1)
            if fc[i]:
                m["beats"] += fc[i] * dt
                m["beat_time"] += dt
                if floors and fc[i] >= floors[0]:
                    m["zones"][sum(fc[i] >= f for f in floors) - 1] += dt
            if cad[i]:
                m["turns"] += cad[i] * dt
                m["turn_time"] += dt
            if w[i] is not None:
                m["watts"] += w[i] * dt
                m["watts4"] += w[i] ** 4 * dt
                m["watt_time"] += dt
    kept = [i for s, e in runs for i in range(s, e + 1)]
    for name, column in (("v", v), ("fc", fc), ("alt", points.get("alt") or empty), ("w", w), ("temp", temp)):
        known = [column[i] for i in kept if column[i] is not None]
        m[f"{name}_max"], m[f"{name}_min"] = (max(known), min(known)) if known else (None, None)
    return m


def best_time(t: list[float], d: list[float], length: float) -> float | None:
    """Meilleur temps sur `length` mètres d'affilée."""
    best, a = None, 0
    for b in range(len(d)):
        start = d[b] - length
        if start < d[0]:
            continue
        while d[a + 1] <= start:
            a += 1
        step = d[a + 1] - d[a]
        at = t[a] + (t[a + 1] - t[a]) * ((start - d[a]) / step if step else 0)
        best = t[b] - at if best is None else min(best, t[b] - at)
    return best


def _later(stamp, seconds: float):
    """Heure de départ décalée quand le début est retiré."""
    try:
        return (datetime.fromisoformat(str(stamp)[:19]) + timedelta(seconds=seconds)).isoformat(sep=" ") if seconds else stamp
    except ValueError:
        return stamp


def cut_summary(raw: dict, points: dict, cuts: list[list[int]], zones: list[dict]) -> dict:
    """Résumé Garmin sans les portions retirées.

    Chaque total de Garmin est multiplié par la part mesurée sur les points gardés (il reste donc cohérent avec sa façon de
    compter). Ce qu'on ne sait pas recalculer reste celui de l'activité entière (effet d'entraînement, charge) ou disparaît.
    """
    n = _size(points)
    floors = [z["min"] for z in zones if number(z.get("min")) is not None] if len(zones) == 5 else []
    floors = floors if len(floors) == 5 else []
    runs = kept_runs(cuts, n)
    whole, kept = _measure(points, [(0, n - 1)], floors), _measure(points, runs, floors)
    new = dict(raw)

    def share(key: str) -> float | None:
        return kept[key] / whole[key] if whole[key] > 0 else None

    def mean(total: str, time: str, power: float = 1) -> float | None:
        if not (whole[total] and whole[time] and kept[time]):
            return None
        return ((kept[total] / kept[time]) / (whole[total] / whole[time])) ** power

    def scale(ratio: float | None, *keys: str):
        for key in keys:
            if ratio is not None and number(raw.get(key)) is not None:
                new[key] = round(raw[key] * ratio, 3)

    time = share("time") or 1
    dist = share("dist") if whole["dist"] > 0 else time
    scale(time, "duration")
    duration = number(new.get("duration")) or kept["time"]
    gone = (number(raw.get("duration")) or whole["time"]) - duration
    scale(share("moving"), "movingDuration")
    if number(new.get("movingDuration")) is not None:
        new["movingDuration"] = min(new["movingDuration"], duration)
    if number(raw.get("elapsedDuration")) is not None:
        new["elapsedDuration"] = max(raw["elapsedDuration"] - gone, duration)
    scale(dist, "distance")
    scale(dist / time, "averageSpeed")
    scale(share("up"), "elevationGain")
    scale(share("down"), "elevationLoss")
    scale(share("effort"), "calories")
    scale(mean("beats", "beat_time"), "averageHR")
    turns = mean("turns", "turn_time")
    scale(turns, "averageRunningCadenceInStepsPerMinute", "averageBikingCadenceInRevPerMinute")
    scale(share("turns"), "steps")
    scale(dist / time / turns if turns else None, "avgStrideLength")
    scale(mean("watts", "watt_time"), "avgPower")
    scale(mean("watts4", "watt_time", 0.25), "normPower")
    if floors:
        for z in range(5):
            scale(kept["zones"][z] / whole["zones"][z] if whole["zones"][z] else None, f"hrTimeInZone_{z + 1}")
    else:
        scale(time, *(f"hrTimeInZone_{z}" for z in range(1, 6)))
    # Extrêmes : inchangés si le point le plus haut (ou le plus rapide…) est gardé
    for column, side, key in (("v", "max", "maxSpeed"), ("fc", "max", "maxHR"), ("alt", "max", "maxElevation"), ("alt", "min", "minElevation"),
                              ("w", "max", "maxPower"), ("temp", "max", "maxTemperature"), ("temp", "min", "minTemperature")):
        now, before = kept[f"{column}_{side}"], whole[f"{column}_{side}"]
        if number(raw.get(key)) is not None and now is not None and now != before:
            new[key] = min(raw[key], now) if side == "max" else max(raw[key], now)
    left, _ = cut_points(points, cuts)
    for length in FASTEST_SPLITS:
        if (old := number(raw.get(f"fastestSplit_{length}"))) is not None:
            best = best_time(left["t"], left["d"], length) if left.get("t") and left.get("d") else None
            new[f"fastestSplit_{length}"] = max(best, old) if best else None
    for key in ("avgGradeAdjustedSpeed", "lapCount", *(f"powerTimeInZone_{z}" for z in range(1, 6))):
        new.pop(key, None)
    t = filled(points.get("t"), n)
    for key in ("startTimeLocal", "startTimeGMT"):
        if raw.get(key):
            new[key] = _later(raw[key], t[runs[0][0]] - t[0])
    new[MARK] = {"duree_s": round(gone), "distance_m": round((number(raw.get("distance")) or 0) * (1 - dist))}
    return new


# ── Tours ────────────────────────────────────────────────────────────────────

def cut_laps(laps: list[dict], points: dict, cuts: list[list[int]]) -> list[dict]:
    """Tours sans les portions retirées : ceux entièrement dedans disparaissent, les autres sont recalculés sur les points."""
    n = _size(points)
    t, d, fc = filled(points.get("t"), n), filled(points.get("d"), n), points.get("fc") or [None] * n
    out, end = [], t[0]
    for lap in laps:
        start, end = end, end + (lap["duree_s"] or 0)
        time = dist = beats = beat_time = 0.0
        for s, e in kept_runs(cuts, n):
            for i in range(s + 1, e + 1):
                if t[i] <= start or t[i - 1] >= end or t[i] == t[i - 1]:
                    continue
                part = (min(t[i], end) - max(t[i - 1], start)) / (t[i] - t[i - 1])
                time += (t[i] - t[i - 1]) * part
                dist += (d[i] - d[i - 1]) * part
                if fc[i]:
                    beats += fc[i] * (t[i] - t[i - 1]) * part
                    beat_time += (t[i] - t[i - 1]) * part
        if time >= (end - start) * 0.98:
            out.append(lap)
        elif time >= 20:
            speed = dist / time
            out.append({
                **dict.fromkeys(lap), "type": lap["type"], "etape": lap["etape"], "distance_m": round(dist), "duree_s": round(time, 1),
                "allure_s_km": round(1000 / speed) if lap["allure_s_km"] and speed > 0.1 else None,
                "vitesse_kmh": round(speed * 3.6, 1) if speed else None, "fc_moy": round(beats / beat_time) if beat_time else None,
            })
    return [{**lap, "numero": i} for i, lap in enumerate(out, 1)]


# ── Enregistrement ───────────────────────────────────────────────────────────

def apply_cuts(db: Session, activity: Activity, track: ActivityTrack, cuts) -> None:
    """Remplace les portions retirées (liste vide : l'activité redevient celle de Garmin). Toujours calculé depuis l'original."""
    points = json.loads(track.points)
    cuts = clean_cuts(cuts, points)
    if not cuts and not track.original:
        return
    if not activity.raw_data:
        raise CropError("Le détail de cette activité n'est pas encore enregistré : utilise « Récupérer l'historique » dans le Profil")
    if not track.original:
        track.original = json.dumps({"raw_data": activity.raw_data, **{c: getattr(activity, c) for c in COLUMNS}}, ensure_ascii=False)
    original = json.loads(track.original)
    if not cuts:
        activity.raw_data = original["raw_data"]
        for column in COLUMNS:
            setattr(activity, column, original[column])
        track.original = track.coupes = None
    else:
        raw = cut_summary(json.loads(original["raw_data"]), points, cuts, (activity.user.zones_fc or {}).get("zones") or [])
        activity.raw_data = json.dumps(raw, ensure_ascii=False, default=str)
        # Une valeur que l'activité n'avait pas ne s'invente pas ; sinon, comme à l'import
        values = {
            "duree_min": math.floor(raw["duration"] / 60) if number(raw.get("duration")) else None,
            "calories": round(raw["calories"]) if number(raw.get("calories")) else None,
            "distance_km": round(raw["distance"] / 1000, 2) if number(raw.get("distance")) else None,
            "freq_cardiaque_moy": round(raw["averageHR"]) if number(raw.get("averageHR")) else None,
            "denivele_pos_m": round(raw["elevationGain"], 1) if number(raw.get("elevationGain")) is not None else None,
        }
        for column in COLUMNS:
            setattr(activity, column, values[column] if original[column] is not None else None)
        track.coupes = json.dumps(cuts, separators=(",", ":"))
    small = preview(cut_points(points, cuts)[0] if cuts else points)
    track.apercu = json.dumps(small, separators=(",", ":")) if small else None
    # Recalculés à la prochaine lecture ; les passages sur les segments n'ont plus les mêmes points
    track.resume = track.carte = track.segments_vus = None
    db.query(SegmentEffort).filter(SegmentEffort.activity_id == activity.id).delete(synchronize_session=False)
    db.commit()
