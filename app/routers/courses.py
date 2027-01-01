"""Repas et courses : idées de repas avec le frigo, liste de courses, budget (voir meal_ideas, shopping et budget)."""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import budget, meal_ideas, shopping
from app.auth import Principal, check_user_access, get_principal
from app.catalog_access import is_visible
from app.database import get_db
from app.models import Ingredient, Recipe, ShoppingItem, User
from app.push_service import now_local
from app.schemas import ShoppingAdd, ShoppingDone, ShoppingRecipe, ShoppingUpdate

router = APIRouter(tags=["courses"], dependencies=[Depends(get_principal)])


def _user(db: Session, user_id: int, principal: Principal) -> User:
    check_user_access(principal, user_id)
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    return user


def _commit(db: Session):
    try:
        db.commit()
    except IntegrityError:   # le même aliment ajouté au même instant depuis un autre appareil
        db.rollback()
        raise HTTPException(status_code=409, detail="La liste vient de changer sur un autre appareil : réessaie")


@router.get("/users/{user_id}/idees_repas")
def meal_suggestions(user_id: int, moment: Literal["matin", "midi", "soir", "snack"] = Query(...),
                     principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Idées pour ce repas d'aujourd'hui : plats prêts, recettes faisables avec le frigo, assiette simple."""
    return meal_ideas.ideas(db, _user(db, user_id, principal), principal, now_local().date(), moment)


@router.get("/users/{user_id}/budget")
def food_budget(user_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Dépenses des 12 derniers mois d'après les tickets, et évolution des prix."""
    _user(db, user_id, principal)
    return budget.overview(db, user_id, now_local().date())


@router.get("/users/{user_id}/courses")
def shopping_list(user_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Liste de courses, et ce qu'on rachète souvent et qui manque."""
    _user(db, user_id, principal)
    return shopping.overview(db, user_id, principal, now_local().date())


@router.post("/users/{user_id}/courses")
def add_articles(user_id: int, data: ShoppingAdd, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    _user(db, user_id, principal)
    added = 0
    for line in data.articles:
        ing = None
        if line.ingredient_id:
            ing = db.get(Ingredient, line.ingredient_id)
            if not ing or not is_visible(ing, principal):
                raise HTTPException(status_code=404, detail="Aliment introuvable")
        elif not (line.libelle or "").strip():
            raise HTTPException(status_code=400, detail="Indique ce qu'il faut acheter")
        try:
            added += shopping.add(db, user_id, ingredient=ing, libelle=line.libelle, quantite=line.quantite if ing else None)
        except shopping.ListFull:
            raise HTTPException(status_code=400, detail=f"{shopping.MAX_ITEMS} articles au maximum : vide d'abord ta liste")
    _commit(db)
    return {"ajoutes": added}


@router.post("/users/{user_id}/courses/recette")
def plan_recipe(user_id: int, data: ShoppingRecipe, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Prévoit cette recette et ajoute ce qu'il manque au frigo pour la préparer."""
    _user(db, user_id, principal)
    recipe = db.get(Recipe, data.recipe_id)
    if not recipe or not is_visible(recipe, principal):
        raise HTTPException(status_code=404, detail="Recette introuvable")
    try:
        result = shopping.plan_recipe(db, user_id, recipe, data.portions, now_local().date())
    except shopping.ListFull:
        raise HTTPException(status_code=400, detail=f"{shopping.MAX_ITEMS} articles au maximum : vide d'abord ta liste")
    _commit(db)
    return result


@router.delete("/users/{user_id}/courses/recette/{recipe_id}")
def drop_recipe(user_id: int, recipe_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Recette plus prévue : ce qui n'était dans la liste que pour elle en sort."""
    _user(db, user_id, principal)
    if not shopping.drop_plan(db, user_id, recipe_id, now_local().date()):
        raise HTTPException(status_code=404, detail="Cette recette n'est plus prévue")
    db.commit()
    return {"message": "Recette retirée"}


@router.post("/users/{user_id}/courses/terminer")
def finish(user_id: int, data: ShoppingDone, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Courses faites : ce qui est coché va au frigo et quitte la liste."""
    _user(db, user_id, principal)
    stored, removed = shopping.finish(db, user_id, now_local().date(), data.au_frigo)
    db.commit()
    return {"au_frigo": stored, "retires": removed}


def _own(db: Session, id: int, principal: Principal) -> ShoppingItem:
    item = db.get(ShoppingItem, id)
    if not item:
        raise HTTPException(status_code=404, detail="Cet article n'est plus dans la liste")
    check_user_access(principal, item.user_id)
    return item


@router.put("/courses/{id}")
def update_article(id: int, data: ShoppingUpdate, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    item = _own(db, id, principal)
    if data.coche is not None:
        item.coche = data.coche
    if data.quantite is not None and item.ingredient_id:
        # Choisie à la main : elle remplace aussi le calcul fait pour les recettes
        item.quantite, item.quantite_recettes = data.quantite, None
    db.commit()
    return {"id": id, "coche": item.coche}


@router.delete("/courses/{id}")
def remove_article(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    db.delete(_own(db, id, principal))
    db.commit()
    return {"message": "Retiré de la liste"}
