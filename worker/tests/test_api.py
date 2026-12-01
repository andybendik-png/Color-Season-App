import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image

import worker.main as m

client = TestClient(m.app)


def png(color=(120, 140, 160), size=(32, 48)) -> bytes:
    b = io.BytesIO()
    Image.new("RGB", size, color).save(b, format="PNG")
    return b.getvalue()


class FakePipe:
    calls: list = []

    def __call__(self, person_image, garment_image, category):
        FakePipe.calls.append((person_image.size, garment_image.size, category))

        class R:
            images = [Image.new("RGB", person_image.size, (10, 20, 30))]

        return R()


@pytest.fixture(autouse=True)
def fake(monkeypatch):
    FakePipe.calls = []
    monkeypatch.setattr(m, "get_pipeline", lambda: FakePipe())


def post(category, **kw):
    files = {"person_image": ("p.png", kw.get("person", png()), "image/png"), "garment_image": ("g.png", kw.get("garment", png()), "image/png")}
    return client.post("/api/tryon", files=files, data={"category": category})


@pytest.mark.parametrize("cat", ["tops", "bottoms", "one-pieces"])
def test_valid_categories_return_png(cat):
    r = post(cat)
    assert r.status_code == 200 and r.headers["content-type"] == "image/png" and r.headers["x-category"] == cat
    assert Image.open(io.BytesIO(r.content)).size == (32, 48)
    assert FakePipe.calls[-1][2] == cat


@pytest.mark.parametrize("cat", ["outerwear", "", "Tops", "dress", "one_pieces"])
def test_invalid_category_is_422_and_never_reaches_the_model(cat):
    assert post(cat).status_code == 422 and FakePipe.calls == []


def test_missing_fields_422():
    assert client.post("/api/tryon", data={"category": "tops"}).status_code == 422


def test_unreadable_image_422():
    assert post("tops", garment=b"not an image").status_code == 422


def test_model_failure_is_502(monkeypatch):
    class Boom:
        def __call__(self, **_):
            raise RuntimeError("cuda oom")

    monkeypatch.setattr(m, "get_pipeline", lambda: Boom())
    assert post("tops").status_code == 502


def test_health_and_openapi_enum():
    h = client.get("/health").json()
    assert h["ok"] and h["categories"] == ["tops", "bottoms", "one-pieces"]
    schema = client.get("/openapi.json").json()
    assert "outerwear" not in str(schema)
    assert schema["paths"]["/api/tryon"]["post"]
