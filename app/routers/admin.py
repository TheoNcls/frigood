import os
import tempfile
from pathlib import Path
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import func
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask
from app import backup
from app.auth import Principal, require_admin
from app.database import get_db
from app.models import CoachReport, User
from app.routers.users import check_current_password
from app.schemas import AdminUserRead, AdminUserUpdate, BackupRequest

router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_admin)])


def _read(user: User, stats: dict) -> AdminUserRead:
    n, last = stats.get(user.id, (0, None))
    return AdminUserRead.model_validate(user).model_copy(update={
        "bilans_coach": n, "dernier_bilan_at": last, "a_un_plan": bool((user.plan_objectifs or "").strip())})


def _coach_stats(db: Session) -> dict:
    rows = db.query(CoachReport.user_id, func.count(CoachReport.id), func.max(CoachReport.created_at)).group_by(CoachReport.user_id)
    return {uid: (n, last) for uid, n, last in rows}


@router.get("/users", response_model=list[AdminUserRead])
def list_users(db: Session = Depends(get_db)):
    """Comptes, avec leur accès au coach IA et le nombre de bilans déjà faits."""
    stats = _coach_stats(db)
    return [_read(u, stats) for u in db.query(User).order_by(func.lower(User.nom), User.id)]


@router.put("/users/{user_id}", response_model=AdminUserRead)
def update_user(user_id: int, data: AdminUserUpdate, db: Session = Depends(get_db)):
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    if data.coach_autorise is not None:
        user.coach_autorise = data.coach_autorise
    if data.plan_regenerable:
        user.plan_genere_at = None
    if data.bilan_supplementaire:
        user.coach_bilans_bonus = (user.coach_bilans_bonus or 0) + 1
    db.commit()
    db.refresh(user)
    return _read(user, _coach_stats(db))


# --- Sauvegarde complète ---

@router.get("/backup")
def backup_state(db: Session = Depends(get_db)):
    """Site neuf : la page propose de remettre une sauvegarde."""
    return {"site_neuf": not backup.existing_content(db)}


@router.post("/backup")
def download_backup(data: BackupRequest, request: Request, principal: Principal = Depends(require_admin), db: Session = Depends(get_db)):
    """Toute la base et les réglages du serveur, dans un fichier chiffré avec le mot de passe choisi."""
    if principal.user_id is not None:   # la clé API, elle, donne déjà accès à tout
        # Le fichier contient les données de tout le monde : une session restée ouverte ne suffit pas
        check_current_password(db, db.get(User, principal.user_id), data.mot_de_passe_compte, request)
    if len(data.mot_de_passe_fichier) < backup.PASSWORD_MIN:
        raise HTTPException(status_code=400, detail=f"Le mot de passe du fichier doit faire au moins {backup.PASSWORD_MIN} caractères")
    db.close()
    fd, name = tempfile.mkstemp(prefix="frigood_", suffix=".enc")
    os.close(fd)
    target = Path(name)
    try:
        backup.create(data.mot_de_passe_fichier, target)
    except backup.BackupError as e:
        target.unlink(missing_ok=True)
        raise HTTPException(status_code=503, detail=str(e))
    except Exception:
        target.unlink(missing_ok=True)
        raise
    return FileResponse(target, media_type="application/octet-stream", headers={"Cache-Control": "no-store"},
                        background=BackgroundTask(target.unlink, missing_ok=True))


@router.post("/backup/restore")
def restore_backup(fichier: UploadFile = File(), mot_de_passe_fichier: str = Form(), db: Session = Depends(get_db)):
    """Remet une sauvegarde sur un site neuf. Les comptes deviennent ceux de la sauvegarde."""
    if backup.existing_content(db):
        raise HTTPException(status_code=409, detail="Ce site contient déjà des données : une sauvegarde se remet seulement sur un site neuf")
    if (fichier.size or 0) > backup.MAX_UPLOAD:
        raise HTTPException(status_code=413, detail="Fichier trop gros")
    db.close()   # la base va être remplacée
    try:
        return backup.restore(fichier.file, mot_de_passe_fichier)
    except backup.BackupError as e:
        raise HTTPException(status_code=400, detail=str(e))
