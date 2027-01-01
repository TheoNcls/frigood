"""La pente, et ce qu'elle change : VAP (vitesse ajustée à la pente), montées, allure selon le terrain, tenue de l'effort.

Calculé à la lecture depuis les points déjà en base : rien à redemander à Garmin, et les anciennes sorties en profitent.
"""
from bisect import bisect_left, bisect_right

# Ce que vaut un mètre couru dans cette pente (%), comparé au plat : facteurs de Strava, tirés de vraies fréquences cardiaques et relevés
# par A. Schroeder (github.com/aaron-schroeder/specialsauce). Le calcul de laboratoire (Minetti) donne trop d'avantage aux descentes.
FACTORS = ((-45, 2.096), (-30, 1.495), (-25, 1.273), (-20, 1.081), (-15, 0.941), (-10, 0.876), (-8, 0.876), (-6, 0.891), (-4, 0.918), (-2, 0.96), (0, 1.0),
           (2, 1.055), (4, 1.135), (6, 1.228), (8, 1.337), (10, 1.459), (15, 1.846), (20, 2.297), (25, 2.727), (30, 3.158), (45, 4.286))
_GRADES = [g for g, _ in FACTORS]

FAKE = ("treadmill", "indoor", "virtual")   # pas de vraie pente
RUN = ("running", "_run", "trail")
CLIMBING = (*RUN, "walking", "hiking", "rucking", "mountaineering", "cycling", "biking", "bike", "ride", "cyclocross", "mtb",
            "backcountry", "cross_country", "skate_ski", "snow_shoe")
NOT_CLIMBING = (*FAKE, "motor", "downhill", "resort")   # remontées mécaniques, moteur

GRID_M, MAX_GRID = 10, 5000    # altitude relue à pas régulier
SMOOTH_M, SPAN_M = 25, 30      # lissage, puis pente mesurée de part et d'autre du point
MIN_PIECE_M = 200
MOVING = 0.3                   # m/s : en dessous, à l'arrêt

FLAT_GRADE = 2                 # une portion moins raide compte comme une pause dans la montée
MIN_CLIMB_M, MIN_CLIMB_GRADE, MAX_CLIMBS = 20, 3, 10

ZONES = (("descente_raide", None, -12), ("descente", -12, -3), ("plat", -3, 3), ("montee", 3, 12), ("montee_raide", 12, None))
MIN_ZONE_S = 60
WALK_CADENCE = (40, 140)       # pas/min : au-dessus, on court

WARMUP_S, MIN_STEADY_S = 600, 45 * 60
MAX_SLOPE_GAP = 3              # une moitié qui monte et l'autre qui descend ne se comparent pas


def is_run(key: str) -> bool:
    return any(w in key for w in RUN) and not any(w in key for w in FAKE)


def has_climbs(key: str) -> bool:
    return any(w in key for w in CLIMBING) and not any(w in key for w in NOT_CLIMBING)


def factor(grade: float) -> float:
    grade = min(max(grade, _GRADES[0]), _GRADES[-1])
    k = min(bisect_right(_GRADES, grade), len(FACTORS) - 1)
    (g1, f1), (g2, f2) = FACTORS[k - 1], FACTORS[k]
    return f1 + (f2 - f1) * (grade - g1) / (g2 - g1)


# ── Profil ───────────────────────────────────────────────────────────────────

class Profile:
    """Altitude d'un morceau d'activité, à pas régulier et lissée : entre deux points collés, la pente ne veut rien dire."""

    def __init__(self, d: list[float], alt: list[float | None]):
        xs, hs, same = [], [], 1
        for x, h in zip(d, alt):
            if h is None:
                continue
            if xs and x <= xs[-1]:   # à l'arrêt : une seule altitude
                same += 1
                hs[-1] += (h - hs[-1]) / same
            else:
                xs.append(x)
                hs.append(h)
                same = 1
        self.ok = len(xs) >= 5 and xs[-1] - xs[0] >= MIN_PIECE_M
        if not self.ok:
            return
        self.start, length = xs[0], xs[-1] - xs[0]
        n = round(length / max(GRID_M, length / MAX_GRID))
        self.step = length / n
        raw, k = [], 0
        for j in range(n + 1):
            at = self.start + j * self.step
            while k < len(xs) - 2 and xs[k + 1] < at:
                k += 1
            raw.append(hs[k] + (hs[k + 1] - hs[k]) * min(max((at - xs[k]) / (xs[k + 1] - xs[k]), 0), 1))
        sums = [0.0]
        for h in raw:
            sums.append(sums[-1] + h)
        half, self.alt = max(1, round(SMOOTH_M / self.step)), []
        for j in range(n + 1):
            w = min(half, j, n - j)   # symétrique jusqu'aux bouts, sinon une pente y serait aplatie
            self.alt.append((sums[j + w + 1] - sums[j - w]) / (2 * w + 1))
        span = max(1, round(SPAN_M / self.step))
        ends = [(max(0, j - span), min(n, j + span)) for j in range(n + 1)]
        self.grades = [(self.alt[b] - self.alt[a]) / ((b - a) * self.step) * 100 for a, b in ends]

    def grade(self, x: float) -> float:
        at = min(max((x - self.start) / self.step, 0), len(self.grades) - 1)
        k = min(int(at), len(self.grades) - 2)
        return self.grades[k] + (self.grades[k + 1] - self.grades[k]) * (at - k)

    def climbs(self) -> list[tuple[float, float, float]]:
        """Montées (début et fin en mètres, dénivelé). Un replat ou une petite descente ne coupe pas une longue montée."""
        level = [h - j * self.step * FLAT_GRADE / 100 for j, h in enumerate(self.alt)]
        found, low, high = [], 0, 0
        for j in range(1, len(level)):
            if level[j] > level[high]:
                high = j
            elif high > low and level[high] - level[j] > min(max(8, 0.15 * (level[high] - level[low])), 30):
                found.append((low, high))
                low = high = j
            if level[j] < level[low]:
                low = high = j
        found.append((low, high))
        out = []
        for a, b in found:
            gain, length = self.alt[b] - self.alt[a], (b - a) * self.step
            if gain >= MIN_CLIMB_M and gain / length * 100 >= MIN_CLIMB_GRADE:
                out.append((self.start + a * self.step, self.start + b * self.step, gain))
        return out


# ── Lecture d'une sortie ─────────────────────────────────────────────────────

def _pace(seconds: float, metres: float) -> int | None:
    return round(seconds / metres * 1000) if metres > 0 and seconds > 0 else None


class _Sum:
    """Temps, distance, équivalent à plat et cœur d'un ensemble de petits pas."""

    def __init__(self):
        self.s = self.m = self.flat = self.beats = self.beat_s = self.up = self.walk = 0.0

    def add(self, dt: float, dd: float, df: float, grade: float, fc, walking: bool):
        self.s += dt
        self.m += dd
        self.flat += df
        self.up += dd * grade / 100
        if fc:
            self.beats += fc * dt
            self.beat_s += dt
        if walking:
            self.walk += dt

    @property
    def fc(self) -> float | None:
        return self.beats / self.beat_s if self.beat_s >= 0.8 * self.s > 0 else None


def read(points: dict, breaks: list[int], key: str) -> dict | None:
    """Colonnes `pente` et `vap` à ajouter aux points, distance équivalente à plat cumulée, et chiffres de la sortie. None : pas de relief à lire."""
    from app.garmin_crop import filled

    if not has_climbs(key) or not points.get("d") or not points.get("t") or not points.get("alt"):
        return None
    n = len(points["d"])
    d, t = filled(points["d"], n), filled(points["t"], n)
    edges = [0, *breaks, n]
    pieces = [(a, b, Profile(d[a:b], points["alt"][a:b])) for a, b in zip(edges, edges[1:])]
    if not any(p.ok for _, _, p in pieces):
        return None
    grades = [p.grade(x) if p.ok else None for a, b, p in pieces for x in d[a:b]]
    out = {"pente": [None if g is None else round(g, 1) for g in grades], "vap": None, "plat": None}
    run, fc, cad = is_run(key), points.get("fc") or [None] * n, points.get("cad") or [None] * n
    flat = [0.0]
    if run:
        worth = [1.0 if g is None else factor(g) for g in grades]
        for i in range(1, n):
            flat.append(flat[-1] + (d[i] - d[i - 1]) * (worth[i - 1] + worth[i]) / 2)
        out["plat"] = flat
        if points.get("v"):
            out["vap"] = [None if v is None else round(v * w, 2) for v, w in zip(points["v"], worth)]
    climbs = [_climb(x, y, gain, d, t, flat if run else None, fc) for _, _, p in pieces if p.ok for x, y, gain in p.climbs()]
    kept = sorted(sorted(climbs, key=lambda c: -c["d_plus"])[:MAX_CLIMBS], key=lambda c: c["de"])
    out["relief"] = {"montees": kept, "montees_en_plus": len(climbs) - len(kept), **(_running(d, t, flat, grades, fc, cad) if run else {})}
    return out


def _climb(x: float, y: float, gain: float, d: list[float], t: list[float], flat: list[float] | None, fc: list) -> dict:
    # Du dernier instant en bas au premier en haut : les pauses au pied et au sommet ne comptent pas
    a = min(max(bisect_right(d, x) - 1, 0), len(d) - 2)
    b = min(max(bisect_left(d, y), a + 1), len(d) - 1)

    def at(column: list[float], i: int, to: float) -> float:
        step = d[i + 1] - d[i]
        return column[i] + (column[i + 1] - column[i]) * (min(max((to - d[i]) / step, 0), 1) if step else 0)

    seconds = at(t, b - 1, y) - at(t, a, x)
    beats = [(fc[i], t[i] - t[i - 1]) for i in range(a + 1, b + 1) if fc[i]]
    time = sum(s for _, s in beats)
    return {"de": round(x), "a": round(y), "d_plus": round(gain), "pente": round(gain / (y - x) * 100, 1), "duree_s": round(seconds),
            "vam": round(gain / seconds * 3600) if seconds > 0 else None, "vap_s_km": _pace(seconds, at(flat, b - 1, y) - at(flat, a, x)) if flat else None,
            "fc": round(sum(f * s for f, s in beats) / time) if time else None}


def _running(d: list[float], t: list[float], flat: list[float], grades: list[float | None], fc: list, cad: list) -> dict:
    steps = []   # en mouvement seulement
    for i in range(1, len(d)):
        dt, dd = t[i] - t[i - 1], d[i] - d[i - 1]
        if dt <= 0 or dd / dt < MOVING or grades[i] is None or grades[i - 1] is None:
            continue
        steps.append((dt, dd, flat[i] - flat[i - 1], (grades[i] + grades[i - 1]) / 2, fc[i], cad[i] is not None and WALK_CADENCE[0] <= cad[i] < WALK_CADENCE[1]))
    whole, zones = _Sum(), {k: _Sum() for k, _, _ in ZONES}
    for step in steps:
        whole.add(*step)
        zones[next(k for k, low, high in ZONES if (low is None or step[3] >= low) and (high is None or step[3] < high))].add(*step)
    return {
        # Part à appliquer à l'allure moyenne de Garmin
        "rapport": round(flat[-1] / d[-1], 4) if d[-1] else None,
        "terrains": [{"cle": k, "duree_s": round(z.s), "distance_m": round(z.m), "allure_s_km": _pace(z.s, z.m), "vap_s_km": _pace(z.s, z.flat),
                      "fc": round(z.fc) if z.fc else None} for k, z in zones.items() if z.s >= MIN_ZONE_S],
        "marche_s": round(whole.walk), "marche_montee_s": round(zones["montee"].walk + zones["montee_raide"].walk), "mouvement_s": round(whole.s),
        "tenue": _hold(steps, whole.s),
    }


def _hold(steps: list[tuple], total: float) -> dict | None:
    """Les deux moitiés après l'échauffement : à effort tenu, la VAP par battement de cœur reste la même jusqu'au bout."""
    if total < MIN_STEADY_S:
        return None
    halves, done, middle = (_Sum(), _Sum()), 0.0, WARMUP_S + (total - WARMUP_S) / 2
    for step in steps:
        done += step[0]
        if done > WARMUP_S:
            halves[done > middle].add(*step)
    first, last = halves
    if not (first.fc and last.fc and first.flat and last.flat) or abs(first.up / first.m - last.up / last.m) * 100 > MAX_SLOPE_GAP:
        return None
    worth = [h.flat / h.s / h.fc for h in halves]
    return {"debut": {"vap_s_km": _pace(first.s, first.flat), "fc": round(first.fc)}, "fin": {"vap_s_km": _pace(last.s, last.flat), "fc": round(last.fc)},
            "derive_pct": round((1 - worth[1] / worth[0]) * 100, 1)}
