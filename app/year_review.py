"""« Ton année » : le sport, les repas, la santé et les habitudes d'une année, comparés à la précédente.

Tout vient de ce qui est déjà en base (aucun appel à Garmin). Les heures comptent tous les sports ; la distance et le
dénivelé, seulement les sports d'endurance : les remontées mécaniques du ski de piste les fausseraient.
"""
import json
from collections import Counter, defaultdict
from datetime import date, timedelta

from sqlalchemy import extract, func
from sqlalchemy.orm import Session, selectinload

from app import sport_records
from app.coach import _meal_totals
from app.models import (
    Activity, ActivityTrack, ActivityType, DailyStat, FitnessMetric, Habit, HabitLog, MealLog, Preparation, PreparationIngredient, Recipe,
    RecipeIngredient, User,
)

MAX_ROUTES, ROUTE_POINTS = 120, 30
MIN_DAYS = 20          # moins de jours mesurés : pas de moyenne sur l'année
MIN_FULL_DAYS = 10
GROUPS = 4             # sports dont on montre la plus longue sortie
TOP = 5


def _days_of(year: int) -> tuple[date, date]:
    return date(year, 1, 1), date(year, 12, 31)


def _total(rows: list[dict]) -> dict:
    far = [r for r in rows if r["endurance"]]
    return {"nombre": len(rows), "jours": len({r["date"] for r in rows}), "duree_min": sum(r["min"] for r in rows),
            "distance_km": round(sum(r["km"] for r in far), 1), "denivele_m": round(sum(r["d_plus"] for r in far))}


def _activities(db: Session, user_id: int, today: date) -> list[dict]:
    types = {t.id: t for t in db.query(ActivityType)}
    out = []
    for id_, day, type_id, km, minutes, climb, kcal, notes in (
            db.query(Activity.id, Activity.date, Activity.activity_type_id, Activity.distance_km, Activity.duree_min, Activity.denivele_pos_m, Activity.calories, Activity.notes)
            .filter(Activity.user_id == user_id, Activity.date <= today).order_by(Activity.date, Activity.id)):
        kind = types.get(type_id)
        family = sport_records.sport_of(kind.garmin_type_key) if kind else None
        out.append({"id": id_, "date": day, "type_id": type_id, "km": km or 0, "min": minutes or 0, "d_plus": climb or 0, "kcal": kcal or 0,
                    "nom": notes or (kind.nom if kind else "Activité"), "type": kind.nom if kind else "Autre", "cle": kind.garmin_type_key if kind else None,
                    "endurance": bool(kind) and sport_records.is_endurance(kind),
                    # Trail et course ensemble ; un sport sans famille (ski de rando…) reste seul
                    "groupe": sport_records.SPORTS[family] if family else (kind.nom if kind else "Autre")})
    return out


def _longest_streak(days: list[date]) -> dict | None:
    best = start = end = None
    for d in days:
        start = start if end and d - end == timedelta(days=1) else d
        end = d
        if not best or (end - start) > (best[1] - best[0]):
            best = (start, end)
    return {"jours": (best[1] - best[0]).days + 1, "debut": best[0], "fin": best[1]} if best else None


def _rhythm(rows: list[dict]) -> dict:
    by_day, by_week, by_weekday = defaultdict(int), defaultdict(int), defaultdict(int)
    for r in rows:
        by_day[r["date"]] += r["min"]
        by_week[r["date"] - timedelta(days=r["date"].weekday())] += r["min"]
        by_weekday[r["date"].weekday()] += r["min"]
    week = max(by_week, key=by_week.get, default=None)
    return {
        "minutes": {d.isoformat(): m for d, m in by_day.items()},
        "serie": _longest_streak(sorted(by_day)),
        "semaine": {"debut": week, "duree_min": by_week[week]} if week else None,
        "jour_prefere": max(by_weekday, key=by_weekday.get) if len(rows) >= 10 else None,   # 0 = lundi
    }


def _highlights(db: Session, rows: list[dict], aside: set[int], broken: set[tuple[str, int]]) -> list[dict]:
    """La plus grosse sortie d'abord, puis les plus longues et la plus haute : une fois chacune, avec tous ses titres."""
    mine = [r for r in rows if r["endurance"] and r["id"] not in aside]
    if not mine:
        return []
    titles: dict[int, list[dict]] = {}

    def add(r: dict, title: str, record: bool = False):
        titles.setdefault(r["id"], []).append({"titre": title, "record": record})

    # Les calories comparent un vélo et une course ; sans elles (saisie à la main), la durée
    add(max(mine, key=lambda r: (r["kcal"], r["min"])), "Ta plus grosse sortie")
    groups = defaultdict(list)
    for r in mine:
        groups[r["groupe"]].append(r)
    for name, of in sorted(groups.items(), key=lambda g: -sum(r["min"] for r in g[1]))[:GROUPS]:
        best = max(of, key=lambda r: r["km"])
        if len(of) > 1 and best["km"]:
            add(best, f"Plus longue distance · {name}", ("distance", best["id"]) in broken)
    high = max(mine, key=lambda r: r["d_plus"])
    if high["d_plus"] >= 100:
        add(high, "Plus grand dénivelé", ("d_plus", high["id"]) in broken)
    if len(mine) > 1:
        add(max(mine, key=lambda r: r["min"]), "Plus longue durée")
    previews = {i: p for i, p in db.query(ActivityTrack.activity_id, ActivityTrack.apercu).filter(ActivityTrack.activity_id.in_(titles)) if p}
    by_id = {r["id"]: r for r in mine}
    return [{**{k: by_id[i][k] for k in ("id", "date", "nom", "type", "cle", "km", "min", "d_plus", "kcal")}, "titres": t,
             "apercu": json.loads(previews[i]) if i in previews else None} for i, t in titles.items()]


def _records(db: Session, user_id: int, year: int) -> tuple[list[dict], set[tuple[str, int]], list[dict]]:
    """Records de l'année : ceux qui en ont battu un autre, tels qu'ils étaient le 31 décembre."""
    rows = [r for r in sport_records.load(db, user_id) if r["date"].year <= year]
    timed, broken, aside = [], set(), []
    for sport, name in sport_records.SPORTS.items():
        found, odd = sport_records.records(db, user_id, rows, sport)
        aside += [a for a in odd if a["date"].year == year]
        for r in found:
            best = r["meilleurs"][0]
            if best["date"].year != year or not r["precedent"]:
                continue
            if r["cle"].startswith("temps_"):
                timed.append({"sport": name, "libelle": r["libelle"], "metres": int(r["cle"].removeprefix("temps_")), "velo": sport == "velo", **best, "avant": r["precedent"]})
            else:
                broken.add((r["cle"], best["id"]))
    return timed, broken, sorted(aside, key=lambda a: a["date"], reverse=True)


def _routes(db: Session, user_id: int, first: date, last: date) -> dict:
    """Formes des parcours déjà récupérés, allégées : les plus longues sorties, dans l'ordre de l'année."""
    of_year = (db.query(ActivityTrack.activity_id, ActivityTrack.apercu).join(Activity, Activity.id == ActivityTrack.activity_id)
               .filter(Activity.user_id == user_id, Activity.date >= first, Activity.date <= last, ActivityTrack.apercu.isnot(None)))
    total = of_year.count()
    kept = of_year.add_columns(Activity.date).order_by(Activity.duree_min.desc().nulls_last(), Activity.id).limit(MAX_ROUTES).all()
    lines = []
    for id_, preview, day in sorted(kept, key=lambda k: (k[2], k[0])):
        points = json.loads(preview)
        step = max(1, -(-len(points) // ROUTE_POINTS))
        light = points[::step] + ([points[-1]] if (len(points) - 1) % step else [])
        lines.append({"id": id_, "ligne": [[round(a, 4), round(o, 4)] for a, o in light]})
    return {"total": total, "lignes": lines}


def _food(db: Session, user_id: int, first: date, last: date) -> dict | None:
    # Chaque aliment et chaque plat lu une seule fois
    logs = (db.query(MealLog).filter(MealLog.user_id == user_id, MealLog.date >= first, MealLog.date <= last)
            .options(selectinload(MealLog.ingredient),
                     selectinload(MealLog.recipe).selectinload(Recipe.ingredients).selectinload(RecipeIngredient.ingredient),
                     selectinload(MealLog.preparation).selectinload(Preparation.ingredients).selectinload(PreparationIngredient.ingredient)).all())
    if not logs:
        return None
    meals, dishes, foods, eaten = defaultdict(set), defaultdict(set), defaultdict(set), set()
    totals: dict[date, dict] = defaultdict(lambda: defaultdict(float))
    for m in logs:
        meals[m.date].add(m.moment)
        _meal_totals(m, totals[m.date])
        if m.recipe_id:
            dishes[m.recipe.nom].add((m.date, m.moment))
            parts = m.preparation.ingredients if m.preparation else [i for i in m.recipe.ingredients if i.par_defaut]
            eaten.update(i.ingredient_id for i in parts)
        elif m.ingredient_id:
            foods[m.ingredient.nom].add(m.date)
            eaten.add(m.ingredient_id)
    # Une journée sans déjeuner ou sans dîner noté ferait baisser la moyenne
    full = [totals[d] for d, moments in meals.items() if {"midi", "soir"} <= moments]
    mean = lambda key: round(sum(t[key] for t in full) / len(full))
    top = lambda found: [{"nom": n, "fois": len(when)} for n, when in sorted(found.items(), key=lambda f: (-len(f[1]), f[0]))[:TOP]]
    return {
        "jours": len(meals), "repas": sum(len(m) for m in meals.values()), "differents": len(eaten), "plats": top(dishes), "aliments": top(foods),
        "cuisines": db.query(func.count(Preparation.id)).filter(Preparation.user_id == user_id, Preparation.date >= first, Preparation.date <= last).scalar(),
        "moyenne": {"jours": len(full), "kcal": mean("kcal"), "proteines_g": mean("proteines_g")} if len(full) >= MIN_FULL_DAYS else None,
    }


def _health(db: Session, user_id: int, first: date, last: date) -> dict:
    def of(column, d0: date, d1: date):
        return db.query(func.count(column), func.avg(column), func.sum(column)).filter(DailyStat.user_id == user_id, DailyStat.date >= d0, DailyStat.date <= d1, column > 0).one()

    before = (first.replace(year=first.year - 1), date(first.year - 1, last.month, min(last.day, 28) if last.month == 2 else last.day))
    out = {}
    for key, column, decimals in (("pas", DailyStat.steps, 0), ("sommeil_h", DailyStat.sommeil_total_h, 2), ("bpm_repos", DailyStat.bpm_repos, 1)):
        n, mean, total = of(column, first, last)
        if n < MIN_DAYS:
            continue
        n0, mean0, _ = of(column, *before)
        out[key] = {"jours": n, "moyenne": round(float(mean), decimals), "avant": round(float(mean0), decimals) if n0 >= MIN_DAYS else None}
        if key == "pas":
            day, most = (db.query(DailyStat.date, DailyStat.steps).filter(DailyStat.user_id == user_id, DailyStat.date >= first, DailyStat.date <= last, DailyStat.steps > 0)
                         .order_by(DailyStat.steps.desc(), DailyStat.date).first())
            out[key] |= {"total": int(total), "record": {"date": day, "pas": most}}
    vo2 = (db.query(FitnessMetric.date, FitnessMetric.vo2max).filter(FitnessMetric.user_id == user_id, FitnessMetric.date >= first, FitnessMetric.date <= last, FitnessMetric.vo2max > 0)
           .order_by(FitnessMetric.date).all())
    if vo2:
        out["vo2max"] = {"debut": {"date": vo2[0][0], "valeur": round(vo2[0][1])}, "fin": {"date": vo2[-1][0], "valeur": round(vo2[-1][1])}}
    return out


def _habits(db: Session, user_id: int, first: date, last: date) -> list[dict]:
    done = (db.query(Habit.nom, Habit.emoji, func.count(HabitLog.id)).join(HabitLog, HabitLog.habit_id == Habit.id)
            .filter(Habit.user_id == user_id, HabitLog.date >= first, HabitLog.date <= last).group_by(Habit.id).order_by(func.count(HabitLog.id).desc(), Habit.nom).limit(TOP + 1))
    return [{"nom": n, "emoji": e, "fois": c} for n, e, c in done]


def review(db: Session, user: User, asked: int | None, today: date) -> dict:
    rows = _activities(db, user.id, today)
    by_year = defaultdict(list)
    for r in rows:
        by_year[r["date"].year].append(r)
    of_meal = extract("year", MealLog.date)
    meals = {int(y) for (y,) in db.query(of_meal).filter(MealLog.user_id == user.id, MealLog.date <= today).distinct()} if user.nutrition_active else set()
    known = sorted(set(by_year) | meals, reverse=True)
    # En janvier, l'année qu'on vient de finir ; sinon celle en cours, ou la dernière qui a quelque chose à raconter
    usual = today.year - (today.month == 1)
    year = asked or (usual if usual in known else known[0] if known else today.year)
    first, end = _days_of(year)
    last = min(end, today)
    mine = by_year.get(year, [])

    timed, broken, aside = _records(db, user.id, year) if mine else ([], set(), [])
    before = None
    # Année précédente à la même date, et seulement si elle est entière : une moitié d'année ferait croire à un bond
    if mine and rows[0]["date"] <= date(year - 1, 1, 31):
        before = _total([r for r in by_year.get(year - 1, []) if (r["date"].month, r["date"].day) <= (last.month, last.day)])
    sports = defaultdict(list)
    for r in mine:
        sports[(r["type"], r["cle"])].append(r)
    return {
        "annee": year, "jusqua": last, "terminee": today >= end, "annees": sorted({*known, year}, reverse=True),
        "total": _total(mine), "avant": before if before and before["nombre"] else None,
        "mois": [_total([r for r in mine if r["date"].month == m]) for m in range(1, 13)],
        "par_annee": [{"annee": y, **_total(by_year[y])} for y in sorted(by_year)],
        "rythme": _rhythm(mine),
        "sports": sorted(({"nom": n, "cle": k, "endurance": of[0]["endurance"], **_total(of)} for (n, k), of in sports.items()), key=lambda s: (-s["duree_min"], -s["nombre"])),
        "temps_forts": _highlights(db, mine, {a["id"] for a in aside}, broken),
        "records": timed, "a_verifier": aside,
        "parcours": _routes(db, user.id, first, last),
        "repas": _food(db, user.id, first, last) if user.nutrition_active else None,
        "sante": _health(db, user.id, first, last),
        "habitudes": _habits(db, user.id, first, last),
    }
