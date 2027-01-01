"""Matériel et usure : chaussures, vélos, pièces (voir gear)."""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app import gear
from app.auth import Principal, check_user_access, get_principal
from app.database import get_db
from app.models import Activity, ActivityType, Gear, User
from app.push_service import now_local
from app.schemas import GearChoice, GearIn

router = APIRouter(tags=["materiel"], dependencies=[Depends(get_principal)])
MAX_GEAR = 60


def _own(db: Session, id: int, principal: Principal) -> Gear:
    found = db.get(Gear, id)
    if not found:
        raise HTTPException(status_code=404, detail="Matériel introuvable")
    check_user_access(principal, found.user_id)
    return found


def _fill(db: Session, item: Gear, data: GearIn):
    today = now_local().date()
    if data.debut > today or (data.fin and data.fin > today):
        raise HTTPException(status_code=400, detail="La date est dans le futur")
    if data.fin and data.fin < data.debut:
        raise HTTPException(status_code=400, detail="Rangé avant d'avoir servi : vérifie les dates")
    if data.genre == "piece":
        bike = db.get(Gear, data.parent_id) if data.parent_id else None
        if not bike or bike.user_id != item.user_id or bike.genre != "velo":
            raise HTTPException(status_code=400, detail="Choisis le vélo où cette pièce est montée")
    elif not data.sports:
        raise HTTPException(status_code=400, detail="Choisis au moins un sport")
    sports = db.query(ActivityType).filter(ActivityType.id.in_(data.sports)).all() if data.genre != "piece" else []
    if data.genre != "piece" and not sports:
        raise HTTPException(status_code=400, detail="Sport inconnu")
    for key in ("nom", "genre", "debut", "fin", "km_depart", "limite_km"):
        setattr(item, key, getattr(data, key))
    item.parent_id = data.parent_id if data.genre == "piece" else None
    item.sports = sports


def _save(db: Session, item: Gear) -> dict:
    db.flush()
    # Limite changée : la notification repart de zéro. Déjà dépassée : la personne le voit à l'écran, inutile de la prévenir
    now = next(g for g in gear.wear(db, item.user_id, now_local().date()) if g["id"] == item.id)
    item.alerte_le = now_local().date() if now["etat"] == "a_changer" else None
    db.commit()
    return now


@router.get("/users/{user_id}/materiel")
def list_gear(user_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Tout le matériel avec son usure, et les sports pratiqués pour en ajouter."""
    check_user_access(principal, user_id)
    return {"objets": gear.wear(db, user_id, now_local().date()), "sports": gear.practised(db, user_id)}


@router.post("/users/{user_id}/materiel")
def add_gear(user_id: int, data: GearIn, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    check_user_access(principal, user_id)
    if not db.get(User, user_id):
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    if db.query(Gear).filter(Gear.user_id == user_id).count() >= MAX_GEAR:
        raise HTTPException(status_code=400, detail="Trop de matériel : supprime ce qui ne sert plus")
    item = Gear(user_id=user_id)
    _fill(db, item, data)
    db.add(item)
    return _save(db, item)


@router.put("/materiel/{id}")
def update_gear(id: int, data: GearIn, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    item = _own(db, id, principal)
    if data.genre != item.genre:
        raise HTTPException(status_code=400, detail="Le genre ne se change pas : ajoute plutôt un nouvel objet")
    _fill(db, item, data)
    return _save(db, item)


@router.delete("/materiel/{id}")
def delete_gear(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Supprime l'objet (et les pièces montées dessus). Les activités ne changent pas."""
    db.delete(_own(db, id, principal))
    db.commit()
    return {"message": "Matériel supprimé"}


@router.get("/activities/{id}/materiel")
def activity_gear(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Matériel possible pour cette activité, et celui qui lui est compté."""
    return gear.of_activity(db, _activity(db, id, principal))


@router.put("/activities/{id}/materiel")
def choose_activity_gear(id: int, data: GearChoice, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    activity = _activity(db, id, principal)
    item = _own(db, data.gear_id, principal)
    if item.user_id != activity.user_id or item.genre == "piece":
        raise HTTPException(status_code=400, detail="Ce matériel ne peut pas être choisi pour cette activité")
    gear.choose(db, activity, item, data.utilise)
    db.commit()
    return gear.of_activity(db, activity)


def _activity(db: Session, id: int, principal: Principal) -> Activity:
    activity = db.get(Activity, id)
    if not activity:
        raise HTTPException(status_code=404, detail="Activité introuvable")
    check_user_access(principal, activity.user_id)
    return activity
