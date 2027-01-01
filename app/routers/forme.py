"""« Forme et santé » : progression, et liens entre sport, sommeil, repas et cœur (voir wellness)."""
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app import wellness
from app.auth import Principal, check_user_access, get_principal
from app.database import get_db
from app.models import User
from app.push_service import now_local

router = APIRouter(tags=["forme"], dependencies=[Depends(get_principal)])


@router.get("/users/{user_id}/forme")
def fitness_and_health(user_id: int, mois: int = Query(default=12, ge=0, le=120), principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Évolution et liens sur les derniers mois (0 : depuis le début). Aucun appel à Garmin."""
    check_user_access(principal, user_id)
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    return wellness.overview(db, user, mois, now_local().date())
