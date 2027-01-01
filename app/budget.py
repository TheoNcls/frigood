"""Dépenses d'après les tickets de caisse : par mois, par magasin, et produits dont le prix a changé."""
from collections import defaultdict
from datetime import date, timedelta

from sqlalchemy.orm import Session, selectinload

from app.models import FridgeHistory, Ingredient, Receipt, ReceiptItem, ReceiptProduct
from app.prices import latest_prices
from app.push_service import local_date

MONTHS = 12            # mois regardés pour la moyenne et les prix
MAX_MONTHS = 120       # tous les mois depuis le premier ticket, dans cette limite
TOP = 6
MIN_CHANGE = 0.01
BASKET_DAYS, BASKET_MIN = 30, 5    # pour dire que « le panier » a changé : assez de produits, suivis assez longtemps


def _month(d: date) -> str:
    return f"{d:%Y-%m}"


def _months(today: date, count: int) -> list[str]:
    y, m = today.year, today.month
    out = []
    for _ in range(count):
        out.append(f"{y:04d}-{m:02d}")
        y, m = (y - 1, 12) if m == 1 else (y, m - 1)
    return out[::-1]


def _paid(r: Receipt) -> float:
    return r.total if r.total is not None else sum(a.total or 0 for a in r.articles)


def overview(db: Session, user_id: int, today: date) -> dict:
    receipts = []
    for r in db.query(Receipt).options(selectinload(Receipt.articles)).filter(Receipt.user_id == user_id):
        day = r.date or (local_date(r.created_at) if r.created_at else None)
        if day and day <= today:
            receipts.append((day, r))
    first = min((day for day, _ in receipts), default=today)
    months = _months(today, min(MAX_MONTHS, max(MONTHS, (today.year - first.year) * 12 + today.month - first.month + 1)))
    start = date.fromisoformat(months[-MONTHS] + "-01")
    names = dict(db.query(Ingredient.id, Ingredient.nom).join(ReceiptItem, ReceiptItem.ingredient_id == Ingredient.id)
                 .join(Receipt, Receipt.id == ReceiptItem.receipt_id).filter(Receipt.user_id == user_id).distinct())

    by_month: dict[str, list[Receipt]] = defaultdict(list)
    for day, r in receipts:
        by_month[_month(day)].append(r)
    rows = [{"mois": m, **_summary(by_month[m], names)} for m in months]

    finished = [r["total"] for r in rows[-MONTHS:-1] if r["tickets"]]
    previous = months[-2]
    return {
        "mois": rows,
        "moyenne": round(sum(finished) / len(finished), 2) if finished else None,
        "mois_complets": len(finished),
        # Le mois en cours n'est pas fini : on le compare au même jour du mois d'avant
        "precedent_meme_jour": round(sum(_paid(r) for d, r in receipts if _month(d) == previous and d.day <= today.day), 2),
        **_changes(db, user_id, [r for d, r in receipts if d >= start], today),
        "perdu": _wasted(db, user_id, start, today),
    }


def _summary(receipts: list[Receipt], names: dict[int, str]) -> dict:
    shops: dict[str, float] = defaultdict(float)
    foods: dict[int, list[float]] = defaultdict(list)
    other = 0.0
    for r in receipts:
        shops[r.enseigne or ""] += _paid(r)
        for a in r.articles:
            if a.action == "ignorer":
                other += a.total or 0
            elif a.ingredient_id in names and a.total:
                foods[a.ingredient_id].append(a.total)
    top = sorted(foods.items(), key=lambda f: -sum(f[1]))[:TOP]
    return {"total": round(sum(_paid(r) for r in receipts), 2), "tickets": len(receipts), "hors_frigo": round(other, 2),
            "enseignes": [{"enseigne": s, "total": round(v, 2)} for s, v in sorted(shops.items(), key=lambda x: -x[1])],
            "aliments": [{"ingredient_id": i, "nom": names[i], "total": round(sum(v), 2), "achats": len(v)} for i, v in top]}


def _changes(db: Session, user_id: int, receipts: list[Receipt], today: date) -> dict:
    """Prix d'il y a un an (ou le premier connu) et prix d'aujourd'hui, produit par produit."""
    spent: dict[tuple, float] = defaultdict(float)
    for r in receipts:
        for a in r.articles:
            if a.ingredient_id and a.total:
                spent[(r.enseigne or "", a.reference or a.libelle)] += a.total
    out, now, before, followed = [], 0.0, 0.0, 0
    products = (db.query(ReceiptProduct).options(selectinload(ReceiptProduct.historique), selectinload(ReceiptProduct.ingredient))
                .filter(ReceiptProduct.user_id == user_id, ReceiptProduct.ingredient_id.isnot(None), ReceiptProduct.prix > 0,
                        ReceiptProduct.prix_date >= today - timedelta(days=365)))
    for p in products:
        past = [h for h in reversed(p.historique) if h.prix_unite == p.prix_unite and h.prix > 0]   # du plus ancien au plus récent
        if not past:
            continue
        year_ago = p.prix_date - timedelta(days=365)
        ref = next((h for h in reversed(past) if h.date <= year_ago), past[0])
        pct = p.prix / ref.prix - 1
        paid = spent.get((p.enseigne, p.reference or p.libelle), 0)
        if (p.prix_date - ref.date).days >= BASKET_DAYS and paid:
            followed += 1
            now += paid
            before += paid * ref.prix / p.prix
        if abs(pct) >= MIN_CHANGE:
            out.append({
                "id": p.id, "nom": p.ingredient.nom, "libelle": p.libelle, "enseigne": p.enseigne, "prix_unite": p.prix_unite,
                "avant": ref.prix, "avant_date": ref.date, "maintenant": p.prix, "maintenant_date": p.prix_date, "pct": round(pct * 100, 1),
                "effet": round(paid * (1 - ref.prix / p.prix), 2),
                "historique": [{"date": h.date, "prix": h.prix} for h in past if h.date >= ref.date],
            })
    # Ce qui pèse le plus sur les dépenses d'abord, en plus ou en moins
    out.sort(key=lambda c: (-abs(c["effet"]), -abs(c["pct"])))
    basket = {"pct": round((now / before - 1) * 100, 1), "produits": followed} if followed >= BASKET_MIN and before else None
    return {"prix": out, "panier": basket}


def _wasted(db: Session, user_id: int, start: date, today: date) -> dict | None:
    """Supprimé du frigo après sa date de péremption."""
    prices = latest_prices(db, user_id)
    rows = (db.query(FridgeHistory, Ingredient.nom).join(Ingredient, Ingredient.id == FridgeHistory.ingredient_id)
            .filter(FridgeHistory.user_id == user_id, FridgeHistory.action.in_(("suppression", "perime")), FridgeHistory.quantite < 0,
                    FridgeHistory.date_peremption.isnot(None), FridgeHistory.created_at.isnot(None)))
    value, foods, unknown = 0.0, defaultdict(float), 0
    for h, nom in rows:
        day = local_date(h.created_at)
        if not (start <= day <= today and day > h.date_peremption):
            continue
        cost = prices[h.ingredient_id].cost(-h.quantite) if h.ingredient_id in prices else None
        foods[nom] += cost or 0
        value += cost or 0
        unknown += cost is None
    if not foods:
        return None
    return {"valeur": round(value, 2), "sans_prix": unknown, "aliments": sorted(foods, key=lambda n: (-foods[n], n))[:TOP], "nombre": len(foods)}
