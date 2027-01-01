"""« Je mange quoi ? » : idées de repas avec le frigo, ce qui périme d'abord, selon ce qu'il reste à manger dans la journée,
et sans reprendre un aliment déjà mangé ce jour-là.

Trois sortes d'idées : un plat déjà prêt, une recette faisable (ou presque), et à défaut une assiette simple. Tout est calculé, sans IA."""
import re
from datetime import date, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload, selectinload

from app.auth import Principal
from app.catalog_access import visible
from app.coach import _meal_totals
from app.fridge_service import EPS, recipe_composition
from app.kitchen import Needs, Stock, can_repeat, diet_ok, plain, plate_kind, usable_stock
from app.models import FridgeHistory, FridgeItem, Ingredient, MealLog, Recipe, RecipeIngredient, User
from app.prices import Price, latest_prices
from app.sport_energy import day_targets

MAX_IDEAS = 9             # l'écran en montre 3, puis les autres à la demande
MAX_MISSING = 2
SOON = 3                  # jours : « à finir »
ORDER = ("matin", "midi", "snack", "soir")
SHARE = {"matin": 0.25, "midi": 0.35, "snack": 0.10, "soir": 0.30}

# Type de la recette (catégorie), à défaut son nom
_MAIN = re.compile(r"\b(dejeuner|diner|plats?|salades?|soupes?|bowls?|entrees?|batch cooking|pique[- ]nique|accompagnements?)\b")
_MORNING = re.compile(r"petit[- ]dej|\b(porridge|granola|muesli|smoothie|pancakes?|crepes?|overnight|brioche)\b")
_SNACK = re.compile(r"\b(snacks?|gouter|collations?|desserts?|gateaux?|patisseries?|cakes?|cookies?|muffins?|biscuits?|brownies?|compotes?|barres?|energy balls?|"
                    r"cremes? dessert|mousse|tiramisu|crumble|glace|sorbet)\b")
_NEVER = re.compile(r"\b(sauces?|boissons?|aperitifs?)\b")


def _suits(recipe: Recipe, moment: str) -> bool:
    kind = plain(recipe.categorie) or plain(recipe.nom)
    morning, snack = bool(_MORNING.search(kind)), bool(_SNACK.search(kind))
    main = bool(_MAIN.search(re.sub(r"petit[- ]dejeuner", "", kind)))
    if moment == "matin":
        return morning
    if moment == "snack":
        return snack or (morning and not main)
    return main or not (morning or snack or _NEVER.search(kind))


def _day_logs(db: Session, user: User, day: date) -> list[MealLog]:
    return (db.query(MealLog).options(joinedload(MealLog.ingredient), selectinload(MealLog.preparation), joinedload(MealLog.recipe))
            .filter(MealLog.user_id == user.id, MealLog.date == day).all())


def _eaten_foods(logs: list[MealLog]) -> dict[int, Ingredient]:
    """Aliments de ces repas, seuls ou dans un plat. Sel, huile, oignon… n'y sont pas, ils peuvent resservir."""
    out: dict[int, Ingredient] = {}
    for log in logs:
        if log.ingredient:
            # Un aliment noté seul : c'est bien lui qu'on a mangé, même en petite quantité
            parts = [(log.ingredient, float("inf"))]
        elif log.preparation:
            parts = [(p.ingredient, p.quantite / (log.preparation.portions or 1)) for p in log.preparation.ingredients]
        elif log.recipe:
            known = {ri.ingredient_id: ri.ingredient for ri in log.recipe.ingredients}
            parts = [(known[i], q) for i, q in recipe_composition(log.recipe, 1).items()]
        else:
            parts = []
        out.update({ing.id: ing for ing, q in parts if ing and not can_repeat(ing, q)})
    return out


def _meal_target(db: Session, user: User, day: date, moment: str, logs: list[MealLog]) -> tuple[dict | None, dict | None]:
    """Ce qu'il reste à manger aujourd'hui, et la part de ce repas ; (None, None) sans objectif de calories."""
    target = day_targets(db, user, day, day)["jours"][0]
    if not target["calories"]:
        return None, None
    eaten = {"kcal": 0.0, "proteines_g": 0.0, "glucides_g": 0.0, "lipides_g": 0.0}
    for log in logs:
        _meal_totals(log, eaten)
    left = {"calories": round(target["calories"] - eaten["kcal"]),
            "proteines": round(target["proteines"] - eaten["proteines_g"]) if target["proteines"] else None}
    noted = {log.moment for log in logs}
    now = ORDER.index(moment)
    # Part de ce repas dans ce qu'il reste : ceux d'après comptent aussi, sauf s'ils sont déjà notés
    part = SHARE[moment] / (SHARE[moment] + sum(SHARE[m] for m in ORDER[now + 1:] if m not in noted))
    forgot = not any(m in noted for m in ORDER[:now])   # rien de noté avant : sans doute oublié, pas jeûné

    def share(full: float | None, rest: float | None) -> float | None:
        if not full or rest is None:
            return None
        usual = full * SHARE[moment]
        return usual if forgot else min(max(rest * part, usual / 2), full * 0.6)

    return left, {"calories": share(target["calories"], left["calories"]), "proteines": share(target["proteines"], left["proteines"])}


def _nutrition(parts: dict[int, float], ingredients: dict[int, Ingredient]) -> tuple[float, float]:
    return (sum((ingredients[i].calories or 0) * q / 100 for i, q in parts.items() if i in ingredients),
            sum((ingredients[i].proteines or 0) * q / 100 for i, q in parts.items() if i in ingredients))


def _fit(kcal: float, prot: float, target: dict | None) -> float:
    """0 à 1 : près de ce qu'il faut pour ce repas."""
    if not target or not target["calories"] or kcal <= 0:
        return 0.5
    fit = max(0.0, 1 - abs(kcal - target["calories"]) / target["calories"])
    return (fit + min(1.0, prot / target["proteines"])) / 2 if target["proteines"] else fit


def _urgency(days: int | None) -> float:
    return 0 if days is None else 1 if days <= 1 else 0.8 if days == 2 else 0.6 if days <= SOON else 0.25 if days <= 5 else 0


class _Ideas:
    def __init__(self, db: Session, user: User, principal: Principal, day: date, moment: str):
        self.db, self.user, self.principal, self.day, self.moment = db, user, principal, day, moment
        logs = _day_logs(db, user, day)
        self.left, self.target = _meal_target(db, user, day, moment, logs)
        # Déjà mangé aujourd'hui : on ne le repropose pas ; `repeated` garde ce qui a fait écarter une idée, pour le dire
        self.today = _eaten_foods(logs)
        self.today_recipes = {log.recipe_id for log in logs if log.recipe_id}
        self.repeated: set[str] = set()
        self.stock: Stock = usable_stock(db, user.id, day)
        self.prices: dict[int, Price] = latest_prices(db, user.id)
        self.found: list[tuple[float, dict]] = []
        # Recettes déjà mangées : nombre de fois, dernière fois, et à ce moment de la journée
        self.eaten: dict[int, tuple[int, date]] = {}
        self.same_moment: dict[int, int] = {}
        group = ("midi", "soir") if moment in ("midi", "soir") else (moment,)
        for id, when, n, last in (db.query(MealLog.recipe_id, MealLog.moment, func.count(), func.max(MealLog.date))
                                  .filter(MealLog.user_id == user.id, MealLog.recipe_id.isnot(None)).group_by(MealLog.recipe_id, MealLog.moment)):
            count, before = self.eaten.get(id, (0, last))
            self.eaten[id] = (count + n, max(before, last))
            if when in group:
                self.same_moment[id] = self.same_moment.get(id, 0) + n

    def _habit(self, recipe_id: int) -> float:
        """Plats qu'on aime d'abord, mais pas celui d'hier."""
        count, last = self.eaten.get(recipe_id, (0, None))
        ago = (self.day - last).days if last else 99
        return min(count, 10) - (12 if ago <= 2 else 5 if ago <= 5 else 0)

    def _already_eaten(self, recipe: Recipe, parts: dict[int, float], portions: float) -> bool:
        """Cette idée reprend-elle la recette ou un aliment d'aujourd'hui ? (le fond de placard ne compte pas)"""
        again = {self.today[i].nom for i, q in parts.items() if i in self.today and not can_repeat(self.today[i], q / portions)}
        if recipe.id in self.today_recipes:
            again = again or {recipe.nom}
        self.repeated |= again
        return bool(again)

    def _keep(self, score: float, idea: dict, kcal: float, prot: float):
        self.found.append((score + 20 * _fit(kcal, prot, self.target), {**idea, "calories": round(kcal), "proteines": round(prot)}))

    def dishes(self):
        """Plats préparés du frigo."""
        seen = set()
        items = (self.db.query(FridgeItem).options(selectinload(FridgeItem.preparation))
                 .filter(FridgeItem.user_id == self.user.id, FridgeItem.recipe_id.isnot(None))
                 .order_by(FridgeItem.date_peremption.asc().nulls_last(), FridgeItem.id).all())
        recipes = {r.id: r for r in self._load(self.db.query(Recipe).filter(Recipe.id.in_({i.recipe_id for i in items})))} if items else {}
        for item in items:
            days = (item.date_peremption - self.day).days if item.date_peremption else None
            recipe = recipes.get(item.recipe_id)
            if not recipe or item.recipe_id in seen or item.quantite <= EPS or (days is not None and days < 0):
                continue
            if not (_suits(recipe, self.moment) or self.same_moment.get(recipe.id)):
                continue
            seen.add(item.recipe_id)
            portions = min(1, item.quantite)
            prep = item.preparation
            parts = {p.ingredient_id: p.quantite * portions / prep.portions for p in prep.ingredients} if prep else Needs(recipe, portions, {}).composition
            if self._already_eaten(recipe, parts, portions):
                continue
            kcal, prot = _nutrition(parts, {**self._catalog(parts), **{ri.ingredient_id: ri.ingredient for ri in recipe.ingredients}})
            self._keep(75 + 40 * _urgency(days) + min(0, self._habit(recipe.id)) / 3, {
                "type": "plat", "fridge_item_id": item.id, "recipe_id": recipe.id, "nom": recipe.nom, "portions": round(portions, 2),
                "reste": round(item.quantite, 2), "jours": days}, kcal, prot)
        return seen

    def _catalog(self, ids) -> dict[int, Ingredient]:
        return {i: ing for i in ids if (ing := self.db.get(Ingredient, i))}

    @staticmethod
    def _load(query):
        return query.options(selectinload(Recipe.ingredients).joinedload(RecipeIngredient.ingredient)).all()

    def recipes(self, skip: set[int]):
        """Recettes qu'on peut faire avec le frigo, à deux ingrédients près."""
        if not self.stock:
            return
        known = set(self.eaten) | {i for (i,) in self.db.query(FridgeHistory.recipe_id).filter(
            FridgeHistory.user_id == self.user.id, FridgeHistory.recipe_id.isnot(None)).distinct()}
        for r in self._load(visible(self.db.query(Recipe), Recipe, self.principal)):
            mine = r.created_by == self.user.id or r.id in known
            if r.id in skip or (self.user.ingredients_perso_seulement and not mine):
                continue
            if not (_suits(r, self.moment) or self.same_moment.get(r.id, 0) >= 2):
                continue
            default = [ri.ingredient for ri in r.ingredients if ri.par_defaut and ri.ingredient]
            if r.id not in known and not all(diet_ok(i, self.user.regime_alimentaire) for i in default):
                continue
            # Le plus de portions possible sans rien acheter de plus (au maximum celles de la recette)
            options = [Needs(r, p, self.stock) for p in range(r.portions or 1, 0, -1)]
            n = min(options, key=lambda o: (len(o.missing), -o.portions))
            real = len(n.present) + len(n.missing)
            if not n.present or len(n.missing) > MAX_MISSING or len(n.present) / real < 0.5:
                continue
            if self._already_eaten(r, n.composition, n.portions):
                continue
            days = sorted((d, i) for i in n.present if (d := self.stock[i][1]) is not None and d <= SOON)
            kcal, prot = _nutrition(n.composition, n.ingredients)
            costs = [self.prices[i].cost(q) if i in self.prices else None for i, q in n.composition.items() if i not in n.to_check]
            urgent = (_urgency(days[0][0]) + 0.1 * min(len(days) - 1, 3)) if days else max(_urgency(self.stock[i][1]) for i in n.present)
            self._keep((30, 12, 0)[len(n.missing)] + 40 * urgent + self._habit(r.id), {
                "type": "recette", "recipe_id": r.id, "nom": r.nom, "portions": n.portions, "temps_preparation": r.temps_preparation,
                "jours": days[0][0] if days else None,
                "a_finir": [{"nom": n.ingredients[i].nom, "jours": d} for d, i in days],
                "manque": [{"ingredient_id": i, "nom": n.ingredients[i].nom, "quantite": round(q, 1), "unite": n.ingredients[i].unite or "g"} for i, q in n.missing.items()],
                "a_verifier": [n.ingredients[i].nom for i in n.to_check],
                "cout": round(sum(costs) / n.portions, 2) if costs and None not in costs else None,
            }, kcal / n.portions, prot / n.portions)

    def plate(self) -> dict | None:
        """Sans recette : une source de protéines, un féculent et un légume du frigo, en quantités adaptées."""
        if self.moment not in ("midi", "soir") or not self.stock:
            return None
        best: dict[str, tuple] = {}
        for ing in self._catalog(self.stock).values():
            kind, (have, days) = plate_kind(ing), self.stock[ing.id]
            if not kind or have < 50 or not diet_ok(ing, self.user.regime_alimentaire):
                continue
            if ing.id in self.today:
                self.repeated.add(ing.nom)
                continue
            rank = (-_urgency(days), 999 if days is None else days, ing.id)
            if kind not in best or rank < best[kind][0]:
                best[kind] = (rank, ing, have, days)
        if "proteine" not in best or len(best) < 2:
            return None
        goal = self.target or {}
        kcal_goal, prot_goal = goal.get("calories") or 650, goal.get("proteines") or 30
        parts, total, protein = [], 0.0, 0.0
        for kind in ("proteine", "legume", "feculent"):
            if kind not in best:
                continue
            _, ing, have, days = best[kind]
            dry = (ing.calories or 0) > 250
            if kind == "legume":
                qty = 200
            elif kind == "proteine":
                qty = min(max(prot_goal * 0.65 / ing.proteines * 100, 40 if dry else 80), 90 if dry else 200)
            else:
                qty = min(max((kcal_goal - total - 90) / ing.calories * 100, 40 if dry else 100), 120 if dry else 350)   # 90 kcal : l'huile
            unit = ing.quantite_defaut
            if kind != "feculent" and unit and 30 <= unit <= 250 and have >= unit:   # des œufs, des steaks : entiers
                qty = min(max(1, round(qty / unit)), have // unit) * unit
            else:
                # Presque tout le paquet : autant le finir
                qty = round(have) if have - qty <= 0.2 * have else round(qty / 10) * 10
            total += (ing.calories or 0) * qty / 100
            protein += (ing.proteines or 0) * qty / 100
            parts.append({"ingredient_id": ing.id, "nom": ing.nom, "quantite": qty, "unite": ing.unite or "g", "jours": days})
        soon = [p["jours"] for p in parts if p["jours"] is not None and p["jours"] <= SOON]
        return {"type": "assiette", "nom": "Assiette simple", "aliments": parts, "jours": min(soon) if soon else None,
                "calories": round(total), "proteines": round(protein)}


def ideas(db: Session, user: User, principal: Principal, day: date, moment: str) -> dict:
    found = _Ideas(db, user, principal, day, moment)
    found.recipes(found.dishes())
    out = [idea for _, idea in sorted(found.found, key=lambda f: -f[0])[:MAX_IDEAS]]
    # L'assiette simple : quand le frigo et les recettes ne donnent pas trois idées sans rien acheter
    if sum(not i.get("manque") for i in out) < 3 and (plate := found.plate()):
        ready = next((k for k, i in enumerate(out) if i.get("manque")), len(out))
        out.insert(ready, plate)
    return {"moment": moment, "restant": found.left, "frigo_vide": not found.stock and not out and not found.repeated,
            "deja_mange": sorted(found.repeated, key=plain), "idees": out}
