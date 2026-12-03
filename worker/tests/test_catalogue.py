import pytest
from fastapi.testclient import TestClient

import worker.catalogue as c
import worker.main as m

KEY = "test-bot-key"
AUTH = {"Authorization": f"Bearer {KEY}"}
client = TestClient(m.app)


@pytest.fixture(autouse=True)
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("CATALOGUE_BOT_API_KEY", KEY)
    monkeypatch.setenv("CATALOGUE_DB", str(tmp_path / "cat.db"))


def item(**o):
    return {"title": "Dusty blue shirt", "hex": "#6D7F98", "category": "shirt", "store": "H&M Denmark", "priceDkk": 199, "url": "https://www2.hm.com/da_dk/p/1", **o}


def post(body, headers=AUTH):
    return client.post("/api/catalogue/items", json=body, headers=headers)


# ---- auth
def test_bearer_key_is_required():
    assert post(item(), headers={}).status_code == 401
    assert post(item(), headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert post(item(), headers={"Authorization": f"Basic {KEY}"}).status_code == 401
    assert client.get("/api/catalogue/items").status_code == 401
    assert post(item()).status_code == 201


def test_fails_closed_when_key_is_not_configured(monkeypatch):
    monkeypatch.delenv("CATALOGUE_BOT_API_KEY")
    assert post(item(), headers={"Authorization": "Bearer "}).status_code == 503
    assert post(item(), headers={}).status_code == 503


# ---- ingestion
def test_single_item_defaults_and_bot_source():
    r = post(item())
    assert r.status_code == 201 and r.json()["created"] == 1
    it = r.json()["items"][0]
    assert it["source"] == "grok_bot" and it["status"] == "saved" and it["isDeal"] is False and it["isSecondhand"] is False and it["id"]


def test_array_with_partial_failure():
    r = post([item(url="https://a.dk/1"), {"title": ""}, item(url="https://a.dk/2", category="hat")])
    body = r.json()
    assert r.status_code == 201 and body["created"] == 1
    assert [e["index"] for e in body["errors"]] == [1, 2]
    assert any("category" in x for x in body["errors"][1]["errors"])


def test_all_invalid_is_422():
    assert post({"title": "x"}).status_code == 422
    assert post("nope").status_code == 422


def test_duplicate_url_updates_price_and_deal_instead_of_adding():
    first = post(item()).json()["items"][0]
    client.patch(f"/api/catalogue/items/{first['id']}", json={"status": "tried"}, headers=AUTH)
    r = post(item(url="https://hm.com-not-the-same/x"))  # different url -> new row
    assert r.json()["created"] == 1
    r = post(item(url="https://www2.hm.com/da_dk/p/1/?utm_source=bot", priceDkk=99, originalPriceDkk=199, isDeal=True, imageUrl="https://img.dk/a.jpg"))
    assert r.status_code == 200 and r.json()["updated"] == 1 and r.json()["created"] == 0
    got = client.get("/api/catalogue/items", headers=AUTH).json()
    assert got["count"] == 2
    row = next(i for i in got["items"] if i["id"] == first["id"])
    assert row["priceDkk"] == 99 and row["originalPriceDkk"] == 199 and row["isDeal"] is True
    assert row["status"] == "tried" and row["imageUrl"] == "https://img.dk/a.jpg" and row["createdAt"] == first["createdAt"]


def test_identical_repush_is_unchanged_and_batch_duplicates_collapse():
    post(item())
    r = post(item())
    assert r.status_code == 200 and r.json()["unchanged"] == 1 and r.json()["items"] == []
    r = post([item(url="https://x.dk/1"), item(url="https://x.dk/1", priceDkk=50)])
    assert r.json()["created"] == 1 and r.json()["items"][0]["priceDkk"] == 50


def test_items_without_url_are_not_deduplicated():
    assert post([item(url=None), item(url=None)]).json()["created"] == 2


# ---- read / update / delete
def test_filters():
    post([
        item(url="https://a.dk/1", title="Blue shirt", shoppingCenters=["City2", "Field's"], priceDkk=100, isDeal=True),
        item(url="https://a.dk/2", title="Grey jacket", category="jacket", store="DBA.dk", priceDkk=300, isSecondhand=True, source="manual"),
        item(url="https://a.dk/3", title="Rose sweater", category="sweater", colorName="dusty rose", status="bought"),
    ])
    n = lambda **q: sorted(i["title"] for i in client.get("/api/catalogue/items", params=q, headers=AUTH).json()["items"])  # noqa: E731
    assert n(category="jacket") == ["Grey jacket"] and n(store="dba.dk") == ["Grey jacket"]
    assert n(shoppingCenter="field's") == ["Blue shirt"] and n(maxPriceDkk=150) == ["Blue shirt"]
    assert n(isDeal="true") == ["Blue shirt"] and n(isSecondhand="true") == ["Grey jacket"]
    assert n(source="manual") == ["Grey jacket"] and n(status="bought") == ["Rose sweater"] and n(q="ROSE") == ["Rose sweater"]


def test_patch_and_delete():
    i = post(item()).json()["items"][0]
    r = client.patch(f"/api/catalogue/items/{i['id']}", json={"status": "bought", "priceDkk": 150}, headers=AUTH)
    assert r.status_code == 200 and r.json()["status"] == "bought" and r.json()["priceDkk"] == 150 and r.json()["updatedAt"] >= i["updatedAt"]
    assert client.patch(f"/api/catalogue/items/{i['id']}", json={"id": "x"}, headers=AUTH).status_code == 422
    assert client.patch(f"/api/catalogue/items/{i['id']}", json={"status": "gone"}, headers=AUTH).status_code == 422
    assert client.patch("/api/catalogue/items/nope", json={"status": "tried"}, headers=AUTH).status_code == 404
    assert client.delete(f"/api/catalogue/items/{i['id']}", headers=AUTH).status_code == 204
    assert client.delete(f"/api/catalogue/items/{i['id']}", headers=AUTH).status_code == 404


# ---- similar
def test_similar_ranks_by_delta_e_and_returns_danish_links():
    t = post(item(url="https://a.dk/t", hex="#6D7F98")).json()["items"][0]
    post([item(url="https://a.dk/near", hex="#6F8199"), item(url="https://a.dk/mid", hex="#7D8FA8"), item(url="https://a.dk/rose", hex="#C2939B"),
          item(url="https://a.dk/trs", hex="#6D7F98", category="trousers")])
    r = client.post(f"/api/catalogue/items/{t['id']}/similar", headers=AUTH)
    assert r.status_code == 200
    body = r.json()
    assert [m["item"]["url"].rsplit("/", 1)[1] for m in body["matches"]] == ["near", "mid"]
    assert body["matches"][0]["deltaE"] < body["matches"][1]["deltaE"]
    assert body["search"]["query"].startswith("herre ") and body["search"]["query"].endswith(" skjorte")
    assert [l["name"] for l in body["search"]["links"]] == ["H&M DK", "Zara DK", "Zalando DK", "DBA.dk"]
    assert client.post("/api/catalogue/items/nope/similar", headers=AUTH).status_code == 404


# ---- Delta-E
def test_delta_e_matches_published_ciede2000_values():
    assert c.delta_e2000((50, 2.6772, -79.7751), (50, 0, -82.7485)) == pytest.approx(2.0425, abs=1e-4)
    assert c.delta_e2000((50, 2.5, 0), (73, 25, -18)) == pytest.approx(27.1492, abs=1e-4)
    assert c.hex_delta_e("#6D7F98", "#6d7f98") == 0
    assert c.hex_delta_e("#000000", "#FFFFFF") == pytest.approx(100, abs=0.5)
    assert c.hex_delta_e("#6D7F98", "#6F8199") < c.hex_delta_e("#6D7F98", "#C2939B")
    assert c.hex_to_lab("#FFFFFF")[0] == pytest.approx(100, abs=0.05)


def test_python_and_typescript_url_normalisation_agree():
    assert c.normalise_url("https://WWW.shop.dk/p/1/?utm_source=x&b=2&a=1#top") == c.normalise_url("https://shop.dk/p/1?a=1&b=2") == "shop.dk/p/1?a=1&b=2"
