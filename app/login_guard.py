"""Limite d'essais (mot de passe, demandes de code, codes) gardée en base : elle survit à un redémarrage.

Deux limites : par personne et par adresse (celle qu'on rencontre en se trompant), et une plus large par personne toutes
adresses confondues, qui arrête quelqu'un qui changerait d'adresse à chaque essai.
Un email sans compte est compté pareil : la réponse ne dit jamais si un compte existe."""
from dataclasses import dataclass
from datetime import datetime, timedelta

from fastapi import HTTPException, Request
from sqlalchemy.orm import Session

from app.models import AuthAttempt

KEEP = timedelta(days=1)


@dataclass(frozen=True)
class Limit:
    par_adresse: int
    par_compte: int
    fenetre: timedelta


LIMITS = {
    "connexion": Limit(5, 20, timedelta(minutes=15)),   # mot de passe : connexion et changement
    "reset": Limit(10, 20, timedelta(minutes=15)),      # code tapé (chaque code n'accepte lui-même que 5 essais)
    "code": Limit(5, 5, timedelta(hours=1)),            # mails demandés
}


def client_ip(request: Request) -> str | None:
    """Adresse de la personne : Railway la donne dans X-Real-IP (qu'il réécrit toujours lui-même)."""
    return (request.headers.get("x-real-ip") or (request.client.host if request.client else "") or "")[:64] or None


def clean_email(email: str) -> str:
    return email.strip().lower()[:255]


def _wait_label(seconds: float) -> str:
    minutes = max(1, round(seconds / 60 + 0.49))
    return f"{minutes} minute{'s' if minutes > 1 else ''}"


def attempt(db: Session, action: str, email: str, ip: str | None) -> int:
    """Compte un essai AVANT de le vérifier (des essais lancés en même temps ne passent pas entre les mailles).
    Refuse au-delà de la limite. Renvoie le nombre d'essais restants avant la pause."""
    limit, now = LIMITS[action], datetime.utcnow()
    db.query(AuthAttempt).filter(AuthAttempt.created_at < now - KEEP).delete(synchronize_session=False)
    row = AuthAttempt(action=action, email=email, ip=ip, created_at=now)
    db.add(row)
    db.commit()
    before = (db.query(AuthAttempt.created_at, AuthAttempt.ip)
              .filter(AuthAttempt.action == action, AuthAttempt.email == email, AuthAttempt.id < row.id,
                      AuthAttempt.created_at >= now - limit.fenetre)
              .order_by(AuthAttempt.id.desc()).all())
    here = [r.created_at for r in before if r.ip == ip]
    for times, maximum in ((here, limit.par_adresse), ([r.created_at for r in before], limit.par_compte)):
        if len(times) >= maximum:
            db.delete(row)   # un essai refusé ne prolonge pas la pause
            db.commit()
            wait = (times[maximum - 1] + limit.fenetre - now).total_seconds()
            raise HTTPException(status_code=429, detail=f"Trop d'essais : réessaie dans {_wait_label(wait)}")
    return min(limit.par_adresse - len(here), limit.par_compte - len(before)) - 1


def clear(db: Session, action: str, email: str, ip: str | None = None, everywhere: bool = False):
    """Réussi : les erreurs précédentes sont oubliées (celles de cette adresse, ou toutes)."""
    q = db.query(AuthAttempt).filter(AuthAttempt.action == action, AuthAttempt.email == email)
    if not everywhere:
        q = q.filter(AuthAttempt.ip == ip)
    q.delete(synchronize_session=False)
    db.commit()


def left_label(left: int) -> str:
    """Prévient quand la pause approche."""
    if left <= 0:
        return ". Trop d'erreurs : attends quelques minutes avant de réessayer"
    return f" (encore {left} essai{'s' if left > 1 else ''} avant une pause)" if left <= 2 else ""
