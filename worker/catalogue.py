"""Catalogue API for the Grok shopping bot (FastAPI router + SQLite).

POST   /api/catalogue/items              one item or an array; de-duplicates by `url`
GET    /api/catalogue/items              filters: category, store, shoppingCenter, maxPriceDkk, isDeal, isSecondhand, source, status, q
PATCH  /api/catalogue/items/{id}
DELETE /api/catalogue/items/{id}
POST   /api/catalogue/items/{id}/similar closest catalogue matches (CIEDE2000) + Danish store search links

Auth: `Authorization: Bearer <CATALOGUE_BOT_API_KEY>`. If the variable is not set the whole API answers 503 (fail closed).
This service has no user sessions (the web app is a static, on-device app), so the key is the only credential.
Field names and validation rules mirror src/catalogue/catalogue.ts; keep the two in step.
"""
from __future__ import annotations

import contextlib
import hmac
import json
import math
import os
import re
import sqlite3
import threading
import time
import uuid
from typing import Any
from urllib.parse import parse_qsl, quote, urlencode, urlsplit

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query, Response

CATEGORIES = ("shirt", "sweater", "trousers", "jacket", "shoes", "accessory", "other")
SOURCES = ("grok_bot", "manual")
STATUSES = ("saved", "tried", "bought", "archived")
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
_IMG = re.compile(r"^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$")
_TRACKING = re.compile(r"^(utm_|fbclid|gclid|mc_|ref$|ref_$)", re.I)

router = APIRouter(prefix="/api/catalogue", tags=["catalogue"])
_lock = threading.Lock()


# ---------------------------------------------------------------- auth
def require_key(authorization: str | None = Header(default=None)) -> None:
    key = os.environ.get("CATALOGUE_BOT_API_KEY", "")
    if not key:
        raise HTTPException(503, "catalogue API is disabled: CATALOGUE_BOT_API_KEY is not set")
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not hmac.compare_digest(token.strip().encode(), key.encode()):
        raise HTTPException(401, "missing or invalid bearer token", headers={"WWW-Authenticate": "Bearer"})


# ---------------------------------------------------------------- storage
def _db() -> sqlite3.Connection:
    con = sqlite3.connect(os.environ.get("CATALOGUE_DB", "catalogue.db"))
    con.row_factory = sqlite3.Row
    con.execute(
        """CREATE TABLE IF NOT EXISTS catalogue_items (
            id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
            url_key TEXT, data TEXT NOT NULL)"""
    )
    con.execute("CREATE UNIQUE INDEX IF NOT EXISTS catalogue_url_key ON catalogue_items(url_key) WHERE url_key IS NOT NULL")
    return con


@contextlib.contextmanager
def _tx():
    """One short-lived connection per request: commit on success, always close."""
    con = _db()
    try:
        yield con
        con.commit()
    finally:
        con.close()


def _row_item(r: sqlite3.Row) -> dict[str, Any]:
    d = json.loads(r["data"])
    return {"id": r["id"], "createdAt": r["created_at"], "updatedAt": r["updated_at"], **d}


def _all(con: sqlite3.Connection) -> list[dict[str, Any]]:
    return [_row_item(r) for r in con.execute("SELECT * FROM catalogue_items ORDER BY updated_at DESC")]


def _save(con: sqlite3.Connection, item: dict[str, Any]) -> None:
    data = {k: v for k, v in item.items() if k not in ("id", "createdAt", "updatedAt")}
    con.execute(
        "INSERT INTO catalogue_items(id, created_at, updated_at, url_key, data) VALUES(?,?,?,?,?) "
        "ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at, url_key=excluded.url_key, data=excluded.data",
        (item["id"], item["createdAt"], item["updatedAt"], normalise_url(item["url"]) if item.get("url") else None, json.dumps(data, ensure_ascii=False)),
    )


# ---------------------------------------------------------------- validation
def _http_url(v: Any) -> str:
    try:
        u = urlsplit(str(v).strip())
    except ValueError:
        return ""
    return u.geturl() if u.scheme in ("http", "https") and u.netloc else ""


def normalise_url(url: str) -> str:
    """Same canonical form as normaliseUrl() in the web app: no www, hash, tracking params or trailing slash."""
    u = urlsplit(url)
    q = sorted((k, v) for k, v in parse_qsl(u.query, keep_blank_values=True) if not _TRACKING.match(k))
    host = (u.hostname or "").lower().removeprefix("www.")
    return f"{host}{u.path.rstrip('/')}{'?' + urlencode(q) if q else ''}"


def parse_item(raw: Any, default_source: str | None = None) -> tuple[dict[str, Any] | None, list[str]]:
    errors: list[str] = []
    if not isinstance(raw, dict):
        return None, ["item must be an object"]
    title = str(raw.get("title") or "").strip()[:200] if isinstance(raw.get("title"), str) else ""
    if not title:
        errors.append("title is required")
    for key, allowed in (("category", CATEGORIES), ("source", SOURCES), ("status", STATUSES)):
        if key in raw and raw[key] not in allowed:
            errors.append(f"{key} must be one of {', '.join(allowed)}")

    def price(k: str) -> float | None:
        v = raw.get(k)
        if v is None or v == "":
            return None
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0:
            errors.append(f"{k} must be a non-negative number")
            return None
        return round(float(v), 2)

    price_dkk, orig = price("priceDkk"), price("originalPriceDkk")
    hex_ = ""
    if raw.get("hex") not in (None, ""):
        if isinstance(raw["hex"], str) and _HEX.match(raw["hex"].strip()):
            hex_ = raw["hex"].strip().upper()
        else:
            errors.append("hex must be #RRGGBB")
    else:
        errors.append("hex is required (#RRGGBB)")
    if raw.get("url") not in (None, "") and not _http_url(raw["url"]):
        errors.append("url must be an http(s) URL")
    img = raw.get("imageUrl")
    if img not in (None, "") and not (isinstance(img, str) and (_IMG.match(img) or _http_url(img))):
        errors.append("imageUrl must be an http(s) URL or an image data URL")
    centers = raw.get("shoppingCenters", [])
    if not (isinstance(centers, list) and all(isinstance(x, str) for x in centers)):
        errors.append("shoppingCenters must be an array of strings")
        centers = []
    score = raw.get("softSummerScore")
    if score is not None and (isinstance(score, bool) or not isinstance(score, (int, float)) or not 0 <= score <= 100):
        errors.append("softSummerScore must be a number from 0 to 100")
    if raw.get("analysisResult") is not None and not isinstance(raw["analysisResult"], dict):
        errors.append("analysisResult must be an object")
    for k in ("isDeal", "isSecondhand"):
        if k in raw and not isinstance(raw[k], bool):
            errors.append(f"{k} must be a boolean")
    if errors:
        return None, errors

    s = lambda k, n: str(raw.get(k) or "").strip()[:n] if isinstance(raw.get(k), str) else ""  # noqa: E731
    item: dict[str, Any] = {
        "title": title, "category": raw.get("category", "other"), "brand": s("brand", 80), "store": s("store", 80),
        "shoppingCenters": list(dict.fromkeys(c.strip()[:60] for c in centers if c.strip())),
        "isDeal": raw.get("isDeal", False), "isSecondhand": raw.get("isSecondhand", False),
        "colorName": s("colorName", 60), "hex": hex_, "source": raw.get("source") or default_source or "manual", "status": raw.get("status", "saved"),
    }
    if price_dkk is not None:
        item["priceDkk"] = price_dkk
    if orig is not None:
        item["originalPriceDkk"] = orig
    if raw.get("url"):
        item["url"] = _http_url(raw["url"])
    if img:
        item["imageUrl"] = img if _IMG.match(img) else _http_url(img)
    if s("fabric", 80):
        item["fabric"] = s("fabric", 80)
    if s("softSummerNotes", 500):
        item["softSummerNotes"] = s("softSummerNotes", 500)
    if score is not None:
        item["softSummerScore"] = round(score)
    if raw.get("analysisResult"):
        item["analysisResult"] = raw["analysisResult"]
    return item, []


def ingest(con: sqlite3.Connection, payload: Any, default_source: str | None = None) -> dict[str, Any]:
    items = payload if isinstance(payload, list) else [payload]
    by_url = {normalise_url(i["url"]): i for i in _all(con) if i.get("url")}
    res: dict[str, Any] = {"created": 0, "updated": 0, "unchanged": 0, "errors": [], "items": []}
    touched: dict[str, dict[str, Any]] = {}
    now = int(time.time() * 1000)
    for index, raw in enumerate(items):
        v, errs = parse_item(raw, default_source)
        if v is None:
            res["errors"].append({"index": index, "errors": errs})
            continue
        dup = by_url.get(normalise_url(v["url"])) if v.get("url") else None
        if dup is None:
            item = {**v, "id": str(uuid.uuid4()), "createdAt": now, "updatedAt": now}
            touched[item["id"]] = item
            if item.get("url"):
                by_url[normalise_url(item["url"])] = item
            res["created"] += 1
            continue
        nxt = dict(dup)
        nxt["priceDkk"] = v.get("priceDkk", dup.get("priceDkk"))
        if nxt["priceDkk"] is None:
            nxt.pop("priceDkk")
        orig_new = v.get("originalPriceDkk", None if "priceDkk" in v else dup.get("originalPriceDkk"))
        nxt.pop("originalPriceDkk", None)
        if orig_new is not None:
            nxt["originalPriceDkk"] = orig_new
        nxt["isDeal"] = bool(v["isDeal"] or (v.get("originalPriceDkk") is not None and v.get("priceDkk") is not None and v["priceDkk"] < v["originalPriceDkk"]))
        for k in ("imageUrl", "fabric", "softSummerNotes", "brand", "store", "colorName"):
            if not dup.get(k) and v.get(k):
                nxt[k] = v[k]
        if not dup.get("shoppingCenters") and v["shoppingCenters"]:
            nxt["shoppingCenters"] = v["shoppingCenters"]
        strip = lambda d: {k: x for k, x in d.items() if k != "updatedAt"}  # noqa: E731
        if strip(nxt) == strip(dup):
            res["unchanged"] += 1
            continue
        nxt["updatedAt"] = now
        by_url[normalise_url(nxt["url"])] = nxt
        if nxt["id"] not in touched:
            res["updated"] += 1
        touched[nxt["id"]] = nxt
    for item in touched.values():
        _save(con, item)
    res["items"] = list(touched.values())
    return res


# ---------------------------------------------------------------- colour maths
def _lin(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _rgb(hex_: str) -> tuple[float, float, float]:
    h = hex_.lstrip("#")
    return _lin(int(h[0:2], 16) / 255), _lin(int(h[2:4], 16) / 255), _lin(int(h[4:6], 16) / 255)


def hex_to_lab(hex_: str) -> tuple[float, float, float]:
    r, g, b = _rgb(hex_)
    x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
    y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b
    z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883
    eps, kap = 216 / 24389, 24389 / 27
    f = lambda t: t ** (1 / 3) if t > eps else (kap * t + 16) / 116  # noqa: E731
    fx, fy, fz = f(x), f(y), f(z)
    return 116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)


def delta_e2000(c1: tuple[float, float, float], c2: tuple[float, float, float]) -> float:
    """CIEDE2000 (Sharma, Wu & Dalal 2005), kL = kC = kH = 1."""
    L1, a1, b1 = c1
    L2, a2, b2 = c2
    C1, C2 = math.hypot(a1, b1), math.hypot(a2, b2)
    cb7 = ((C1 + C2) / 2) ** 7
    G = 0.5 * (1 - math.sqrt(cb7 / (cb7 + 25**7)))
    a1p, a2p = (1 + G) * a1, (1 + G) * a2
    C1p, C2p = math.hypot(a1p, b1), math.hypot(a2p, b2)
    hp = lambda b, ap: 0.0 if b == 0 and ap == 0 else math.degrees(math.atan2(b, ap)) % 360  # noqa: E731
    h1p, h2p = hp(b1, a1p), hp(b2, a2p)
    dLp, dCp = L2 - L1, C2p - C1p
    dhp = 0.0
    if C1p * C2p != 0:
        dhp = h2p - h1p
        dhp -= 360 if dhp > 180 else 0
        dhp += 360 if dhp < -180 else 0
    dHp = 2 * math.sqrt(C1p * C2p) * math.sin(math.radians(dhp / 2))
    Lb, Cb = (L1 + L2) / 2, (C1p + C2p) / 2
    hb = h1p + h2p
    if C1p * C2p != 0:
        if abs(h1p - h2p) <= 180:
            hb = (h1p + h2p) / 2
        else:
            hb = (h1p + h2p + 360) / 2 if h1p + h2p < 360 else (h1p + h2p - 360) / 2
    rad = math.radians
    T = 1 - 0.17 * math.cos(rad(hb - 30)) + 0.24 * math.cos(rad(2 * hb)) + 0.32 * math.cos(rad(3 * hb + 6)) - 0.2 * math.cos(rad(4 * hb - 63))
    dTheta = 30 * math.exp(-(((hb - 275) / 25) ** 2))
    Cb7 = Cb**7
    RC = 2 * math.sqrt(Cb7 / (Cb7 + 25**7))
    SL = 1 + 0.015 * (Lb - 50) ** 2 / math.sqrt(20 + (Lb - 50) ** 2)
    SC, SH = 1 + 0.045 * Cb, 1 + 0.015 * Cb * T
    RT = -math.sin(2 * rad(dTheta)) * RC
    l, c, h = dLp / SL, dCp / SC, dHp / SH
    return math.sqrt(l * l + c * c + h * h + RT * c * h)


def hex_delta_e(a: str, b: str) -> float:
    return delta_e2000(hex_to_lab(a), hex_to_lab(b))


def delta_label(d: float) -> str:
    return "Near identical" if d < 1 else "Very close" if d < 3 else "Close" if d < 6 else "Similar" if d < 12 else "Different"


def rank_similar(target: dict[str, Any], items: list[dict[str, Any]], limit: int = 12, max_de: float = 25.0) -> list[dict[str, Any]]:
    """Same rule as rankSimilar() in the web app: same category, Delta-E 2000, fabric and Soft Summer tie-breaks."""
    tl = hex_to_lab(target["hex"])
    tf = (target.get("fabric") or "").strip().lower()
    out = []
    for it in items:
        if it["id"] == target["id"] or it["status"] == "archived":
            continue
        if target["category"] != "other" and it["category"] != target["category"]:
            continue
        de = delta_e2000(tl, hex_to_lab(it["hex"]))
        if de > max_de:
            continue
        f = (it.get("fabric") or "").strip().lower()
        fabric = (tf == f) if tf and f else None
        score = de + (-1.5 if fabric is True else 3 if fabric is False else 0) - ((it.get("softSummerScore") if it.get("softSummerScore") is not None else 50) - 50) / 50
        out.append({"item": it, "deltaE": round(de, 2), "label": delta_label(de), "fabricMatch": fabric, "score": round(score, 3)})
    return sorted(out, key=lambda m: m["score"])[:limit]


_HUES = [(20, "pink"), (45, "red"), (75, "orange"), (100, "yellow"), (135, "olive green"), (170, "green"), (205, "teal"), (245, "blue"), (275, "indigo"), (305, "purple"), (340, "pink"), (361, "red")]


def colour_words(hex_: str) -> str:
    """Plain-language colour from a HEX via OKLCH ('muted' reads as 'dusty' for shop searches)."""
    r, g, b = _rgb(hex_)
    l_ = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3)
    m_ = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3)
    s_ = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3)
    L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
    A = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
    B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    C, h = math.hypot(A, B), math.degrees(math.atan2(B, A)) % 360
    if C < 0.03:
        return "off-white" if L > 0.85 else "light grey" if L > 0.65 else "grey" if L > 0.4 else "charcoal" if L > 0.25 else "black"
    hue = next((n for m, n in _HUES if h < m), _HUES[0][1])
    tone = "light" if L > 0.8 else "dark" if L < 0.4 else ""
    sat = "dusty" if C < 0.07 else "vivid" if C > 0.15 else ""
    return " ".join(x for x in (sat, tone, "blue" if hue == "indigo" else hue) if x)


_DA = {"shirt": "skjorte", "sweater": "sweater", "trousers": "bukser", "jacket": "jakke", "shoes": "sko", "accessory": "accessories", "other": ""}
_SITES = (
    ("hm", "H&M DK", "https://www2.hm.com/da_dk/search-results.html?q="),
    ("zara", "Zara DK", "https://www.zara.com/dk/da/search?searchTerm="),
    ("zalando", "Zalando DK", "https://www.zalando.dk/katalog/?q="),
    ("dba", "DBA.dk", "https://www.dba.dk/soeg/?soeg="),
)


def search_links(item: dict[str, Any], dept: str = "herre") -> dict[str, Any]:
    query = " ".join(x for x in (dept, colour_words(item["hex"]), _DA[item["category"]]) if x)
    return {"query": query, "links": [{"id": i, "name": n, "url": base + quote(query, safe="")} for i, n, base in _SITES]}


# ---------------------------------------------------------------- routes
@router.post("/items", dependencies=[Depends(require_key)])
def create_items(response: Response, body: Any = Body(...)) -> dict[str, Any]:
    if not isinstance(body, (dict, list)):
        raise HTTPException(422, "body must be an item or an array of items")
    if isinstance(body, list) and len(body) > 500:
        raise HTTPException(413, "at most 500 items per request")
    with _lock, _tx() as con:
        res = ingest(con, body, default_source="grok_bot")
    if res["created"] == 0 and res["updated"] == 0 and res["unchanged"] == 0 and res["errors"]:
        response.status_code = 422
    elif res["created"]:
        response.status_code = 201
    return res


@router.get("/items", dependencies=[Depends(require_key)])
def list_items(
    category: str | None = None, store: str | None = None, shoppingCenter: str | None = None, maxPriceDkk: float | None = None,
    isDeal: bool | None = None, isSecondhand: bool | None = None, source: str | None = None, status: str | None = None, q: str | None = None,
    limit: int = Query(200, ge=1, le=1000),
) -> dict[str, Any]:
    with _lock, _tx() as con:
        items = _all(con)
    eq = lambda a, b: a.strip().lower() == b.strip().lower()  # noqa: E731
    needle = (q or "").strip().lower()
    out = []
    for i in items:
        if category and not eq(i["category"], category) or store and not eq(i["store"], store):
            continue
        if shoppingCenter and not any(eq(c, shoppingCenter) for c in i["shoppingCenters"]):
            continue
        if maxPriceDkk is not None and not (i.get("priceDkk") is not None and i["priceDkk"] <= maxPriceDkk):
            continue
        if isDeal is not None and i["isDeal"] != isDeal or isSecondhand is not None and i["isSecondhand"] != isSecondhand:
            continue
        if source and i["source"] != source or status and i["status"] != status:
            continue
        if needle and not any(needle in str(x).lower() for x in (i["title"], i["brand"], i["store"], i["colorName"], i.get("fabric", ""), i["hex"], i.get("softSummerNotes", ""), *i["shoppingCenters"])):
            continue
        out.append(i)
    return {"count": len(out), "items": out[:limit]}


def _get(con: sqlite3.Connection, item_id: str) -> dict[str, Any]:
    r = con.execute("SELECT * FROM catalogue_items WHERE id=?", (item_id,)).fetchone()
    if r is None:
        raise HTTPException(404, "item not found")
    return _row_item(r)


@router.patch("/items/{item_id}", dependencies=[Depends(require_key)])
def patch_item(item_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    with _lock, _tx() as con:
        cur = _get(con, item_id)
        bad = [k for k in body if k in ("id", "createdAt", "updatedAt") or k not in {**cur, **dict.fromkeys(("priceDkk", "originalPriceDkk", "url", "imageUrl", "fabric", "softSummerScore", "softSummerNotes", "analysisResult"))}]
        if bad:
            raise HTTPException(422, f"cannot patch: {', '.join(bad)}")
        merged, errs = parse_item({**{k: v for k, v in cur.items() if k not in ("id", "createdAt", "updatedAt")}, **body})
        if merged is None:
            raise HTTPException(422, errs)
        item = {**merged, "id": cur["id"], "createdAt": cur["createdAt"], "updatedAt": int(time.time() * 1000)}
        try:
            _save(con, item)
        except sqlite3.IntegrityError:
            raise HTTPException(409, "another item already uses this url") from None
        return item


@router.delete("/items/{item_id}", status_code=204, dependencies=[Depends(require_key)])
def delete_item(item_id: str) -> Response:
    with _lock, _tx() as con:
        if con.execute("DELETE FROM catalogue_items WHERE id=?", (item_id,)).rowcount == 0:
            raise HTTPException(404, "item not found")
    return Response(status_code=204)


@router.post("/items/{item_id}/similar", dependencies=[Depends(require_key)])
def similar(item_id: str, body: dict[str, Any] | None = Body(default=None)) -> dict[str, Any]:
    opts = body or {}
    dept = opts.get("dept", "herre")
    if dept not in ("herre", "dame", ""):
        raise HTTPException(422, "dept must be herre, dame or empty")
    limit = opts.get("limit", 12)
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
        raise HTTPException(422, "limit must be an integer from 1 to 100")
    with _lock, _tx() as con:
        target = _get(con, item_id)
        everything = _all(con)
    return {"item": target, "matches": rank_similar(target, everything, limit=limit), "search": search_links(target, dept)}
