"""Tracé GPS et courbes d'une activité Garmin (altitude, allure, cœur…), pour l'onglet Activité.

Un seul appel à Garmin par activité, à la première ouverture ou à la synchro pour les plus récentes, puis tout reste
en base. On ne garde que les colonnes utiles, arrondies : la réponse complète de Garmin est environ dix fois plus lourde.
"""
import json
import logging
import math
from bisect import bisect_right
from datetime import date, timedelta

from sqlalchemy.orm import Session

from app import garmin_auto
from app.garmin_laps import _summary, space_calls, type_key
from app.garmin_service import PACE_SPORTS
from app.models import Activity, ActivityTrack, User

log = logging.getLogger("frigood.garmin_track")

MAX_POINTS = 2000
PREVIEW_POINTS = 60
RECENT_DAYS = 10    # à la synchro : tracés des dernières sorties, pour que la liste ait son aperçu
RECENT_CALLS = 3
BATCH_CALLS = 10


def can_fetch(activity: Activity) -> bool:
    return activity.source == "garmin" and bool(activity.garmin_activity_id)


# ── Lecture de la réponse Garmin ─────────────────────────────────────────────

def number(v) -> float | None:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _column(rows: list[dict], *keys: str, factor: float = 1) -> list[float | None] | None:
    """Première mesure connue de cette montre ; None si aucune valeur."""
    for key in keys:
        values = [number(r.get(key)) for r in rows]
        if any(v is not None for v in values):
            return [v * factor if v is not None else None for v in values]
    return None


def _to_unit(values: list[float | None] | None, measured: float | None, expected) -> list[float | None] | None:
    """Remet dans la bonne unité si Garmin l'a donnée en centimètres, en millièmes… (comparée au résumé de l'activité)."""
    expected = number(expected)
    if not values or not measured or not expected or measured <= 0 or expected <= 0:
        return values
    power = round(math.log10(measured / expected))
    return [v / 10 ** power if v is not None else None for v in values] if power else values


def _rounded(values: list[float | None] | None, decimals: int) -> list | None:
    if not values:
        return None
    return [None if v is None else round(v, decimals) if decimals else round(v) for v in values]


def _positions(rows: list[dict], raw: dict) -> tuple[list, list] | None:
    lat, lon = _column(rows, "directLatitude"), _column(rows, "directLongitude")
    if not lat or not lon:
        # Certaines montres ne donnent la position que dans la ligne à part : repérée par son heure
        line = [p for p in ((raw.get("geoPolylineDTO") or {}).get("polyline") or []) if isinstance(p, dict) and number(p.get("lat")) is not None]
        times = _column(rows, "directTimestamp")
        if not line or not times or any(number(p.get("time")) is None for p in line):
            return None
        line.sort(key=lambda p: p["time"])
        lat, lon, i = [], [], 0
        for t in times:
            while t is not None and i + 1 < len(line) and abs(line[i + 1]["time"] - t) <= abs(line[i]["time"] - t):
                i += 1
            lat.append(number(line[i]["lat"]))
            lon.append(number(line[i]["lon"]))
    ok = [a is not None and o is not None and abs(a) <= 90 and abs(o) <= 180 and (a, o) != (0, 0) for a, o in zip(lat, lon)]
    if sum(ok) < 2:
        return None
    return [a if k else None for a, k in zip(lat, ok)], [o if k else None for o, k in zip(lon, ok)]


def parse_track(raw, summary: dict) -> dict:
    """Colonnes de même longueur : t (s), d (m), lat, lon, alt (m), fc, v (m/s), cad, w, temp. Absentes si non mesurées."""
    from garminconnect.activity_details import parse_activity_detail_metrics

    rows = parse_activity_detail_metrics(raw) if isinstance(raw, dict) else []
    order = next((k for k in ("directTimestamp", "sumElapsedDuration", "sumDuration") if rows and all(number(r.get(k)) is not None for r in rows)), None)
    if order:
        rows.sort(key=lambda r: r[order])
    # Garmin respecte en général la limite demandée ; sinon on garde un point sur n
    rows = rows[::math.ceil(len(rows) / (MAX_POINTS * 1.5))] if rows else rows
    if len(rows) < 2:
        return {}
    t = _column(rows, "sumDuration", "sumElapsedDuration")
    if not t:
        stamps = _column(rows, "directTimestamp")
        first = next((s for s in stamps or [] if s is not None), 0)
        t = [None if s is None else (s - first) / 1000 for s in stamps] if stamps else None
    d = _column(rows, "sumDistance")
    if d:
        d = _to_unit(d, max(v for v in d if v is not None), summary.get("distance"))
    v = _column(rows, "directSpeed")
    if v:
        known = [x for x in v if x is not None]
        v = _to_unit(v, sum(known) / len(known), summary.get("averageSpeed"))
    alt = _column(rows, "directElevation", "directCorrectedElevation", "directUncorrectedElevation")
    top = number(summary.get("maxElevation"))
    if alt and top and top >= 20:
        alt = _to_unit(alt, max(x for x in alt if x is not None), top)
    on_foot = any(s in type_key(summary) for s in PACE_SPORTS)
    cad = (_column(rows, "directDoubleCadence") or _column(rows, "directRunCadence", factor=2)) if on_foot else _column(rows, "directBikeCadence")
    where = _positions(rows, raw)
    columns = {
        "t": _rounded(t, 0), "d": _rounded(d, 0),
        "lat": _rounded(where[0], 5) if where else None, "lon": _rounded(where[1], 5) if where else None,
        "alt": _rounded(alt, 1), "fc": _rounded(_column(rows, "directHeartRate"), 0), "v": _rounded(v, 2),
        "cad": _rounded(cad, 0), "w": _rounded(_column(rows, "directPower"), 0), "temp": _rounded(_column(rows, "directAirTemperature"), 0),
    }
    return {k: c for k, c in columns.items() if c and any(x is not None for x in c)}


def _simplify(line: list[tuple[float, float]], maximum: int) -> list[tuple[float, float]]:
    """Garde les points qui font la forme du parcours (les plus éloignés de la ligne droite d'abord)."""
    if len(line) <= maximum:
        return line
    squeeze = math.cos(math.radians(line[0][0]))
    kept, parts = {0, len(line) - 1}, []

    def farthest(a: int, b: int):
        (y1, x1), (y2, x2) = line[a], line[b]
        dx, dy = (x2 - x1) * squeeze, y2 - y1
        length = math.hypot(dx, dy)
        best, at = 0.0, None
        for i in range(a + 1, b):
            px, py = (line[i][1] - x1) * squeeze, line[i][0] - y1
            gap = abs(px * dy - py * dx) / length if length else math.hypot(px, py)
            if gap > best:
                best, at = gap, i
        return best, a, at, b

    parts.append(farthest(0, len(line) - 1))
    while len(kept) < maximum:
        parts.sort(key=lambda p: p[0])
        best, a, at, b = parts.pop() if parts else (0, 0, None, 0)
        if at is None:
            break
        kept.add(at)
        parts += [farthest(a, at), farthest(at, b)]
    return [line[i] for i in sorted(kept)]


def preview(points: dict) -> list | None:
    line = [(a, o) for a, o in zip(points.get("lat") or [], points.get("lon") or []) if a is not None]
    return [list(p) for p in _simplify(line, PREVIEW_POINTS)] if len(line) >= 2 else None


# ── Kilomètre par kilomètre ──────────────────────────────────────────────────

def smooth(values: list[float | None], half: int = 3) -> list[float | None]:
    out = []
    for i in range(len(values)):
        near = [v for v in values[max(0, i - half):i + half + 1] if v is not None]
        out.append(sum(near) / len(near) if near else None)
    return out


SPLIT_STEPS = (1000, 2000, 5000, 10_000)


def splits(points: dict, summary: dict, step: int | None = None, breaks: list[int] = [], flat: list[float] | None = None) -> dict | None:
    """Temps, FC et dénivelé par tranche de `step` mètres ; sans choix : 1 km jusqu'à 30 km, puis 5 ou 10 km (vélo).
    `breaks` : points où commence un nouveau morceau (activité réduite), sans dénivelé entre les deux ;
    `flat` : distance équivalente à plat jusqu'à chaque point (course), pour l'allure ajustée à la pente."""
    if not points.get("d") or not points.get("t"):
        return None
    alt = None
    if points.get("alt"):
        edges = [0, *breaks, len(points["alt"])]
        alt = [v for a, b in zip(edges, edges[1:]) for v in smooth(points["alt"][a:b])]
    fc = points.get("fc")
    rows, piece, last = [], [], -1
    for i, (d, t) in enumerate(zip(points["d"], points["t"])):
        if d is None or t is None or d < last:
            continue
        last = d
        rows.append((d, t, alt[i] if alt else None, fc[i] if fc else None, flat[i] if flat else 0))
        piece.append(bisect_right(breaks, i))
    total = rows[-1][0] if rows else 0
    if total < 1000:
        return None
    step = step or (1000 if total <= 30_000 else 5000 if total <= 100_000 else 10_000)
    # Le dénivelé recalculé suit le total donné par Garmin (qui filtre le bruit à sa façon)
    heights = [b[2] - a[2] if a[2] is not None and b[2] is not None and p == q else 0
               for a, b, p, q in zip(rows, rows[1:], piece, piece[1:])]

    def official(measured: float, key: str) -> float:
        given = number(summary.get(key))
        return min(max(given / measured, 0.3), 2) if given is not None and measured > 5 else 1

    ratio, ratio_down = official(sum(h for h in heights if h > 0), "elevationGain"), official(-sum(h for h in heights if h < 0), "elevationLoss")
    out, start_d, start_t, start_flat = [], 0, rows[0][1], rows[0][4]
    beat = beat_time = up = down = 0.0

    def close(end_d: float, end_t: float, end_flat: float):
        out.append({"de": start_d, "a": end_d, "duree_s": round(end_t - start_t), "fc": round(beat / beat_time) if beat_time else None,
                    "d_plus": round(up * ratio) if alt else None, "d_moins": round(down * ratio_down) if alt else None,
                    "vap_s_km": round((end_t - start_t) / (end_flat - start_flat) * 1000) if end_flat > start_flat else None})

    for (d1, t1, _, _, e1), (d2, t2, _, h2, e2), height in zip(rows, rows[1:], heights):
        while d2 > d1 and d2 >= start_d + step:   # fin de tranche entre deux points
            share = (start_d + step - d1) / (d2 - d1)
            end_t, end_flat = t1 + (t2 - t1) * share, e1 + (e2 - e1) * share
            up += max(height, 0) * share
            down += max(-height, 0) * share
            close(start_d + step, end_t, end_flat)
            height, d1, t1, e1 = height * (1 - share), start_d + step, end_t, end_flat
            start_d, start_t, start_flat, beat, beat_time, up, down = start_d + step, end_t, end_flat, 0.0, 0.0, 0.0, 0.0
        up += max(height, 0)
        down += max(-height, 0)
        if h2 and t2 > t1:
            beat += h2 * (t2 - t1)
            beat_time += t2 - t1
    if total - start_d >= 50:   # dernière tranche, incomplète
        close(total, rows[-1][1], rows[-1][4])
    return {"pas_m": step, "tranches": out}


# ── Enregistrement ───────────────────────────────────────────────────────────

def store_track(db: Session, activity: Activity, api) -> ActivityTrack:
    """Un appel à Garmin, puis le tracé reste en base (même vide : on ne redemande pas)."""
    raw = api.get_activity_details(activity.garmin_activity_id, maxchart=MAX_POINTS, maxpoly=MAX_POINTS)
    points = parse_track(raw, _summary(activity))
    small = preview(points)
    track = db.merge(ActivityTrack(activity_id=activity.id, points=json.dumps(points, separators=(",", ":")),
                                   apercu=json.dumps(small, separators=(",", ":")) if small else None))
    db.commit()
    return track


def fetch_tracks(api, db: Session, user: User, activities: list[Activity]) -> int:
    """Plusieurs tracés avec la session déjà ouverte, appels espacés. S'arrête si Garmin bloque ; les autres soucis n'arrêtent rien."""
    done = 0
    for id_, activity in [(a.id, a) for a in activities]:
        if garmin_auto.blocked_now():
            break
        space_calls(user.id)
        try:
            store_track(db, activity, api)
            done += 1
        except Exception as e:
            db.rollback()
            if garmin_auto.is_blocked_error(str(e)):
                garmin_auto.block()
                break
            log.warning("Tracé non récupéré pour l'activité %s : %s", id_, str(e)[:200])
    return done


def missing_tracks(db: Session, user_id: int):
    """Sorties avec un tracé chez Garmin, pas encore récupéré ; les plus récentes d'abord."""
    return (db.query(Activity).outerjoin(ActivityTrack, ActivityTrack.activity_id == Activity.id)
            .filter(Activity.user_id == user_id, Activity.trace_gps.is_(True), Activity.garmin_activity_id.isnot(None), ActivityTrack.activity_id.is_(None))
            .order_by(Activity.date.desc(), Activity.id.desc()))


def missing_summary(db: Session, user_id: int, *where) -> dict:
    """Combien de sorties sans parcours, et les premières à demander à Garmin."""
    query = missing_tracks(db, user_id).filter(*where)
    return {"nombre": query.count(), "ids": [a.id for a in query.limit(BATCH_CALLS)]}


def fetch_recent(api, db: Session, user: User, today: date) -> int:
    """À la synchro, si l'onglet Activité est affiché : les toutes dernières sorties."""
    if not user.activites_active:
        return 0
    todo = missing_tracks(db, user.id).filter(Activity.date >= today - timedelta(days=RECENT_DAYS)).limit(RECENT_CALLS).all()
    return fetch_tracks(api, db, user, todo)


def track_response(activity: Activity, track: ActivityTrack, whole: bool = False) -> dict:
    """Points et tranches, sans les portions retirées ; `whole` : tous les points, pour choisir quoi retirer."""
    from app import slope
    from app.garmin_crop import cut_points

    points = json.loads(track.points)
    cuts = json.loads(track.coupes) if track.coupes else []
    if whole:
        return {"statut": "ok", "points": points, "coupes": cuts}
    breaks: list[int] = []
    if cuts:
        points, breaks = cut_points(points, cuts)
    summary = _summary(activity)
    # Pente, VAP et montées : calculées ici, jamais enregistrées
    terrain = slope.read(points, breaks, type_key(summary) or (activity.activity_type.garmin_type_key if activity.activity_type else None) or "")
    flat = terrain and terrain["plat"]
    table = splits(points, summary, breaks=breaks, flat=flat)
    if table:
        # Toutes les longueurs qui découpent vraiment l'activité (pas 10 km pour 10,2 km)
        steps = [s for s in SPLIT_STEPS if s == table["pas_m"] or table["tranches"][-1]["a"] >= s * 1.2]
        table["choix"] = [splits(points, summary, s, breaks, flat) for s in steps]
    if terrain:
        points = {**points, **{k: terrain[k] for k in ("pente", "vap") if terrain[k]}}
    return {"statut": "ok", "points": points, "coupes": cuts, "coupures": breaks, "kilometres": table, "relief": terrain and terrain["relief"]}
