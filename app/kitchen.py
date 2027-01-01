"""Ce que le frigo permet de cuisiner : aliments encore bons, besoins d'une recette, genre d'un aliment. Tout est calculé, sans IA."""
import re
from datetime import date

from sqlalchemy.orm import Session

from app.fridge_service import EPS, recipe_composition
from app.models import FridgeItem, Ingredient, Recipe
from app.receipts import norm

ENOUGH = 0.85        # une recette supporte qu'il manque un peu d'un ingrédient
STAPLE_G = 30        # fond de placard : au-delà, par portion, c'est un vrai ingrédient (250 g de farine)
PINCH_G = 5          # de n'importe quoi, par portion


def plain(s: str | None) -> str:
    return norm(s or "").replace("œ", "oe")


# Ce qu'on a d'habitude chez soi sans le mettre au frigo de l'appli
_STAPLES = re.compile(
    r"\b(sel|poivre|epices?|herbes?|aromates?|condiments?|huiles?|vinaigres?|moutarde|bouillons?|levures?|bicarbonate|sucres?|eau|"
    r"cumin|curry|curcuma|paprika|piment|cannelle|muscade|garam masala|ras el hanout|basilic|persil|coriandre|ciboulette|menthe|thym|"
    r"romarin|origan|laurier|ail|gingembre|sauce soja|soja sucre|tamari|ketchup|tabasco|maizena|fecule|farines?|matieres? grasses?|"
    r"margarine|beurre|citrons?)\b")


def is_staple(ing: Ingredient, per_portion: float) -> bool:
    """Sel, huile, épices… : à vérifier chez soi plutôt qu'à acheter."""
    return per_portion <= PINCH_G or (per_portion <= STAPLE_G and bool(_STAPLES.search(plain(f"{ing.categorie or ''} {ing.nom}"))))


_AROMATICS = re.compile(r"(oignons?|echalotes?|ails?)\b")


def can_repeat(ing: Ingredient, per_portion: float) -> bool:
    """Peut revenir plusieurs fois dans la journée sans donner l'impression de remanger la même chose : sel, huile, épices, oignon…"""
    return is_staple(ing, per_portion) or bool(_AROMATICS.match(plain(ing.nom)))


# Assiette simple, sans recette : un légume, une source de protéines, un féculent
_VEG = re.compile(r"\b(legumes?|salades?|laitue|mache|roquette|carottes?|tomates?|courgettes?|epinards?|choux?|brocolis?|poivrons?|haricots? verts?|"
                  r"aubergines?|champignons?|poireaux?|courges?|potirons?|potimarrons?|butternut|navets?|concombres?|endives?|fenouils?|asperges?|"
                  r"artichauts?|betteraves?|petits? pois|mais|blettes?|celeris?|ratatouille|poelee)\b")
_STARCH = re.compile(r"\b(pates|spaghettis?|penne|macaronis?|coquillettes|tagliatelles?|fusilli|riz|quinoa|semoule|boulgour|boulghour|ble|gnocchis?|"
                     r"nouilles?|vermicelles?|polenta|pommes? de terre|patates? douces?|sarrasin|millet|orge|epeautre)\b")
_PROTEIN = re.compile(r"\b(tofu|tempeh|seitan|oeufs?|lentilles?|pois chiches?|haricots? (?:rouges?|blancs?|noirs?)|feves?|edamames?|falafels?|"
                      r"proteines? de soja|emince|hache|steaks?|boulettes?|galettes? (?:vegetales?|de soja)|poulet|dinde|boeuf|porc|veau|agneau|jambon|"
                      r"saumon|thon|sardines?|maquereaux?|cabillaud|colin|truite|poissons?|crevettes?|mozzarella|feta|halloumi|ricotta)\b")
_NOT_PLATE = re.compile(r"\b(sauces?|soupes?|veloutes?|jus|concentre|boissons?|laits?|yaourts?|desserts?|cremes?|farines?|huiles?|vinaigres?|chips|"
                        r"biscuits?|gateaux?|soufflees?|souffle|galettes? de riz|poudre|a tartiner|houmous|tartinables?|bouillons?|epices?|compotes?|"
                        r"cereales? (?:petit|du)|muesli|granola|pates? (?:feuilletee|brisee|a )|vegetal a)\b")
_FISH = re.compile(r"\b(poissons?|saumon|thon|sardines?|maquereaux?|cabillaud|colin|truite|crevettes?|anchois|hareng|moules?|fruits? de mer|surimi)\b")


def plate_kind(ing: Ingredient) -> str | None:
    """Rôle dans une assiette : proteine, feculent, legume ; None pour tout le reste."""
    name, kcal, prot = plain(ing.nom), ing.calories or 0, ing.proteines or 0
    if kcal <= 0 or _NOT_PLATE.search(name):
        return None
    if _PROTEIN.search(name) and prot >= 6:
        return "proteine"
    if _STARCH.search(name) and (ing.glucides or 0) >= 12:
        return "feculent"
    if _VEG.search(name) and kcal < 110:
        return "legume"
    return None


def diet_ok(ing: Ingredient, diet: str | None) -> bool:
    """Un aliment dont on ne connaît pas le régime est accepté."""
    if diet == "vegan":
        return ing.regime not in ("vegetarien", "non_vegetarien")
    if diet == "pescetarien":
        return ing.regime != "non_vegetarien" or bool(_FISH.search(plain(ing.nom)))
    if diet in ("omnivore", "flexitarien"):
        return True
    return ing.regime != "non_vegetarien"


Stock = dict[int, tuple[float, int | None]]   # aliment -> (quantité en g / ml, jours avant la première péremption)


def usable_stock(db: Session, user_id: int, today: date) -> Stock:
    """Aliments du frigo qui ne sont pas périmés."""
    out: Stock = {}
    for item in db.query(FridgeItem).filter(FridgeItem.user_id == user_id, FridgeItem.ingredient_id.isnot(None)):
        days = (item.date_peremption - today).days if item.date_peremption else None
        if (item.quantite or 0) <= EPS or (days is not None and days < 0):
            continue
        qty, first = out.get(item.ingredient_id, (0, None))
        out[item.ingredient_id] = (qty + item.quantite, days if first is None else first if days is None else min(first, days))
    return out


class Needs:
    """Ingrédients d'une recette pour ce nombre de portions : au frigo, à acheter (ce qu'il manque) ou à vérifier chez soi."""

    def __init__(self, recipe: Recipe, portions: float, stock: Stock):
        self.portions = portions
        self.composition = recipe_composition(recipe, portions)
        self.ingredients = {ri.ingredient_id: ri.ingredient for ri in recipe.ingredients if ri.ingredient}
        self.present: dict[int, float] = {}
        self.missing: dict[int, float] = {}
        self.to_check: dict[int, float] = {}
        for id, qty in self.composition.items():
            have = stock.get(id, (0, None))[0]
            if have > EPS and have >= qty * ENOUGH:
                self.present[id] = qty
            elif is_staple(self.ingredients[id], qty / portions):
                self.to_check[id] = qty
            else:
                self.missing[id] = qty - have
