# Catalogue

A wish list / shopping catalogue inside the app (Catalogue tab), plus a small API so a bot can push items in.

## Setup

```bash
openssl rand -hex 32          # generate a key
export CATALOGUE_BOT_API_KEY=<key>
export CATALOGUE_DB=catalogue.db   # optional, default catalogue.db
uvicorn worker.main:app
```

The worker reads real environment variables only; it does **not** load `.env`. `.env.example` documents the names.
With the key unset, every catalogue route returns **503** (fails closed). A wrong or missing Bearer token returns **401**.

## Routes (all need `Authorization: Bearer <key>`)

| Method | Path | Notes |
|---|---|---|
| POST | `/api/catalogue/items` | One item or an array. Dedupes by normalised `url` and updates price/deal. 201 if any created, 200 otherwise, 422 if all rejected. |
| GET | `/api/catalogue/items` | Filters: `category, store, shoppingCenter, maxPriceDkk, isDeal, isSecondhand, source, status, q, limit` |
| PATCH | `/api/catalogue/items/{id}` | Partial update |
| DELETE | `/api/catalogue/items/{id}` | 204 |
| POST | `/api/catalogue/items/{id}/similar` | Delta-E ranked matches + Danish search links |

```bash
curl -X POST "$HOST/api/catalogue/items" \
  -H "Authorization: Bearer $CATALOGUE_BOT_API_KEY" -H "Content-Type: application/json" \
  -d '{"title":"Linen shirt","category":"shirt","hex":"#6D7F98","priceDkk":299,"url":"https://www.hm.com/dk/x"}'
```

URL dedupe ignores `www`, hash, trailing slash, query order and tracking params (`utm_*`, `fbclid`, `gclid`, `mc_*`, `ref`).

## Getting bot items into the app

The app is client-only and does not call the server. To pull items in:

```bash
curl -H "Authorization: Bearer $CATALOGUE_BOT_API_KEY" "$HOST/api/catalogue/items" -o items.json
```

Then in the app: Catalogue → **Import bot JSON** → pick `items.json`. The importer accepts an array, a single item, or the API's `{ "items": [...] }` response, and dedupes by URL.

## Navigation

The bottom bar holds at most 5 items. Catalogue is in the default set, but anyone with a saved navigation must switch it on under Home → navigation settings (turn another item off first).

## Known caveats

- The Danish search URL patterns (H&M DK, Zara DK, Zalando DK, DBA.dk) are unverified against the live sites. They are in `DK_SEARCH` (`src/catalogue/catalogue.ts`) and `_SITES` (`worker/catalogue.py`).
- TS and Python implement the same validation, dedupe and CIEDE2000 rules; change them together.
- "Use in Color Analysis" opens the HEX analyser with the item's colour; it does not run the photo pipeline on the image.
