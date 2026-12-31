"""Même parcours refait : retrouver les autres passages, et comparer deux passages endroit par endroit."""
import json
import math

from sqlalchemy.orm import Session

from app.garmin_crop import filled
from app.models import Activity, ActivityTrack
from app.track_resume import EARTH, kept_points, positions

SPORTS = ("course", "marche", "velo")
MIN_LENGTH_M = 1000      # en dessous, tout tient dans l'imprécision du GPS
LENGTH_GAP = 0.06
AROUND_M = 45            # GPS sous les arbres, autre trottoir
SHARE = 0.9
WINDOW = 0.06            # même endroit au même moment du parcours : le sens et l'ordre comptent
SAMPLES = 240


def _metres(line: list[list[float]], squeeze: float) -> list[tuple[float, float]]:
    return [(lon * squeeze, lat * EARTH) for lat, lon in line]


def _to_segment(p, a, b) -> tuple[float, float]:
    """Distance d'un point à un segment, et position du point le plus proche sur ce segment (0 à 1)."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    size = dx * dx + dy * dy
    f = min(1, max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / size)) if size else 0
    return math.hypot(p[0] - a[0] - dx * f, p[1] - a[1] - dy * f), f


def _covered(one, other, around: float) -> bool:
    """Assez de points du premier tracé passent près du second, au même moment du parcours."""
    n, m = len(one) - 1, len(other) - 1
    misses, allowed = 0, (1 - SHARE) * len(one)
    for k, p in enumerate(one):
        first, last = max(0, math.floor((k / n - WINDOW) * m)), min(m - 1, math.ceil((k / n + WINDOW) * m))
        if not any(_to_segment(p, other[j], other[j + 1])[0] <= around for j in range(first, last + 1)):
            misses += 1
            if misses > allowed:
                return False
    return True


def same(a: dict, b: dict) -> bool:
    if not a.get("ligne") or not b.get("ligne") or min(a["m"], b["m"]) < MIN_LENGTH_M:
        return False
    if abs(a["m"] - b["m"]) > LENGTH_GAP * max(a["m"], b["m"]):
        return False
    squeeze = math.cos(math.radians(a["ligne"][0][0])) * EARTH
    one, other = _metres(a["ligne"], squeeze), _metres(b["ligne"], squeeze)
    ends = max(150, LENGTH_GAP / 2 * a["m"])
    if math.dist(one[0], other[0]) > ends or math.dist(one[-1], other[-1]) > ends:
        return False
    # Sur les longues sorties, les points sont plus espacés : la ligne droite entre deux coupe un peu les virages
    around = AROUND_M + 0.15 * max(a["m"] / len(one), b["m"] / len(other))
    return _covered(one, other, around) and _covered(other, one, around)


def passages(db: Session, rows: list[dict], activity_id: int) -> list[dict]:
    """Toutes les sorties sur ce parcours (celle-ci comprise), de la plus récente à la plus ancienne ; vide si c'est la seule."""
    mine = next((r for r in rows if r["id"] == activity_id), None)
    if not mine or mine["sport"] not in SPORTS:
        return []
    others = {r["id"]: r for r in rows if r["sport"] == mine["sport"]}
    resumes = {i: json.loads(x) for i, x in db.query(ActivityTrack.activity_id, ActivityTrack.resume)
               .filter(ActivityTrack.activity_id.in_(others), ActivityTrack.resume.isnot(None))}
    if activity_id not in resumes:
        return []
    found = [others[i] for i, x in resumes.items() if i == activity_id or same(resumes[activity_id], x)]
    if len(found) < 2:
        return []
    out = [{"id": r["id"], "date": r["date"], "nom": r["nom"], "secondes": round(r["secondes"]), "distance_m": round(r["distance"]),
            "s_km": round(r["secondes"] / r["distance"] * 1000, 1) if r["distance"] else None, "fc": round(r["fc"]) if r["fc"] else None} for r in found]
    return sorted(out, key=lambda p: (p["date"], p["id"]), reverse=True)


def gaps(mine: ActivityTrack, other: ActivityTrack) -> dict | None:
    """Écart de temps le long du parcours : combien de secondes en plus (+) ou en moins (−) que l'autre passage, au même endroit."""
    a, b = kept_points(mine), kept_points(other)
    ia, xa, ya, along_a = positions(a)
    ib, xb, yb, along_b = positions(b)
    if not ia or not ib or not a.get("t") or not b.get("t"):
        return None
    # `positions` rapporte chaque tracé à son propre premier point : même échelle pour les deux
    ratio = math.cos(math.radians(a["lat"][ia[0]])) / math.cos(math.radians(b["lat"][ib[0]]))
    xb = [x * ratio for x in xb]
    ta, tb = filled(a["t"], len(a["t"])), filled(b["t"], len(b["t"]))
    index, out, low, reached = [], [], 0, tb[ib[0]]
    first = last = 0
    k = 0
    for s in range(SAMPLES + 1):
        at = along_a[-1] * s / SAMPLES
        while k < len(along_a) - 1 and along_a[k] < at:
            k += 1
        share = along_a[k] / along_a[-1]
        while first < len(along_b) - 2 and along_b[first + 1] < (share - WINDOW) * along_b[-1]:
            first += 1
        while last < len(along_b) - 2 and along_b[last] < (share + WINDOW) * along_b[-1]:
            last += 1
        best = None
        for j in range(max(first, low), max(last, low) + 1):
            if j > len(ib) - 2:
                break
            away, f = _to_segment((xa[k], ya[k]), (xb[j], yb[j]), (xb[j + 1], yb[j + 1]))
            # À distance presque égale, le passage le plus proche dans le parcours (aller-retour, tours)
            cost = away + abs((along_b[j] / along_b[-1]) - share) * 200
            if best is None or cost < best[0]:
                best = (cost, away, j, f)
        if best is None or best[1] > 2.5 * AROUND_M:
            continue
        _, _, j, f = best
        low = j
        reached = max(reached, tb[ib[j]] + (tb[ib[j + 1]] - tb[ib[j]]) * f)
        if index and index[-1] == ia[k]:
            continue
        index.append(ia[k])
        out.append(ta[ia[k]] - reached)
    if len(out) < 10:
        return None
    return {"index": index, "ecart_s": [round(v - out[0], 1) for v in out]}
