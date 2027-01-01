"""Segments personnels, et carte de toutes les sorties (voir segments et track_resume). Aucun appel à Garmin."""
import gzip
import json
import time

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy import extract, func
from sqlalchemy.orm import Session

from app import garmin_track, segments, track_resume
from app.auth import Principal, check_user_access, get_principal
from app.database import get_db
from app.models import Activity, ActivityTrack, ActivityType, Segment, User
from app.routers.activities import _own_activity, _sport_filter
from app.schemas import SegmentCreate, SegmentName

router = APIRouter(tags=["parcours"], dependencies=[Depends(get_principal)])


def _own(db: Session, id: int, principal: Principal) -> Segment:
    found = db.get(Segment, id)
    if not found:
        raise HTTPException(status_code=404, detail="Segment introuvable")
    check_user_access(principal, found.user_id)
    return found


def _read(db: Session, user_id: int, first: int | None = None, budget: float = track_resume.BUDGET_S) -> int:
    """Lit un peu plus de parcours (`first` : cette sortie d'abord) ; combien il en reste. Les segments attendent que les parcours soient résumés."""
    if not db.query(Segment.id).filter(Segment.user_id == user_id).first():
        return 0
    start = time.monotonic()
    left = track_resume.fill_missing(db, user_id, first, budget)
    return left + segments.fill(db, user_id, first, budget and max(0.3, budget - (time.monotonic() - start)))


@router.get("/users/{user_id}/segments")
def list_segments(user_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    check_user_access(principal, user_id)
    if not db.get(User, user_id):
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    waiting = _read(db, user_id)
    return {"segments": segments.listing(db, user_id), "en_attente": waiting, "sans_parcours": garmin_track.missing_summary(db, user_id)}


@router.get("/segments/{id}")
def read_segment(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Un segment et tous ses passages, du plus ancien au plus récent."""
    user_id = _own(db, id, principal).user_id
    waiting = _read(db, user_id)
    return {**segments.detail(db, _own(db, id, principal)), "en_attente": waiting, "sans_parcours": garmin_track.missing_summary(db, user_id)}


@router.put("/segments/{id}")
def rename_segment(id: int, data: SegmentName, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    segment = _own(db, id, principal)
    segment.nom = data.nom
    db.commit()
    return {"id": segment.id, "nom": segment.nom}


@router.delete("/segments/{id}")
def delete_segment(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Supprime le segment et ses temps. Les activités ne changent pas."""
    db.delete(_own(db, id, principal))
    db.commit()
    return {"message": "Segment supprimé"}


@router.get("/activities/{id}/segments")
def activity_segments(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Segments empruntés pendant cette activité, avec la place de chaque passage."""
    activity = _own_activity(db, id, principal)
    waiting = _read(db, activity.user_id, id)
    return {"possible": segments.family(activity.activity_type) is not None, "segments": segments.crossed(db, id), "en_attente": waiting}


@router.post("/activities/{id}/segments")
def add_segment(id: int, data: SegmentCreate, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Garde un bout de cette activité comme segment."""
    activity = _own_activity(db, id, principal)
    if not (track := db.get(ActivityTrack, id)):
        raise HTTPException(status_code=400, detail="Ouvre d'abord le parcours de cette activité")
    try:
        segment = segments.create(db, activity, track, data.nom, data.de, data.a)
    except segments.SegmentError as e:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    created = {"id": segment.id, "nom": segment.nom}
    _read(db, activity.user_id, id, budget=0)   # cette sortie ; les autres, pendant que la page du segment s'affiche
    return created


@router.get("/users/{user_id}/activities/map")
def activity_map(
    request: Request,
    user_id: int,
    sports: str | None = Query(default=None, max_length=500),
    annee: int | None = Query(default=None),
    principal: Principal = Depends(get_principal),
    db: Session = Depends(get_db),
):
    """Tous les parcours d'un coup, simplifiés, du plus ancien au plus récent : [numéro, date, type, km, nom, morceaux du tracé]."""
    check_user_access(principal, user_id)
    where = [*_sport_filter(db, user_id, sports), *([extract("year", Activity.date) == annee] if annee else [])]
    waiting = track_resume.fill_missing(db, user_id)
    rows = (db.query(Activity.id, Activity.date, Activity.activity_type_id, Activity.distance_km, func.coalesce(func.nullif(Activity.notes, ""), ActivityType.nom, "Activité"),
                     ActivityTrack.carte)
            .join(ActivityTrack, ActivityTrack.activity_id == Activity.id).outerjoin(ActivityType, ActivityType.id == Activity.activity_type_id)
            .filter(Activity.user_id == user_id, ActivityTrack.carte.isnot(None), ActivityTrack.carte != "[]", *where).order_by(Activity.date, Activity.id))
    # Les tracés sont déjà du JSON : recopiés tels quels
    lines = ",".join(f"[{i},\"{day}\",{json.dumps(kind)},{json.dumps(km)},{json.dumps(name, ensure_ascii=False)},{carte}]" for i, day, kind, km, name, carte in rows)
    body = f'{{"sorties":[{lines}],"en_attente":{waiting},"sans_parcours":{json.dumps(garmin_track.missing_summary(db, user_id, *where))}}}'.encode()
    headers = {"Vary": "Accept-Encoding"}
    if "gzip" in request.headers.get("accept-encoding", ""):
        body = gzip.compress(body, 5)
        headers["Content-Encoding"] = "gzip"
    return Response(body, media_type="application/json", headers=headers)
