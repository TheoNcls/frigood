"""Prix lus sur les tickets de caisse : combien coûte une quantité, et sous quelle forme on l'achète."""
import math
from dataclasses import dataclass
from datetime import date

from sqlalchemy.orm import Session

from app.models import Ingredient, ReceiptProduct

WEIGHT_STEP = 50    # g / ml : aliment sans paquet ni unité connus


@dataclass
class Price:
    prix: float
    unite: str              # article, kg
    format: float | None    # contenu d'un article (g / ml)
    enseigne: str
    date: date | None

    def cost(self, qty: float) -> float | None:
        """Part du prix pour cette quantité ; None si on ne sait pas ce que contient un article."""
        if self.unite == "kg":
            return self.prix * qty / 1000
        return self.prix * qty / self.format if self.format else None


def latest_prices(db: Session, user_id: int) -> dict[int, Price]:
    """Dernier prix connu de chaque aliment, tous magasins confondus."""
    rows = (db.query(ReceiptProduct, Ingredient.poids_paquet).join(Ingredient, Ingredient.id == ReceiptProduct.ingredient_id)
            .filter(ReceiptProduct.user_id == user_id, ReceiptProduct.prix > 0)
            .order_by(ReceiptProduct.prix_date.asc().nulls_first(), ReceiptProduct.id))
    return {p.ingredient_id: Price(p.prix, p.prix_unite or "article", p.quantite or pack, p.enseigne, p.prix_date) for p, pack in rows}


def purchase(ing: Ingredient, price: Price | None, need: float) -> dict:
    """Ce qu'on prend au magasin pour avoir au moins cette quantité : des paquets, des pièces, ou un poids."""
    pack = (price.format if price and price.unite == "article" else None) or ing.poids_paquet
    step, kind = (pack, "paquet") if pack else (ing.quantite_defaut, "unite") if ing.quantite_defaut else (WEIGHT_STEP, "poids")
    count = max(1, math.ceil(need / step - 0.1))   # 205 g pour un paquet de 200 g : un seul suffit
    qty = round(count * step, 1)
    cost = None
    if price:
        cost = price.cost(qty)
        if cost is None:
            cost = price.prix
    return {"nombre": count, "pas": step, "mesure": kind, "a_acheter": qty, "prix_estime": round(cost, 2) if cost is not None else None}
