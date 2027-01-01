"""Liste de courses : ce qui manque pour une recette, ce qu'on rachète souvent, et le prix probable d'après les tickets."""
from collections import defaultdict
from datetime import date, timedelta
from statistics import median

from sqlalchemy.orm import Session, joinedload

from app.auth import Principal
from app.catalog_access import is_visible
from app.kitchen import ENOUGH, Needs, plain, usable_stock
from app.models import FridgeHistory, FridgeItem, Ingredient, Receipt, ReceiptItem, Recipe, ShoppingItem, ShoppingPlan
from app.fridge_service import log_history
from app.prices import Price, latest_prices, purchase
from app.push_service import local_date

MAX_ITEMS = 200
HISTORY_DAYS = 240        # achats regardés pour connaître les habitudes
MAX_SUGGESTIONS = 12
LOW_STOCK = 0.2           # il en reste moins d'un cinquième de ce qu'on achète d'habitude
SEP = " · "
SAME_SHOP_DAYS = 3        # rangé au frigo ce nombre de jours autour d'un ticket : le même achat


class ListFull(Exception):
    pass


def _purchases(db: Session, user_id: int, today: date) -> dict[int, dict[date, float]]:
    """Aliments achetés : mis au frigo (ticket, scan ou à la main), ou sur un ancien ticket compté seulement dans le budget.
    Quantité par jour d'achat."""
    out: dict[int, dict[date, float]] = defaultdict(lambda: defaultdict(float))
    rows = (db.query(FridgeHistory.ingredient_id, FridgeHistory.date_achat, FridgeHistory.created_at, FridgeHistory.quantite)
            .filter(FridgeHistory.user_id == user_id, FridgeHistory.action == "ajout", FridgeHistory.ingredient_id.isnot(None),
                    FridgeHistory.quantite > 0))
    for ing_id, bought, created, qty in rows:
        day = bought or (local_date(created) if created else None)
        if day and today - timedelta(days=HISTORY_DAYS) <= day <= today:
            out[ing_id][day] += qty
    stored = {i: set(days) for i, days in out.items()}
    for ing_id, day, qty in (db.query(ReceiptItem.ingredient_id, Receipt.date, ReceiptItem.quantite).join(Receipt, Receipt.id == ReceiptItem.receipt_id)
                             .filter(Receipt.user_id == user_id, Receipt.budget_seul.is_(True), ReceiptItem.ingredient_id.isnot(None), ReceiptItem.quantite > 0,
                                     Receipt.date >= today - timedelta(days=HISTORY_DAYS), Receipt.date <= today)):
        # Déjà rangé au frigo à ce moment-là, à la main ou avec le scan : ne compte qu'une fois
        if not any(abs((day - d).days) <= SAME_SHOP_DAYS for d in stored.get(ing_id, ())):
            out[ing_id][day] += qty
    return out


def _usual(purchases: dict[date, float] | None) -> float | None:
    return median(purchases.values()) if purchases else None


def _need(item: ShoppingItem, purchases: dict[int, dict[date, float]]) -> float:
    """Sans quantité demandée : celle qu'on achète d'habitude, sinon un paquet ou une pièce."""
    ing = item.ingredient
    return max(item.quantite or 0, item.quantite_recettes or 0) or _usual(purchases.get(ing.id)) or ing.poids_paquet or ing.quantite_defaut or 100


def _items(db: Session, user_id: int) -> list[ShoppingItem]:
    return (db.query(ShoppingItem).options(joinedload(ShoppingItem.ingredient))
            .filter(ShoppingItem.user_id == user_id).order_by(ShoppingItem.id).all())


def _suggestions(db: Session, principal: Principal, today: date, taken: set[int], stock: dict, purchases: dict, prices: dict[int, Price]) -> list[dict]:
    """Aliments achetés régulièrement et (presque) finis."""
    due = []
    for ing_id, days in purchases.items():
        if ing_id in taken or len(days) < 2:
            continue
        order = sorted(days)
        rhythm = median((b - a).days for a, b in zip(order, order[1:]))
        since = (today - order[-1]).days
        usual = _usual(days)
        # Acheté à l'instant, ou plus acheté depuis longtemps : pas la peine
        if since < rhythm / 2 or since > max(3 * rhythm, 45) or stock.get(ing_id, (0, None))[0] > LOW_STOCK * usual:
            continue
        due.append((ing_id, len(days), round(rhythm), since, usual))
    catalog = {i.id: i for i in db.query(Ingredient).filter(Ingredient.id.in_([d[0] for d in due]))} if due else {}
    out = [{"ingredient_id": i, "nom": catalog[i].nom, "categorie": catalog[i].categorie, "unite": catalog[i].unite or "g", "quantite": round(usual, 1),
            "achats": n, "rythme_jours": rhythm, "dernier_jours": since, "reste": round(stock.get(i, (0, None))[0], 1),
            **purchase(catalog[i], prices.get(i), usual)}
           for i, n, rhythm, since, usual in due if i in catalog and is_visible(catalog[i], principal)]
    # Les plus réguliers d'abord, puis ceux qu'on aurait déjà dû racheter
    return sorted(out, key=lambda s: (-min(s["achats"], 6), -s["dernier_jours"] / max(s["rythme_jours"], 1)))[:MAX_SUGGESTIONS]


def overview(db: Session, user_id: int, principal: Principal, today: date) -> dict:
    items = _items(db, user_id)
    purchases, prices, stock = _purchases(db, user_id, today), latest_prices(db, user_id), usable_stock(db, user_id, today)
    articles = []
    for it in items:
        ing = it.ingredient
        row = {"id": it.id, "ingredient_id": it.ingredient_id, "nom": ing.nom if ing else it.libelle, "categorie": ing.categorie if ing else None,
               "pour": it.pour, "coche": it.coche, "unite": (ing.unite or "g") if ing else None,
               "nombre": None, "pas": None, "mesure": None, "a_acheter": None, "prix_estime": None, "prix_enseigne": None, "au_frigo": 0}
        if ing:
            price = prices.get(ing.id)
            row |= purchase(ing, price, _need(it, purchases))
            row["prix_enseigne"] = price.enseigne if price else None
            row["au_frigo"] = round(stock.get(ing.id, (0, None))[0], 1)
        articles.append(row)
    return {"articles": articles,
            "recettes": [{"recipe_id": p.recipe_id, "nom": p.recipe.nom, "portions": p.portions} for p in _plans(db, user_id)],
            "suggestions": _suggestions(db, principal, today, {i.ingredient_id for i in items if i.ingredient_id}, stock, purchases, prices)}


def add(db: Session, user_id: int, *, ingredient: Ingredient | None = None, libelle: str | None = None, quantite: float | None = None) -> bool:
    """Ajoute, ou complète la ligne qui existe déjà. Renvoie False si rien n'a changé."""
    items = _items(db, user_id)
    label = ingredient.nom if ingredient else (libelle or "").strip()
    found = next((i for i in items if (i.ingredient_id == ingredient.id if ingredient else not i.ingredient_id and plain(i.libelle) == plain(label))), None)
    if not found:
        _check_room(items)
        db.add(ShoppingItem(user_id=user_id, ingredient_id=ingredient.id if ingredient else None, libelle=label[:200], quantite=quantite))
        db.flush()
        return True
    if found.coche:   # déjà dans le chariot : on en reprend
        found.coche, found.quantite = False, quantite
        return True
    if not quantite or quantite <= (found.quantite or 0):
        return False
    found.quantite = quantite
    return True


def _check_room(items: list[ShoppingItem]):
    if len(items) >= MAX_ITEMS:
        raise ListFull()


def _plans(db: Session, user_id: int) -> list[ShoppingPlan]:
    return (db.query(ShoppingPlan).options(joinedload(ShoppingPlan.recipe)).filter(ShoppingPlan.user_id == user_id)
            .order_by(ShoppingPlan.created_at, ShoppingPlan.id).all())


def _recount(db: Session, user_id: int, concerned: set[int], today: date, create: bool):
    """Ce qu'il manque au frigo pour toutes les recettes prévues ensemble : deux recettes ne comptent pas sur le même paquet de riz.
    Seuls les aliments concernés changent : ce que la personne a retiré de la liste ne revient pas tout seul."""
    stock = usable_stock(db, user_id, today)
    need: dict[int, float] = defaultdict(float)
    names: dict[int, list[str]] = defaultdict(list)
    foods: dict[int, Ingredient] = {}
    for plan in _plans(db, user_id):
        full = Needs(plan.recipe, plan.portions, {})   # sans frigo : tout ce qu'il faut, fonds de placard à part
        for i, qty in full.missing.items():
            need[i] += qty
            names[i].append(plan.recipe.nom)
            foods[i] = full.ingredients[i]
    items = _items(db, user_id)
    rows = {it.ingredient_id: it for it in items if it.ingredient_id}
    for i in concerned:
        have = stock.get(i, (0, None))[0]
        short = round(need[i] - have, 1) if need[i] and have < need[i] * ENOUGH else None
        row = rows.get(i)
        if short is None:
            if row and row.pour:
                row.quantite_recettes = row.pour = None
                if row.quantite is None:
                    db.delete(row)
            continue
        if not row:
            if not create:
                continue
            _check_room(items)
            row = ShoppingItem(user_id=user_id, ingredient_id=i, libelle=foods[i].nom[:200])
            db.add(row)
            items.append(row)
        elif short > (row.quantite_recettes or 0):
            row.coche = False   # il en faut plus que ce qui est déjà dans le chariot
        row.quantite_recettes, row.pour = short, SEP.join(names[i])[:300]
    db.flush()


def plan_recipe(db: Session, user_id: int, recipe: Recipe, portions: float, today: date) -> dict:
    """Prévoit cette recette et ajoute ce qu'il manque au frigo. Déjà prévue : le nombre de portions est remplacé."""
    plan = db.query(ShoppingPlan).filter_by(user_id=user_id, recipe_id=recipe.id).first()
    if plan:
        plan.portions = portions
    else:
        db.add(ShoppingPlan(user_id=user_id, recipe_id=recipe.id, portions=portions))
    db.flush()
    needs = Needs(recipe, portions, usable_stock(db, user_id, today))
    _recount(db, user_id, set(needs.present) | set(needs.missing), today, create=True)
    listed = {it.ingredient_id for it in _items(db, user_id) if it.pour}
    wanted = [i for i in needs.composition if i in listed]
    return {"a_acheter": [needs.ingredients[i].nom for i in wanted], "au_frigo": [needs.ingredients[i].nom for i in needs.present if i not in listed],
            "a_verifier": [{"ingredient_id": i, "nom": needs.ingredients[i].nom} for i in needs.to_check]}


def drop_plan(db: Session, user_id: int, recipe_id: int, today: date) -> bool:
    """Recette préparée, ou plus prévue : ce qui n'était là que pour elle quitte la liste."""
    plan = db.query(ShoppingPlan).filter_by(user_id=user_id, recipe_id=recipe_id).first()
    if not plan:
        return False
    concerned = {ri.ingredient_id for ri in plan.recipe.ingredients}
    db.delete(plan)
    db.flush()
    _recount(db, user_id, concerned, today, create=False)
    return True


def finish(db: Session, user_id: int, today: date, to_fridge: bool) -> tuple[int, int]:
    """Courses faites : ce qui est coché va au frigo (ou pas) et quitte la liste. Renvoie (au frigo, retirés)."""
    # Verrou : deux appuis de suite ne rangent pas deux fois
    ids = [i for (i,) in db.query(ShoppingItem.id).filter(ShoppingItem.user_id == user_id, ShoppingItem.coche.is_(True)).with_for_update()]
    items = [i for i in _items(db, user_id) if i.id in ids]
    purchases, prices, stored = _purchases(db, user_id, today), latest_prices(db, user_id), 0
    for it in items:
        if to_fridge and it.ingredient:
            qty = purchase(it.ingredient, prices.get(it.ingredient_id), _need(it, purchases))["a_acheter"]
            item = FridgeItem(user_id=user_id, ingredient_id=it.ingredient_id, quantite=qty, date_achat=today,
                              date_peremption=today + timedelta(days=it.ingredient.duree_conservation or 7))
            db.add(item)
            db.flush()
            log_history(db, user_id, item, qty, "ajout", notes="Liste de courses")
            stored += 1
        db.delete(it)
    return stored, len(items)


def bought(db: Session, user_id: int, quantities: dict[int, float], when: date, receipt: bool) -> int:
    """Un aliment qui arrive au frigo quitte la liste. Un ticket prouve l'achat ; à la main, un petit reste ajouté ne suffit pas.
    Un vieux ticket ne touche pas à ce qui a été noté depuis."""
    if not quantities:
        return 0
    gone = 0
    for it in db.query(ShoppingItem).filter(ShoppingItem.user_id == user_id, ShoppingItem.ingredient_id.in_(quantities)):
        if it.created_at and local_date(it.created_at) > when:
            continue
        if receipt or it.coche or quantities[it.ingredient_id] >= max(it.quantite or 0, it.quantite_recettes or 0) / 2:
            db.delete(it)
            gone += 1
    return gone
