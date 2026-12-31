"""Objectifs de nutrition jour par jour, avec le sport (voir sport_energy)."""
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app import sport_energy
from app.auth import Principal, check_user_access, get_principal
from app.database import get_db
from app.models import User

router = APIRouter(tags=["objectifs"], dependencies=[Depends(get_principal)])

MAX_DAYS = 62


def _user(db: Session, user_id: int, principal: Principal) -> User:
    check_user_access(principal, user_id)
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    return user


@router.get("/users/{user_id}/objectifs")
def day_targets(user_id: int, date_from: date = Query(...), date_to: date = Query(...),
                principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Objectif de chaque jour, sport compris si la personne l'a choisi ; et séances prévues aujourd'hui."""
    user = _user(db, user_id, principal)
    if not 0 <= (date_to - date_from).days < MAX_DAYS:
        raise HTTPException(status_code=400, detail=f"Période de {MAX_DAYS} jours au maximum")
    return sport_energy.day_targets(db, user, date_from, date_to)


@router.get("/users/{user_id}/objectifs/sport_moyen")
def sport_average(user_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Pour choisir le réglage : calories de sport par jour, en moyenne."""
    return {"kcal": sport_energy.daily_average(db, _user(db, user_id, principal)), "jours": sport_energy.AVERAGE_DAYS}
