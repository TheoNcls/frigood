"""Ticket de caisse : lecture du texte (PDF ou copié-collé) et rapprochement avec le catalogue, sans IA.

Mis au point sur les tickets Intermarché (« LIBELLE  3,17 EUR A », « 0,682 kg X 4,99EURO/kg  3,40 EUR A »),
avec assez de souplesse pour les autres enseignes au format proche, et sur les factures La Fourche (un tableau avec
une référence par produit). Le texte du ticket n'est jamais enregistré."""
import base64
import binascii
import hashlib
import io
import logging
import math
import re
import unicodedata
from collections import Counter
from datetime import date

log = logging.getLogger("frigood.receipts")

MAX_PDF_BYTES = 3 * 1024 * 1024
MAX_PDF_PAGES = 10
MAX_TEXT = 60000


class ReceiptError(Exception):
    """Message lisible, à montrer tel quel."""


def pdf_text(pdf_base64: str) -> str:
    try:
        raw = base64.b64decode(pdf_base64, validate=True)
    except (binascii.Error, ValueError):
        raise ReceiptError("Fichier illisible")
    if len(raw) > MAX_PDF_BYTES:
        raise ReceiptError("PDF trop lourd (3 Mo maximum)")
    if b"%PDF" not in raw[:1024]:
        raise ReceiptError("Ce fichier n'est pas un PDF")
    from pypdf import PdfReader
    try:
        reader = PdfReader(io.BytesIO(raw))
        if len(reader.pages) > MAX_PDF_PAGES:
            raise ReceiptError(f"PDF trop long ({MAX_PDF_PAGES} pages maximum)")
        text = "\n".join(page.extract_text() or "" for page in reader.pages)
    except ReceiptError:
        raise
    except Exception as e:   # pypdf lève des erreurs variées sur un fichier abîmé ou protégé
        log.warning("PDF de ticket illisible : %s", type(e).__name__)
        raise ReceiptError("PDF illisible : copie plutôt le texte du ticket")
    if not text.strip():
        raise ReceiptError("Ce PDF ne contient pas de texte (c'est une image) : copie plutôt le texte du ticket")
    return text


# --- Lecture ---

_EUR = r"(?:EUROS?|EUR|€)"
_PRICE = r"(-?\s?\d+[.,]\d{2})"
_TAIL = rf"\s*{_EUR}?\s*([A-Z*])?\s*$"
_ARTICLE = re.compile(rf"^(?P<nom>.*?\S)\s+{_PRICE}{_TAIL}", re.I)
_PRICE_ONLY = re.compile(rf"^{_PRICE}{_TAIL}", re.I)
_WEIGHT = re.compile(rf"^(\d+[.,]\d+)\s*kg\s*[x*]\s*(\d+[.,]\d+)\s*{_EUR}?\s*/\s*kg(?:\s+{_PRICE}{_TAIL}|\s*$)", re.I)
_COUNT = re.compile(rf"^(\d{{1,3}})\s*[x*]\s*(\d+[.,]\d{{2}})\s*{_EUR}?(?:\s+{_PRICE}{_TAIL}|\s*$)", re.I)
# Fin de la liste des articles
_END = re.compile(r"^(montant\s+d[uû]|total\b|sous[- ]?total|net\s+[aà]\s+payer|[aà]\s+payer|recapitulatif|r[eé]capitulatif|"
                  r"nombre\s+d.?articles?|cb\b|carte\s+bancaire|esp[eè]ces|a\s+rendre)", re.I)
_TOTAL = re.compile(rf"(?:montant\s+d[uû]|net\s+[aà]\s+payer|total\s+[aà]\s+payer|^total(?:\s+ttc)?)\s*:?\s+{_PRICE}", re.I)
_NB = re.compile(r"articles?\s+vendus?\s*[=:]?\s*(\d+)|nombre\s+d.?articles?\s*[=:]?\s*(\d+)|^total\s*\(?(\d+)\s+articles?", re.I)
_DATE = re.compile(r"\b(\d{2})[/.-](\d{2})[/.-](\d{4}|\d{2})\b")
_TIME = re.compile(r"\b(\d{2}:\d{2}(?::\d{2})?)\b")
_TVA = re.compile(r"^([A-Z0-9])\s+(\d{1,2}[.,]\d{1,2})\s*%", re.I)
_REDUCTION = re.compile(r"^(remise|reduc|r[eé]duction|bon d.?achat|bon de r[eé]duc)", re.I)

ENSEIGNES = {
    "intermarche": "Intermarché", "carrefour": "Carrefour", "leclerc": "E.Leclerc", "auchan": "Auchan", "lidl": "Lidl",
    "aldi": "Aldi", "monoprix": "Monoprix", "casino": "Casino", "franprix": "Franprix", "biocoop": "Biocoop",
    "super u": "U", "hyper u": "U", "u express": "U", "netto": "Netto", "picard": "Picard", "naturalia": "Naturalia",
    "la fourche": "La Fourche",
}


def norm(s: str) -> str:
    s = "".join(c for c in unicodedata.normalize("NFD", s or "") if unicodedata.category(c) != "Mn")
    return re.sub(r"\s+", " ", s.lower()).strip()


def clean_label(s: str) -> str:
    """Nom sur le ticket : espaces et majuscules uniformisés, pour le reconnaître la prochaine fois."""
    return re.sub(r"\s+", " ", s or "").strip(" .*").upper()[:120]


def _num(s: str) -> float:
    return float(s.replace(" ", "").replace(",", "."))


def _enseigne(lines: list[str]) -> str | None:
    for line in lines[:15] + lines[-15:]:
        n = f" {norm(line)} "
        for key, label in ENSEIGNES.items():
            if re.search(rf"\b{key}\b", n):
                return label
    return None


def _date(lines: list[str], today: date) -> tuple[date | None, str | None]:
    """Date d'achat : de préférence celle imprimée avec l'heure."""
    found = None
    for line in lines:
        for m in _DATE.finditer(line):
            y = int(m.group(3))
            try:
                d = date(y + 2000 if y < 100 else y, int(m.group(2)), int(m.group(1)))
            except ValueError:
                continue
            if d > today or d.year < 2015:
                continue
            if (t := _TIME.search(line)):
                return d, t.group(1)
            found = found or d
    return found, None


_SIZE = re.compile(r"(?:\b(\d{1,2})\s*X\s*)?(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(KG|GR|G|CL|ML|L)\b")


def label_size(label: str) -> tuple[float, str] | None:
    """« TOFU 2X90G » -> (180, « g »). Sous 20 g / ml, c'est autre chose (« 10G PROT »)."""
    m = _SIZE.search(label)
    if not m:
        return None
    factor, unit = {"KG": (1000, "g"), "G": (1, "g"), "GR": (1, "g"), "L": (1000, "ml"), "CL": (10, "ml"), "ML": (1, "ml")}[m.group(3)]
    qty = round(int(m.group(1) or 1) * _num(m.group(2)) * factor, 1)
    return (qty, unit) if 20 <= qty <= 20000 else None


# --- Facture La Fourche ---
# « 4-LAF-231 Protéines de soja … 4 3,88 € 5,5 % 16,40 € 0,00 € 16,40 € » : référence, nom (parfois sur plusieurs lignes),
# quantité, prix HT, TVA, total TTC, remise, montant payé

_REFERENCE = re.compile(r"(?<![\w-])(\d-[A-Z]{3}-\d{3})(?!\d)")
_AMOUNT = r"(-?\d+[.,]\d{2})\s*€"
_INVOICE_ROW = re.compile(
    rf"\s*(?P<nom>.+?)\s*(?P<nb>\d{{1,3}})\s+{_AMOUNT}\s*(?P<tva>\d{{1,2}}(?:[.,]\d+)?)\s*%\s*{_AMOUNT}\s*(?:{_AMOUNT}\s*)?{_AMOUNT}", re.S)
_INVOICE_TOTAL = re.compile(r"(?:total\s+ttc|net\s+[aà]\s+payer|total\s+[aà]\s+payer|total\s+de\s+la\s+commande)\s*:?\s*(-?\d+[.,]\d{2})\s*€", re.I)
_ORDER_PAGE = re.compile(r"^Qt[ée]\s*:\s*\d+$", re.I)


def _parse_invoice(lines: list[str], today: date) -> dict | None:
    """Facture La Fourche ; None si le texte n'en est pas une."""
    text = "\n".join(lines)
    refs = list(_REFERENCE.finditer(text))
    if not refs:
        if any(_ORDER_PAGE.match(l) for l in lines):
            raise ReceiptError("C'est la page de la commande : copie plutôt la facture, elle donne la référence de chaque produit")
        return None
    raw, remises, unread = [], 0.0, []
    for m, following in zip(refs, refs[1:] + [None]):
        row = _INVOICE_ROW.match(text[m.end():following.start() if following else len(text)])
        if not row:
            unread.append(m.group(1))
            continue
        total, nombre = _num(row.group(row.re.groups)), max(1, int(row.group("nb")))
        if total < 0:
            remises += total
            continue
        raw.append({"libelle": clean_label(row.group("nom")), "reference": m.group(1), "nombre": nombre, "poids_g": None, "total": total,
                    "tva": _num(row.group("tva")), "prix": round(total / nombre, 2), "prix_unite": "article"})
    if not raw:
        if len(refs) < 3 and "fourche" not in norm(text):
            return None   # une référence isolée dans un ticket ordinaire
        raise ReceiptError("Facture La Fourche reconnue, mais ses lignes sont illisibles : copie tout le tableau, avec les prix")
    total = _INVOICE_TOTAL.search(text)
    return _summary(raw, remises, "La Fourche", *_date(lines, today), _num(total.group(1)) if total else None, None, unread)


def _summary(raw: list[dict], remises: float, enseigne: str | None, jour: date | None, heure: str | None,
             total: float | None, nb: int | None, unread: list[str]) -> dict:
    """Résultat commun aux tickets et aux factures : articles identiques regroupés, et contrôle du total."""
    articles: dict[tuple, dict] = {}
    for a in raw:
        key = (a["reference"], a["libelle"], a["prix"], a["prix_unite"])
        if key in articles:
            g = articles[key]
            g["nombre"] += a["nombre"]
            g["total"] = round(g["total"] + a["total"], 2)
            if a["poids_g"]:
                g["poids_g"] += a["poids_g"]
        else:
            size = label_size(a["libelle"])
            articles[key] = {**a, "taille": size[0] if size else None, "taille_unite": size[1] if size else None}
    somme = round(sum(a["total"] for a in raw) + remises, 2)
    lu = sum(a["nombre"] for a in raw)
    stamp = "|".join([str(jour), str(heure), str(total)] + sorted(f"{a['libelle']}:{a['total']}" for a in raw))
    return {
        "enseigne": enseigne, "date": jour, "total": total, "somme": somme, "remises": round(remises, 2),
        "nb_articles": nb, "nb_lus": lu, "non_lus": unread,
        # Le contrôle ne vaut que si le ticket donne son total
        "complet": None if total is None else abs(somme - total) < 0.011 and (nb is None or nb == lu),
        "empreinte": hashlib.sha256(stamp.encode()).hexdigest(),
        "articles": list(articles.values()),
    }


def parse(text: str, today: date) -> dict:
    """Articles, magasin, date et total. Les articles identiques sont regroupés."""
    lines = [l.replace(" ", " ").replace(" ", " ").strip() for l in (text or "")[:MAX_TEXT].splitlines()]
    lines = [l for l in lines if l]
    if (invoice := _parse_invoice(lines, today)):
        return invoice
    raw, remises, ended = [], 0.0, False
    pending: str | None = None      # nom dont le prix est sur la ligne suivante
    weight: tuple | None = None     # pesée ou quantité dont le total est sur la ligne suivante

    def add(nom, total, code=None, nombre=1, poids=None, unitaire=None):
        nonlocal remises
        label = clean_label(nom)
        if total < 0 or _REDUCTION.search(label):
            remises += total if total < 0 else -total
            return
        if not re.search(r"[A-Z]{2}", label):
            return
        raw.append({"libelle": label, "reference": None, "nombre": nombre, "poids_g": poids, "total": total, "code": (code or "").upper() or None,
                    "prix": round(unitaire if unitaire is not None else total / nombre, 2), "prix_unite": "kg" if poids else "article"})

    for line in lines:
        if ended:
            break
        if raw and _END.match(line):
            ended = True
        elif (m := _WEIGHT.match(line)):
            kg, per_kg = _num(m.group(1)), _num(m.group(2))
            if pending and m.group(3):
                add(pending, _num(m.group(3)), m.group(4), poids=round(kg * 1000), unitaire=per_kg)
                pending = None
            elif pending:
                weight = (pending, {"poids": round(kg * 1000), "unitaire": per_kg})
                pending = None
        elif (m := _COUNT.match(line)):
            n, unit = max(1, int(m.group(1))), _num(m.group(2))
            if pending and m.group(3):
                add(pending, _num(m.group(3)), m.group(4), nombre=n, unitaire=unit)
                pending = None
            elif pending:
                weight = (pending, {"nombre": n, "unitaire": unit})
                pending = None
            elif raw and abs(raw[-1]["total"] - n * unit) < 0.011:   # détail imprimé sous l'article
                raw[-1].update(nombre=n, prix=unit)
        elif (m := _PRICE_ONLY.match(line)):
            if weight:
                add(weight[0], _num(m.group(1)), m.group(2), **weight[1])
            elif pending:
                add(pending, _num(m.group(1)), m.group(2))
            pending = weight = None
        elif (m := _ARTICLE.match(line)):
            add(m.group("nom"), _num(m.group(2)), m.group(3))
            pending = weight = None
        else:
            pending, weight = line, None

    if not raw:
        raise ReceiptError("Aucun article trouvé : vérifie que le texte contient bien les noms et les prix du ticket")

    taux = {m.group(1).upper(): _num(m.group(2)) for l in lines if (m := _TVA.match(l))}
    total = next((_num(m.group(1)) for l in lines if (m := _TOTAL.search(l))), None)
    nb = next((int(next(g for g in m.groups() if g)) for l in lines if (m := _NB.search(l))), None)
    for a in raw:
        a["tva"] = taux.get(a["code"]) if a["code"] else None
    return _summary(raw, remises, _enseigne(lines), *_date(lines, today), total, nb, [])


# --- Rapprochement avec le catalogue ---

_STOP = {"la", "le", "les", "de", "des", "du", "au", "aux", "et", "en", "un", "une", "a", "sans", "avec", "pour", "bio", "kg", "gr", "cl", "ml",
         "eur", "pcs", "pce", "vrac", "vra", "origine", "france", "sachet", "kraft"}


def tokens(s: str) -> list[str]:
    out = []
    for t in re.split(r"[^a-z0-9]+", norm(s).replace("œ", "oe")):
        if len(t) < 2 or t in _STOP or re.fullmatch(r"\d+[a-z]{0,2}", t):
            continue
        out.append(t[:-1] if len(t) > 3 and t[-1] in "sx" else t)
    return out


def _similar(t: str, w: str) -> float:
    """Mot du ticket (souvent coupé ou abrégé) contre mot du catalogue : HAPP ~ happyvore, SDW ~ sandwich."""
    if t == w:
        return 1
    if len(t) >= 3 and w.startswith(t):
        return 0.9 if len(t) >= 4 else 0.6
    if len(w) >= 4 and t.startswith(w):
        return 0.8
    if len(t) >= 3 and t[0] == w[0] and not re.search(r"[aeiouy]", t[1:]):
        rest = iter(w)
        if all(c in rest for c in t):
            return 0.7
    return 0


class Matcher:
    """Propose les ingrédients dont le nom (ou un nom de ticket déjà associé) ressemble le plus."""

    def __init__(self, names: list[tuple[int, str]]):
        self.docs = [(i, set(tokens(n))) for i, n in names]
        self.docs = [(i, t) for i, t in self.docs if t]
        df = Counter(w for _, t in self.docs for w in t)
        n = max(1, len(self.docs))
        self.idf = {w: math.log(1 + n / c) for w, c in df.items()}
        self.default = math.log(1 + n) * 0.6   # mot du ticket absent du catalogue

    def suggest(self, label: str, limit: int = 3) -> list[int]:
        words = tokens(label)
        if not words:
            return []
        scores: dict[int, float] = {}
        for ing_id, doc in self.docs:
            got = possible = 0.0
            hit: dict[str, float] = {}
            for k, t in enumerate(words):
                sim, w = max(((_similar(t, w), w) for w in doc), default=(0, ""))
                # Dernier mot souvent coupé à 2 ou 3 lettres : il compte peu s'il ne correspond à rien
                weight = self.idf[w] if sim else self.default * (0.3 if k == len(words) - 1 and len(t) <= 3 else 1)
                possible += weight
                if sim:
                    got += sim * weight
                    hit[w] = max(hit.get(w, 0), sim)
            if not hit:
                continue
            cover = sum(self.idf[w] * sim for w, sim in hit.items()) / sum(self.idf[w] for w in doc)
            score = 0.6 * got / possible + 0.4 * cover
            scores[ing_id] = max(scores.get(ing_id, 0), score)
        best = sorted(((s, i) for i, s in scores.items() if s >= 0.35), key=lambda x: (-x[0], x[1]))
        return [i for s, i in best[:limit] if s >= best[0][0] * 0.6]
