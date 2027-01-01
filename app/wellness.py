"""« Forme et santé » : comment évoluent le sport, le sommeil, le cœur et les repas, et ce qui va ensemble chez cette personne.

Tout se calcule avec ce qui est déjà en base. Un lien compare deux groupes de jours (nuits longues et nuits courtes, par exemple).
Chaque jour est d'abord comparé aux semaines autour de lui : sans cela, une forme qui monte en été passerait pour l'effet des
nuits d'été. Un écart n'est annoncé que s'il dépasse nettement le hasard, et il ne dit pas ce qui cause quoi.
"""
import math
from bisect import bisect_left, bisect_right
from collections import defaultdict
from datetime import date, timedelta
from statistics import fmean, median, quantiles, variance

from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from app import plan, sport_records
from app.coach import _meal_totals
from app.models import (
    Activity, BodyComposition, DailyStat, FitnessMetric, MealLog, Preparation, PreparationIngredient, Recipe, RecipeIngredient, User,
)

DAY = timedelta(days=1)
FITNESS_DAYS, FATIGUE_DAYS = 42, 7
NOW_DAYS, BEFORE_DAYS = 28, 84         # « maintenant » : 4 semaines ; « avant » : les 12 semaines d'avant
MONTHLY_AFTER = 550                    # période plus longue : un point par mois au lieu d'un par semaine
LATE_HOUR = 20                         # séance « du soir » : finie après cette heure
REAL_SESSION, LONG_SESSION = 30, 45    # minutes de sport pour parler d'un jour de sport
MIN_DAYS, MIN_WEEKS, MIN_RUNS = 10, 5, 8   # dans chaque groupe
# Nombre d'écarts types : avec une vingtaine de comparaisons par page, moins laisserait passer des hasards
LIGHT, CLEAR = 2.6, 3.5

Values = dict[date, float]

# clé : (unité, décimales, sens favorable, plus petit écart qui compte, nombre de mesures pour « maintenant » et « avant »)
MEASURES: dict[str, tuple[str, int, int, float, int, int]] = {
    "sport": ("min", 0, 0, 30, 1, 1),
    "allure": ("s/km", 0, -1, 3, 3, 3),
    "vo2max": ("", 1, 1, 0.7, 2, 3),
    "repos": ("bpm", 1, -1, 0.7, 10, 20),
    "vfc": ("ms", 0, 1, 2, 10, 20),
    "sommeil": ("h", 2, 1, 0.2, 10, 20),
    "score": ("/100", 0, 1, 2, 10, 20),
    "coucher": ("heure", 0, 0, 15, 10, 20),
    "stress": ("/100", 0, -1, 2, 10, 20),
    "batterie": ("/100", 0, 1, 3, 10, 20),
    "pas": ("pas", 0, 1, 800, 10, 20),
    "poids": ("kg", 1, 0, 0.5, 2, 3),
    "kcal": ("kcal", 0, 0, 100, 7, 10),
    "proteines": ("g", 0, 0, 6, 7, 10),
    "poids_semaine": ("kg", 2, 0, 0.1, 5, 5),
}


# --- Lecture de la base ---

def _bedtime(text: str | None) -> int | None:
    """Minutes après 18 h : 23:30 et 00:30 se suivent."""
    try:
        h, m = map(int, (text or "").split(":"))
    except ValueError:
        return None
    after = (h * 60 + m - 18 * 60) % 1440
    return after if after <= 12 * 60 else None   # couché en plein jour : travail de nuit ou sieste


def _stats(db: Session, user_id: int, today: date) -> tuple[dict[str, Values], int | None]:
    out: dict[str, Values] = defaultdict(dict)
    top = None
    columns = {"sommeil": DailyStat.sommeil_total_h, "score": DailyStat.sommeil_score, "repos": DailyStat.bpm_repos, "vfc": DailyStat.hrv_moy,
               "stress": DailyStat.stress_moy, "batterie": DailyStat.body_battery_max, "pas": DailyStat.steps}
    for day, bed, high, *values in (db.query(DailyStat.date, DailyStat.heure_coucher, DailyStat.bpm_max, *columns.values())
                                    .filter(DailyStat.user_id == user_id, DailyStat.date <= today)):
        for key, v in zip(columns, values):
            if v and v > 0:
                out[key][day] = float(v)
        if (b := _bedtime(bed)) is not None and day in out["sommeil"]:
            out["coucher"][day] = b
        if high and high <= 215:
            top = max(top or 0, high)
    out["pas"].pop(today, None)   # la journée n'est pas finie
    out["stress"].pop(today, None)
    for day, v in db.query(FitnessMetric.date, FitnessMetric.vo2max).filter(FitnessMetric.user_id == user_id, FitnessMetric.date <= today, FitnessMetric.vo2max > 0):
        out["vo2max"][day] = float(v)
    weights = defaultdict(list)
    for day, kg in db.query(BodyComposition.date, BodyComposition.poids_kg).filter(BodyComposition.user_id == user_id, BodyComposition.date <= today):
        weights[day].append(kg)
    out["poids"] = {d: fmean(w) for d, w in weights.items()}
    return out, top


def _sessions(db: Session, user: User, today: date, rest: float, top: int | None) -> list[dict]:
    """Activités avec leur heure de fin et leur charge : le temps, multiplié par l'effort du cœur (formule de Banister)."""
    start = func.substring(Activity.raw_data, '"startTimeLocal":\\s*"([^"]+)"')   # sans relire tout le détail de chaque activité
    rows = (db.query(Activity.date, Activity.activity_type_id, Activity.duree_min, Activity.freq_cardiaque_moy, start)
            .filter(Activity.user_id == user.id, Activity.date <= today, Activity.duree_min > 0).all())
    high = (user.zones_fc or {}).get("fc_max") or (top if top and top >= 150 else 190)
    rates: dict[int | None, list[float]] = defaultdict(list)
    out = []
    for day, type_id, minutes, hr, began in rows:
        rate = None
        if hr and high > rest:
            effort = min(1, max(0, (hr - rest) / (high - rest)))
            rate = effort * 0.64 * math.exp(1.92 * effort)
            rates[type_id].append(rate)
        end = None
        if began and len(began) >= 16:
            try:
                end = int(began[11:13]) + int(began[14:16]) / 60 + minutes / 60
            except ValueError:
                pass
        out.append({"date": day, "type": type_id, "min": minutes, "taux": rate, "fin": end})
    usual = {t: median(r) for t, r in rates.items()}
    general = median(usual.values()) if usual else 1
    for s in out:   # sans cardio : l'effort habituel de ce sport
        s["charge"] = s["min"] * (s["taux"] if s["taux"] is not None else usual.get(s["type"], general))
    return out


def _meals(db: Session, user_id: int, start: date, today: date) -> tuple[dict[str, Values], Values]:
    """Journées entièrement notées (déjeuner et dîner), et calories de chaque dîner."""
    logs = (db.query(MealLog).filter(MealLog.user_id == user_id, MealLog.date >= start, MealLog.date <= today)
            .options(selectinload(MealLog.ingredient),
                     selectinload(MealLog.recipe).selectinload(Recipe.ingredients).selectinload(RecipeIngredient.ingredient),
                     selectinload(MealLog.preparation).selectinload(Preparation.ingredients).selectinload(PreparationIngredient.ingredient)).all())
    moments, totals, dinners = defaultdict(set), defaultdict(lambda: defaultdict(float)), defaultdict(lambda: defaultdict(float))
    for m in logs:
        moments[m.date].add(m.moment)
        _meal_totals(m, totals[m.date])
        if m.moment == "soir":
            _meal_totals(m, dinners[m.date])
    full = [d for d, seen in moments.items() if {"midi", "soir"} <= seen]
    return ({key: {d: totals[d][source] for d in full} for key, source in (("kcal", "kcal"), ("proteines", "proteines_g"), ("glucides", "glucides_g"))},
            {d: t["kcal"] for d, t in dinners.items() if t["kcal"] > 0})


# --- Évolution ---

def _monday(d: date) -> date:
    return d - timedelta(days=d.weekday())


def _between(values: Values, first: date, last: date) -> list[float]:
    return [v for d, v in values.items() if first <= d <= last]


def _points(values: Values, start: date, monthly: bool, need: int) -> list[dict]:
    groups = defaultdict(list)
    for d, v in values.items():
        if d >= start:
            groups[d.replace(day=1) if monthly else _monday(d)].append(v)
    return [{"date": g, "valeur": round(fmean(v), 2), "jours": len(v)} for g, v in sorted(groups.items()) if len(v) >= need]


def _verdict(key: str, now: float | None, before: float | None) -> str | None:
    if now is None or before is None:
        return None
    useful, good = MEASURES[key][3], MEASURES[key][2]
    if abs(now - before) < useful:
        return "stable"
    return "change" if not good else "mieux" if (now - before) * good > 0 else "moins_bien"


def _curve(key: str, values: Values, today: date, start: date, monthly: bool) -> dict | None:
    need_now, need_before = MEASURES[key][4:]
    points = _points(values, start, monthly, 1 if need_now < 7 else 3)
    if len(points) < 2:
        return None

    def mean(first: date, last: date, need: int) -> float | None:
        found = _between(values, first, last)
        return round(fmean(found), 2) if len(found) >= need else None

    begin = today - timedelta(days=NOW_DAYS - 1)
    now, before = mean(begin, today, need_now), mean(begin - timedelta(days=BEFORE_DAYS), begin - DAY, need_before)
    year = timedelta(days=365)
    return {"cle": key, "unite": MEASURES[key][0], "decimales": MEASURES[key][1], "points": points, "maintenant": now, "avant": before,
            "an_dernier": mean(begin - year, today - year, need_now), "tendance": _verdict(key, now, before)}


def _volume(sport: Values, today: date, start: date, monthly: bool) -> dict | None:
    """Minutes de sport par semaine ; par mois sur une longue période, ramenées à la semaine."""
    first = min(sport, default=None)
    if first is None:
        return None
    begin = max(start, first)
    groups: dict[date, float] = defaultdict(float)
    d = begin.replace(day=1) if monthly else _monday(begin)
    while d <= today:
        groups[d] = 0
        d = (d.replace(day=28) + timedelta(days=4)).replace(day=1) if monthly else d + timedelta(days=7)
    for d, v in sport.items():
        if d >= begin:
            groups[d.replace(day=1) if monthly else _monday(d)] += v
    points = []
    for g, total in sorted(groups.items()):
        end = (g.replace(day=28) + timedelta(days=4)).replace(day=1) if monthly else g + timedelta(days=7)
        days = (min(end, today + DAY) - max(g, begin)).days
        points.append({"date": g, "valeur": round(total / (days / 7 if monthly else 1)), "jours": days, "en_cours": end > today + DAY})

    def weekly(first_day: date, days: int) -> float | None:
        return round(sum(_between(sport, first_day, first_day + timedelta(days=days - 1))) / days * 7) if first <= first_day else None

    now_from = today - timedelta(days=NOW_DAYS - 1)
    now, before = weekly(now_from, NOW_DAYS), weekly(now_from - timedelta(days=BEFORE_DAYS), BEFORE_DAYS)
    moved = None if now is None or before is None else "stable" if abs(now - before) < max(30, 0.15 * before) else "change"
    return {"cle": "sport", "unite": "min", "decimales": 0, "points": points, "maintenant": now, "avant": before,
            "an_dernier": weekly(now_from - timedelta(days=365), NOW_DAYS), "tendance": moved}


def _load(load: Values, today: date, start: date) -> dict | None:
    """Charge des 7 derniers jours, et charge habituelle : la moyenne par semaine sur 4 semaines."""
    first = min(load, default=today)
    begin = max(start, first + timedelta(days=NOW_DAYS))
    if begin > today - timedelta(days=14):
        return None
    step = 1 if (today - begin).days <= 190 else 7
    total = lambda d, days: sum(load.get(d - timedelta(days=i), 0) for i in range(days))
    days = [today - timedelta(days=i) for i in range(0, (today - begin).days + 1, step)][::-1]
    return {"points": [{"date": d, "semaine": round(total(d, 7)), "habitude": round(total(d, 28) / 4)} for d in days]}


def _fitness(load: Values, today: date, start: date) -> dict | None:
    """Forme (charge moyenne récente, sur 6 semaines), fatigue (sur 1 semaine) et fraîcheur, la différence : modèle de Banister.

    Les moyennes oublient peu à peu : chaque jour compte un peu moins que le suivant."""
    first = min(load, default=None)
    if first is None:
        return None
    ready = first + timedelta(days=FITNESS_DAYS)   # avant, le point de départ supposé compte encore trop
    if ready > today - timedelta(days=14):
        return {"points": [], "pret_le": ready + timedelta(days=14)}
    fitness = fatigue = sum(load.get(first + timedelta(days=i), 0) for i in range(NOW_DAYS)) / NOW_DAYS
    slow, fast = 1 - math.exp(-1 / FITNESS_DAYS), 1 - math.exp(-1 / FATIGUE_DAYS)
    days = []
    for i in range((today - first).days + 1):
        d = first + timedelta(days=i)
        fitness += (load.get(d, 0) - fitness) * slow
        fatigue += (load.get(d, 0) - fatigue) * fast
        if d >= ready:
            days.append({"date": d, "forme": round(fitness, 1), "fatigue": round(fatigue, 1)})
    begin = max(start, ready)
    step = 1 if (today - begin).days <= 190 else 7
    top = max(days, key=lambda p: p["forme"])
    before = today - timedelta(days=NOW_DAYS)
    return {"points": [p for p in days if p["date"] >= begin and (today - p["date"]).days % step == 0], "maintenant": days[-1],
            "avant": next((p["forme"] for p in days if p["date"] == before), None), "meilleure": top,
            "habitude": round(sum(load.get(today - timedelta(days=i), 0) for i in range(NOW_DAYS)) / NOW_DAYS, 1)}


def _week_profile(series: dict[str, Values], sport: Values, start: date, today: date) -> list[dict]:
    """Moyenne de chaque jour de la semaine, du lundi au dimanche."""
    out = []
    begin = max(start, min(sport, default=today))
    rest_days = {begin + timedelta(days=i): 0.0 for i in range((today - begin).days + 1)}
    for key, values in (("sport", rest_days | sport if sport else {}), *((k, series.get(k, {})) for k in ("sommeil", "pas", "kcal"))):
        days = [[v for d, v in values.items() if d >= start and d.weekday() == w] for w in range(7)]
        if min(map(len, days)) >= 4:
            out.append({"cle": key, "unite": MEASURES[key][0], "jours": [round(fmean(v), 2) for v in days]})
    return out


# --- Liens ---

def _local_gap(values: Values, around: int, need: int) -> Values:
    """Écart de chaque jour avec la médiane des jours autour : ni la saison ni les progrès ne comptent."""
    days = sorted(values)
    out = {}
    for d in days:
        near = [values[x] for x in days[bisect_left(days, d - timedelta(days=around)):bisect_right(days, d + timedelta(days=around))]]
        if len(near) >= need:
            out[d] = values[d] - median(near)
    return out


def _echo(values: Values, step: int) -> float:
    """Ressemblance d'un jour avec le suivant, de -1 à 1."""
    pairs = [(v, values[d + timedelta(days=step)]) for d, v in values.items() if d + timedelta(days=step) in values]
    if len(pairs) < 10:
        return 0
    a, b = fmean(p[0] for p in pairs), fmean(p[1] for p in pairs)
    sa, sb = sum((p[0] - a) ** 2 for p in pairs), sum((p[1] - b) ** 2 for p in pairs)
    return sum((p[0] - a) * (p[1] - b) for p in pairs) / math.sqrt(sa * sb) if sa and sb else 0


def _contrast(key: str, values: Values, gaps: Values, first: set[date], second: set[date], need: int, step: int = 1) -> dict:
    """Écart moyen entre deux groupes de jours, et s'il dépasse le hasard."""
    a, b = [gaps[d] for d in first if d in gaps], [gaps[d] for d in second if d in gaps]
    if min(len(a), len(b)) < need:
        return {"cle": key, "assez": False, "a": len(a), "b": len(b)}
    unit, decimals, good, useful, *_ = MEASURES[key]
    error = math.sqrt(variance(a) / len(a) + variance(b) / len(b))
    # Des jours qui se ressemblent d'une fois sur l'autre apprennent moins que des jours indépendants
    used = {d: gaps[d] for d in first | second if d in gaps}
    alike = min(0.9, max(0, _echo({d: float(d in first) for d in used}, step) * _echo(used, step)))
    error *= math.sqrt((1 + alike) / (1 - alike))
    gap = fmean(a) - fmean(b)
    sure = abs(gap) / error if error else 0
    level = median(values[d] for d in used)

    def group(v: list[float]) -> dict:
        low, _, high = quantiles(v, n=4)
        return {"n": len(v), "valeur": round(level + fmean(v), 3), "bas": round(level + low, 3), "haut": round(level + high, 3)}

    force = "rien" if sure < LIGHT or abs(gap) < useful else "net" if sure >= CLEAR else "leger"
    return {"cle": key, "assez": True, "unite": unit, "decimales": decimals, "a": group(a), "b": group(b), "ecart": round(gap, 3), "force": force,
            "sens": 0 if force == "rien" or not good else 1 if gap * good > 0 else -1}


def _halves(values: Values, enough: int = 45) -> tuple[set[date], set[date], float, float] | None:
    """Jours les plus hauts et les plus bas : les tiers extrêmes, ou deux moitiés s'il y a peu de jours."""
    if len(values) < 8:
        return None
    found = sorted(values.values())
    if len(values) >= enough:
        low, high = quantiles(found, n=3)
    else:
        low = high = median(found)
    top, bottom = {d for d, v in values.items() if v >= high and v > low}, {d for d, v in values.items() if v <= low}
    return (top, bottom, high, low) if top and bottom and max(values[d] for d in bottom) < min(values[d] for d in top) else None


def _hours(h: float) -> str:
    minutes = round(h * 60 / 5) * 5
    return f"{minutes // 60} h{f' {minutes % 60:02d}' if minutes % 60 else ''}"


def _clock(after: float) -> str:
    minutes = (round(after / 5) * 5 + 18 * 60) % 1440
    return f"{minutes // 60} h{f' {minutes % 60:02d}' if minutes % 60 else ''}"


def _round(v: float, step: int) -> str:
    return f"{round(v / step) * step:,}".replace(",", " ")


def _weekly(values: Values, need: int) -> Values:
    groups = defaultdict(list)
    for d, v in values.items():
        groups[_monday(d)].append(v)
    return {m: fmean(v) for m, v in groups.items() if len(v) >= need}


def _links(series: dict[str, Values], sessions: list[dict], dinners: Values, start: date, today: date) -> list[dict]:
    inside = lambda values: {d: v for d, v in values.items() if d >= start}
    after = lambda days, lag=1: {d + timedelta(days=lag) for d in days}
    gaps: dict[str, Values] = {}
    links = []

    def add(key: str, theme: str, question: str, split, labels, measures: tuple[str, ...], lag: int = 0, need: int = MIN_DAYS):
        """`split` : (jours du premier groupe, jours du second, seuils) ; `labels` : leurs noms, d'après les seuils."""
        known = [m for m in measures if series.get(m)]
        if not known:
            return
        row = {"cle": key, "theme": theme, "question": question, "groupes": None, "mesures": [], "minimum": need}
        if split:
            first, second, *edges = split
            row["groupes"] = labels(*edges) if callable(labels) else labels
            for m in known:
                if m not in gaps:
                    wide = m == "allure"
                    gaps[m] = _local_gap(series[m], 45 if wide else 21, 5 if wide else 7)
                row["mesures"].append(_contrast(m, series[m], gaps[m], after(first, lag), after(second, lag), need))
        links.append(row)

    def weekly(key: str, theme: str, question: str, causes: Values, labels, effects: dict[str, Values], local: bool):
        effects = {k: v for k, v in effects.items() if v}
        if not effects:
            return
        row = {"cle": key, "theme": theme, "question": question, "groupes": None, "mesures": [], "minimum": MIN_WEEKS, "semaines": True}
        if split := _halves(causes, 21):
            first, second, *edges = split
            row["groupes"] = labels(*edges)
            row["mesures"] = [_contrast(k, v, _local_gap(v, 42, 5) if local else v, first, second, MIN_WEEKS, 7) for k, v in effects.items()]
            if not local:   # valeurs déjà comparées à la semaine d'avant : pas de niveau à remettre
                for m in row["mesures"]:
                    if m["assez"]:
                        shift = median(effects[m["cle"]][d] for d in first | second if d in effects[m["cle"]])
                        for g in ("a", "b"):
                            m[g] |= {k: round(m[g][k] - shift, 3) for k in ("valeur", "bas", "haut")}
        links.append(row)

    minutes, load, late, early = defaultdict(float), defaultdict(float), set(), set()
    for s in sessions:
        minutes[s["date"]] += s["min"]
        load[s["date"]] += s["charge"]
        if s["fin"] is not None and s["min"] >= 20:
            (late if s["fin"] >= LATE_HOUR else early).add(s["date"])
    minutes, load = inside(minutes), inside(load)
    first_day = max(start, min((s["date"] for s in sessions), default=today))
    quiet = {d for d in (first_day + timedelta(days=i) for i in range((today - first_day).days + 1)) if not minutes.get(d)}
    nights, bedtimes, runs = inside(series["sommeil"]), inside(series["coucher"]), inside(series["allure"])

    add("sommeil_allure", "sommeil", "Cours-tu mieux après une bonne nuit ?", _halves({d: nights[d] for d in runs if d in nights}),
        lambda high, low: [f"Nuit de plus de {_hours(high)}", f"Nuit de moins de {_hours(low)}"], ("allure",), need=MIN_RUNS)
    add("nuit_journee", "sommeil", "Que change une longue nuit dans ta journée ?", _halves(nights),
        lambda high, low: [f"Nuit de plus de {_hours(high)}", f"Nuit de moins de {_hours(low)}"], ("stress", "batterie", "repos"))
    add("coucher", "sommeil", "Et si tu te couches plus tôt ?", (lambda s: s and (s[1], s[0], s[3], s[2]))(_halves(bedtimes)),
        lambda low, high: [f"Coucher avant {_clock(low)}", f"Coucher après {_clock(high)}"], ("sommeil", "score", "repos"))
    add("sport_sommeil", "sport", "Dors-tu mieux après le sport ?", ({d for d, m in minutes.items() if m >= REAL_SESSION}, quiet),
        [f"Jour avec {REAL_SESSION} min de sport ou plus", "Jour sans sport"], ("sommeil", "score"), lag=1)
    add("soir", "sport", "Le sport du soir change-t-il ta nuit ?", ({d for d in late if d >= start}, {d for d in early - late if d >= start}),
        [f"Séance finie après {LATE_HOUR} h", f"Séance finie avant {LATE_HOUR} h"], ("sommeil", "score", "repos"), lag=1)
    hard = _halves(load)
    add("charge", "sport", "Comment récupères-tu d'une grosse séance ?", hard and (hard[0], quiet),
        ["Lendemain d'une grosse séance", "Lendemain d'un jour sans sport"], ("repos", "vfc", "score"), lag=1)

    # Semaine entière : le lundi matin raconte encore la semaine d'avant, on décale d'un jour
    whole = {_monday(first_day) + timedelta(days=7 * i): 0.0 for i in range(1, (today - _monday(first_day)).days // 7)}
    weeks = {m: sum(load.get(m + timedelta(days=i), 0) for i in range(7)) for m in whole}
    hours = {m: sum(minutes.get(m + timedelta(days=i), 0) for i in range(7)) / 60 for m in whole}
    shifted = lambda key: {m: v for m, v in _weekly({d - DAY: v for d, v in series[key].items()}, 4).items()}

    def week_names(_high: float, _low: float) -> list[str]:
        big, small, *_ = _halves(weeks, 21)
        return [f"Grosse semaine (environ {_hours(median(hours[m] for m in big))} de sport)", f"Petite semaine (environ {_hours(median(hours[m] for m in small))})"]

    weekly("semaine", "sport", "Et après une grosse semaine de sport ?", weeks, week_names, {k: shifted(k) for k in ("repos", "vfc", "sommeil")}, True)

    if series.get("kcal"):
        add("diner", "repas", "Un gros dîner change-t-il ta nuit ?", _halves(inside(dinners)),
            lambda high, low: [f"Dîner de plus de {_round(high, 50)} kcal", f"Dîner de moins de {_round(low, 50)} kcal"], ("sommeil", "score", "repos"), lag=1)
        eve = {d: series["glucides"][d - DAY] for d in runs if d - DAY in series["glucides"]}
        add("glucides_allure", "repas", "Cours-tu mieux après une journée riche en glucides ?", _halves(eve),
            lambda high, low: [f"Veille à plus de {_round(high, 10)} g de glucides", f"Veille à moins de {_round(low, 10)} g"], ("allure",), need=MIN_RUNS)
        add("sport_repas", "repas", "Manges-tu plus les jours de sport ?", ({d for d, m in minutes.items() if m >= LONG_SESSION}, quiet),
            [f"Jour avec {LONG_SESSION} min de sport ou plus", "Jour sans sport"], ("kcal", "proteines"))
        scale = _weekly(series["poids"], 1)
        drift = {m: scale[m + timedelta(days=7)] - v for m, v in scale.items() if m + timedelta(days=7) in scale}
        weekly("repas_poids", "repas", "Ton poids suit-il ce que tu manges ?", inside(_weekly(series["kcal"], 4)),
               lambda high, low: [f"Semaine à plus de {_round(high, 50)} kcal par jour", f"Semaine à moins de {_round(low, 50)} kcal"], {"poids_semaine": drift}, False)
    return links


def _rank(link: dict) -> int:
    return max((("rien", "leger", "net").index(m["force"]) for m in link["mesures"] if m["assez"]), default=-1)


def overview(db: Session, user: User, months: int, today: date) -> dict:
    """`months` : période regardée, 0 pour tout. Les comparaisons « maintenant / avant » ne changent pas avec elle."""
    series, top = _stats(db, user.id, today)
    rest = median(series["repos"].values()) if series["repos"] else (user.zones_fc or {}).get("fc_repos") or 55
    sessions = _sessions(db, user, today, rest, top)
    oldest = min([d for v in series.values() for d in v] + [s["date"] for s in sessions], default=today)
    start = max(oldest, today - timedelta(days=round(months * 30.44))) if months else oldest
    monthly = (today - start).days > MONTHLY_AFTER

    runs = sport_records.progress(db, user, sport_records.load(db, user.id, sport="course")) or {}
    paces = defaultdict(list)
    for r in runs.get("sorties", []):
        paces[r["date"]].append(r["allure_s_km"])
    series["allure"] = {d: fmean(p) for d, p in paces.items()}

    dinners: Values = {}
    if user.nutrition_active:
        eaten, dinners = _meals(db, user.id, min(start, today - timedelta(days=NOW_DAYS + BEFORE_DAYS)), today)
        series.update(eaten)

    sport, load = defaultdict(float), defaultdict(float)
    for s in sessions:
        sport[s["date"]] += s["min"]
        load[s["date"]] += s["charge"]
    order = ("allure", "vo2max", "repos", "vfc", "sommeil", "score", "coucher", "stress", "pas", "poids", "kcal", "proteines")
    curves = [_volume(sport, today, start, monthly), *(_curve(k, series.get(k, {}), today, start, monthly) for k in order)]
    fitness = _fitness(load, today, start)
    if fitness and (last := plan.last_day(user, today)):
        fitness["objectif"] = last
    links = sorted(_links(series, sessions, dinners, start, today), key=lambda link: -_rank(link))
    return {
        "depuis": start, "par_mois": monthly, "fc_allure": runs.get("fc"), "objectifs": {"kcal": user.calories_cible, "proteines": user.proteines_cible} if user.nutrition_active else {},
        "courbes": [c for c in curves if c], "charge": _load(load, today, start), "forme": fitness, "semaine_type": _week_profile(series, sport, start, today),
        "liens": [link for link in links if _rank(link) >= 0], "manque": [link for link in links if _rank(link) < 0],
    }
