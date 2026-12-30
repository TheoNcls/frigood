"""Envoi de mails par Brevo (HTTPS : Railway bloque l'envoi classique, SMTP).

Facultatif : sans BREVO_API_KEY et MAIL_FROM (une adresse vérifiée chez Brevo), l'appli marche sans mail
et ne propose pas « Mot de passe oublié »."""
import logging
import os

import requests

log = logging.getLogger("frigood.mail")

URL = "https://api.brevo.com/v3/smtp/email"


def enabled() -> bool:
    return bool(os.getenv("BREVO_API_KEY") and os.getenv("MAIL_FROM"))


def send(to: str, subject: str, text: str) -> bool:
    """Envoie un mail en texte simple. Un échec est noté dans les journaux (sans l'adresse), jamais propagé."""
    if not enabled():
        return False
    try:
        res = requests.post(
            URL, timeout=15,
            headers={"api-key": os.environ["BREVO_API_KEY"], "accept": "application/json"},
            json={"sender": {"name": "Frigood", "email": os.environ["MAIL_FROM"]}, "to": [{"email": to}],
                  "subject": subject, "textContent": text},
        )
    except requests.RequestException as e:
        log.warning("Mail non envoyé : %s", type(e).__name__)
        return False
    if not res.ok:
        log.warning("Mail refusé par Brevo (%s)", res.status_code)
        return False
    return True
