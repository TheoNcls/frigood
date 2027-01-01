import json
from datetime import timedelta
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload
from app import receipts as rc, shopping
from app.auth import Principal, check_user_access, get_principal
from app.catalog_access import is_visible, visible
from app.database import get_db
from app.fridge_service import log_history
from app.models import (
    FridgeHistory, FridgeItem, Ingredient, PriceHistory, Receipt, ReceiptDraft, ReceiptDraftLine, ReceiptItem, ReceiptProduct, User,
)
from app.push_service import now_local
from app.schemas import (
    ReceiptAnalysis, ReceiptDraftRead, ReceiptDraftUpdate, ReceiptImport, ReceiptProductRead, ReceiptRead, ReceiptSummary, ReceiptText,
)

router = APIRouter(tags=["receipts"], dependencies=[Depends(get_principal)])


def _check(db: Session, user_id: int, principal: Principal):
    check_user_access(principal, user_id)
    if not db.get(User, user_id):
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")


def _already_added(db: Session, user_id: int, empreinte: str):
    done = db.query(Receipt).filter_by(user_id=user_id, empreinte=empreinte).first()
    return done.created_at if done else None


def _read(data: ReceiptText) -> dict:
    try:
        text = rc.pdf_text(data.pdf_base64) if data.pdf_base64 else (data.texte or "")
        return rc.parse(text, now_local().date())
    except rc.ReceiptError as e:
        raise HTTPException(status_code=400, detail=str(e))


def _match(db: Session, user_id: int, principal: Principal, result: dict) -> dict:
    """Rapproche les articles lus des aliments déjà associés, ou propose les plus ressemblants."""
    catalog = {i.id: i for i in visible(db.query(Ingredient), Ingredient, principal)}
    known = db.query(ReceiptProduct).filter(ReceiptProduct.user_id == user_id).order_by(ReceiptProduct.updated_at).all()
    # Même nom dans une autre enseigne : accepté à défaut ; celui de cette enseigne l'emporte
    by_label = {p.libelle: p for p in known if p.ignore or p.ingredient_id in catalog}
    by_label |= {p.libelle: p for p in known if p.enseigne == (result["enseigne"] or "") and p.libelle in by_label
                 and (p.ignore or p.ingredient_id in catalog)}
    by_reference = {p.reference: p for p in known if p.reference and p.enseigne == (result["enseigne"] or "")
                    and (p.ignore or p.ingredient_id in catalog)}
    matcher = None
    for a in result["articles"]:
        # La référence d'abord (sûre), puis le même nom
        p = by_reference.get(a["reference"]) or by_label.get(a["libelle"])
        a.update(statut="inconnu", ingredient_id=None, quantite_apprise=None, suggestions=[])
        if p:
            a.update(statut="ignore" if p.ignore else "associe", ingredient_id=None if p.ignore else p.ingredient_id)
            # Même nom mais autre référence : le même aliment, peut-être dans un autre format (poids et prix à part)
            if not (a["reference"] and p.reference and a["reference"] != p.reference):
                a.update(quantite_apprise=p.quantite, prix_precedent=p.prix if p.prix_unite == a["prix_unite"] else None)
            continue
        if matcher is None:
            # Les anciens noms de ticket aident à reconnaître un libellé qui a changé
            matcher = rc.Matcher([(i.id, i.nom) for i in catalog.values()]
                                 + [(p.ingredient_id, p.libelle) for p in known if p.ingredient_id in catalog])
        a["suggestions"] = matcher.suggest(a["libelle"])
    return {**result, "deja_ajoute_le": _already_added(db, user_id, result["empreinte"])}


@router.post("/users/{user_id}/receipts/analyse", response_model=ReceiptAnalysis)
def analyse(user_id: int, data: ReceiptText, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Lit un ticket (PDF ou texte) et rapproche ses articles des aliments connus. N'enregistre rien."""
    _check(db, user_id, principal)
    return _match(db, user_id, principal, _read(data))


# --- Tickets en cours ---

MAX_DRAFTS = 20


def _draft_read(db: Session, draft: ReceiptDraft) -> dict:
    analysis = json.loads(draft.contenu)
    analysis["deja_ajoute_le"] = _already_added(db, draft.user_id, draft.empreinte)
    return {"id": draft.id, "created_at": draft.created_at, "enseigne": draft.enseigne, "date": draft.date,
            "analyse": analysis, "lignes": draft.lignes}


def _own_draft(db: Session, id: int, principal: Principal) -> ReceiptDraft:
    draft = db.get(ReceiptDraft, id)
    if not draft:
        raise HTTPException(status_code=404, detail="Ce ticket n'est plus en cours")
    check_user_access(principal, draft.user_id)
    return draft


@router.get("/users/{user_id}/receipts/drafts", response_model=list[ReceiptDraftRead])
def list_drafts(user_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Tickets en cours de vérification, du plus récent au plus ancien."""
    _check(db, user_id, principal)
    drafts = (db.query(ReceiptDraft).options(selectinload(ReceiptDraft.lignes)).filter(ReceiptDraft.user_id == user_id)
              .order_by(ReceiptDraft.created_at.desc(), ReceiptDraft.id.desc()).all())
    return [_draft_read(db, d) for d in drafts]


@router.post("/users/{user_id}/receipts/drafts", response_model=ReceiptDraftRead)
def start_draft(user_id: int, data: ReceiptText, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Lit un ticket et le garde en cours. Le même ticket déjà en cours est repris là où il en était."""
    _check(db, user_id, principal)
    result = _read(data)
    same = db.query(ReceiptDraft).filter_by(user_id=user_id, empreinte=result["empreinte"])
    if (draft := same.first()):
        return _draft_read(db, draft)
    if db.query(ReceiptDraft).filter_by(user_id=user_id).count() >= MAX_DRAFTS:
        raise HTTPException(status_code=400, detail="Trop de tickets en cours : termine ou abandonne les anciens")
    analysis = ReceiptAnalysis.model_validate(_match(db, user_id, principal, result))
    actions = {"associe": "ajouter", "ignore": "ignorer", "inconnu": "associer"}
    draft = ReceiptDraft(
        user_id=user_id, empreinte=analysis.empreinte, enseigne=analysis.enseigne or "",
        date=analysis.date or now_local().date(), contenu=analysis.model_dump_json(exclude={"deja_ajoute_le"}),
        lignes=[ReceiptDraftLine(position=i, action=actions[a.statut], ingredient_id=a.ingredient_id, nombre=a.nombre)
                for i, a in enumerate(analysis.articles)],
    )
    db.add(draft)
    try:
        db.commit()
    except IntegrityError:   # même ticket envoyé deux fois en même temps
        db.rollback()
        draft = same.one()
    return _draft_read(db, draft)


@router.put("/receipt_drafts/{id}", response_model=ReceiptDraftRead)
def update_draft(id: int, data: ReceiptDraftUpdate, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Enregistre les choix au fur et à mesure. Seules les lignes envoyées changent : un autre appareil garde les siennes."""
    draft = _own_draft(db, id, principal)
    if data.enseigne is not None:
        draft.enseigne = data.enseigne.strip()
    if data.date is not None:
        draft.date = data.date
    lines = {l.position: l for l in draft.lignes}
    for change in data.lignes:
        line = lines.get(change.position)
        if not line:
            raise HTTPException(status_code=400, detail="Ligne de ticket inconnue")
        if change.ingredient_id:
            ing = db.get(Ingredient, change.ingredient_id)
            if not ing or not is_visible(ing, principal):
                raise HTTPException(status_code=404, detail="Aliment introuvable")
        for key, value in change.model_dump(exclude={"position"}).items():
            setattr(line, key, value)
    db.commit()
    db.refresh(draft)
    return _draft_read(db, draft)


@router.delete("/receipt_drafts/{id}")
def abandon_draft(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    db.delete(_own_draft(db, id, principal))
    db.commit()
    return {"message": "Ticket abandonné"}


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
    products = db.query(ReceiptProduct).filter_by(user_id=user_id, enseigne=enseigne).all()
    by_label = {p.libelle: p for p in products if not p.reference}
    by_reference = {p.reference: p for p in products if p.reference}
    items: list[ReceiptItem] = []
    added = ignored = 0
    bought: dict[int, float] = {}
    for a in data.articles:
        label = rc.clean_label(a.libelle)
        if not label:
            continue
        reference = (a.reference or "").strip().upper() or None
        kept = a.action == "ajouter"
        items.append(ReceiptItem(
            position=len(items), libelle=label, reference=reference, nombre=a.nombre, poids_g=a.poids_g, prix=a.prix,
            prix_unite=a.prix_unite if a.prix is not None else None, total=a.total, action=a.action,
            ingredient_id=a.ingredient_id if kept else None, quantite=a.quantite if kept else None))
        if a.action == "passer":   # seulement gardé avec le ticket : redemandé la prochaine fois
            continue
        ing = None
        if a.action == "ajouter":
            ing = db.get(Ingredient, a.ingredient_id) if a.ingredient_id else None
            if not ing or not is_visible(ing, principal):
                raise HTTPException(status_code=404, detail=f"« {label} » : aliment introuvable")
            if not a.quantite:
                raise HTTPException(status_code=400, detail=f"« {label} » : indique une quantité")
        product = by_reference.get(reference) if reference else by_label.get(label)
        if not product and reference and (product := by_label.pop(label, None)):
            product.reference = reference   # nom déjà connu, dont on découvre la référence
        if not product:
            product = ReceiptProduct(user_id=user_id, enseigne=enseigne, libelle=label, reference=reference)
            db.add(product)
        product.libelle = label             # même référence, nom changé par le marchand
        if reference:
            by_reference[reference] = product
        else:
            by_label[label] = product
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
        bought[ing.id] = bought.get(ing.id, 0) + a.quantite
        added += 1
    crossed = shopping.bought(db, user_id, bought, data.date, receipt=True)
    # Ajouté : il n'est plus en cours (ses lignes suivent en cascade)
    db.query(ReceiptDraft).filter_by(user_id=user_id, empreinte=data.empreinte).delete(synchronize_session=False)
    if done:
        done.enseigne, done.date, done.total = enseigne or None, data.date, data.total
        done.articles = items
    else:
        db.add(Receipt(user_id=user_id, empreinte=data.empreinte, enseigne=enseigne or None, date=data.date, total=data.total, articles=items))
    try:
        db.commit()
    except IntegrityError:   # même ticket envoyé deux fois en même temps
        db.rollback()
        raise HTTPException(status_code=409, detail="Ce ticket a déjà été ajouté au frigo")
    return {"ajoutes": added, "ignores": ignored, "courses": crossed}


# --- Anciens tickets ---

def _own_receipt(db: Session, id: int, principal: Principal) -> Receipt:
    receipt = db.get(Receipt, id)
    if not receipt:
        raise HTTPException(status_code=404, detail="Ticket introuvable")
    check_user_access(principal, receipt.user_id)
    return receipt


@router.get("/users/{user_id}/receipts", response_model=list[ReceiptSummary])
def list_receipts(user_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Tickets déjà ajoutés au frigo, du plus récent au plus ancien."""
    _check(db, user_id, principal)
    return (db.query(Receipt).filter(Receipt.user_id == user_id)
            .order_by(Receipt.date.desc().nulls_last(), Receipt.id.desc()).all())


@router.get("/receipts/{id}", response_model=ReceiptRead)
def read_receipt(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    receipt = _own_receipt(db, id, principal)
    result = {**ReceiptSummary.model_validate(receipt).model_dump(), "articles": receipt.articles, "partiel": False}
    if not receipt.articles:
        # Ajouté avant que le détail soit gardé : on retrouve ce qui est allé au frigo ce jour-là
        rows = (db.query(FridgeHistory, Ingredient.nom).join(Ingredient, Ingredient.id == FridgeHistory.ingredient_id)
                .filter(FridgeHistory.user_id == receipt.user_id, FridgeHistory.action == "ajout",
                        FridgeHistory.date_achat == receipt.date, FridgeHistory.notes == f"Ticket {receipt.enseigne or ''}".strip())
                .order_by(FridgeHistory.id).all())
        result["partiel"] = True
        result["articles"] = [{"libelle": nom, "action": "ajouter", "ingredient_id": h.ingredient_id, "quantite": h.quantite}
                              for h, nom in rows]
    return result


@router.delete("/receipts/{id}")
def delete_receipt(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Retire le ticket des anciens tickets. Le frigo, les associations et les prix ne changent pas."""
    db.delete(_own_receipt(db, id, principal))
    db.commit()
    return {"message": "Ticket supprimé"}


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
