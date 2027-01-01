import json
import logging
import threading
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import case, extract, func
from sqlalchemy.orm import Session
from datetime import date as date_type, datetime, timedelta
from app.database import get_db
from app.models import Activity, ActivityTrack, ActivityType, GarminIgnoredActivity, User, DailyStat
from app.schemas import (
    ActivityCreate, ActivityCuts, ActivityFeed, ActivityFeedItem, ActivityRead, DailyStatRead, GarminAutoSettings, GarminCredentials, GarminTokens, TrackBatch, UserRead,
)
from app.auth import Principal, get_principal, check_user_access
from app import garmin_auto, garmin_crop, garmin_laps, garmin_track, same_route, sport_records, track_resume
from app.push_service import now_local
from app.garmin_body import recompute_body_fitness
from app.garmin_service import (
    MAX_HISTORY_DAYS, GarminSessionExpired, GarminUnavailable, activity_details, import_all_activities, login_with_tokens, recompute_days, run_sync, save_tokens,
    unavailable_http,
)

router = APIRouter(tags=["activities"], dependencies=[Depends(get_principal)])
log = logging.getLogger("frigood.garmin_open")

OPEN_SYNC_AFTER = timedelta(hours=2)      # à l'ouverture : synchro si la dernière date de plus de 2 h
OPEN_RETRY_AFTER = timedelta(minutes=30)  # et pas plus d'un essai toutes les 30 min (échec, plusieurs appareils…)
_open_lock = threading.Lock()
_open_running: set[int] = set()


@router.post("/users/{user_id}/activities/", response_model=ActivityRead)
def add_activity(user_id: int, data: ActivityCreate, principal: Principal = Depends(get_principal),
                 db: Session = Depends(get_db)):
    check_user_access(principal, user_id)
    if not db.get(User, user_id):
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    activity = Activity(user_id=user_id, **data.model_dump())
    db.add(activity)
    db.commit()
    db.refresh(activity)
    return activity


@router.get("/users/{user_id}/activities/", response_model=list[ActivityRead])
def list_activities(
    user_id: int,
    date: date_type | None = Query(default=None),
    date_from: date_type | None = Query(default=None),
    date_to: date_type | None = Query(default=None),
    principal: Principal = Depends(get_principal),
    db: Session = Depends(get_db),
):
    check_user_access(principal, user_id)
    query = db.query(Activity).filter(Activity.user_id == user_id)
    if date:
        query = query.filter(Activity.date == date)
    if date_from:
        query = query.filter(Activity.date >= date_from)
    if date_to:
        query = query.filter(Activity.date <= date_to)
    return query.order_by(Activity.date.desc(), Activity.id.desc()).all()


@router.delete("/activities/{id}")
def delete_activity(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    activity = db.get(Activity, id)
    if not activity:
        raise HTTPException(status_code=404, detail="Activité introuvable")
    check_user_access(principal, activity.user_id)
    if activity.garmin_activity_id:
        # Sinon la prochaine synchro la réimporterait
        known = db.query(GarminIgnoredActivity).filter_by(
            user_id=activity.user_id, garmin_activity_id=activity.garmin_activity_id).first()
        if not known:
            db.add(GarminIgnoredActivity(user_id=activity.user_id, garmin_activity_id=activity.garmin_activity_id))
    db.delete(activity)
    db.commit()
    return {"message": "Activité supprimée"}


@router.get("/activities/{id}/details")
def activity_detail(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Détails lus dans le JSON Garmin déjà enregistré : aucun appel à Garmin."""
    activity = db.get(Activity, id)
    if not activity:
        raise HTTPException(status_code=404, detail="Activité introuvable")
    check_user_access(principal, activity.user_id)
    if not activity.raw_data:
        return {"disponible": False}
    try:
        raw = json.loads(activity.raw_data)
    except ValueError:
        return {"disponible": False}
    return {"disponible": True, **activity_details(raw)}


def _own_activity(db: Session, id: int, principal: Principal) -> Activity:
    activity = db.get(Activity, id)
    if not activity:
        raise HTTPException(status_code=404, detail="Activité introuvable")
    check_user_access(principal, activity.user_id)
    return activity


@router.get("/activities/{id}/laps")
def activity_laps(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Tours déjà enregistrés (aucun appel à Garmin) ; sinon, s'ils peuvent être récupérés."""
    activity = _own_activity(db, id, principal)
    if activity.laps_data:
        return garmin_laps.laps_response(db, activity)
    return {"statut": "a_recuperer" if garmin_laps.can_fetch(activity) else "indisponible", "tours": []}


@router.post("/activities/{id}/laps")
def fetch_activity_laps(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Un appel à Garmin (session enregistrée, jamais le mot de passe), puis les tours restent en base."""
    activity = _own_activity(db, id, principal)
    if activity.laps_data:
        return garmin_laps.laps_response(db, activity)
    if not garmin_laps.can_fetch(activity):
        raise HTTPException(status_code=400, detail="Pas de tours pour cette activité")
    user = activity.user
    api = _open_garmin(user, db)
    try:
        garmin_laps.store_laps(db, activity, api)
    except Exception as e:
        raise _garmin_failure(e, db, "les tours")
    save_tokens(user, api, db)
    return garmin_laps.laps_response(db, activity)


def _open_garmin(user: User, db: Session):
    """Session Garmin enregistrée, pour un appel demandé par la personne."""
    if not user.garmin_tokens:
        raise HTTPException(status_code=400, detail="Connecte d'abord Garmin dans le Profil")
    if garmin_auto.blocked_now():
        raise HTTPException(status_code=429, detail="GARMIN_BLOQUE")
    garmin_laps.space_calls(user.id)
    try:
        return login_with_tokens(user, db)
    except GarminSessionExpired:
        raise HTTPException(status_code=401, detail="SESSION_GARMIN_EXPIREE")
    except GarminUnavailable as e:
        raise unavailable_http(e)


def _garmin_failure(e: Exception, db: Session, what: str) -> HTTPException:
    db.rollback()
    if garmin_auto.is_blocked_error(str(e)):
        garmin_auto.block()
        return HTTPException(status_code=429, detail="GARMIN_BLOQUE")
    return HTTPException(status_code=502, detail=f"Garmin n'a pas renvoyé {what} : {str(e)[:200]}")


# --- Onglet Activité ---

@router.get("/activities/{id}", response_model=ActivityRead)
def get_activity(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    return _own_activity(db, id, principal)


@router.get("/activities/{id}/track")
def activity_track(id: int, entier: bool = False, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Tracé et courbes déjà enregistrés (aucun appel à Garmin) ; sinon, s'ils peuvent être récupérés. `entier` : avec les portions retirées."""
    activity = _own_activity(db, id, principal)
    if track := db.get(ActivityTrack, id):
        return garmin_track.track_response(activity, track, whole=entier)
    return {"statut": "a_recuperer" if garmin_track.can_fetch(activity) and activity.user.garmin_tokens else "indisponible"}


@router.post("/activities/{id}/track")
def fetch_activity_track(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Un appel à Garmin (session enregistrée, jamais le mot de passe), puis le tracé reste en base."""
    activity = _own_activity(db, id, principal)
    if not (track := db.get(ActivityTrack, id)):
        if not garmin_track.can_fetch(activity):
            raise HTTPException(status_code=400, detail="Pas de tracé pour cette activité")
        user = activity.user
        api = _open_garmin(user, db)
        try:
            track = garmin_track.store_track(db, activity, api)
        except Exception as e:
            raise _garmin_failure(e, db, "le tracé")
        save_tokens(user, api, db)
    return garmin_track.track_response(activity, track)


@router.put("/activities/{id}/coupes")
def cut_activity(id: int, data: ActivityCuts, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Retire des portions de l'activité (ou les remet) : ses chiffres sont recalculés partout. Rien ne change dans Garmin."""
    activity = _own_activity(db, id, principal)
    if not (track := db.get(ActivityTrack, id)):
        raise HTTPException(status_code=400, detail="Ouvre d'abord le parcours de cette activité")
    try:
        garmin_crop.apply_cuts(db, activity, track, data.coupes)
    except garmin_crop.CropError as e:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    return garmin_track.track_response(activity, track)


@router.post("/users/{user_id}/activities/tracks")
def fetch_tracks(user_id: int, data: TrackBatch, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Tracés manquants des sorties affichées, quelques-uns à la fois pour ne pas se faire bloquer par Garmin."""
    check_user_access(principal, user_id)
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    todo = garmin_track.missing_tracks(db, user_id).filter(Activity.id.in_(data.ids)).all()
    if not todo:
        return {"recuperes": 0, "restants": 0}
    api = _open_garmin(user, db)
    done = garmin_track.fetch_tracks(api, db, user, todo[:garmin_track.BATCH_CALLS])
    save_tokens(user, api, db)
    if not done and garmin_auto.blocked_now():
        raise HTTPException(status_code=429, detail="GARMIN_BLOQUE")
    return {"recuperes": done, "restants": len(todo) - done}


def _sport_filter(db: Session, user_id: int, sports: str | None) -> list:
    """`sports` : « endurance », des numéros de types séparés par des virgules, ou rien pour tout voir."""
    if not sports:
        return []
    if sports == "endurance":
        kinds = db.query(ActivityType).filter(ActivityType.id.in_(db.query(Activity.activity_type_id).filter(Activity.user_id == user_id))).all()
        ids = [k.id for k in kinds if sport_records.is_endurance(k)]
        return [Activity.activity_type_id.in_(ids)] if ids else []   # que du renforcement, par exemple : tout
    try:
        return [Activity.activity_type_id.in_([int(i) for i in sports.split(",")])]
    except ValueError:
        raise HTTPException(status_code=400, detail="Sports inconnus")


@router.get("/users/{user_id}/activities/feed", response_model=ActivityFeed)
def activity_feed(
    user_id: int,
    sports: str | None = Query(default=None, max_length=500),
    annee: int | None = Query(default=None),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1, le=50),
    principal: Principal = Depends(get_principal),
    db: Session = Depends(get_db),
):
    """Activités par pages, avec l'aperçu du tracé quand il est déjà en base (aucun appel à Garmin)."""
    check_user_access(principal, user_id)
    query = db.query(Activity).filter(Activity.user_id == user_id, *_sport_filter(db, user_id, sports))
    if annee:
        query = query.filter(extract("year", Activity.date) == annee)
    # Le même jour : l'activité la plus tardive d'abord (les numéros Garmin augmentent avec le temps)
    page = (query.order_by(Activity.date.desc(), Activity.garmin_activity_id.desc().nullslast(), Activity.id.desc())
            .offset(offset).limit(limit).all())
    previews = dict(db.query(ActivityTrack.activity_id, ActivityTrack.apercu).filter(ActivityTrack.activity_id.in_([a.id for a in page])).all())
    items = []
    for a in page:
        try:
            d = activity_details(json.loads(a.raw_data)) if a.raw_data else {}
        except ValueError:
            d = {}
        items.append(ActivityFeedItem.model_validate(a).model_copy(update={
            "heure": (d.get("debut") or "")[11:16] or None, "lieu": d.get("lieu"),
            "duree_s": int(d.get("duree_mouvement_s") or d.get("duree_s") or (a.duree_min or 0) * 60) or None,
            "allure_s_km": d.get("allure_s_km"), "allure_s_100m": d.get("allure_s_100m"), "vitesse_moy_kmh": d.get("vitesse_moy_kmh"),
            # Récupéré mais sans position (tapis…) : plus rien à demander à Garmin
            "trace_gps": bool(previews[a.id]) if a.id in previews else a.trace_gps,
            "apercu": json.loads(previews[a.id]) if previews.get(a.id) else None,
        }))
    return ActivityFeed(total=query.count(), activites=items)


@router.get("/users/{user_id}/activities/totals")
def activity_totals(
    user_id: int,
    sports: str | None = Query(default=None, max_length=500),
    annee: int | None = Query(default=None),
    semaines: int = Query(default=12, ge=1, le=53),
    principal: Principal = Depends(get_principal),
    db: Session = Depends(get_db),
):
    """Totaux par semaine (la dernière est celle en cours), total de l'année (`annee`, sinon celle en cours), sports pratiqués et années.

    Sans `sports` : tous comptent en temps et en nombre, mais seulement l'endurance en distance et en dénivelé."""
    check_user_access(principal, user_id)
    today = now_local().date()
    monday = today - timedelta(days=today.weekday())
    first = monday - timedelta(weeks=semaines - 1)
    # Tous les sports ensemble : les remontées mécaniques fausseraient la distance et le dénivelé. Choisis à la main, ils comptent
    endurance = [] if sports else _sport_filter(db, user_id, "endurance")
    far = lambda column: func.coalesce(func.sum(case((endurance[0], column)) if endurance else column), 0)
    sums = (func.count(Activity.id), far(Activity.distance_km), func.coalesce(func.sum(Activity.duree_min), 0), far(Activity.denivele_pos_m))

    def total(row) -> dict:
        n, km, minutes, climb = row or (0, 0, 0, 0)
        return {"nombre": n, "distance_km": round(km, 1), "duree_min": int(minutes), "denivele_m": round(climb)}

    mine = [Activity.user_id == user_id, *_sport_filter(db, user_id, sports)]
    by_day = {d: row for d, *row in db.query(Activity.date, *sums).filter(*mine, Activity.date >= first, Activity.date <= today).group_by(Activity.date)}
    weeks = []
    for w in range(semaines):
        start = first + timedelta(weeks=w)
        days = [by_day[d] for d in (start + timedelta(days=i) for i in range(7)) if d in by_day]
        weeks.append({"debut": start, **total([sum(c) for c in zip(*days)] if days else None)})
    of_year = extract("year", Activity.date)
    year = db.query(*sums).filter(*mine, of_year == (annee or today.year), Activity.date <= today).one()
    years = db.query(of_year, func.count(Activity.id)).filter(*mine).group_by(of_year).order_by(of_year.desc())
    # Tous ses sports, choisis ou non : c'est la liste où choisir
    everything = [Activity.user_id == user_id, *([of_year == annee] if annee else [])]
    types = (db.query(ActivityType, func.count(Activity.id)).join(Activity, Activity.activity_type_id == ActivityType.id)
             .filter(*everything).group_by(ActivityType.id).order_by(func.count(Activity.id).desc(), ActivityType.nom))
    return {"semaines": weeks, "annee": {"annee": annee or today.year, **total(year)}, "types": [{"id": t.id, "nom": t.nom, "nombre": c, "endurance": sport_records.is_endurance(t)} for t, c in types],
            "a_endurance": any(sport_records.is_endurance(t) for t in db.query(ActivityType).filter(ActivityType.id.in_(db.query(Activity.activity_type_id).filter(Activity.user_id == user_id)))),
            "total": db.query(func.count(Activity.id)).filter(*everything).scalar(),
            "annees": [{"annee": int(y), "nombre": c} for y, c in years]}


@router.get("/users/{user_id}/activities/records")
def activity_records(user_id: int, sport: str | None = Query(default=None), principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Records d'un sport (le plus pratiqué, par défaut) et progression, lus dans ce qui est déjà en base."""
    check_user_access(principal, user_id)
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    waiting = track_resume.fill_missing(db, user_id)
    rows = sport_records.load(db, user_id)
    counts = {s: sum(r["sport"] == s for r in rows) for s in sport_records.SPORTS}
    sports = [{"cle": s, "nom": sport_records.SPORTS[s], "nombre": n} for s, n in sorted(counts.items(), key=lambda c: -c[1]) if n]
    if not sports:
        return {"sports": [], "sport": None, "records": [], "a_verifier": [], "progression": None, "tenues": None, "en_attente": 0, "sans_parcours": {"nombre": 0, "ids": []}}
    chosen = sport if counts.get(sport or "") else sports[0]["cle"]
    found, aside = sport_records.records(db, user_id, rows, chosen)
    return {
        "sports": sports, "sport": chosen, "records": found, "a_verifier": aside,
        "progression": sport_records.progress(db, user, rows) if chosen == "course" else None,
        "tenues": sport_records.holds(db, user_id, rows, chosen, now_local().date()),
        "en_attente": waiting,
        # Les allures tenues, et les meilleurs temps à vélo, ne se lisent que dans les parcours récupérés
        "sans_parcours": garmin_track.missing_summary(db, user_id, Activity.id.in_([r["id"] for r in rows if r["sport"] == chosen]))
        if chosen in sport_records.HOLD_LIMITS else {"nombre": 0, "ids": []},
    }


@router.get("/activities/{id}/reperes")
def activity_marks(id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Place de cette activité dans les records, et autres passages sur le même parcours."""
    activity = _own_activity(db, id, principal)
    waiting = track_resume.fill_missing(db, activity.user_id)
    rows = sport_records.load(db, activity.user_id)
    sport = next((r["sport"] for r in rows if r["id"] == id), None)
    found, aside = sport_records.records(db, activity.user_id, rows, sport) if sport else ([], [])
    ignored = {r["id"] for r in aside}
    return {"records": sport_records.held_by(found, id), "passages": same_route.passages(db, [r for r in rows if r["id"] == id or r["id"] not in ignored], id),
            "en_attente": waiting}


@router.get("/activities/{id}/ecarts/{other_id}")
def activity_gaps(id: int, other_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Écart de temps avec un autre passage, tout au long du parcours."""
    mine, other = _own_activity(db, id, principal), _own_activity(db, other_id, principal)
    tracks = [db.get(ActivityTrack, a.id) for a in (mine, other)]
    result = same_route.gaps(*tracks) if all(tracks) and mine.user_id == other.user_id else None
    if not result:
        raise HTTPException(status_code=400, detail="Ces deux parcours ne se comparent pas")
    return result


@router.get("/users/{user_id}/daily_stats/", response_model=DailyStatRead | None)
def get_daily_stat(
    user_id: int,
    date: date_type = Query(...),
    principal: Principal = Depends(get_principal),
    db: Session = Depends(get_db),
):
    check_user_access(principal, user_id)
    return db.query(DailyStat).filter_by(user_id=user_id, date=date).first()


@router.get("/users/{user_id}/daily_stats/range", response_model=list[DailyStatRead])
def list_daily_stats(
    user_id: int,
    date_from: date_type = Query(...),
    date_to: date_type = Query(...),
    principal: Principal = Depends(get_principal),
    db: Session = Depends(get_db),
):
    check_user_access(principal, user_id)
    return (db.query(DailyStat)
            .filter(DailyStat.user_id == user_id, DailyStat.date >= date_from, DailyStat.date <= date_to)
            .order_by(DailyStat.date)
            .all())


@router.delete("/users/{user_id}/garmin_disconnect")
def garmin_disconnect(user_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    check_user_access(principal, user_id)
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    user.garmin_tokens = None
    db.commit()
    db.refresh(user)
    return {"message": "Garmin déconnecté"}


@router.put("/users/{user_id}/garmin_auto", response_model=UserRead)
def garmin_auto_settings(user_id: int, data: GarminAutoSettings, principal: Principal = Depends(get_principal),
                         db: Session = Depends(get_db)):
    """Active / coupe la synchro automatique à l'ouverture de l'appli pour ce compte."""
    check_user_access(principal, user_id)
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    user.garmin_auto_sync = data.enabled
    db.commit()
    db.refresh(user)
    return user


@router.post("/users/{user_id}/garmin_sync")
def garmin_sync(
    user_id: int,
    credentials: GarminCredentials,
    history_days: int | None = Query(default=None, ge=1, le=MAX_HISTORY_DAYS),
    principal: Principal = Depends(get_principal),
    db: Session = Depends(get_db),
):
    """Synchronisation normale : rattrape depuis la dernière journée complète (30 jours max).
    Avec history_days : comble tous les trous sur cette période, par lots de 30 jours (rappeler tant que remaining_days > 0)."""
    check_user_access(principal, user_id)
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")

    api = _garmin_login(user, credentials, db)
    today = datetime.now().date()

    try:
        return run_sync(api, db, user, today, history_days)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Erreur Garmin : {str(e)}")


@router.post("/users/{user_id}/garmin_activities")
def garmin_all_activities(user_id: int, start: int = Query(default=0, ge=0), principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Toutes les activités du compte Garmin, même anciennes, par lots : rappeler avec `suite` tant qu'il n'est pas vide."""
    check_user_access(principal, user_id)
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    api = _open_garmin(user, db)
    try:
        return import_all_activities(api, db, user_id, start, lambda: garmin_laps.space_calls(user_id))
    except Exception as e:
        raise _garmin_failure(e, db, "la suite des activités")
    finally:
        save_tokens(user, api, db)


@router.post("/users/{user_id}/garmin_sync_open")
def garmin_sync_on_open(user_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """À l'ouverture de l'appli : synchro si la dernière date de plus de 2 h.
    Uniquement avec la session enregistrée (jamais de mot de passe), et jamais si Garmin vient de bloquer le serveur."""
    check_user_access(principal, user_id)
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    if not user.garmin_tokens:
        return {"status": "non_connecte"}
    if not user.garmin_auto_sync:
        return {"status": "desactive"}
    now = datetime.utcnow()
    if user.garmin_last_sync_at and now - user.garmin_last_sync_at < OPEN_SYNC_AFTER:
        return {"status": "a_jour"}
    if (user.garmin_open_try_at and now - user.garmin_open_try_at < OPEN_RETRY_AFTER) or garmin_auto.blocked_now():
        return {"status": "attente"}
    with _open_lock:
        if user_id in _open_running:
            return {"status": "en_cours"}
        _open_running.add(user_id)
    try:
        user.garmin_open_try_at = now
        db.commit()
        try:
            api = login_with_tokens(user, db)
            res = run_sync(api, db, user, now_local().date(), auto=True)
        except GarminSessionExpired:
            return {"status": "session_expiree"}
        except Exception as e:
            message = str(e)[:200]
            if garmin_auto.is_blocked_error(message):
                garmin_auto.block()
            log.warning("Synchro Garmin à l'ouverture échouée (compte %s) : %s", user_id, message)
            return {"status": "erreur"}
        return {"status": "ok", "imported": res["imported"], "stats_days": res["stats_days"]}
    finally:
        with _open_lock:
            _open_running.discard(user_id)


@router.post("/users/{user_id}/garmin_tokens")
def garmin_import_tokens(user_id: int, data: GarminTokens, principal: Principal = Depends(get_principal),
                         db: Session = Depends(get_db)):
    """Session Garmin obtenue depuis un autre appareil (scripts/garmin_login.py), quand Garmin bloque Railway."""
    check_user_access(principal, user_id)
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    raw = data.tokens.strip()
    try:
        if not json.loads(raw).get("di_refresh_token"):
            raise ValueError
    except (ValueError, AttributeError):
        raise HTTPException(status_code=400, detail="Session invalide : colle tout le texte affiché par le script, accolades comprises")

    from garminconnect import Garmin
    api = Garmin()
    try:
        api.login(tokenstore=raw)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Garmin refuse cette session : {str(e)}")
    save_tokens(user, api, db)
    return {"message": "Session Garmin importée"}


@router.post("/users/{user_id}/garmin_recompute")
def garmin_recompute(user_id: int, principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    """Recalcule les données santé depuis les JSON Garmin déjà stockés, sans appeler Garmin."""
    check_user_access(principal, user_id)
    days, typed = recompute_days(db, user_id)
    weigh, fitness = recompute_body_fitness(db, user_id)
    return {"stats_days": days, "activities_typed": typed, "weigh_ins": weigh, "fitness_days": fitness}


def _garmin_login(user: User, credentials: GarminCredentials, db: Session):
    mfa_prompted = False

    def _mfa_fn():
        nonlocal mfa_prompted
        mfa_prompted = True
        return credentials.mfa_code or ""

    from garminconnect import Garmin

    if user.garmin_tokens and not credentials.email:
        try:
            return login_with_tokens(user, db)
        except GarminSessionExpired:
            raise HTTPException(status_code=401, detail="SESSION_GARMIN_EXPIREE")
        except GarminUnavailable as e:
            raise unavailable_http(e)

    if not credentials.email or not credentials.password:
        raise HTTPException(status_code=400, detail="Email et mot de passe requis")
    api = Garmin(email=credentials.email, password=credentials.password, prompt_mfa=_mfa_fn)
    try:
        api.login()
    except Exception as e:
        if mfa_prompted and not credentials.mfa_code:
            raise HTTPException(status_code=422, detail="CODE_MFA_REQUIS")
        message = str(e)
        # Cloudflare filtre souvent les connexions par mot de passe venant de serveurs (Railway)
        if any(k in message for k in ("429", "Cloudflare", "403", "TooManyRequests")):
            raise HTTPException(status_code=429, detail="GARMIN_BLOQUE")
        raise HTTPException(status_code=400, detail=f"Erreur Garmin : {message}")
    save_tokens(user, api, db)
    return api
