"""« Ton année » : un résumé de l'année (voir year_review)."""
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app import track_resume, year_review
from app.auth import Principal, check_user_access, get_principal
from app.database import get_db
from app.models import User
from app.push_service import now_local

router = APIRouter(tags=["annee"], dependencies=[Depends(get_principal)])


@router.get("/users/{user_id}/annee")
def year(user_id: int, annee: int | None = Query(default=None, ge=1970, le=2100), principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Sans `annee` : celle en cours, ou en janvier celle qui vient de finir."""
    check_user_access(principal, user_id)
    if not db.get(User, user_id):
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    waiting = track_resume.fill_missing(db, user_id)   # meilleurs temps à vélo, lus dans les parcours
    return {**year_review.review(db, db.get(User, user_id), annee, now_local().date()), "en_attente": waiting}
