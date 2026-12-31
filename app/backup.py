"""Sauvegarde complète et remise en place, depuis la page d'administration.

Une sauvegarde = un seul fichier chiffré : la base entière (pg_dump) et les réglages du serveur (variables Railway).
Le chiffrement est celui d'openssl : le fichier s'ouvre aussi sans l'appli (commande dans SAUVEGARDE.md).
La remise en place n'est acceptée que sur un site neuf : elle ne peut pas écraser des données par erreur."""
import glob
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic.util import CommandError
from cryptography.hazmat.primitives import hashes, padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.database import Base, engine

log = logging.getLogger("frigood.backup")

ROOT = Path(__file__).resolve().parent.parent
FORMAT = 1
PASSWORD_MIN = 12
MAX_UPLOAD = 500 * 1024 * 1024

# Réglages à retrouver sur un nouveau serveur. DATABASE_URL n'en fait pas partie : la nouvelle base a la sienne.
SETTINGS = (
    "JWT_SECRET", "API_KEY", "ADMIN_EMAILS", "CORS_ORIGINS", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT",
    "BREVO_API_KEY", "MAIL_FROM", "ANTHROPIC_API_KEY", "TZ_APP", "REMINDERS", "REMINDERS_INTERVAL",
)
# Tables remplies dès la première connexion : elles ne veulent pas dire que le site sert déjà
NOT_CONTENT = {"users", "auth_attempts", "password_codes", "push_subscriptions"}

README = """Sauvegarde Frigood

base.dump     : toute la base PostgreSQL (se remet avec pg_restore, ou par la page Administration > Données d'un site neuf)
reglages.env  : les réglages du serveur (variables Railway). Fichier SECRET : ne l'envoie à personne.
infos.json    : date, version et nombre de lignes par table

La marche à suivre est dans SAUVEGARDE.md, avec le code du site.
"""

# Une seule sauvegarde ou remise en place à la fois
_busy = threading.Lock()


class BackupError(Exception):
    """Message destiné à la personne."""


# --- Chiffrement (format « openssl enc -aes-256-cbc -pbkdf2 ») ---

MAGIC = b"Salted__"
ITERATIONS = 600_000
CHUNK = 1024 * 1024


def _cipher(password: str, salt: bytes) -> Cipher:
    raw = PBKDF2HMAC(algorithm=hashes.SHA256(), length=48, salt=salt, iterations=ITERATIONS).derive(password.encode())
    return Cipher(algorithms.AES(raw[:32]), modes.CBC(raw[32:]))


def _chunks(f):
    while block := f.read(CHUNK):
        yield block


def encrypt(source: Path, target: Path, password: str):
    salt = os.urandom(8)
    enc, pad = _cipher(password, salt).encryptor(), padding.PKCS7(128).padder()
    with source.open("rb") as src, target.open("wb") as out:
        out.write(MAGIC + salt)
        for block in _chunks(src):
            out.write(enc.update(pad.update(block)))
        out.write(enc.update(pad.finalize()) + enc.finalize())


def decrypt(source, target: Path, password: str):
    if source.read(8) != MAGIC:
        raise BackupError("Ce fichier n'est pas une sauvegarde Frigood")
    dec, pad = _cipher(password, source.read(8)).decryptor(), padding.PKCS7(128).unpadder()
    try:
        with target.open("wb") as out:
            for block in _chunks(source):
                out.write(pad.update(dec.update(block)))
            out.write(pad.update(dec.finalize()) + pad.finalize())
    except ValueError:
        raise BackupError(WRONG_PASSWORD)


WRONG_PASSWORD = "Mot de passe du fichier incorrect, ou fichier abîmé"


# --- Outils PostgreSQL ---

def _tool(name: str) -> str:
    """Le plus récent installé (image Docker : /usr/lib/postgresql/<version>/bin), sinon celui du PATH."""
    found = sorted(glob.glob(f"/usr/lib/postgresql/*/bin/{name}"), key=lambda p: int(re.search(r"/(\d+)/bin", p)[1]))
    path = found[-1] if found else shutil.which(name)
    if not path:
        raise BackupError(f"L'outil PostgreSQL « {name} » n'est pas installé sur ce serveur")
    return path


def _run(name: str, *args: str):
    """Lance un outil sur la base. L'adresse passe par l'environnement : le mot de passe n'apparaît pas dans la commande."""
    url = engine.url
    env = {**os.environ, "PGHOST": url.host or "localhost", "PGPORT": str(url.port or 5432), "PGDATABASE": url.database or "",
           "PGUSER": url.username or "", "PGPASSWORD": url.password or "", "PGCLIENTENCODING": "UTF8", "LC_ALL": "C"}
    if isinstance(url.query.get("sslmode"), str):
        env["PGSSLMODE"] = url.query["sslmode"]
    res = subprocess.run([_tool(name), *args], env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode:
        # Première ligne seulement : la suite peut citer des données
        first = next((line for line in res.stderr.splitlines() if "error" in line.lower()), "").strip()
        log.error("%s a échoué (%s) : %s", name, res.returncode, first[:300])
        if "version mismatch" in res.stderr:
            raise BackupError("La base est plus récente que les outils du serveur : redéploie l'API, puis réessaie")
        raise BackupError(f"PostgreSQL a refusé l'opération ({name})")


def _counts(conn) -> dict[str, int]:
    tables = conn.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")).scalars().all()
    return {t: conn.execute(text(f'SELECT count(*) FROM public."{t}"')).scalar_one() for t in tables}


def _settings_text() -> str:
    """Au format accepté par l'éditeur « RAW » de Railway."""
    lines = []
    for key in SETTINGS:
        if value := os.getenv(key):
            escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
            lines.append(f'{key}="{escaped}"')
    return "\n".join(lines) + "\n"


# --- Sauvegarder ---

def create(password: str, target: Path):
    """Écrit la sauvegarde chiffrée dans `target`."""
    if not _busy.acquire(blocking=False):
        raise BackupError("Une sauvegarde est déjà en cours : attends qu'elle finisse")
    try:
        with tempfile.TemporaryDirectory(prefix="frigood_") as tmp:
            dump, archive = Path(tmp, "base.dump"), Path(tmp, "sauvegarde.zip")
            with engine.connect().execution_options(isolation_level="REPEATABLE READ") as conn:
                # Même instant pour le comptage et pour la copie, même si quelqu'un utilise le site pendant ce temps
                snapshot = conn.execute(text("SELECT pg_export_snapshot()")).scalar_one()
                infos = {
                    "format": FORMAT,
                    "date": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                    "version_base": conn.execute(text("SELECT version_num FROM public.alembic_version")).scalar_one(),
                    "postgresql": conn.execute(text("SHOW server_version")).scalar_one(),
                    "lignes": _counts(conn),
                }
                _run("pg_dump", "-Fc", "-n", "public", "--no-owner", "--no-privileges", f"--snapshot={snapshot}", "-f", str(dump))
            with dump.open("rb") as f:
                infos["sha256"] = hashlib.file_digest(f, "sha256").hexdigest()
            with zipfile.ZipFile(archive, "w", zipfile.ZIP_STORED) as z:   # base.dump est déjà compressé
                z.write(dump, "base.dump")
                z.writestr("reglages.env", _settings_text())
                z.writestr("infos.json", json.dumps(infos, indent=2))
                z.writestr("LISEZMOI.txt", README)
            encrypt(archive, target, password)
    finally:
        _busy.release()


# --- Remettre en place ---

def existing_content(db: Session) -> list[str]:
    """Tables déjà remplies : vide = site neuf (au plus le compte qui vient d'être créé)."""
    found = [t.name for t in Base.metadata.sorted_tables
             if t.name not in NOT_CONTENT and db.execute(text(f'SELECT EXISTS (SELECT 1 FROM "{t.name}")')).scalar_one()]
    if db.execute(text("SELECT count(*) FROM users")).scalar_one() > 1:
        found.append("users")
    return found


def _open(upload, password: str, tmp: Path) -> tuple[dict, str, Path]:
    """Déchiffre et vérifie le fichier avant de toucher à la base."""
    archive = tmp / "sauvegarde.zip"
    decrypt(upload, archive, password)
    try:
        with zipfile.ZipFile(archive) as z:
            infos = json.loads(z.read("infos.json"))
            settings = z.read("reglages.env").decode()
            dump = Path(z.extract("base.dump", tmp))
    except (zipfile.BadZipFile, KeyError, ValueError):
        raise BackupError(WRONG_PASSWORD)
    if infos.get("format") != FORMAT:
        raise BackupError("Cette sauvegarde vient d'une autre version du site : déploie la dernière version du code, puis réessaie")
    with dump.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != infos["sha256"]:
            raise BackupError("Fichier abîmé : essaie une autre sauvegarde")
    try:
        ScriptDirectory.from_config(_alembic_config()).get_revision(infos["version_base"])
    except CommandError:
        raise BackupError("Cette sauvegarde est plus récente que ce site : déploie la dernière version du code, puis réessaie")
    return infos, settings, dump


def _alembic_config() -> Config:
    config = Config()
    config.set_main_option("script_location", str(ROOT / "alembic"))
    return config


def restore(upload, password: str) -> dict:
    """Remplace la base d'un site neuf par la sauvegarde. En cas d'échec, le site reste comme avant."""
    if not _busy.acquire(blocking=False):
        raise BackupError("Une sauvegarde est déjà en cours : attends qu'elle finisse")
    try:
        with tempfile.TemporaryDirectory(prefix="frigood_") as tmp:
            infos, settings, dump = _open(upload, password, Path(tmp))
            sql, swap = Path(tmp, "base.sql"), Path(tmp, "echange.sql")
            # « -n public » : le contenu du schéma, sans l'ordre de le créer (fait juste après)
            _run("pg_restore", "-n", "public", "--no-owner", "--no-privileges", "-f", str(sql), str(dump))
            # Les tables actuelles sont mises de côté, pas supprimées. Tout passe, ou rien ne change
            aside = f"avant_restauration_{datetime.now(timezone.utc):%Y%m%d%H%M%S}"
            swap.write_text(f"SET lock_timeout = '20s';\nALTER SCHEMA public RENAME TO {aside};\nCREATE SCHEMA public;\n", encoding="utf-8")
            _run("psql", "-X", "-q", "-1", "-v", "ON_ERROR_STOP=1", "-o", os.devnull, "-f", str(swap), "-f", str(sql))
            try:
                with engine.connect() as conn:
                    if _counts(conn) != infos["lignes"]:
                        raise BackupError("Le contenu remis en place ne correspond pas à la sauvegarde")
                _migrate()
            except Exception:
                _put_back(aside)
                raise
            engine.dispose()
            log.info("Sauvegarde du %s remise en place", infos["date"])
            return {"date": infos["date"], "lignes": infos["lignes"], "reglages": settings}
    finally:
        _busy.release()


def _migrate():
    """Une sauvegarde plus ancienne que le code est mise à niveau, comme au démarrage du serveur."""
    res = subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=ROOT, capture_output=True, text=True,
                         encoding="utf-8", errors="replace")
    if res.returncode:
        log.error("Mise à niveau impossible : %s", (res.stderr.strip().splitlines() or [""])[-1][:300])
        raise BackupError("La sauvegarde n'a pas pu être mise à niveau pour cette version du site")


def _put_back(aside: str):
    """Retire la copie qui vient d'être chargée et rend sa place à la base d'avant."""
    with engine.begin() as conn:
        conn.execute(text("SET LOCAL lock_timeout = '20s'"))
        conn.execute(text("DROP SCHEMA public CASCADE"))
        conn.execute(text(f"ALTER SCHEMA {aside} RENAME TO public"))
    engine.dispose()
