from datetime import timedelta
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload
from app import receipts as rc
from app.auth import Principal, check_user_access, get_principal
from app.catalog_access import is_visible, visible
from app.database import get_db
from app.fridge_service import log_history
from app.models import FridgeItem, Ingredient, PriceHistory, Receipt, ReceiptProduct, User
from app.push_service import now_local
from app.schemas import ReceiptAnalysis, ReceiptImport, ReceiptProductRead, ReceiptText

router = APIRouter(tags=["receipts"], dependencies=[Depends(get_principal)])


def _check(db: Session, user_id: int, principal: Principal):
    check_user_access(principal, user_id)
    if not db.get(User, user_id):
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")


@router.post("/users/{user_id}/receipts/analyse", response_model=ReceiptAnalysis)
def analyse(user_id: int, data: ReceiptText, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Lit un ticket (PDF ou texte) et rapproche ses articles des aliments connus. N'enregistre rien."""
    _check(db, user_id, principal)
    try:
        text = rc.pdf_text(data.pdf_base64) if data.pdf_base64 else (data.texte or "")
        result = rc.parse(text, now_local().date())
    except rc.ReceiptError as e:
        raise HTTPException(status_code=400, detail=str(e))

    catalog = {i.id: i for i in visible(db.query(Ingredient), Ingredient, principal)}
    known = db.query(ReceiptProduct).filter(ReceiptProduct.user_id == user_id).order_by(ReceiptProduct.updated_at).all()
    # Même nom dans une autre enseigne : accepté à défaut ; celui de cette enseigne l'emporte
    by_label = {p.libelle: p for p in known if p.ignore or p.ingredient_id in catalog}
    by_label |= {p.libelle: p for p in known if p.enseigne == (result["enseigne"] or "") and p.libelle in by_label
                 and (p.ignore or p.ingredient_id in catalog)}
    matcher = None
    for a in result["articles"]:
        p = by_label.get(a["libelle"])
        a.update(statut="inconnu", ingredient_id=None, quantite_apprise=None, suggestions=[])
        if p:
            a.update(statut="ignore" if p.ignore else "associe", ingredient_id=None if p.ignore else p.ingredient_id,
                     quantite_apprise=p.quantite, prix_precedent=p.prix if p.prix_unite == a["prix_unite"] else None)
            continue
        if matcher is None:
            # Les anciens noms de ticket aident à reconnaître un libellé qui a changé
            matcher = rc.Matcher([(i.id, i.nom) for i in catalog.values()]
                                 + [(p.ingredient_id, p.libelle) for p in known if p.ingredient_id in catalog])
        a["suggestions"] = matcher.suggest(a["libelle"])
    done = db.query(Receipt).filter_by(user_id=user_id, empreinte=result["empreinte"]).first()
    return {**result, "deja_ajoute_le": done.created_at if done else None}


def _save_price(db: Session, product: ReceiptProduct, prix: float, unite: str, when):
    """Dernier prix de l'association, et une ligne d'historique seulement si le prix a changé à cette date."""
    before = (db.query(PriceHistory)
              .filter(PriceHistory.receipt_product_id == product.id, PriceHistory.date <= when)
              .order_by(PriceHistory.date.desc(), PriceHistory.id.desc()).first())
    if not before or abs(before.prix - prix) > 0.004 or before.prix_unite != unite:
        db.add(PriceHistory(user_id=product.user_id, receipt_product_id=product.id, ingredient_id=product.ingredient_id,
                            enseigne=product.enseigne, libelle=product.libelle, prix=prix, prix_unite=unite, date=when))
    # Un vieux ticket ajouté après coup ne remplace pas un prix plus récent
    if product.prix_date is None or when >= product.prix_date:
        product.prix, product.prix_unite, product.prix_date = prix, unite, when


@router.post("/users/{user_id}/receipts/import")
def import_receipt(user_id: int, data: ReceiptImport, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Met les aliments au frigo, retient les associations, les produits ignorés et les prix. Tout ou rien."""
    _check(db, user_id, principal)
    if not data.articles:
        raise HTTPException(status_code=400, detail="Aucun article à enregistrer")
    if data.date > now_local().date():
        raise HTTPException(status_code=400, detail="La date du ticket est dans le futur")
    done = db.query(Receipt).filter_by(user_id=user_id, empreinte=data.empreinte).first()
    if done and not data.forcer:
        raise HTTPException(status_code=409, detail="Ce ticket a déjà été ajouté au frigo")
    enseigne = data.enseigne.strip()
    products = {p.libelle: p for p in db.query(ReceiptProduct).filter_by(user_id=user_id, enseigne=enseigne)}
    added = ignored = 0
    for a in data.articles:
        label = rc.clean_label(a.libelle)
        if not label:
            continue
        ing = None
        if a.action == "ajouter":
            ing = db.get(Ingredient, a.ingredient_id) if a.ingredient_id else None
            if not ing or not is_visible(ing, principal):
                raise HTTPException(status_code=404, detail=f"« {label} » : aliment introuvable")
            if not a.quantite:
                raise HTTPException(status_code=400, detail=f"« {label} » : indique une quantité")
        product = products.get(label)
        if not product:
            product = products[label] = ReceiptProduct(user_id=user_id, enseigne=enseigne, libelle=label)
            db.add(product)
        product.ignore = ing is None
        product.ingredient_id = ing.id if ing else None
        db.flush()
        if not ing:
            product.quantite = None
            ignored += 1
            continue
        if a.quantite_article:
            product.quantite = a.quantite_article if a.quantite_article != ing.poids_paquet else None
        if a.prix:
            _save_price(db, product, a.prix, a.prix_unite, data.date)
            db.flush()
        item = FridgeItem(user_id=user_id, ingredient_id=ing.id, quantite=a.quantite, date_achat=data.date,
                          date_peremption=a.date_peremption or data.date + timedelta(days=ing.duree_conservation or 7))
        db.add(item)
        db.flush()
        log_history(db, user_id, item, a.quantite, "ajout", notes=f"Ticket {enseigne}".strip())
        added += 1
    if not done:
        db.add(Receipt(user_id=user_id, empreinte=data.empreinte, enseigne=enseigne or None, date=data.date, total=data.total))
    try:
        db.commit()
    except IntegrityError:   # même ticket envoyé deux fois en même temps
        db.rollback()
        raise HTTPException(status_code=409, detail="Ce ticket a déjà été ajouté au frigo")
    return {"ajoutes": added, "ignores": ignored}


@router.get("/users/{user_id}/receipts/products", response_model=list[ReceiptProductRead])
def list_products(user_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Noms de ticket connus : associés à un aliment (avec leurs prix) ou ignorés."""
    _check(db, user_id, principal)
    return (db.query(ReceiptProduct).options(selectinload(ReceiptProduct.historique))
            .filter(ReceiptProduct.user_id == user_id).order_by(ReceiptProduct.libelle, ReceiptProduct.id).all())


@router.delete("/receipt_products/{id}")
def forget_product(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Oublie ce nom : il sera redemandé au prochain ticket. Le frigo et l'historique des prix ne changent pas."""
    product = db.get(ReceiptProduct, id)
    if not product:
        raise HTTPException(status_code=404, detail="Produit introuvable")
    check_user_access(principal, product.user_id)
    db.delete(product)
    db.commit()
    return {"message": "Oublié"}
