"""Segments personnels : un bout de parcours choisi dans une sortie, et tous ses passages dans les autres sorties du même sport.

Les passages se cherchent dans les parcours déjà en base (rien n'est demandé à Garmin), une seule fois par sortie : elle retient
jusqu'à quel segment elle a été lue (`activity_tracks.segments_vus`).
"""
import json
import math
import time
from bisect import bisect_right

from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, defer

from app.garmin_crop import filled
from app.models import Activity, ActivityTrack, ActivityType, Segment, SegmentEffort
from app.same_route import _to_segment
from app.slope import Profile, is_run
from app.sport_records import SPORTS, is_endurance, sport_of
from app.track_resume import EARTH, kept_track, positions

MIN_M, MAX_M = 300, 100_000      # plus court, l'imprécision du GPS pèse trop sur le temps
MAX_SEGMENTS = 100
STEP_M, MAX_POINTS = 15, 300
END_M, AROUND_M = 40, 45         # écart accepté au départ et à l'arrivée, puis le long du segment
MEAN_M = 25                      # et en moyenne : au-delà, c'est le chemin d'à côté
SHARE = 0.92                     # part du segment qu'il faut avoir suivie
LOST_M = 150                     # plus longtemps à côté : ce n'est plus le segment
SAME_SPOT_M = 8                  # précision du GPS : en repassant aussi près du départ, on est encore au départ
# Plus rapide que ça : une partie en voiture ou un saut du GPS
MAX_KMH = {"course": 28, "marche": 15, "velo": 90}
MAX_KMH_OTHER = 100
STEEP = 3                        # % : à partir de là, la vitesse de montée a un sens
BUDGET_S = 1.5


class SegmentError(ValueError):
    """Segment impossible (message affiché tel quel)."""


def family(kind: ActivityType | None) -> str | None:
    """Sports où les temps se comparent : course et trail ensemble, vélo, marche… ; sinon le sport lui-même."""
    key = ((kind and kind.garmin_type_key) or "").lower()
    if not key:
        return None
    if found := sport_of(key) or ("course" if is_run(key) else None):
        return found
    return key if is_endurance(kind) and "indoor" not in key and "virtual" not in key and "treadmill" not in key else None


def sport_names(db: Session) -> dict[str, str]:
    return {(k or "").lower(): n for k, n in db.query(ActivityType.garmin_type_key, ActivityType.nom) if k} | SPORTS


# ── Retrouver un segment dans un parcours ────────────────────────────────────

class Path:
    """Tracé d'une sortie, en mètres, dans le repère du segment cherché."""

    def __init__(self, points: dict, squeeze: float):
        index, _, _, _ = positions(points)
        self.index = index
        self.x = [points["lon"][i] * squeeze for i in index]
        self.y = [points["lat"][i] * EARTH for i in index]
        self.along = [0.0]
        for k in range(1, len(index)):
            self.along.append(self.along[-1] + math.hypot(self.x[k] - self.x[k - 1], self.y[k] - self.y[k - 1]))

    def near(self, p, k: int) -> tuple[float, float]:
        """Distance du point au k-ième trait du tracé, et où sur ce trait."""
        return _to_segment(p, (self.x[k], self.y[k]), (self.x[k + 1], self.y[k + 1]))

    def at(self, k: int, f: float) -> float:
        return self.along[k] + (self.along[k + 1] - self.along[k]) * f


def _line(ligne: list) -> tuple[list[tuple[float, float]], list[float], float]:
    squeeze = math.cos(math.radians(ligne[0][0])) * EARTH
    pts = [(p[1] * squeeze, p[0] * EARTH) for p in ligne]
    along = [0.0]
    for a, b in zip(pts, pts[1:]):
        along.append(along[-1] + math.dist(a, b))
    return pts, along, squeeze


def _starts(path: Path, p) -> list[list[tuple[int, float]]]:
    """Passages près du départ ; pour chacun, les instants possibles, du dernier au premier (attendre au pied ne compte pas)."""
    visits, last = [], None
    for k in range(len(path.index) - 1):
        away, f = path.near(p, k)
        if away <= END_M:
            if last != k - 1:
                visits.append([])
            visits[-1].append((k, f, away))
            last = k
    out = []
    for visit in visits:
        limit = min(v[2] for v in visit) + SAME_SPOT_M
        lows = [v for i, v in enumerate(visit) if v[2] <= limit and (i == 0 or v[2] <= visit[i - 1][2]) and (i == len(visit) - 1 or v[2] <= visit[i + 1][2])]
        out.append([(k, f) for k, f, _ in reversed(lows)][:12])
    return out


def _follow(path: Path, pts: list, along: list[float], k: int, f: float) -> tuple[int, float] | None:
    """Suit le segment depuis ce départ. Renvoie l'arrivée (trait du tracé, position sur ce trait), ou None si le parcours s'en écarte."""
    here, low, misses, lost, gaps = path.at(k, f), k, 0, 0.0, []
    allowed = (1 - SHARE) * len(pts)
    for i in range(1, len(pts)):
        step = along[i] - along[i - 1]
        expected, best = here + step, None
        first, end = here - 30, expected + step / 2 + 80 + lost
        while low < len(path.index) - 2 and path.along[low + 1] < first:
            low += 1
        j = low
        while j < len(path.index) - 1 and path.along[j] <= end:
            away, g = path.near(pts[i], j)
            at = path.at(j, g)
            # Presque aussi près à deux endroits (lacets, aller-retour) : celui attendu d'après la distance
            cost = away + 0.2 * abs(at - expected)
            if best is None or cost < best[0]:
                best = (cost, away, at)
            j += 1
        if best and best[1] <= AROUND_M:
            here, lost = max(here, best[2]), 0.0
            gaps.append(best[1])
        else:
            misses += 1
            lost += step
            here = expected
            if misses > allowed or lost > LOST_M:
                return None
    if sum(gaps) > MEAN_M * len(gaps):
        return None
    best, length = None, along[-1]
    j = max(k, bisect_right(path.along, here - 60) - 1)
    while j < len(path.index) - 1 and path.along[j] <= here + 60:
        away, g = path.near(pts[-1], j)
        if best is None or away < best[0] - 0.5:
            best = (away, j, g)
        j += 1
    if not best or best[0] > END_M:
        return None
    done = path.at(best[1], best[2]) - path.at(k, f)
    return best[1:] if 0.85 * length - 60 <= done <= 1.2 * length + 150 else None


def find(ligne: list, points: dict, breaks: list[int], sport: str) -> list[dict]:
    """Tous les passages sur ce segment dans une sortie, dans l'ordre."""
    if not points.get("t"):
        return []
    pts, along, squeeze = _line(ligne)
    path = Path(points, squeeze)
    if len(path.index) < 2:
        return []
    t = filled(points["t"], len(points["t"]))

    def moment(k: int, f: float) -> float:
        a, b = path.index[k], path.index[k + 1]
        return t[a] + (t[b] - t[a]) * f

    out, reached = [], -1.0
    for visit in _starts(path, pts[0]):
        for k, f in visit:
            if path.at(k, f) < reached - 20 or not (end := _follow(path, pts, along, k, f)):
                continue
            seconds = moment(*end) - moment(k, f)
            a, b = path.index[k + (f > 0.5)], path.index[end[0] + (end[1] > 0.5)]
            reached = path.at(*end)
            # Le temps d'une portion retirée n'est pas compté : ce passage ne vaut rien
            if seconds > 0 and b > a and along[-1] / seconds * 3.6 <= MAX_KMH.get(sport, MAX_KMH_OTHER) and not any(path.index[k] < x <= b for x in breaks):
                out.append({"de": a, "a": b, "secondes": round(seconds, 1), "fc": _mean(points.get("fc"), t, a, b), "watts": _mean(points.get("w"), t, a, b)})
            break
    return out


def _mean(values: list | None, t: list[float], a: int, b: int) -> int | None:
    if not values:
        return None
    steps = [(values[i], t[i] - t[i - 1]) for i in range(a + 1, b + 1) if values[i] is not None]
    time_ = sum(s for _, s in steps)
    return round(sum(v * s for v, s in steps) / time_) if time_ > 0 and time_ >= 0.8 * (t[b] - t[a]) else None


# ── Chercher dans les sorties ────────────────────────────────────────────────

def _passes_by(carte: str, ligne: list) -> bool:
    """Le tracé simplifié passe-t-il près du départ, du milieu et de l'arrivée ? Écarte presque toutes les autres sorties sans lire leurs points."""
    squeeze = math.cos(math.radians(ligne[0][0])) * EARTH
    targets = [(p[1] * squeeze, p[0] * EARTH) for p in (ligne[0], ligne[len(ligne) // 2], ligne[-1])]
    found = [False] * 3
    for flat in json.loads(carte):
        lat = lon = 0
        last = None
        for i in range(0, len(flat), 2):
            lat += flat[i]
            lon += flat[i + 1]
            here = (lon * squeeze / 1e5, lat * EARTH / 1e5)
            if last:
                x0, x1 = (last[0], here[0]) if last[0] < here[0] else (here[0], last[0])
                y0, y1 = (last[1], here[1]) if last[1] < here[1] else (here[1], last[1])
                for j, p in enumerate(targets):
                    if not found[j] and x0 - 60 <= p[0] <= x1 + 60 and y0 - 60 <= p[1] <= y1 + 60 and _to_segment(p, last, here)[0] <= 60:
                        found[j] = True
            last = here
        if all(found):
            return True
    return all(found)


def _unread(db: Session, user_id: int, newest: int):
    return (db.query(ActivityTrack.activity_id).join(Activity, Activity.id == ActivityTrack.activity_id)
            .filter(Activity.user_id == user_id, ActivityTrack.carte.isnot(None), or_(ActivityTrack.segments_vus.is_(None), ActivityTrack.segments_vus < newest)))


def _read(db: Session, track: ActivityTrack, sport: str | None, segments: list[tuple[int, str, list]], newest: int):
    """Cherche dans une sortie les segments qu'elle n'a pas encore lus."""
    close = [s for s in segments if s[0] > (track.segments_vus or 0) and s[1] == sport and _passes_by(track.carte, s[2])]
    if close:
        points, breaks = kept_track(track)
        for id_, _, ligne in close:
            db.add_all([SegmentEffort(segment_id=id_, activity_id=track.activity_id, **e) for e in find(ligne, points, breaks, sport)])
    track.segments_vus = newest


def fill(db: Session, user_id: int, first: int | None = None, budget: float = BUDGET_S) -> int:
    """Lit les sorties pas encore comparées aux segments, sans faire attendre plus d'un instant (`first` : cette sortie d'abord).
    Renvoie combien il en reste."""
    segments = [(i, s, json.loads(line)) for i, s, line in db.query(Segment.id, Segment.sport, Segment.ligne).filter(Segment.user_id == user_id)]
    if not segments:
        return 0
    newest = max(s[0] for s in segments)
    todo = [i for (i,) in _unread(db, user_id, newest).order_by(Activity.date.desc(), Activity.id.desc())]
    if first in todo:
        todo = [first, *(i for i in todo if i != first)]
    kinds = {k.id: family(k) for k in db.query(ActivityType)}
    start, done = time.monotonic(), 0
    for n in range(0, len(todo), 25):
        if done and time.monotonic() - start > budget:
            break
        batch = todo[n:n + 25]
        # Verrou : une activité réduite au même moment attend, puis efface ses passages
        tracks = (db.query(ActivityTrack, Activity.activity_type_id).join(Activity, Activity.id == ActivityTrack.activity_id)
                  .filter(ActivityTrack.activity_id.in_(batch), ActivityTrack.carte.isnot(None),
                          or_(ActivityTrack.segments_vus.is_(None), ActivityTrack.segments_vus < newest))
                  .options(defer(ActivityTrack.points), defer(ActivityTrack.original), defer(ActivityTrack.resume))   # volumineux : lus au besoin
                  .with_for_update(skip_locked=True, of=ActivityTrack).all())
        try:
            for track, type_id in tracks:
                _read(db, track, kinds.get(type_id), segments, newest)
            db.commit()
        except IntegrityError:   # segment supprimé entre-temps
            db.rollback()
        done += len(batch)
    return _unread(db, user_id, newest).count()   # recompté : une autre page ouverte peut être en train d'en lire


# ── Créer ────────────────────────────────────────────────────────────────────

def create(db: Session, activity: Activity, track: ActivityTrack, name: str, first: int, last: int) -> Segment:
    """Segment pris dans une sortie, du point `first` au point `last` (ceux affichés, sans les portions retirées)."""
    sport = family(activity.activity_type)
    if not sport:
        raise SegmentError("Pas de segment pour ce sport")
    if db.query(func.count(Segment.id)).filter(Segment.user_id == activity.user_id).scalar() >= MAX_SEGMENTS:
        raise SegmentError("Trop de segments : supprimes-en un d'abord")
    points, breaks = kept_track(track)
    first, last = min(first, last), max(first, last)
    if first < 0 or last >= len(points.get("lat") or []):
        raise SegmentError("Cette partie n'a pas de position GPS")
    if any(first < b <= last for b in breaks):
        raise SegmentError("Une portion a été retirée au milieu : choisis une partie d'un seul tenant")
    ligne, length, climb, grade = _shape(points, first, last)
    if length < MIN_M:
        raise SegmentError(f"Trop court : choisis au moins {MIN_M} m")
    if length > MAX_M:
        raise SegmentError(f"Trop long : {MAX_M // 1000} km au plus")
    here = find(ligne, points, breaks, sport)
    if not any(e["de"] < last and e["a"] > first for e in here):
        raise SegmentError("Cette partie ne peut pas servir de segment : trop rapide (voiture ?), ou tracé GPS trop imprécis")
    sketch = {"t": list(range(len(ligne))), "lat": [p[0] for p in ligne], "lon": [p[1] for p in ligne]}
    for other in db.query(Segment).filter(Segment.user_id == activity.user_id, Segment.sport == sport):
        if abs(other.distance_m - length) <= 0.08 * length + 30 and find(json.loads(other.ligne), sketch, [], "aucune limite"):
            raise SegmentError(f"Tu as déjà ce segment : « {other.nom} »")
    segment = Segment(user_id=activity.user_id, nom=name, sport=sport, ligne=json.dumps(ligne, separators=(",", ":")), distance_m=round(length, 1),
                      d_plus_m=climb, pente=grade)
    db.add(segment)
    db.commit()
    return segment


def _shape(points: dict, first: int, last: int) -> tuple[list, float, float | None, float | None]:
    """Tracé à pas régulier [lat, lon, altitude], longueur, dénivelé positif et pente moyenne."""
    part = {k: v[first:last + 1] for k, v in points.items()}
    index, _, _, along = positions(part)
    if not index or along[-1] <= 0:
        raise SegmentError("Cette partie n'a pas de position GPS")
    length = along[-1]
    alt = part.get("alt")
    profile = Profile(along, [alt[i] for i in index]) if alt and sum(alt[i] is not None for i in index) >= 0.8 * len(index) else None
    if profile and not profile.ok:
        profile = None
    n, out, k = min(MAX_POINTS, max(20, round(length / STEP_M))), [], 0
    for j in range(n + 1):
        at = length * j / n
        while k < len(along) - 2 and along[k + 1] < at:
            k += 1
        span = along[k + 1] - along[k]
        f = min(1, (at - along[k]) / span) if span else 0
        a, b = index[k], index[k + 1]
        height = None
        if profile:
            x = min(max((at - profile.start) / profile.step, 0), len(profile.alt) - 1)
            i = min(int(x), len(profile.alt) - 2)
            height = round(profile.alt[i] + (profile.alt[i + 1] - profile.alt[i]) * (x - i), 1)
        out.append([round(part["lat"][a] + (part["lat"][b] - part["lat"][a]) * f, 6), round(part["lon"][a] + (part["lon"][b] - part["lon"][a]) * f, 6), height])
    if not profile:
        return out, length, None, None
    climb = sum(max(0, b - a) for a, b in zip(profile.alt, profile.alt[1:]))
    return out, length, round(climb), round((profile.alt[-1] - profile.alt[0]) / length * 100, 1)


# ── Lire ─────────────────────────────────────────────────────────────────────

def _efforts(db: Session, *where) -> list:
    """Passages avec leur sortie, du meilleur temps au moins bon (à égalité, le premier fait)."""
    return (db.query(SegmentEffort, Activity.date, func.coalesce(func.nullif(Activity.notes, ""), ActivityType.nom, "Activité"))
            .join(Activity, Activity.id == SegmentEffort.activity_id).outerjoin(ActivityType, ActivityType.id == Activity.activity_type_id)
            .filter(*where).order_by(SegmentEffort.segment_id, SegmentEffort.secondes, Activity.date, SegmentEffort.id).all())


def _ranked(rows: list) -> dict[int, list[dict]]:
    out: dict[int, list[dict]] = {}
    for e, day, name in rows:
        mine = out.setdefault(e.segment_id, [])
        mine.append({"id": e.id, "activity_id": e.activity_id, "date": day, "nom": name, "secondes": e.secondes, "fc": e.fc, "watts": e.watts,
                     "de": e.de, "a": e.a, "rang": len(mine) + 1})
    return out


def _facts(segment: Segment, names: dict[str, str]) -> dict:
    return {"id": segment.id, "nom": segment.nom, "sport": segment.sport, "sport_nom": names.get(segment.sport, "Autre"), "distance_m": round(segment.distance_m),
            "d_plus_m": segment.d_plus_m, "pente": segment.pente, "montee": bool(segment.d_plus_m and (segment.pente or 0) >= STEEP)}


def listing(db: Session, user_id: int) -> list[dict]:
    """Tous les segments, du plus récemment parcouru au plus ancien, avec le record et le dernier passage."""
    found = db.query(Segment).filter(Segment.user_id == user_id).order_by(Segment.id.desc()).all()
    efforts, names = _ranked(_efforts(db, SegmentEffort.segment_id.in_([s.id for s in found]))), sport_names(db)
    out = []
    for s in found:
        mine = efforts.get(s.id, [])
        line = json.loads(s.ligne)
        out.append({**_facts(s, names), "apercu": [p[:2] for p in line[::max(1, len(line) // 60)]], "passages": len(mine), "meilleur": mine[0] if mine else None,
                    "dernier": max(mine, key=lambda e: (e["date"], e["id"])) if mine else None})
    return sorted(out, key=lambda s: (s["dernier"] is not None, s["dernier"] and s["dernier"]["date"]), reverse=True)


def detail(db: Session, segment: Segment) -> dict:
    efforts = _ranked(_efforts(db, SegmentEffort.segment_id == segment.id)).get(segment.id, [])
    return {**_facts(segment, sport_names(db)), "ligne": json.loads(segment.ligne), "passages": sorted(efforts, key=lambda e: (e["date"], e["activity_id"], e["de"]))}


def crossed(db: Session, activity_id: int) -> list[dict]:
    """Segments empruntés dans une sortie, dans l'ordre, avec la place de chaque passage parmi tous."""
    ids = [i for (i,) in db.query(SegmentEffort.segment_id).filter(SegmentEffort.activity_id == activity_id).distinct()]
    if not ids:
        return []
    names = sport_names(db)
    facts = {s.id: _facts(s, names) for s in db.query(Segment).filter(Segment.id.in_(ids))}
    out = []
    for id_, efforts in _ranked(_efforts(db, SegmentEffort.segment_id.in_(ids))).items():
        for e in efforts:
            if e["activity_id"] == activity_id:
                others = [x for x in efforts if x["id"] != e["id"]]
                out.append({**facts[id_], "passage": e, "nombre": len(efforts), "reference": others[0] if others else None})
    return sorted(out, key=lambda s: (s["passage"]["de"], s["id"]))
