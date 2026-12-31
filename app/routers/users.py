import hashlib
import hmac
import json
import os
import secrets
from datetime import datetime, timedelta
from app import login_guard, mailer
from app.garmin_body import apply_protein_target
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from sqlalchemy import func
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
import bcrypt
from app.database import get_db
from app.models import Nutriment, PasswordCode, PushSubscription, User
from app.plan import plan_written_on
from app.push_service import now_local
from app.schemas import (
    ChangePassword, PasswordCodeRequest, PasswordReset, UserCreate, UserLogin, UserRead, UserUpdate, UserWithToken,
)
from app.auth import Principal, get_principal, require_service, check_user_access, create_token

router = APIRouter(prefix="/users", tags=["users"])


def _hash(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def _verify(plain: str, hashed: str) -> bool:
    return bcrypt.checkpw(plain.encode(), hashed.encode())


# Sans compte à cet email, on vérifie quand même contre celui-ci : la réponse prend le même temps
_NO_ACCOUNT_HASH = _hash("aucun-compte")


def _with_token(user: User) -> UserWithToken:
    return UserWithToken(**UserRead.model_validate(user).model_dump(), access_token=create_token(user.id, user.session_version))


def _check_new_password(password: str):
    if len(password) < 8:
        raise HTTPException(status_code=400, detail="Le mot de passe doit faire au moins 8 caractères")


def _find_user(db: Session, email: str) -> User | None:
    return db.query(User).filter(func.lower(User.email) == email).first()


def _end_sessions(db: Session, user: User):
    """Toutes les connexions ouvertes deviennent invalides, et leurs appareils ne reçoivent plus de notifications.
    L'appareil qui en fait la demande reçoit une nouvelle connexion et se réabonne tout seul."""
    user.session_version += 1
    db.query(PushSubscription).filter(PushSubscription.user_id == user.id).delete(synchronize_session=False)


def _get_user(db: Session, id: int) -> User:
    user = db.get(User, id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    return user


def check_current_password(db: Session, user: User, password: str, request: Request):
    """Redemande son mot de passe à une personne déjà connectée, avec la même limite d'essais qu'à la connexion."""
    email, ip = login_guard.clean_email(user.email), login_guard.client_ip(request)
    left = login_guard.attempt(db, "connexion", email, ip)
    if not _verify(password, user.password_hash):
        # 400 et non 401 : la session est bonne, l'appli ne doit pas déconnecter la personne
        raise HTTPException(status_code=400, detail=f"Mot de passe actuel incorrect{login_guard.left_label(left)}")
    login_guard.clear(db, "connexion", email, ip)


@router.post("/", response_model=UserWithToken)
def register(data: UserCreate, db: Session = Depends(get_db)):
    _check_new_password(data.password)
    if db.query(User).filter(func.lower(User.email) == data.email.strip().lower()).first():
        raise HTTPException(status_code=400, detail=f"Un compte avec l'email « {data.email} » existe déjà")
    user = User(
        nom=data.nom,
        email=data.email.strip().lower(),
        password_hash=_hash(data.password),
        calories_cible=data.calories_cible,
        proteines_cible=data.proteines_cible,
        glucides_cible=data.glucides_cible,
        lipides_cible=data.lipides_cible,
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"Un compte avec l'email « {data.email} » existe déjà")
    db.refresh(user)
    return _with_token(user)


@router.post("/login", response_model=UserWithToken)
def login(data: UserLogin, request: Request, db: Session = Depends(get_db)):
    email, ip = login_guard.clean_email(data.email), login_guard.client_ip(request)
    left = login_guard.attempt(db, "connexion", email, ip)
    user = _find_user(db, email)
    if not _verify(data.password, user.password_hash if user else _NO_ACCOUNT_HASH) or not user:
        raise HTTPException(status_code=401, detail=f"Email ou mot de passe incorrect{login_guard.left_label(left)}")
    login_guard.clear(db, "connexion", email, ip)
    return _with_token(user)


# --- Mot de passe oublié : code reçu par mail ---

CODE_TTL = timedelta(minutes=15)
CODE_TRIES = 5


def _code_hash(user_id: int, code: str) -> str:
    """Haché avec le secret du serveur : un code à 6 chiffres se retrouverait vite à partir d'un simple hachage."""
    return hmac.new(os.environ["JWT_SECRET"].encode(), f"code:{user_id}:{code}".encode(), hashlib.sha256).hexdigest()


@router.get("/auth_config")
def auth_config():
    """Ce que l'écran de connexion peut proposer."""
    return {"code_par_mail": mailer.enabled()}


@router.post("/password/code")
def send_password_code(data: PasswordCodeRequest, request: Request, background: BackgroundTasks, db: Session = Depends(get_db)):
    """Envoie un code pour choisir un nouveau mot de passe. Même réponse que le compte existe ou non."""
    if not mailer.enabled():
        raise HTTPException(status_code=503, detail="L'envoi de mails n'est pas configuré")
    email = login_guard.clean_email(data.email)
    login_guard.attempt(db, "code", email, login_guard.client_ip(request))
    user = _find_user(db, email)
    if user:
        code = f"{secrets.randbelow(10 ** 6):06d}"
        # Un nouveau code remplace le précédent
        db.merge(PasswordCode(user_id=user.id, code_hash=_code_hash(user.id, code), expire_le=datetime.utcnow() + CODE_TTL, essais=0))
        try:
            db.commit()
        except IntegrityError:   # deux demandes en même temps : la première suffit
            db.rollback()
        else:
            # Après la réponse : son délai ne dit pas si le compte existe
            background.add_task(
                mailer.send, user.email, f"{code} : ton code Frigood",
                f"Ton code Frigood : {code}\n\nIl permet de choisir un nouveau mot de passe, pendant 15 minutes.\n"
                "Si tu n'as rien demandé, ignore ce mail : ton mot de passe ne change pas.")
    return {"message": "Si un compte existe avec cet email, un code vient d'être envoyé"}


@router.post("/password/reset", response_model=UserWithToken)
def reset_password(data: PasswordReset, request: Request, db: Session = Depends(get_db)):
    """Nouveau mot de passe avec le code reçu. Déconnecte tous les autres appareils."""
    _check_new_password(data.new_password)
    email = login_guard.clean_email(data.email)
    login_guard.attempt(db, "reset", email, login_guard.client_ip(request))
    wrong = HTTPException(status_code=400, detail="Code incorrect ou expiré : vérifie-le, ou demandes-en un nouveau")
    user = _find_user(db, email)
    if not user:
        raise wrong
    # Essai compté avant la vérification, en une seule opération
    counted = (db.query(PasswordCode)
               .filter(PasswordCode.user_id == user.id, PasswordCode.essais < CODE_TRIES, PasswordCode.expire_le > datetime.utcnow())
               .update({PasswordCode.essais: PasswordCode.essais + 1}, synchronize_session=False))
    db.commit()
    code = db.get(PasswordCode, user.id) if counted else None
    if not code or not hmac.compare_digest(code.code_hash, _code_hash(user.id, "".join(data.code.split()))):
        raise wrong
    db.delete(code)
    user.password_hash = _hash(data.new_password)
    _end_sessions(db, user)
    db.commit()
    for action in ("connexion", "reset"):
        login_guard.clear(db, action, email, everywhere=True)
    db.refresh(user)
    return _with_token(user)


@router.get("/", response_model=list[UserRead], dependencies=[Depends(require_service)])
def list_users(db: Session = Depends(get_db)):
    return db.query(User).order_by(User.nom).all()


@router.get("/me", response_model=UserRead)
def get_me(principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    if principal.user_id is None:
        raise HTTPException(status_code=400, detail="Aucun utilisateur associé à cette authentification")
    return _get_user(db, principal.user_id)


@router.get("/{id}", response_model=UserRead)
def get_user(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    check_user_access(principal, id)
    return _get_user(db, id)


@router.put("/{id}", response_model=UserRead)
def update_user(id: int, data: UserUpdate, principal: Principal = Depends(get_principal),
                db: Session = Depends(get_db)):
    check_user_access(principal, id)
    user = _get_user(db, id)
    clearable = {"proteines_g_kg", "date_naissance", "profil_coaching", "plan_objectifs"}
    for key, value in data.model_dump(exclude_none=True, exclude=clearable | {"materiel", "nutriments_suivis"}).items():
        setattr(user, key, value)
    # Champs qu'on peut effacer : envoyés explicitement, même à null (g/kg à null = objectif fixe)
    if "plan_objectifs" in data.model_fields_set and data.plan_objectifs != user.plan_objectifs:
        user.plan_ecrit_le = plan_written_on(user.plan_objectifs, data.plan_objectifs, user.plan_ecrit_le, now_local().date())
    for key in clearable & data.model_fields_set:
        setattr(user, key, getattr(data, key))
    if data.nutriments_suivis is not None:
        known = {n.id for n in db.query(Nutriment.id)}
        if any(n.nutriment_id not in known for n in data.nutriments_suivis):
            raise HTTPException(status_code=400, detail="Nutriment inconnu")
        user.nutriments_suivis_json = json.dumps([n.model_dump() for n in data.nutriments_suivis]) if data.nutriments_suivis else None
    if "materiel" in data.model_fields_set:
        user.materiel_sport = json.dumps(data.materiel) if data.materiel is not None else None
    db.commit()
    apply_protein_target(db, user)
    db.refresh(user)
    return user


@router.delete("/{id}", dependencies=[Depends(require_service)])
def delete_user(id: int, db: Session = Depends(get_db)):
    db.delete(_get_user(db, id))
    db.commit()
    return {"message": "Compte supprimé"}


@router.post("/{id}/change_password", response_model=UserWithToken)
def change_password(id: int, data: ChangePassword, request: Request, principal: Principal = Depends(get_principal),
                    db: Session = Depends(get_db)):
    """Change le mot de passe et déconnecte les autres appareils ; celui-ci reçoit une nouvelle connexion."""
    check_user_access(principal, id)
    user = _get_user(db, id)
    _check_new_password(data.new_password)
    check_current_password(db, user, data.old_password, request)
    user.password_hash = _hash(data.new_password)
    _end_sessions(db, user)
    db.commit()
    db.refresh(user)
    return _with_token(user)


@router.post("/{id}/logout_others", response_model=UserWithToken)
def logout_others(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Déconnecte tous les autres appareils (téléphone perdu, ordinateur prêté…)."""
    check_user_access(principal, id)
    user = _get_user(db, id)
    _end_sessions(db, user)
    db.commit()
    db.refresh(user)
    return _with_token(user)
